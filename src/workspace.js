import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'
import lockfile from 'proper-lockfile'
import XEUtils from 'xe-utils'
import { parse as parseYaml, stringify as yaml } from 'yaml'
import { readModelConfig } from './config.js'

dayjs.extend(utc)
dayjs.extend(timezone)

/** Identity comment pattern used to recover stable record UUIDs from source Markdown.
 * @type {RegExp} */
const markerPattern = /<!-- lazynote:([a-f0-9-]{36}) -->/
/** Compute exact source revision and history digests.
 * @type {(text: string) => string}
 * @param {string} text Unmodified UTF-8 source text.
 * @returns {string} Lowercase hexadecimal SHA-256 digest.
 */
function hash(text) {
  return createHash('sha256').update(text).digest('hex')
}
/** Extract a safe message from an organize failure.
 * @type {(error: unknown) => string}
 * @param {unknown} error Collection, classification, or persistence failure.
 * @returns {string} Known error message or the generic organize failure text.
 */
function message(error) {
  return error instanceof Error
    ? error.message
    : '操作失败'
}
/** Distinguish missing files from other filesystem failures.
 * @type {(error: unknown) => boolean}
 * @param {unknown} error Filesystem failure to inspect.
 * @returns {boolean} Whether the failure reports ENOENT.
 */
function isMissing(error) {
  return (/** @type {NodeJS.ErrnoException} */ (error)).code === 'ENOENT'
}

export class WorkspaceError extends Error {
  /** Attach an HTTP-safe status to a workspace failure.
 * @param {string} message User-facing workspace failure message.
 * @param {number} [status] HTTP response status; defaults to a bad request.
 */
  constructor(message, status = 400) {
    super(message)
    /** HTTP status exposed for this safe workspace failure.
     * @type {number} */
    this.status = status
  }
}

/** Format an instant in the workspace time zone.
 * @param {Date | string} instant Absolute instant whose workspace calendar date is needed.
 * @param {string} timeZone IANA time zone stored in the workspace index.
 * @returns {string} Calendar date formatted as YYYY-MM-DD in the selected time zone.
 */
export function localDate(instant, timeZone) {
  return dayjs(instant).tz(timeZone).format('YYYY-MM-DD')
}

/** Accept only real, explicitly formatted calendar dates.
 * @param {string | null | undefined} value Candidate explicit YYYY-MM-DD calendar date.
 * @returns {string | null} Unchanged valid calendar date, or null for absent or impossible dates.
 */
function validDate(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return null
  return dayjs.utc(`${value}T12:00:00Z`).format('YYYY-MM-DD') === value
    ? value
    : null
}

/** Remove only LazyNote identity markers while preserving source whitespace.
 * @param {string} text Source segment that may contain LazyNote identity comments.
 * @returns {string} Source content without identity markers; other whitespace is preserved.
 */
function stripMarker(text) {
  return text.replace(/\n<!-- lazynote:[a-f0-9-]{36} -->(?:\r?\n)?$/, '').replace(/<!-- lazynote:[a-f0-9-]{36} -->/g, '')
}

/** Split note records outside fenced code blocks.
 * @param {string} text Complete inbox Markdown, including fenced code and separators.
 * @returns {import('./shared.js').Segment[]} Nonempty note spans with original UTF-16 string offsets.
 */
