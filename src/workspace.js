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
/** Extract a safe message from a stage failure.
 * @type {(error: unknown) => string}
 * @param {unknown} error Collection, classification, or persistence failure.
 * @returns {string} Known error message or the generic operation failure text.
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

/** Freeze every locally available value that contributes to generated archive bytes.
 * @param {import('./shared.js').NoteRecord | import('./shared.js').LegacyRecord} record Current or legacy record whose explicit archive material is needed.
 * @returns {import('./shared.js').ArchivedProjection} Independent archive material, including a copied tag list.
 */
function archiveProjection(record) {
  return {
    kind: record.kind,
    source: record.source,
    title: record.title,
    date: record.date,
    body: record.content,
    tags: [...record.tags],
    url: record.url,
    collectedContent: record.collectedContent,
    collectionError: record.collectionError,
  }
}

/** Identify classification input without treating filename-only article renames as new text.
 * @param {string} content Exact marker-free source body.
 * @param {string | null} collectedContent Last successfully collected public body for the current URL.
 * @returns {string} Digest of both text inputs used by classification.
 */
function tagDigest(content, collectedContent) {
  return hash(JSON.stringify([content, collectedContent]))
}

/** Exclude internal freshness and frozen archive material from a public record.
 * @param {import('./shared.js').StoredRecord} record Persisted record containing independent stage metadata.
 * @returns {import('./shared.js').NoteRecord} Readonly public record without private stage bookkeeping.
 */
function toPublic(record) {
  /** Public record projection omitting source digests and the frozen last-archive material.
 * @type {import('./shared.js').StoredRecord} */
  const { hash: _hash, taggedHash: _taggedHash, archived: _archived, ...dto } = record
  return dto
}

/** Recover archived metadata from existing generated bytes rather than newer live source values.
 * @param {import('./shared.js').LegacyRecord} record Version-one record retaining the old source archive body.
 * @param {string | null} raw Existing archive bytes, read without modifying the file.
 * @returns {import('./shared.js').ArchivedProjection | null} Recovered frozen archive, or null when no archive body was retained.
 */
function legacyProjection(record, raw) {
  if (record.archivedContent === null || !record.archivePath)
    return null
  /** Last retained source body provides a safe fallback when the generated file is missing.
   * @type {import('./shared.js').ArchivedProjection} */
  const projection = {
    ...archiveProjection(record),
    body: record.archivedContent,
  }
  if (!raw?.startsWith('---\nlazynote_generated: true\n'))
    return projection
  /** YAML metadata comes from the true archived snapshot, not possibly newer record metadata.
   * @type {Record<string, unknown>} */
  const metadata = articleMetadata(raw)
  /** Whether the original destination stores one identity rather than a shared daily file.
   * @type {boolean} */
  const standalone = record.archivePath.startsWith('archive/articles/') || record.archivePath.startsWith('archive/links/')
  if (standalone && metadata.lazynote_id !== record.id)
    return projection
  /** Generated body after removing only the outer ownership front matter and final newline.
   * @type {string} */
  const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n\r?\n/, '').replace(/\n$/, '')
  /** One archived record section selected by its stable UUID in shared daily files.
   * @type {string | undefined} */
  const section = standalone
    ? body
    : body.split(/\n\n---\n\n(?=## [^\n]*\n\n<!-- lazynote:)/).find(/** Find the archived section owned by the legacy record identity.
     * @param {string} candidate Generated daily-file section.
     * @returns {boolean} Whether its identity marker matches this record.
     */
        candidate => candidate.includes(`<!-- lazynote:${record.id} -->`),
      )
  if (!section)
    return projection
  /** Shared-file heading and identity marker precede the exact retained archived source body.
   * @type {number} */
  const bodyStart = standalone
    ? 0
    : section.indexOf(`<!-- lazynote:${record.id} -->\n\n`) + `<!-- lazynote:${record.id} -->\n\n`.length
  /** Generated footer follows the known retained body, avoiding source-like comments inside user Markdown.
   * @type {number} */
  const footerOffset = bodyStart + record.archivedContent.length
  /** Generated source footer and collection appendices, excluding all user-authored source Markdown.
   * @type {string} */
  const appendix = section.slice(footerOffset)
  /** Source ownership footer separates retained Markdown from collected-text appendices.
   * @type {RegExpMatchArray | null} */
  const source = appendix.match(/^\n\n<!-- source: ([^\r\n]*?) -->/)
  projection.source = source?.[1] || projection.source
  projection.kind = record.archivePath.startsWith('archive/articles/')
    ? 'article'
    : record.archivePath.startsWith('archive/links/')
      ? 'link'
      : record.archivePath.startsWith('archive/tasks/')
        ? 'task'
        : 'note'
  projection.title = standalone
    ? titleOf(record.archivedContent, projection.kind, projection.source)
    : section.match(/^## ([^\n]*)/)?.[1] || projection.title
  projection.date = validDate(typeof metadata.date === 'string'
    ? metadata.date
    : null) || projection.date
  if (Array.isArray(metadata.tags)) {
    projection.tags = metadata.tags.filter(/** Keep only actual archived string tags from untrusted YAML.
     * @param {unknown} tag Candidate archived tag value.
     * @returns {tag is string} Whether the value is a textual topic.
     */
      tag => typeof tag === 'string',
    )
    if (!standalone && source && section.slice(bodyStart, footerOffset) === record.archivedContent && record.tags.every(/** Recover per-record attribution only when the stored successful tags are consistent with real archived metadata.
     * @param {string} tag Last successful topic retained by the version-one index.
     * @returns {boolean} Whether the topic actually exists in the generated archive header.
     */
      tag => projection.tags.includes(tag),
    )) {
      projection.tags = [...record.tags]
    }
  }
  /** Archived collection appendix, when present, preserves the URL and complete public body.
   * @type {RegExpMatchArray | null} */
  const collected = appendix.match(/\n\n## 收藏正文\n\n来源：([^\n]*)\n\n([\s\S]*?)(?=\n\n> 正文尚未获取：|$)/)
  projection.url = collected?.[1] || record.archivedContent.match(/https?:\/\/[^\s<>"\])]+/)?.[0] || null
  projection.collectedContent = collected?.[2] || null
  projection.collectionError = appendix.match(/\n\n> 正文尚未获取：([\s\S]*)$/)?.[1] || null
  return projection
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
    /** Classification and collection integrations used only during explicit tagging.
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
 * @param {string} name Lock scope, such as write or tag.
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
 * @returns {Promise<import('./shared.js').State>} Version-two index, migrating a legacy index without rewriting any archive.
 * @throws {Error} Reports corrupt JSON or unsupported persisted index structure as HTTP 500.
 */
  async state() {
    /** Persisted index JSON before parsing; absent content starts a new workspace index.
 * @type {string | null} */
    const raw = await this.read('.lazynote/state.json')
    if (!raw) {
      return {
        version: 2,
        timeZone: dayjs.tz.guess(),
        records: {},
      }
    }
    /** Parsed supported index validated before source synchronization or stage execution.
 * @type {import('./shared.js').State | import('./shared.js').LegacyState} */
    let state
    try {
      state = JSON.parse(raw)
    }
    catch {
      throw new WorkspaceError('本地索引损坏；请保留 .lazynote 并检查备份', 500)
    }
    if (!state || (state.version !== 1 && state.version !== 2) || !state.records || !state.timeZone)
      throw new WorkspaceError('不支持的本地索引格式', 500)
    if (state.version === 2)
      return state
    /** New index populated without changing UUIDs, history, dates, or existing archive files.
     * @type {import('./shared.js').State} */
    const migrated = { version: 2, timeZone: state.timeZone, records: {} }
    for (/** Legacy record whose obsolete combined-stage fields are consumed only by this conversion.
     * @type {import('./shared.js').LegacyRecord} */
      const legacy of Object.values(state.records)) {
      /** Existing generated bytes recover actual old metadata instead of newer unarchived values.
       * @type {import('./shared.js').ArchivedProjection | null} */
      const archived = legacyProjection(legacy, legacy.archivePath
        ? await this.read(legacy.archivePath)
        : null)
      /** Retained public record values after removing all version-one bookkeeping names.
       * @type {import('./shared.js').LegacyRecord} */
      const { status, error, organizedHash, archivedContent: _archivedContent, ...record } = legacy
      /** Classification digest reconstructed from the material actually archived by a successful legacy pass.
       * @type {string | null} */
      const taggedHash = archived && organizedHash === hash(archived.body)
        ? tagDigest(archived.body, archived.collectedContent)
        : null
      /** Whether both source and public-body text still match the legacy successful classification.
       * @type {boolean} */
      const classified = taggedHash === tagDigest(record.content, record.collectedContent) && (!record.url || record.collectionStatus === 'saved')
      migrated.records[legacy.id] = {
        ...record,
        taggedHash,
        archived,
        tagStatus: status === 'error'
          ? 'error'
          : classified ? 'tagged' : 'pending',
        tagError: status === 'error'
          ? error
          : null,
        archiveStatus: archived && XEUtils.isEqual(archived, archiveProjection(legacy))
          ? 'archived'
          : 'pending',
        archiveError: null,
      }
    }
    return migrated
  }

  /** Persist the workspace index atomically.
 * @param {import('./shared.js').State} state Version-two index including independent stage metadata.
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
        /** Previous indexed revision whose creation date and independent stage results may be retained.
 * @type {import('./shared.js').StoredRecord} */
        const previous = state.records[item.id]
        /** Digest of the exact marker-free source revision, independent of inserted identity markers.
 * @type {string} */
        const contentHash = hash(item.content)
        /** Whether source text changed and therefore needs a fresh classification.
 * @type {boolean} */
        const textChanged = previous?.hash !== contentHash
        /** Whether source text or path changed and therefore invalidates the local archive projection.
 * @type {boolean} */
        const changed = textChanged || previous?.source !== source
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
          taggedHash: previous?.taggedHash || null,
          archived: previous?.archived || null,
          tags: previous?.tags || [],
          tagStatus: textChanged ? 'pending' : previous.tagStatus,
          tagError: textChanged ? null : previous.tagError,
          archiveStatus: changed ? 'pending' : previous.archiveStatus,
          archiveError: changed ? null : previous.archiveError,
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
        catch { /* Configuration error is shown by the explicit tag command. */ }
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

  /** Regenerate only affected destinations using each record's frozen archive material.
   * @param {import('./shared.js').State} state Index containing last-archived projections.
   * @param {string[]} paths Old and new destinations affected by one explicit archive.
   * @param {string} owner Identity permitted to release an obsolete standalone destination.
   * @returns {Promise<void>} Resolves after ownership checks and changed-file replacements.
   */
  async writeArchives(state, paths, owner) {
    /** Validated replacements prepared before modifying either the old or new destination.
     * @type {{path: string; output: string | null; existing: string | null}[]} */
    const writes = []
    for (/** Affected destination visited once, even when the path did not change.
     * @type {string} */
      const path of XEUtils.uniq(paths)) {
      /** Frozen entries sharing this destination; live fields never participate in rendering.
       * @type {{id: string; archived: import('./shared.js').ArchivedProjection}[]} */
      const records = []
      for (/** Indexed owner checked for membership in the affected destination.
       * @type {import('./shared.js').StoredRecord} */
        const record of Object.values(state.records)) {
        if (record.archivePath === path && record.archived)
          records.push({ id: record.id, archived: record.archived })
      }
      /** Standalone paths can have exactly one archived identity.
       * @type {boolean} */
      const standalone = path.startsWith('archive/articles/') || path.startsWith('archive/links/')
      if (standalone && records.length > 1)
        throw new WorkspaceError(`归档文件名冲突：${path}`, 409)
      /** Existing bytes are inspected only for this operation's affected destinations.
       * @type {string | null} */
      const existing = await this.read(path)
      if (existing !== null && (!existing.startsWith('---\nlazynote_generated: true\n') || (standalone && !existing.includes(`lazynote_id: ${records[0]?.id || owner}\n`))))
        throw new WorkspaceError(`目标已有非本记录文件，未覆盖：${path}`, 409)
      if (!records.length) {
        writes.push({ path, existing, output: null })
        continue
      }
      /** Generated ownership metadata uses only frozen dates and topic tags.
       * @type {{lazynote_generated: boolean; lazynote_id?: string; date: string; tags: string[]}} */
      const metadata = {
        lazynote_generated: true,
        ...(standalone
          ? { lazynote_id: records[0].id }
          : {}),
        date: records[0].archived.date,
        tags: XEUtils.uniq(records.flatMap(/** Collect topics actually frozen into each member's last archive.
         * @param {{id: string; archived: import('./shared.js').ArchivedProjection}} record Frozen destination member.
         * @returns {string[]} Archived topic list, never the current live tags.
         */
          record => record.archived.tags,
        )),
      }
      /** Rendered sections retain their last-archived title, source, body, and collection appendices.
       * @type {string} */
      const body = records.map(/** Render one frozen record without consulting any current source metadata.
       * @param {{id: string; archived: import('./shared.js').ArchivedProjection}} record Identity and last-archived material.
       * @returns {string} Generated Markdown section with its retained source footer.
       */
        ({ id, archived }) => {
          /** Original archived body, optionally headed for a shared daily file.
           * @type {string} */
          const original = standalone
            ? archived.body
            : `## ${archived.title}\n\n<!-- lazynote:${id} -->\n\n${archived.body}`
          /** Public-body appendix retained only from the frozen projection.
           * @type {string} */
          const fetched = archived.collectedContent
            ? `\n\n## 收藏正文\n\n来源：${archived.url}\n\n${archived.collectedContent}`
            : ''
          /** Collection failure recorded at the last explicit archive.
           * @type {string} */
          const failed = archived.collectionError
            ? `\n\n> 正文尚未获取：${archived.collectionError}`
            : ''
          return `${original}\n\n<!-- source: ${archived.source} -->${fetched}${failed}`
        },
      ).join('\n\n---\n\n')
      writes.push({ path, existing, output: `---\n${yaml(metadata)}---\n\n${body}\n` })
    }
    for (/** Ownership-validated replacement or obsolete generated file removal.
     * @type {{path: string; output: string | null; existing: string | null}} */
      const write of writes) {
      if (write.output === null) {
        if (write.existing !== null)
          await unlink(await this.safePath(write.path))
      }
      else if (write.output !== write.existing) {
        await this.atomic(write.path, write.output)
      }
    }
  }

  /** Collect needed public bodies and classify text without ever writing archive files.
   * @returns {Promise<import('./shared.js').OperationReport>} Independent tagging outcomes for the initial source revisions.
   */
  async tag() {
    return this.lock('tag', /** Serialize tagging while keeping network requests outside the write lock.
     * @returns {Promise<import('./shared.js').OperationReport>} Tagging counts and safe per-record diagnostics.
     */
      async () => {
        /** Initial private records retain classification digests for idempotent collection retries.
         * @type {import('./shared.js').StoredRecord[]} */
        const initial = await this.lock('write', /** Capture a synchronized index before starting external requests.
         * @returns {Promise<import('./shared.js').StoredRecord[]>} Source records and retained stage freshness.
         */
          async () => {
            /** Index synchronized under the short initial write lock.
             * @type {import('./shared.js').State} */
            const state = await this.state()
            await this.sync(state)
            await this.saveState(state)
            return Object.values(state.records)
          })
        /** Tagging counters do not include or depend on archive outcomes.
         * @type {import('./shared.js').OperationReport} */
        const report = {
          processed: 0,
          skipped: 0,
          failed: 0,
          errors: [],
        }
        for (/** Initial source revision eligible for classification or collection retry.
         * @type {import('./shared.js').StoredRecord} */
          const input of initial) {
          if (!input.sourceAvailable || input.tagStatus === 'tagged') {
            report.skipped++
            continue
          }
          /** Successful old tags remain available even if this classification fails.
           * @type {string[]} */
          let tags = input.tags
          /** Public body retained unless collection successfully replaces it.
           * @type {string | null} */
          let collectedContent = input.collectedContent
          /** Public title retained unless collection successfully replaces it.
           * @type {string | null} */
          let collectedTitle = input.collectedTitle
          /** Current collection error contributes only to tagging diagnostics and future explicit archives.
           * @type {string | null} */
          let collectionError = null
          /** Classification error remains separate from archive persistence failures.
           * @type {string | null} */
          let tagError = null
          /** Whether the requested classification succeeded or exactly matches a prior success.
           * @type {boolean} */
          let tagged = false
          if (input.url && input.collectionStatus !== 'saved') {
            try {
              if (!this.services.collector)
                throw new Error('公开正文获取尚未配置')
              /** Complete validated public article returned by the injected collector.
               * @type {import('./shared.js').CollectedArticle} */
              const collected = await this.services.collector(input.url)
              collectedContent = collected.content
              collectedTitle = collected.title
            }
            catch (/** Collection failures do not discard successful classification or prior archive material.
             * @type {unknown} */
              error) { collectionError = message(error) }
          }
          /** Combined source/public-body digest distinguishes collection retries from fresh text.
           * @type {string} */
          const digest = tagDigest(input.content, collectedContent)
          try {
            if (input.taggedHash !== digest) {
              if (!this.services.tagger)
                throw new Error('模型 API 未配置，请在 .env 中设置 OPENAI_API_KEY 和 OPENAI_MODEL')
              tags = await this.services.tagger({
                title: collectedTitle || input.title,
                content: input.content + (collectedContent
                  ? `\n\n公开正文：\n${collectedContent}`
                  : ''),
              })
            }
            tagged = true
          }
          catch (/** A model failure leaves retained old tags usable by local archival.
           * @type {unknown} */
            error) { tagError = message(error) }
          try {
            await this.lock('write', /** Commit only results whose source body still matches the requested revision.
             * @returns {Promise<void>} Resolves after independent tag state is persisted without archive writes.
             */
              async () => {
                /** Latest index resynchronized after all external requests complete.
                 * @type {import('./shared.js').State} */
                const state = await this.state()
                await this.sync(state)
                /** Current identity may have newer source text or independently refreshed archive material.
                 * @type {import('./shared.js').StoredRecord | undefined} */
                const current = state.records[input.id]
                if (!current || !current.sourceAvailable || current.hash !== input.hash) {
                  await this.saveState(state)
                  throw new WorkspaceError('打标签期间源记录发生变化，本次结果未覆盖新内容', 409)
                }
                /** Previous local material determines whether tagging invalidates archive freshness.
                 * @type {import('./shared.js').ArchivedProjection} */
                const before = archiveProjection(current)
                current.collectedContent = collectedContent
                current.collectedTitle = collectedTitle
                current.collectionError = collectionError
                current.collectionStatus = input.url
                  ? collectionError
                    ? 'error'
                    : collectedContent ? 'saved' : 'pending'
                  : 'none'
                if (tagged) {
                  current.tags = tags
                  current.taggedHash = digest
                }
                current.tagError = [tagError, collectionError].filter(Boolean).join('；') || null
                current.tagStatus = current.tagError ? 'error' : 'tagged'
                if (!XEUtils.isEqual(before, archiveProjection(current))) {
                  current.archiveStatus = XEUtils.isEqual(current.archived, archiveProjection(current))
                    ? 'archived'
                    : 'pending'
                  current.archiveError = null
                }
                await this.saveState(state)
              })
            if (tagError || collectionError) {
              report.failed++
              report.errors.push({
                id: input.id,
                title: input.title,
                message: [tagError, collectionError].filter(Boolean).join('；'),
              })
            }
            else {
              report.processed++
            }
          }
          catch (/** Concurrent source edits and local commit failures are reported without touching archive bytes.
           * @type {unknown} */
            error) {
            report.failed++
            report.errors.push({
              id: input.id,
              title: input.title,
              message: message(error),
            })
          }
        }
        return report
      })
  }

  /** Archive current local material deterministically, without configuration or external services.
   * @returns {Promise<import('./shared.js').OperationReport>} Local archival counts and safe per-record failures.
   */
  async archive() {
    return this.lock('write', /** Serialize source synchronization and all affected archive writes together.
     * @returns {Promise<import('./shared.js').OperationReport>} Archival results independent of tag or collection failures.
     */
      async () => {
        /** Local index contains current source content and frozen old archive material.
         * @type {import('./shared.js').State} */
        const state = await this.state()
        await this.sync(state)
        /** Local-only archival counters are unaffected by missing model settings.
         * @type {import('./shared.js').OperationReport} */
        const report = {
          processed: 0,
          skipped: 0,
          failed: 0,
          errors: [],
        }
        for (/** Current record considered for an explicit local archive refresh.
         * @type {import('./shared.js').StoredRecord} */
          const record of Object.values(state.records)) {
          if (!record.sourceAvailable || record.archiveStatus === 'archived') {
            report.skipped++
            continue
          }
          /** Previously owned destination is retained on failure and cleaned only after successful replacement.
           * @type {string | null} */
          const oldPath = record.archivePath
          /** Last successful material remains frozen if this record cannot be archived.
           * @type {import('./shared.js').ArchivedProjection | null} */
          const oldArchived = record.archived
          try {
            /** Current source bytes are re-read for every record, including edits made between archive writes.
             * @type {string | null} */
            const source = await this.read(record.source)
            if (source === null || (record.kind === 'article' && source.match(markerPattern)?.[1] !== record.id))
              throw new WorkspaceError('归档期间源记录发生变化，本次未写入旧内容，请重新运行 lazynote archive', 409)
            if (hash(source) !== record.revision) {
              /** Only this identity's body matters when another record in the same source file changed.
               * @type {string | undefined} */
              const body = record.kind === 'article'
                ? source
                : (record.kind === 'task'
                    ? taskSegments(source)
                    : noteSegments(source)).find(/** Locate the same stable identity without modifying newly saved source bytes.
                 * @param {import('./shared.js').Segment} segment Current source span with an optional identity marker.
                 * @returns {boolean} Whether this span belongs to the record being archived.
                 */
                    segment => segment.raw.match(markerPattern)?.[1] === record.id,
                  )?.raw
              if (body === undefined || hash(stripMarker(body)) !== record.hash)
                throw new WorkspaceError('归档期间源记录发生变化，本次未写入旧内容，请重新运行 lazynote archive', 409)
            }
            /** Proposed destination derives solely from source kind, filename, and calendar date.
             * @type {string} */
            const destination = this.archivePath(record)
            if ((record.kind === 'article' || record.kind === 'link') && Object.values(state.records).some(/** Detect an existing standalone identity before changing any generated bytes.
             * @param {import('./shared.js').StoredRecord} other Another indexed identity.
             * @returns {boolean} Whether another identity already owns this destination.
             */
              other => other.id !== record.id && other.archivePath === destination,
            )) {
              throw new WorkspaceError(`归档文件名冲突，未覆盖：${destination}`, 409)
            }
            record.archived = archiveProjection(record)
            record.archivePath = destination
            await this.writeArchives(state, oldPath
              ? [destination, oldPath]
              : [destination], record.id)
            record.archiveStatus = 'archived'
            record.archiveError = null
            report.processed++
          }
          catch (/** A local archive failure never changes tags, tag errors, or the retained old projection.
           * @type {unknown} */
            error) {
            record.archivePath = oldPath
            record.archived = oldArchived
            record.archiveStatus = 'error'
            record.archiveError = message(error)
            report.failed++
            report.errors.push({
              id: record.id,
              title: record.title,
              message: message(error),
            })
          }
          await this.saveState(state)
        }
        if (!report.processed && !report.failed)
          await this.saveState(state)
        return report
      })
  }
}