function noteSegments(text) {
  /** Nonempty note spans accumulated without altering source whitespace.
 * @type {import('./shared.js').Segment[]} */
  const result = []
  /** Beginning of the current note span in the original Markdown string.
 * @type {number} */
  let start = 0
  /** Running source offset used to locate separators outside fenced code.
 * @type {number} */
  let offset = 0
  /** Active fenced-code delimiter preventing separator-like code from splitting notes.
 * @type {{ char: string; length: number } | null} */
  let fence = null
  for (/** Original source line including its newline, used to preserve exact span offsets.
 * @type {string} */
    const line of text.match(/.*(?:\n|$)/g) || []) {
    /** Possible backtick or tilde fence delimiter at the current source line.
 * @type {RegExpMatchArray | null} */
    const match = line.match(/^ {0,3}(`{3,}|~{3,})/)
    if (match) {
      if (!fence)
        fence = { char: match[1][0], length: match[1].length }
      else if (fence.char === match[1][0] && match[1].length >= fence.length)
        fence = null
    }
    else if (!fence && /^[ \t]*---[ \t]*\r?\n?$/.test(line)) {
      if (stripMarker(text.slice(start, offset)).trim()) {
        result.push({
          start,
          end: offset,
          raw: text.slice(start, offset),
        })
      }
      start = offset + line.length
    }
    offset += line.length
  }
  if (stripMarker(text.slice(start)).trim()) {
    result.push({
      start,
      end: text.length,
      raw: text.slice(start),
    })
  }
  return result
}

/** Locate complete task records and their trailing content.
 * @param {string} text Complete tasks Markdown with checkbox entries.
 * @returns {import('./shared.js').Segment[]} Task spans ending at the next checkbox or the end of the document.
 */
function taskSegments(text) {
  /** Ordered checkbox offsets defining task-record boundaries.
 * @type {number[]} */
  const starts = [
    ...text.matchAll(/^[ \t]*[-*+] \[[ x]\][ \t]+/gim),
  ].map(/** Read the starting offset of each matched task checkbox.
 * @param {RegExpExecArray} match Checkbox match carrying its offset in the tasks document.
 * @returns {number} Zero-based start offset of the task.
 */
    match => match.index,
  )
  return starts.map(/** Pair each task start with the following boundary and preserve its complete source slice.
 * @param {number} start Start offset of the current task.
 * @param {number} i Position of this start in the ordered boundary list.
 * @returns {{ start: number; end: number; raw: string; }} Task span and its untouched source Markdown.
 */
    (start, i) => ({
      start,
      end: starts[i + 1] ?? text.length,
      raw: text.slice(start, starts[i + 1] ?? text.length),
    }),
  )
}

/** Append a stable identity marker to source content.
 * @param {string} content Record Markdown without an identity marker.
 * @param {string} id Stable UUID assigned to this record.
 * @returns {string} Original Markdown followed by its LazyNote identity marker.
 */
function withMarker(content, id) {
  return `${content}\n<!-- lazynote:${id} -->`
}

/** Read optional YAML front matter without accepting non-object metadata.
 * @param {string} content Article Markdown that may begin with YAML front matter.
 * @returns {Record<string, unknown>} Parsed mapping, or an empty mapping when front matter is absent or invalid.
 */
function articleMetadata(content) {
  /** Optional opening YAML front-matter block extracted from article Markdown.
 * @type {RegExpMatchArray | null} */
  const front = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!front)
    return {}
  try {
    /** Untrusted YAML parse result accepted only when it is an object mapping.
 * @type {unknown} */
    const data = parseYaml(front[1])
    return data && typeof data === 'object' && !Array.isArray(data)
      ? /** @type {Record<string, unknown>} */ (data)
      : {}
  }
  catch { return {} }
}

/** Derive a display title without rewriting source content.
 * @param {string} content Marker-free source Markdown.
 * @param {import('./shared.js').RecordKind} kind Record category controlling filename-versus-first-line title selection.
 * @param {string} source Workspace-relative source path used for standalone article titles.
 * @returns {string} Source-derived title, capped at 90 characters for non-articles.
 */
function titleOf(content, kind, source) {
  if (kind === 'article')
    return basename(source, '.md')
  return (content.split('\n').find(/** Select the first nonblank content line that is not an HTML identity comment.
 * @param {string} line Candidate source line.
 * @returns {boolean | ""} Truthy match for a visible title line, otherwise false or an empty string.
 */
    line => line.trim() && !line.startsWith('<!--'),
  ) || '未命名记录')
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+\[[ x]\]\s+)/i, '')
    .slice(0, 90)
}

/** Resolve explicit record and task dates with a first-seen fallback.
 * @param {string} content Source Markdown containing optional date metadata or a due annotation.
 * @param {import('./shared.js').RecordKind} kind Record category; only tasks receive due dates.
 * @param {string} fallback First-seen calendar date in the workspace time zone.
 * @returns {{ date: string; due: string | null; }} Validated record date and an optional task due date.
 */
function datesOf(content, kind, fallback) {
  /** Article metadata used only to obtain an explicitly declared calendar date.
 * @type {Record<string, unknown>} */
  const meta = kind === 'article'
    ? articleMetadata(content)
    : {}
  /** Candidate record date from article metadata or a dated source heading.
 * @type {string | undefined} */
  const explicit = typeof meta.date === 'string'
    ? meta.date
    : content.match(/^(?:date\s*[:：]\s*|#{1,6}\s+)(\d{4}-\d{2}-\d{2})(?:\b|\s)/m)?.[1]
  /** Candidate task deadline from a calendar marker or due-date annotation.
 * @type {string | undefined} */
  const dueText = content.match(/(?:📅\s*|\bdue\s*[:：]\s*|截止\s*(?:[:：]\s*)?)(\d{4}-\d{2}-\d{2})/)?.[1]
  return {
    date: validDate(explicit) || fallback,
    due: kind === 'task'
      ? validDate(dueText)
      : null,
  }
}

/** Exclude internal hashes and archived content from a public record.
 * @param {import('./shared.js').StoredRecord} record Persisted record including internal organization and history fields.
 * @returns {import('./shared.js').NoteRecord} Public record with internal hashes and archived Markdown omitted.
 */
function toPublic(record) {
  /** Public record projection that excludes persisted hashes and archived source content.
 * @type {import('./shared.js').StoredRecord} */
  const { hash: _hash, organizedHash: _organizedHash, archivedContent: _archivedContent, ...dto } = record
  return dto
}

export class Workspace {
  /** Absolute content root constraining every source, archive, history, and index path.
   * @type {string} */
  root
  /** Injectable clock used only for first-seen and changed-source timestamps.
   * @type {() => Date} */
  now
  /** Capture workspace services and resolve the content root without writing files.
 * @param {string} root Content workspace directory, resolved to an absolute path.
 * @param {import('./shared.js').Services} [services] Optional classifier, collector, and injectable clock.
 */
  constructor(root, services = {}) {
    /** Classification and collection integrations used only during explicit organization.
     * @type {import('./shared.js').Services} */
    this.services = services

    this.root = resolve(root)
    this.now = services.now || (/** Supply the system clock when no deterministic workspace clock is injected.
 * @returns {Date} Current instant as the external Date clock contract.
 */
      () => dayjs().toDate())
  }

  /** Create missing workspace directories and fixed entry files.
 * @returns {Promise<void>} Resolves once required directories and missing entry files exist.
 * @throws {Error} Propagates unsafe paths and filesystem failures other than already-existing entry files.
 */
  async initialize() {
    await mkdir(this.root, { recursive: true })
    for (/** Required internal or article directory that must exist before workspace operations.
 * @type {string} */
      const directory of ['.lazynote', '.lazynote/history', 'articles/inbox']) {
      /** Safe absolute directory location checked for traversal and symbolic-link components.
 * @type {string} */
      const path = await this.safePath(directory)
      await mkdir(path, { recursive: true })
    }
    for (/** Fixed Markdown entry to create only when it is absent.
 * @type {string} */
      const file of ['inbox.md', 'tasks.md']) {
      try {
        /** Exclusively created entry-file handle whose close completes initialization.
 * @type {import('node:fs/promises').FileHandle} */
        const handle = await open(await this.safePath(file), 'wx', 0o600)
        await handle.close()
      }
      catch (/** Entry-creation failure; an already-existing fixed entry is left untouched.
 * @type {unknown} */
        error) {
        if ((/** @type {NodeJS.ErrnoException} */ (error)).code !== 'EEXIST')
          throw error
      }
    }
  }

  /** Reject traversal and symbolic links within workspace content.
 * @param {string} path Workspace-relative content or internal-state path.
 * @returns {Promise<string>} Absolute path contained within the workspace and free of existing symlink components.
 * @throws {Error} Rejects root access, traversal outside the workspace, or symbolic-link components.
 */
  async safePath(path) {
    /** Resolved absolute candidate checked against the configured content root.
 * @type {string} */
    const absolute = resolve(this.root, path)
    /** Relative candidate used to reject root access and escapes outside the workspace.
 * @type {string} */
    const rel = relative(this.root, absolute)
    if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || rel.startsWith(sep))
      throw new WorkspaceError('路径必须位于内容工作区内')
    /** Current path prefix checked for symbolic links one component at a time.
 * @type {string} */
    let current = this.root
    for (/** Next path component appended before the symlink inspection.
 * @type {string} */
      const segment of rel.split(sep)) {
      current = join(current, segment)
      try {
        if ((await lstat(current)).isSymbolicLink())
          throw new WorkspaceError('内容路径不能使用符号链接')
      }
      catch (/** Path-inspection failure; only nonexistent components are allowed to pass.
 * @type {unknown} */
        error) {
        if (!isMissing(error))
          throw error
      }
    }
    return absolute
  }

  /** Read safe UTF-8 content, allowing missing files.
 * @param {string} path Workspace-relative file to read through the safe-path guard.
 * @returns {Promise<string | null>} UTF-8 file contents, or null when the file does not exist.
 * @throws {Error} Propagates unsafe paths and read failures other than missing files.
 */
  async read(path) {
    try {
      return await readFile(await this.safePath(path), 'utf8')
    }
    catch (/** Source-read failure; nonexistent files yield null while other failures propagate.
 * @type {unknown} */
      error) {
      if (isMissing(error))
        return null
      throw error
    }
  }

  /** Replace safe content atomically using a private temporary file.
 * @param {string} path Workspace-relative destination guarded against traversal and symlinks.
 * @param {string} content Exact UTF-8 contents to write.
 * @returns {Promise<void>} Resolves after atomic replacement and temporary-file cleanup.
 */
  async atomic(path, content) {
    /** Validated absolute destination for the atomic content replacement.
 * @type {string} */
    const destination = await this.safePath(path)
    await mkdir(dirname(destination), { recursive: true })
    /** Unique private sibling file written before the final atomic rename.
 * @type {string} */
    const temporary = `${destination}.tmp-${randomUUID()}`
    try {
      await writeFile(temporary, content, { flag: 'wx', mode: 0o600 })
      await rename(temporary, destination)
    }
    finally {
      await unlink(temporary).catch(/** Ignore already-removed temporary files but propagate every other cleanup failure.
 * @param {unknown} error Failure encountered while removing the private temporary file.
 * @returns {void} Returns only when the temporary file is already absent.
 * @throws {Error} Rethrows cleanup failures other than ENOENT.
 */
        (error) => {
          if (!isMissing(error))
            throw error
        },
      )
    }
  }

  /** Run an action under a recoverable exclusive workspace lock.
 * @template T
 * @param {string} name Lock scope, such as write or organize.
 * @param {() => Promise<T>} action Asynchronous workspace action executed while the lock is held.
 * @returns {Promise<T>} Action result after the exclusive lock has been released.
 * @throws {Error} Reports an active lock as HTTP 423; propagates initialization and action failures.
 */
  async lock(name, action) {
    await this.initialize()
    /** Validated lock target for the requested workspace operation scope.
 * @type {string} */
    const target = await this.safePath(`.lazynote/${name}`)
    /** Explicit safe lock-directory path used for stale-lock recovery.
 * @type {string} */
    const lockfilePath = await this.safePath(`.lazynote/${name}.lock`)
    /** Exclusive-lock release function invoked even if the protected action fails.
 * @type {() => Promise<void>} */
    let release
    try {
      release = await lockfile.lock(target, {
        realpath: false,
        lockfilePath,
        stale: 10_000,
        update: 2_000,
        retries: 0,
      })
    }
    catch (/** Lock-acquisition failure translated to a busy-workspace status when another owner holds it.
 * @type {unknown} */
      error) {
      if ((/** @type {NodeJS.ErrnoException} */ (error)).code === 'ELOCKED')
        throw new WorkspaceError('工作区正在处理其他操作，请稍后重试', 423)
      throw error
    }
    try {
      return await action()
    }
    finally {
      await release()
    }
  }

  /** Load and validate the persisted workspace index.
 * @returns {Promise<import('./shared.js').State>} Existing version-one index or a new index with the detected time zone.
 * @throws {Error} Reports corrupt JSON or unsupported persisted index structure as HTTP 500.
 */
  async state() {
    /** Persisted index JSON before parsing; absent content starts a new workspace index.
 * @type {string | null} */
    const raw = await this.read('.lazynote/state.json')
    if (!raw) {
      return {
        version: 1,
        timeZone: dayjs.tz.guess(),
        records: {},
      }
    }
    /** Parsed version-one index validated before use by synchronization and organization.
 * @type {import('./shared.js').State} */
    let state
    try {
      state = JSON.parse(raw)
    }
    catch {
      throw new WorkspaceError('本地索引损坏；请保留 .lazynote 并检查备份', 500)
    }
    if (state.version !== 1 || !state.records || !state.timeZone)
      throw new WorkspaceError('不支持的本地索引格式', 500)
    return state
  }

  /** Persist the workspace index atomically.
 * @param {import('./shared.js').State} state Version-one index including current source and archive metadata.
 * @returns {Promise<void>} Resolves after the formatted index has been atomically persisted.
 */
  async saveState(state) { await this.atomic('.lazynote/state.json', `${JSON.stringify(state, null, 2)}\n`) }

  /** Retain an immutable content-addressed source revision.
 * @param {string} id Stable record UUID used as the history directory.
 * @param {string} content Exact marker-free source revision to retain.
 * @returns {Promise<void>} Resolves once this content hash exists in immutable history.
 * @throws {Error} Propagates unsafe history paths and write failures other than an existing immutable revision.
 */
  async preserve(id, content) {
    /** Content-addressed history path preserving this exact record revision immutably.
 * @type {string} */
    const path = await this.safePath(`.lazynote/history/${id}/${hash(content)}.md`)
    await mkdir(dirname(path), { recursive: true })
    try {
      await writeFile(path, content, { flag: 'wx', mode: 0o600 })
    }
    catch (/** History-write failure; a previously retained identical revision is not rewritten.
 * @type {unknown} */
      error) {
      if ((/** @type {NodeJS.ErrnoException} */ (error)).code !== 'EEXIST')
        throw error
    }
  }

  /** Enumerate Markdown articles while rejecting symbolic links.
 * @param {string} [directory] Workspace-relative article subtree; defaults to articles.
 * @returns {Promise<string[]>} Deterministically ordered Markdown source paths, excluding dotfiles.
 * @throws {Error} Rejects symbolic links anywhere inside the traversed article tree.
 */
  async articleFiles(directory = 'articles') {
    /** Filesystem entries inspected for supported Markdown sources and forbidden symlinks.
 * @type {import('node:fs').Dirent<string>[]} */
    const entries = await readdir(await this.safePath(directory), { withFileTypes: true })
    /** Discovered Markdown article paths accumulated in deterministic traversal order.
 * @type {string[]} */
    const result = []
    for (/** Current article-tree entry checked before recursion or file inclusion.
 * @type {import('node:fs').Dirent<string>} */
      const entry of entries.sort(/** Sort directory entries by name before recursive article discovery.
 * @param {import('node:fs').Dirent<string>} a First directory entry.
 * @param {import('node:fs').Dirent<string>} b Second directory entry.
 * @returns {number} Locale comparison establishing deterministic traversal order.
 */
        (a, b) => a.name.localeCompare(b.name),
      )) {
      if (entry.name.startsWith('.'))
        continue
      /** Workspace-relative article-tree child used for recursive discovery.
 * @type {string} */
      const path = `${directory}/${entry.name}`
      if (entry.isSymbolicLink())
        throw new WorkspaceError('文章目录不能包含符号链接')
      if (entry.isDirectory())
        result.push(...await this.articleFiles(path))
      else if (entry.isFile() && /\.md$/i.test(entry.name))
        result.push(path)
    }
    return result
  }

  /** Reconcile sources, identities, revisions, and retained archive records.
 * @param {import('./shared.js').State} state Mutable index to reconcile against the current source files.
 * @returns {Promise<void>} Resolves after source markers, revisions, history, and record availability are reconciled.
 * @throws {Error} Rejects source changes detected before marker insertion.
 */
  async sync(state) {
    /** UUIDs already encountered in this synchronization pass, preventing duplicate marker identities.
 * @type {Set<string>} */
    const seen = new Set()
    for (/** Previously indexed record marked unavailable until its source is rediscovered.
 * @type {import('./shared.js').StoredRecord} */
      const record of Object.values(state.records)) record.sourceAvailable = false
    /** Fixed entry sources and discovered articles with their source-derived base categories.
 * @type {{ source: string; kind: import('./shared.js').RecordKind }[]} */
    const files = [
      { source: 'inbox.md', kind: 'note' },
      { source: 'tasks.md', kind: 'task' },
      ...(await this.articleFiles()).map(/** Register each discovered Markdown article as an article source.
 * @param {string} source Workspace-relative Markdown article path.
 * @returns {{ source: string; kind: "article"; }} Source path and its article record category.
 */
        source => ({ source, kind: 'article' }),
      ),
    ]
    for (/** Current source path and its base category before URL detection can promote notes to links.
 * @type {{ source: string; kind: import('./shared.js').RecordKind; }} */
      const { source, kind: baseKind } of files) {
      /** Complete source Markdown captured before any identity markers are inserted.
 * @type {string} */
      const original = await this.read(source) || ''
      /** Source-category-specific record spans retaining their original string boundaries.
 * @type {import('./shared.js').Segment[]} */
      const segments = baseKind === 'article'
        ? (stripMarker(original).trim()
            ? [
                { start: 0, end: original.length, raw: original },
              ]
            : [])
        : baseKind === 'task'
          ? taskSegments(original)
          : noteSegments(original)
      /** Parsed source spans augmented with collision-free identities and marker-write decisions.
 * @type {{ id: string; content: string; needsMarker: boolean; start: number; end: number; raw: string; }[]} */
      const items = segments.map(/** Assign collision-free record identities and retain original segment boundaries.
 * @param {import('./shared.js').Segment} segment Parsed source span that may contain a previously assigned identity marker.
 * @returns {{ id: string; content: string; needsMarker: boolean; start: number; end: number; raw: string; }} Source span with its stable identity, marker-free content, and marker-write requirement.
 */
        (segment) => {
        /** UUID proposed by an existing LazyNote marker in this source segment.
 * @type {string | undefined} */
          const proposed = segment.raw.match(markerPattern)?.[1]
          /** Accepted existing UUID or a new identity when the marker is missing or duplicated.
 * @type {string} */
          const id = proposed && !seen.has(proposed)
            ? proposed
            : randomUUID()
          seen.add(id)
          return {
            ...segment,
            id,
            content: stripMarker(segment.raw),
            needsMarker: id !== proposed,
          }
        },
      )
      /** Source buffer receiving marker insertions in reverse-offset order.
 * @type {string} */
      let updated = original
      for (/** Span whose missing or duplicate identity marker must be replaced in the source.
 * @type {{ id: string; content: string; needsMarker: boolean; start: number; end: number; raw: string; }} */
        const item of [...items].reverse()) {
        if (item.needsMarker) {
          updated = updated.slice(0, item.start) + withMarker(item.content, item.id) + (item.end < original.length
            ? '\n'
            : '') + updated.slice(item.end)
        }
      }
      if (updated !== original) {
        if (await this.read(source) !== original)
          throw new WorkspaceError('源文件在读取期间发生变化，请重新读取', 409)
        await this.atomic(source, updated)
      }
      /** SHA-256 revision of the complete source file after marker persistence.
 * @type {string} */
      const revision = hash(updated)
      for (/** Identified source segment being reconciled with its previously indexed record.
 * @type {{ id: string; content: string; needsMarker: boolean; start: number; end: number; raw: string; }} */
        const item of items) {
        /** Previous indexed revision whose creation date and organization results may be retained.
 * @type {import('./shared.js').StoredRecord} */
        const previous = state.records[item.id]
        /** Digest of the exact marker-free source revision, independent of inserted identity markers.
 * @type {string} */
        const contentHash = hash(item.content)
        /** Whether source text or its source path changed and must return to pending organization.
 * @type {boolean} */
        const changed = previous?.hash !== contentHash || previous.source !== source
        /** Current injected-clock instant serialized for record creation or revision timestamps.
 * @type {string} */
        const now = dayjs(this.now()).toISOString()
        /** First-indexed timestamp retained across later source revisions and renames.
 * @type {string} */
        const createdAt = previous?.createdAt || now
        /** First HTTP(S) URL in the current source segment, or null when no link is present.
 * @type {string | null} */
        const url = item.content.match(/https?:\/\/[^\s<>"\])]+/)?.[0] || null
        /** Final record category after notes containing URLs are promoted to link records.
 * @type {import('./shared.js').RecordKind} */
        const kind = baseKind === 'note' && url
          ? 'link'
          : baseKind
        /** Validated explicit dates with a fallback derived from the retained first-seen instant.
 * @type {{ date: string; due: string | null; }} */
        const dates = datesOf(item.content, kind, localDate(createdAt, state.timeZone))
        /** Whether retained collected content still belongs to the current source URL.
 * @type {boolean} */
        const sameUrl = previous?.url === url
        await this.preserve(item.id, item.content)
        state.records[item.id] = {
          id: item.id,
          kind,
          title: titleOf(item.content, kind, source),
          content: item.content,
          source,
          revision,
          sourceAvailable: true,
          createdAt,
          updatedAt: changed ? now : previous.updatedAt,
          ...dates,
          hash: contentHash,
          organizedHash: previous?.organizedHash || null,
          archivedContent: previous?.archivedContent || null,
          tags: previous?.tags || [],
          status: changed ? 'pending' : previous.status,
          error: changed ? null : previous.error,
          archivePath: previous?.archivePath || null,
          url,
          collectedTitle: sameUrl
            ? previous?.collectedTitle || null
            : null,
          collectedContent: sameUrl
            ? previous?.collectedContent || null
            : null,
          collectionStatus: url
            ? (sameUrl
                ? previous?.collectionStatus || 'pending'
                : 'pending')
            : 'none',
          collectionError: sameUrl
            ? previous?.collectionError || null
            : null,
          done: kind === 'task' && /^\s*[-*+] \[x\]/i.test(item.content),
        }
      }
    }
    for (/** Indexed identity and record checked for removal when neither source nor archive remains.
 * @type {[string, import('./shared.js').StoredRecord]} */
      const [id, record] of Object.entries(state.records)) {
      if (!record.sourceAvailable && !record.archivePath)
        delete state.records[id]
    }
  }

  /** Synchronize and return the readonly workspace view under the write lock.
 * @returns {Promise<import('./shared.js').WorkspaceSnapshot>} Synchronized public records, fixed source documents, available tags, and workspace settings.
 */
  async snapshot() {
    return this.lock('write', /** Synchronize and persist the index while holding the write lock before exposing a snapshot.
 * @returns {Promise<{ records: import('./shared.js').NoteRecord[]; sources: { path: string; label: string; content: string; revision: string; }[]; tags: string[]; timeZone: string; modelConfigured: boolean; }>} Public readonly snapshot derived from one synchronized index.
 */
      async () => {
      /** Workspace index synchronized and persisted while holding the snapshot write lock.
 * @type {import('./shared.js').State} */
        const state = await this.state()
        await this.sync(state)
        await this.saveState(state)
        /** Current fixed entry documents exposed alongside records in the public snapshot.
 * @type {{ path: string; label: string; content: string; revision: string; }[]} */
        const sources = await Promise.all(['inbox.md', 'tasks.md'].map(/** Read each fixed entry document with a label and exact-content revision.
 * @param {string} path Fixed entry path, inbox.md or tasks.md.
 * @returns {Promise<{ path: string; label: string; content: string; revision: string; }>} Source-document DTO with original Markdown and SHA-256 revision.
 */
          async (path) => {
            /** Exact fixed-entry Markdown used for both the public document and its revision digest.
 * @type {string} */
            const content = await this.read(path) || ''
            return {
              path,
              label: path === 'inbox.md'
                ? '随手记'
                : '待办',
              content,
              revision: hash(content),
            }
          },
        ))
        /** Whether complete valid model settings exist, without leaking configuration failures into reading.
 * @type {boolean} */
        let modelConfigured = false
        try {
          modelConfigured = readModelConfig() !== null
        }
        catch { /* Configuration error is shown by the explicit organize command. */ }
        return {
          records: Object.values(state.records).map(toPublic).sort(/** Order public records by descending first-seen timestamp.
 * @param {import('./shared.js').NoteRecord} a First public record.
 * @param {import('./shared.js').NoteRecord} b Second public record.
 * @returns {number} Comparison placing newer records before older records.
 */
            (a, b) => b.createdAt.localeCompare(a.createdAt),
          ),
          sources,
          tags: XEUtils.uniq(Object.values(state.records).flatMap(/** Collect each indexed record’s assigned topics for the snapshot tag catalogue.
 * @param {import('./shared.js').StoredRecord} record Persisted record whose assigned tags are included.
 * @returns {string[]} Assigned Chinese topic tags.
 */
            record => record.tags,
          )).sort(/** Order the deduplicated tag catalogue using Chinese locale collation.
 * @param {string} a First topic tag.
 * @param {string} b Second topic tag.
 * @returns {number} Chinese locale comparison for display ordering.
 */
            (a, b) => a.localeCompare(b, 'zh-CN'),
          ),
          timeZone: state.timeZone,
          modelConfigured,
        }
      })
  }

  /** Derive the existing archive layout from kind and calendar date.
 * @param {import('./shared.js').StoredRecord} record Persisted record with its validated calendar date and source identity.
 * @returns {string} Workspace-relative archive path preserving the established kind/date layout.
 */
  archivePath(record) {
    /** Calendar components determining the established year/month/day archive directory layout.
 * @type {string[]} */
    const [year, month, day] = record.date.split('-')
    if (record.kind === 'article')
      return `archive/articles/${year}/${month}/${basename(record.source)}`
    if (record.kind === 'link')
      return `archive/links/${year}/${month}/${record.id}.md`
    return `archive/${record.kind === 'task'
      ? 'tasks'
      : 'notes'}/${year}/${month}/${day}.md`
  }

  /** Regenerate owned archive files without overwriting unrelated content.
 * @param {import('./shared.js').State} state Index whose archived revisions are grouped by archive destination.
 * @returns {Promise<void>} Resolves after changed generated archive files have been safely replaced.
 * @throws {Error} Rejects standalone filename collisions and existing files not owned by the same generated archive.
 */
  async writeArchives(state) {
    /** Archived records grouped by generated destination before safe file regeneration.
 * @type {Map<string, import('./shared.js').StoredRecord[]>} */
    const groups = new Map()
    for (/** Indexed record eligible for its retained archive group.
 * @type {import('./shared.js').StoredRecord} */
      const record of Object.values(state.records)) {
      if (record.archivePath && record.archivedContent !== null) {
      /** Existing or newly accumulated records sharing one generated archive destination.
 * @type {import('./shared.js').StoredRecord[]} */
        const group = groups.get(record.archivePath) || []
        group.push(record)
        groups.set(record.archivePath, group)
      }
    }
    for (/** Generated archive destination and all records that must be rendered into it together.
 * @type {[string, import('./shared.js').StoredRecord[]]} */
      const [path, records] of groups) {
      /** Whether the destination must belong to exactly one article or link identity.
 * @type {boolean} */
      const standalone = records[0].kind === 'article' || records[0].kind === 'link'
      if (standalone && records.length > 1)
        throw new WorkspaceError(`归档文件名冲突：${path}`, 409)
      /** Existing archive Markdown inspected for ownership before any replacement is permitted.
 * @type {string | null} */
      const existing = await this.read(path)
      if (existing !== null && (!existing.startsWith('---\nlazynote_generated: true\n') || (standalone && !existing.includes(`lazynote_id: ${records[0].id}\n`))))
        throw new WorkspaceError(`目标已有非本记录文件，未覆盖：${path}`, 409)
      /** Generated YAML ownership metadata, calendar date, and deduplicated topic tags.
 * @type {{ date: string; tags: string[]; lazynote_id?: string | undefined; lazynote_generated: boolean; }} */
      const metadata = {
        lazynote_generated: true,
        ...(standalone
          ? { lazynote_id: records[0].id }
          : {}),
        date: records[0].date,
        tags: XEUtils.uniq(records.flatMap(/** Collect tags from every record sharing a generated archive file.
 * @param {import('./shared.js').StoredRecord} record Archived record in the current destination group.
 * @returns {string[]} Topics to include in deduplicated YAML archive metadata.
 */
          record => record.tags,
        )),
      }
      /** Rendered archived sections joined with Markdown separators while retaining source references.
 * @type {string} */
      const body = records.map(/** Render a retained source revision together with collected article text or its collection failure.
 * @param {import('./shared.js').StoredRecord} record Archived record belonging to the current generated file.
 * @returns {string} Archive section retaining the source reference and any collected public body.
 */
        (record) => {
        /** Last successfully archived source revision, optionally headed for a shared daily archive.
 * @type {string | null} */
          const original = standalone
            ? record.archivedContent
            : `## ${record.title}\n\n<!-- lazynote:${record.id} -->\n\n${record.archivedContent}`
          /** Collected public body section appended only when article text was successfully retained.
 * @type {string} */
          const fetched = record.collectedContent
            ? `\n\n## 收藏正文\n\n来源：${record.url}\n\n${record.collectedContent}`
            : ''
          /** Visible collection-failure notice retained when complete public text could not be fetched.
 * @type {string} */
          const failed = record.collectionError
            ? `\n\n> 正文尚未获取：${record.collectionError}`
            : ''
          return `${original}\n\n<!-- source: ${record.source} -->${fetched}${failed}`
        },
      ).join('\n\n---\n\n')
      /** Complete generated Markdown compared with the existing archive to avoid unnecessary writes.
 * @type {string} */
      const output = `---\n${yaml(metadata)}---\n\n${body}\n`
      if (existing !== output)
        await this.atomic(path, output)
    }
  }

  /** Collect and classify changed sources without overwriting concurrent edits.
 * @returns {Promise<import('./shared.js').OrganizeReport>} Counts of organized, skipped, and failed records with per-record failure details.
 */
  async organize() {
    return this.lock('organize', /** Serialize one organize pass while allowing model requests outside the short write locks.
 * @returns {Promise<import('./shared.js').OrganizeReport>} Organize report accounting for every record in the initial snapshot.
 */
      async () => {
      /** Initial readonly snapshot defining the records considered by this serialized organize pass.
 * @type {import('./shared.js').WorkspaceSnapshot} */
        const initial = await this.snapshot()
        /** Organization counters and per-record safe error details returned to the command.
 * @type {import('./shared.js').OrganizeReport} */
        const report = {
          organized: 0,
          skipped: 0,
          failed: 0,
          errors: [],
        }
        for (/** Initial record revision whose availability and prior organization determine whether work is needed.
 * @type {import('./shared.js').NoteRecord} */
          const input of initial.records) {
          if (!input.sourceAvailable) {
            report.skipped++
            continue
          }
          if (input.status === 'organized') {
            report.skipped++
            continue
          }
          /** Previous successful tags retained unless the current classification succeeds.
 * @type {string[]} */
          let tags = input.tags
          /** Retained public body replaced only after successful collection of the current URL.
 * @type {string | null} */
          let collectedContent = input.collectedContent
          /** Retained public title replaced only after successful collection of the current URL.
 * @type {string | null} */
          let collectedTitle = input.collectedTitle
          /** Current collection failure reported separately from classification and archive failures.
 * @type {string | null} */
          let collectionError = null
          /** Current classification failure, leaving previously generated archives untouched.
 * @type {string | null} */
          let errorText = null
          /** Whether classification succeeded or an identical classified source revision can be reused.
 * @type {boolean} */
          let tagSucceeded = false
          if (input.url && input.collectionStatus !== 'saved') {
            try {
              if (!this.services.collector)
                throw new Error('公开正文获取尚未配置')
              /** Complete public article returned by the injected collector before record state is updated.
 * @type {import('./shared.js').CollectedArticle} */
              const collected = await this.services.collector(input.url)
              collectedContent = collected.content
              collectedTitle = collected.title
            }
            catch (/** Collection failure converted into safe record and command diagnostics.
 * @type {unknown} */
              error) { collectionError = message(error) }
          }
          try {
          /** Latest index consulted to reuse a prior classification when both source and public body match.
 * @type {import('./shared.js').State} */
            const state = await this.state()
            /** Latest stored classification digest compared with the initial source revision.
 * @type {import('./shared.js').StoredRecord} */
            const stored = state.records[input.id]
            if (stored?.organizedHash === hash(input.content) && tags.length && collectedContent === input.collectedContent) {
              tagSucceeded = true
            }
            else {
              if (!this.services.tagger)
                throw new Error('模型 API 未配置，请在 .env 中设置 OPENAI_API_KEY 和 OPENAI_MODEL')
              tags = await this.services.tagger({ title: collectedTitle || input.title, content: input.content + (collectedContent
                ? `\n\n公开正文：\n${collectedContent}`
                : '') })
              tagSucceeded = true
            }
          }
          catch (/** Classification failure converted into safe record and command diagnostics.
 * @type {unknown} */
            error) { errorText = message(error) }
          try {
            await this.lock('write', /** Commit classification only when the source still matches the revision classified.
 * @returns {Promise<void>} Resolves after updating the matching record, owned archives, and index.
 * @throws {Error} Rejects concurrently changed records and colliding standalone archive destinations.
 */
              async () => {
                /** Freshly synchronized index protected by the short commit-time write lock.
 * @type {import('./shared.js').State} */
                const state = await this.state()
                await this.sync(state)
                /** Current persisted record checked against the classified source digest before committing results.
 * @type {import('./shared.js').StoredRecord} */
                const current = state.records[input.id]
                if (!current || !current.sourceAvailable || current.hash !== hash(input.content))
                  throw new WorkspaceError('整理期间源记录发生变化，本次结果未覆盖新内容', 409)
                current.collectedContent = collectedContent
                current.collectedTitle = collectedTitle
                current.collectionError = collectionError
                current.collectionStatus = input.url
                  ? (collectionError
                      ? 'error'
                      : collectedContent ? 'saved' : 'pending')
                  : 'none'
                current.error = [errorText, collectionError].filter(Boolean).join('；') || null
                current.status = current.error ? 'error' : 'organized'
                /** Previously generated archive path considered for cleanup after a source rename or date change.
 * @type {string | null} */
                const oldArchive = current.archivePath
                if (tagSucceeded) {
                  current.tags = tags
                  /** Proposed archive destination checked for conflicts before successful results are persisted.
 * @type {string} */
                  const destination = this.archivePath(current)
                  if ((current.kind === 'article' || current.kind === 'link') && Object.values(state.records).some(/** Detect another record already owning the proposed standalone archive path.
 * @param {import('./shared.js').StoredRecord} record Persisted record checked against the current record identity and destination.
 * @returns {boolean} Whether another identity claims the destination.
 */
                    record => record.id !== current.id && record.archivePath === destination,
                  )) {
                    throw new WorkspaceError(`归档文件名冲突，未覆盖：${destination}`, 409)
                  }
                  current.organizedHash = current.hash
                  current.archivedContent = current.content
                  current.archivePath = destination
                  await this.writeArchives(state)
                  if (oldArchive && oldArchive !== destination && !Object.values(state.records).some(/** Determine whether an old archive path is still referenced by any indexed record.
 * @param {import('./shared.js').StoredRecord} record Persisted record checked before removing the obsolete generated archive.
 * @returns {boolean} Whether the old archive remains in use.
 */
                    record => record.archivePath === oldArchive,
                  )) {
                    /** Obsolete archive contents checked for LazyNote ownership before removing the old path.
 * @type {string | null} */
                    const old = await this.read(oldArchive)
                    if (old?.startsWith('---\nlazynote_generated: true\n'))
                      await unlink(await this.safePath(oldArchive))
                  }
                }
                await this.saveState(state)
              })
            if (errorText || collectionError) {
              report.failed++
              report.errors.push({
                id: input.id,
                title: input.title,
                message: [errorText, collectionError].filter(Boolean).join('；'),
              })
            }
            else {
              report.organized++
            }
          }
          catch (/** Commit failure reported without overwriting a source revision that changed during organization.
 * @type {unknown} */
            error) {
            report.failed++
            report.errors.push({
              id: input.id,
              title: input.title,
              message: message(error),
            })
            await this.lock('write', /** Persist an organize failure only if the source revision has not changed meanwhile.
 * @returns {Promise<void>} Resolves after recording the failure or leaving a newer revision untouched.
 */
              async () => {
                /** Latest index loaded under a write lock before recording a failed organize result.
 * @type {import('./shared.js').State} */
                const state = await this.state() /** Latest record marked failed only if its content still matches the attempted classification.
 * @type {import('./shared.js').StoredRecord} */
                const record = state.records[input.id]
                if (record && record.hash === hash(input.content)) {
                  record.status = 'error'
                  record.error = message(error)
                  await this.saveState(state)
                }
              })
          }
        }
        return report
      })
  }
}
