import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'
import lockfile from 'proper-lockfile'
import XEUtils from 'xe-utils'
import { isMap, parseDocument, parse as parseYaml, stringify as yaml } from 'yaml'
import { modelConfigPath, readModelConfig } from './config.js'
import { workspaceEnv, workspaceReadme } from './templates.js'
import { reconcileTodos } from './todo-sync.js'
import { normalizeLink, parseTodos, relocateReferences, taskIdentities, taskMaterial } from './workflow.js'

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

/** Remove identity markers and their separator padding without changing task prose.
 * @param {string} text Source segment that may contain LazyNote identity markers.
 * @returns {string} Marker-free content, retaining authored prose and line endings.
 */
function stripMarker(text) {
  return text.replace(/(\r?\n)(?:[ \t]*\r?\n)*\[ln:[a-f0-9-]{36}\]: #(?:\r?\n[ \t]*)*$/, '$1').replace(/^\[ln:[a-f0-9-]{36}\]: #\r?$(?:\n)?/gm, '')
    .replace(/\n<!-- lazynote:[a-f0-9-]{36} -->(?:\r?\n)?$/, '').replace(/<!-- lazynote:[a-f0-9-]{36} -->/g, '')
}

/** Append a stable identity marker to source content.
 * @param {string} content Record Markdown without an identity marker.
 * @param {string} id Stable UUID assigned to this record.
 * @returns {string} Original Markdown followed by its LazyNote identity marker.
 */
function withMarker(content, id) {
  return `${content}\n<!-- lazynote:${id} -->`
}

/** Separate the task identity from prose so Markdown treats it as a definition.
 * @param {string} content Task Markdown without an identity marker.
 * @param {string} id Existing or newly assigned task UUID.
 * @param {string} newline Source file's line ending.
 * @returns {string} Task with a hidden Markdown reference definition.
 */
function withTaskMarker(content, id, newline) {
  return `${content.replace(/[\r\n][\r\n \t]*$/, '')}${newline}${newline}[ln:${id}]: #`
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

/** Update only YAML metadata, retaining unknown fields, comments and exact body bytes.
 * @param {string} raw Complete Markdown.
 * @param {Record<string, unknown>} values Metadata fields to set.
 * @returns {string} Markdown with a single updated leading metadata block.
 */
function withArticleMetadata(raw, values) {
  /** Existing metadata block including its closing newline, but not body whitespace.
   * @type {RegExpMatchArray | null} */
  const front = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!front && /^---\r?\n/.test(raw))
    throw new WorkspaceError('文章 YAML 头部未闭合，未改写')
  /** YAML document retains user comments and unsupported application-specific fields.
   * @type {import('yaml').Document} */
  const document = parseDocument(front?.[1] || '')
  if (document.errors.length || (document.contents !== null && !isMap(document.contents)))
    throw new WorkspaceError('文章 YAML 头部必须是有效的键值映射，未改写')
  for (/** Updated metadata key and value.
   * @type {[string, unknown]} */
    const [key, value] of Object.entries(values))
    document.set(key, value)
  /** Preserve the file's newline convention without normalizing its body.
   * @type {string} */
  const newline = raw.includes('\r\n')
    ? '\r\n'
    : '\n'
  return `---${newline}${document.toString().replace(/\n/g, newline)}---${newline}${front
    ? raw.slice(front[0].length)
    : raw}`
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
    .replace(/\r$/, '')
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+\[[ x]\]\s+)/i, '')
    .slice(0, 90)
}

/** Freeze every locally available value that contributes to generated archive bytes.
 * @param {import('./shared.js').NoteRecord} record Current record whose explicit archive material is needed.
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
    ...(record.kind === 'link'
      ? {
          resourceType: record.resourceType,
          collectedTitle: record.collectedTitle,
          description: record.description,
          siteName: record.siteName,
          author: record.author,
          resolvedUrl: record.resolvedUrl,
          metadataStatus: record.metadataStatus,
          metadataError: record.metadataError,
          collectionStatus: record.collectionStatus,
          tagStatus: record.tagStatus,
          tagError: record.tagError,
        }
      : {}),
    ...(record.kind === 'task'
      ? {
          createdAt: record.createdAt,
          due: record.due,
          completedAt: record.completedAt || null,
          completionKnown: record.completionKnown ?? false,
        }
      : {}),
  }
}

/** Validate explicit resource categories without inferring an article fallback.
 * @param {unknown} value Untrusted metadata value.
 * @returns {value is import('./shared.js').ResourceType} Whether the category belongs to the resource contract.
 */
function isResourceType(value) {
  return value === 'article' || value === 'course' || value === 'tool' || value === 'video' || value === 'unknown'
}

/** Build meaningful classification input without ever using a bare URL as prose.
 * @param {import('./shared.js').NoteRecord} record Resource whose public text may be classified.
 * @returns {string} Public article body or descriptive metadata, otherwise an empty string.
 */
function resourceTagText(record) {
  if (record.resourceType === 'article' && record.collectedContent?.trim())
    return record.collectedContent
  if (!record.description?.trim() || /^https?:\/\/\S+$/i.test(record.description.trim()))
    return ''
  return [
    record.collectedTitle,
    record.description,
    record.siteName,
    record.author,
  ].filter(Boolean).join('\n\n')
}

/** Compare original and validated redirect URLs using the intake normalization rules.
 * @param {import('./shared.js').StoredRecord} record Indexed bookmark candidate.
 * @param {string} url Already normalized input or redirect URL.
 * @returns {boolean} Whether either stored URL identifies the same bookmark.
 */
function matchesResource(record, url) {
  return record.kind === 'link' && [record.url, record.resolvedUrl].some(/** Ignore absent or invalid persisted URL values.
   * @param {string|null|undefined} value Candidate identity.
   * @returns {boolean} Whether normalization matches the requested identity.
   */ (value) => {
      try {
        return value
          ? normalizeLink(value) === url
          : false
      }
      catch { return false }
    },
  )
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
  const { hash: _hash, taggedHash: _taggedHash, archived: _archived, resourceTypeOverride: _resourceTypeOverride, pendingArchiveRevision: _pendingArchiveRevision, ...dto } = record
  if (dto.kind === 'task') {
    dto.content = taskMaterial(dto.content).content
    dto.title = titleOf(dto.content, dto.kind, dto.source)
  }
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
 * @returns {Promise<{created: string[]; existing: string[]}>} Fixed entry paths created or preserved.
 * @throws {Error} Propagates unsafe paths and filesystem failures other than already-existing entry files.
 */
  async initialize() {
    await mkdir(this.root, { recursive: true })
    for (/** Required internal or article directory that must exist before workspace operations.
 * @type {string} */
      const directory of ['.lazynote', '.lazynote/history']) {
      /** Safe absolute directory location checked for traversal and symbolic-link components.
 * @type {string} */
      const path = await this.safePath(directory)
      await mkdir(path, { recursive: true })
    }
    /** Per-template initialization outcomes without overwriting existing bytes.
     * @type {{created: string[]; existing: string[]}} */
    const report = { created: [], existing: [] }
    for (/** User-project entry or configuration created only when absent.
 * @type {string} */
      const file of [
        'todos.md',
        'links.md',
        'README.md',
        '.env',
      ]) {
      try {
        /** Exclusively created entry-file handle whose close completes initialization.
 * @type {import('node:fs/promises').FileHandle} */
        const handle = await open(await this.safePath(file), 'wx', 0o600)
        await handle.writeFile(file === 'README.md'
          ? workspaceReadme
          : file === '.env'
            ? workspaceEnv
            : file === 'todos.md'
              ? '## 待安排\n'
              : '')
        await handle.close()
        report.created.push(file)
      }
      catch (/** Entry-creation failure; an already-existing fixed entry is left untouched.
 * @type {unknown} */
        error) {
        if ((/** @type {NodeJS.ErrnoException} */ (error)).code !== 'EEXIST')
          throw error
        report.existing.push(file)
      }
    }
    /** Install the same Pages workflow as public export without replacing existing configuration.
     * @type {typeof import('./publication-pages.js')}
     */
    const { ensurePagesWorkflow } = await import('./publication-pages.js')
    report[await ensurePagesWorkflow(this.root, true)].push('.github/workflows/pages.yml')
    return report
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
    await mkdir(await this.safePath('.lazynote'), { recursive: true })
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
 * @returns {Promise<import('./shared.js').State>} Current workspace index.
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
 * @type {import('./shared.js').State} */
    let state
    try {
      state = JSON.parse(raw)
    }
    catch {
      throw new WorkspaceError('本地索引损坏；请保留 .lazynote 并检查备份', 500)
    }
    if (!state || state.version !== 2 || !state.records || !state.timeZone)
      throw new WorkspaceError('不支持的本地索引格式', 500)
    return state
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

  /** Build operation counters without coupling independent stages.
   * @returns {import('./shared.js').OperationReport} Empty report.
   */
  report() {
    return {
      processed: 0,
      skipped: 0,
      failed: 0,
      errors: [],
    }
  }

  /** Add a safe, actionable per-input diagnostic.
   * @param {import('./shared.js').OperationReport} report Operation counters.
   * @param {string} id Identity or source line.
   * @param {string} title Display label.
   * @param {unknown} error Failure.
 * @returns {void} Operation result.
 */
  failure(report, id, title, error) {
    report.failed++
    report.errors.push({
      id,
      title,
      message: message(error),
    })
  }

  /** Create a destination without ever replacing existing user content.
   * @param {string} path Relative destination.
   * @param {string} content Exact bytes.
 * @returns {Promise<void>} Operation result.
 */
  async exclusive(path, content) {
    /** Current destination value.
 * @type {string}
 */
    const destination = await this.safePath(path)
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, content, { flag: 'wx', mode: 0o600 })
  }

  /** Persist an exact revision only if its source still agrees.
   * @param {string} source Source path.
   * @param {string} expected Captured source bytes.
   * @param {string | null} next Replacement, or null for removal.
 * @returns {Promise<void>} Operation result.
 */
  async replaceSource(source, expected, next) {
    if (await this.read(source) !== expected)
      throw new WorkspaceError('源文件发生变化，已保留新内容，请重新运行', 409)
    if (next === null)
      await unlink(await this.safePath(source))
    else if (next !== expected)
      await this.atomic(source, next)
  }

  /** Reconcile a single explicitly selected source, never discover unrelated files.
   * @param {import('./shared.js').State} state Index.
   * @param {string} id Stable identity.
   * @param {import('./shared.js').RecordKind} kind Category.
   * @param {string} source Source path.
   * @param {string} raw Exact file or task span.
   * @param {string | null} [due] Task group.
   * @returns {import('./shared.js').StoredRecord} Current material.
   */
  record(state, id, kind, source, raw, due = null) {
    /** Current previous value.
 * @type {import('./shared.js').StoredRecord}
 */
    const previous = state.records[id]
    /** Current content value.
 * @type {string}
 */
    const content = stripMarker(raw)
    /** Current now value.
 * @type {string}
 */
    const now = this.now().toISOString()
    /** Current changed value.
 * @type {boolean}
 */
    const changed = previous?.hash !== hash(content)
    /** Current done value.
 * @type {boolean}
 */
    const done = kind === 'task' && /^- \[x\]/i.test(content)
    /** Current task's label-free display material and exact manual categories.
     * @type {{content:string;tags:string[]}|null} */
    const task = kind === 'task'
      ? taskMaterial(content)
      : null
    /** Current manual value.
 * @type {unknown}
 */
    const manual = articleMetadata(content).tags
    /** Current tags value.
 * @type {string[]}
 */
    const tags = task
      ? task.tags
      : XEUtils.uniq([
          ...(previous?.tags || []),
          ...(Array.isArray(manual)
            ? manual.filter(/** Handle the selected workflow values.
 * @param {any} value Selected value value.
 * @returns {boolean} Operation result.
 */
                value => typeof value === 'string',
              )
            : []),
        ])
    return {
      id,
      kind,
      source,
      content,
      title: titleOf(task?.content ?? content, kind, source),
      revision: hash(raw),
      sourceAvailable: true,
      createdAt: previous?.createdAt || now,
      updatedAt: changed || previous?.source !== source
        ? now
        : previous.updatedAt,
      date: previous?.date || localDate(now, state.timeZone),
      due,
      done,
      completedAt: done
        ? previous?.completedAt || now
        : null,
      completionKnown: done
        ? previous?.done
          ? previous.completionKnown ?? false
          : Boolean(previous)
        : true,
      archivedAt: previous?.archivedAt || null,
      hash: hash(content),
      taggedHash: previous?.taggedHash || null,
      archived: previous?.archived || null,
      tags,
      tagStatus: changed ? 'pending' : previous.tagStatus,
      tagError: changed ? null : previous.tagError,
      archiveStatus: changed ? 'pending' : previous.archiveStatus,
      archiveError: changed ? null : previous.archiveError,
      archivePath: previous?.archivePath || null,
      url: kind === 'link'
        ? previous?.url || null
        : null,
      collectedTitle: previous?.collectedTitle || null,
      collectedContent: previous?.collectedContent || null,
      collectionStatus: kind === 'link'
        ? previous?.collectionStatus || 'pending'
        : 'none',
      collectionError: previous?.collectionError || null,
    }
  }

  /** Validate ownership and locate the replaceable body independently from authored surroundings.
   * @param {import('./shared.js').StoredRecord} record Archive owner.
   * @param {string} raw Complete standalone archive.
   * @returns {{contentStart:number,markerStart:number,start:number,end:number}} Exact UTF-16 boundaries.
   */
  archiveRange(record, raw) {
    /** Current metadata value.
 * @type {Record<string, unknown>}
 */
    const metadata = articleMetadata(raw)
    if (metadata.lazynote_generated !== true || metadata.lazynote_id !== record.id)
      throw new WorkspaceError(`归档所有权不匹配，未改写：${record.archivePath}`, 409)
    /** Metadata boundary excludes marker-looking text inside YAML values.
     * @type {RegExpMatchArray|null} */
    const front = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n(?:\r?\n)?/)
    /** Authored material begins immediately after the metadata.
     * @type {number} */
    const contentStart = front?.[0].length ?? 0
    /** Opening body marker must stand alone, after the leading metadata.
     * @type {number} */
    const markerStart = raw.indexOf('<!-- lazynote:body -->\n', contentStart)
    /** Body excludes the opening marker.
     * @type {number} */
    const start = markerStart + '<!-- lazynote:body -->\n'.length
    /** Last generated end marker retains authored trailer bytes.
     * @type {number} */
    const end = raw.lastIndexOf('\n<!-- lazynote:end -->')
    if (!front || markerStart < contentStart || (markerStart > 0 && raw[markerStart - 1] !== '\n') || end < start
      || raw.includes('<!-- lazynote:body -->\n', start)) {
      throw new WorkspaceError('归档正文边界损坏，未改写', 409)
    }
    return {
      contentStart,
      markerStart,
      start,
      end,
    }
  }

  /** Recover authored body and surrounding notes from an owned generated archive.
   * @param {import('./shared.js').StoredRecord} record Owner.
   * @param {string} raw Complete archive.
   * @returns {string} Local editable material, without generated metadata.
   */
  archiveBody(record, raw) {
    /** Validated ownership and exact bounded content region.
     * @type {{contentStart:number,markerStart:number,start:number,end:number}} */
    const range = this.archiveRange(record, raw)
    return raw.slice(range.contentStart, range.markerStart) + raw.slice(range.start, range.end)
      + raw.slice(range.end + '\n<!-- lazynote:end -->'.length).replace(/^\r?\n/, '')
  }

  /** Reconcile an owned bookmark's manually editable metadata and body without writing.
   * @param {import('./shared.js').StoredRecord} stored Indexed owner.
   * @param {string} raw Exact owned Markdown revision.
   * @returns {import('./shared.js').StoredRecord} Independent current bookmark material.
   */
  bookmarkMaterial(stored, raw) {
    /** Validated editable body.
     * @type {string} */
    const body = this.archiveBody(stored, raw)
    /** User-controlled metadata.
     * @type {Record<string, unknown>} */
    const metadata = articleMetadata(raw)
    /** Copy keeps readonly snapshots from mutating index values.
     * @type {import('./shared.js').StoredRecord} */
    const current = {
      ...stored,
      tags: [...stored.tags],
      revision: hash(raw),
      sourceAvailable: true,
    }
    if (stored.archiveStatus === 'pending' && stored.pendingArchiveRevision === hash(raw))
      return current
    if (isResourceType(metadata.resource_type)) {
      if (metadata.resource_type !== stored.resourceType)
        current.resourceTypeOverride = metadata.resource_type
      current.resourceType = metadata.resource_type
    }
    if (typeof metadata.title === 'string' && metadata.title.trim()) {
      current.collectedTitle = metadata.title
      current.title = metadata.title
    }
    else if (metadata.title === null || metadata.title === '') {
      current.collectedTitle = null
      current.title = current.url || stored.title
    }
    for (/** Public metadata fields retain explicit manual edits, including clearing a value.
     * @type {[string, 'description'|'siteName'|'author']} */
      const [key, field] of /** @type {[string, 'description'|'siteName'|'author'][]} */ ([
        ['description', 'description'],
        ['site_name', 'siteName'],
        ['author', 'author'],
      ])) {
      if (typeof metadata[key] === 'string' || metadata[key] === null)
        current[field] = /** @type {string|null} */ (metadata[key])
    }
    if (Array.isArray(metadata.tags)) {
      current.tags = XEUtils.uniq([
        ...current.tags,
        ...metadata.tags.filter(/** Keep only authored tag strings.
       * @param {unknown} value YAML tag.
       * @returns {value is string} Whether the tag is a string.
       */ value => typeof value === 'string',
        ),
      ])
    }
    if (current.resourceType === 'article') {
      if (stored.resourceType === 'article' && stored.collectionStatus === 'saved') {
        current.collectedContent = body
        current.content = ''
      }
      else {
        current.content = body
        current.collectedContent = null
        current.collectionStatus = stored.collectionStatus === 'none'
          ? 'pending'
          : stored.collectionStatus
      }
    }
    else {
      current.content = body
      current.collectedContent = null
      current.collectionStatus = 'none'
      current.collectionError = null
    }
    current.hash = hash(current.content)
    if (resourceTagText(current) !== resourceTagText(stored) && current.taggedHash !== tagDigest(resourceTagText(current), null)) {
      current.tagStatus = 'pending'
      current.tagError = null
    }
    return current
  }

  /** Serialize frozen material with an independently editable body.
   * @param {import('./shared.js').StoredRecord} record Frozen archive owner.
   * @param {string} [existing] Existing archive whose custom metadata must survive refresh.
   * @returns {string} Generated standalone Markdown.
   */
  render(record, existing = '') {
    /** Current archived value.
 * @type {import('./shared.js').ArchivedProjection | null}
 */
    const archived = record.archived
    if (!archived)
      throw new WorkspaceError('缺少归档材料')
    /** Current body value.
 * @type {string}
 */
    const body = archived.kind === 'link' && archived.resourceType === 'article'
      ? archived.collectedContent || archived.body
      : archived.body
    return `---\n${yaml({
      title: archived.title,
      ...articleMetadata(body),
      ...articleMetadata(existing),
      lazynote_generated: true,
      lazynote_id: record.id,
      tags: archived.tags,
      date: archived.date,
      source: archived.source,
      ...(archived.url
        ? { url: archived.url }
        : {}),
      ...(archived.kind === 'link'
        ? {
            title: archived.collectedTitle ?? null,
            resource_type: archived.resourceType,
            description: archived.description ?? null,
            site_name: archived.siteName ?? null,
            author: archived.author ?? null,
            resolved_url: archived.resolvedUrl ?? null,
            metadata_status: archived.metadataStatus,
            metadata_error: archived.metadataError ?? null,
            collection_status: archived.collectionStatus,
            collection_error: archived.collectionError,
            tag_status: archived.tagStatus,
            tag_error: archived.tagError ?? null,
          }
        : {}),
    })}---\n\n<!-- lazynote:body -->\n${body}\n<!-- lazynote:end -->\n`
  }

  /** Write one owned standalone archive, refusing another indexed owner.
   * @param {import('./shared.js').State} state Index.
   * @param {import('./shared.js').StoredRecord} record Archive candidate.
   * @param {string} destination Relative destination.
   * @param {string | null} expected Captured destination bytes.
   * @param {string} [prepared] Exact prepared publication retaining authored surrounding bytes.
 * @returns {Promise<void>} Operation result.
 */
  async writeStandalone(state, record, destination, expected, prepared) {
    if (Object.values(state.records).some(/** Handle the selected workflow values.
 * @param {import('./shared.js').StoredRecord} other Selected other value.
 * @returns {boolean} Operation result.
 */
      other => other.id !== record.id && other.archivePath === destination,
    )) {
      throw new WorkspaceError(`归档文件名冲突，未覆盖：${destination}`, 409)
    }
    /** Render once; an unindexed prior publication is resumable only byte-for-byte.
     * @type {string}
     */
    const output = prepared ?? this.render(record, expected || '')
    if (expected !== null && state.records[record.id]?.archivePath !== destination && expected !== output)
      throw new WorkspaceError(`目标尚未登记为本记录归档，未覆盖：${destination}`, 409)
    if (expected !== null)
      this.archiveBody(record, expected)
    if (await this.read(destination) !== expected)
      throw new WorkspaceError('归档文件发生变化，未覆盖', 409)
    if (expected === null)
      await this.exclusive(destination, output)
    else
      await this.atomic(destination, output)
  }

  /** Resolve the one supported authored draft or owned article archive.
   * @param {string} file Explicit CLI argument.
   * @param {import('./shared.js').State} state Index.
   * @param {boolean} [rootOnly] Require an unarchived root original.
   * @returns {Promise<{source: string; raw: string; id: string; archived: boolean}>} Safe selected source.
   */
  async selected(file, state, rootOnly = false) {
    if (!file || !/\.md$/i.test(file) || file.includes('\\') || file.split('/').includes('..') || file.startsWith('/'))
      throw new WorkspaceError('必须指定工作区根目录 Markdown 原稿或已归档文章')
    /** Current source value.
 * @type {string}
 */
    const source = file.replace(/^\.\//, '')
    /** Current owned value.
 * @type {import('./shared.js').StoredRecord | undefined}
 */
    const owned = Object.values(state.records).find(/** Handle the selected workflow values.
 * @param {import('./shared.js').StoredRecord} record Selected record value.
 * @returns {boolean} Operation result.
 */
      record => ['article', 'link'].includes(record.kind) && record.archivePath === source,
    )
    /** Current fixed value.
 * @type {Set<string>}
 */
    const fixed = new Set([
      'todos.md',
      'links.md',
    ])
    if (source.startsWith('.') || fixed.has(source.toLowerCase()) || (source.includes('/') && (!owned || rootOnly)))
      throw new WorkspaceError('不支持此来源；请指定根目录 Markdown 原稿')
    /** Current raw value.
 * @type {string | null}
 */
    const raw = await this.read(source)
    if (raw === null || !raw.trim())
      throw new WorkspaceError('指定的 Markdown 文件不存在或为空')
    /** Current markers value.
 * @type {RegExpExecArray[]}
 */
    const markers = [
      ...raw.matchAll(/<!-- lazynote:([a-f0-9-]{36}) -->/g),
    ]
    if (markers.length > 1)
      throw new WorkspaceError('文章包含重复标识')
    /** Current id value.
 * @type {any}
 */
    const id = owned?.id || markers[0]?.[1] || Object.values(state.records).find(/** Handle the selected workflow values.
 * @param {import('./shared.js').StoredRecord} record Selected record value.
 * @returns {boolean} Operation result.
 */
      record => record.kind === 'article' && record.source === source && (!record.archivePath || record.revision === hash(raw)),
    )?.id || randomUUID()
    /** Current existing value.
 * @type {import('./shared.js').StoredRecord}
 */
    const existing = state.records[id]
    if (existing && ((existing.kind !== 'article' && !(owned && existing.kind === 'link')) || (!owned && existing.source !== source && await this.read(existing.source) !== null)))
      throw new WorkspaceError('文章标识已由其他来源使用', 409)
    return {
      source,
      raw,
      id,
      archived: Boolean(owned),
    }
  }

  /** Read current todo source and tracked archives without intake, writes or marker insertion.
   * @returns {Promise<import('./shared.js').WorkspaceSnapshot>} Readonly view.
   */
  async snapshot() {
    /** Current state value.
 * @type {import('./shared.js').State}
 */
    const state = await this.state()
    /** Current sources value.
 * @type {{ path: string; label: string; content: string; revision: string; }[]}
 */
    const sources = await Promise.all(['todos.md', 'links.md'].map(/** Handle the selected workflow values.
 * @param {string} path Selected path value.
 * @returns {Promise<{ path: string; label: string; content: string; revision: string; }>} Operation result.
 */
      async (path) => {
      /** Current content value.
 * @type {string}
 */
        const content = await this.read(path) || ''
        return {
          path,
          label: path === 'todos.md'
            ? '待办'
            : '链接',
          content,
          revision: hash(content),
        }
      },
    ))
    /** Source validation also guards temporary task identities against malformed or duplicate markers.
     * @type {ReturnType<typeof parseTodos>} */
    const parsedTasks = parseTodos(sources[0].content)
    /** Current tasks value.
 * @type {(import('./shared.js').Segment & { due: string | null; line: number; })[]}
 */
    const tasks = parsedTasks.items
    /** Eligible tracked records, refreshed only in memory.
     * @type {import('./shared.js').NoteRecord[]} */
    const records = []
    /** Tracked source spans already projected with their persisted identity.
     * @type {Set<(typeof tasks)[number]>} */
    const displayedTasks = new Set()
    for (/** Current stored value.
 * @type {import('./shared.js').StoredRecord}
 */
      const stored of Object.values(state.records)) {
      /** Current tracked material; this copy is never persisted by GET.
       * @type {import('./shared.js').StoredRecord}
       */
      let current = { ...stored, sourceAvailable: false }
      if (stored.kind === 'task' && stored.source === 'todos.md') {
        /** Current item value.
 * @type {(import('./shared.js').Segment & { due: string | null; line: number; }) | undefined}
 */
        const item = tasks.find(/** Handle the selected workflow values.
 * @param {import('./shared.js').Segment & { due: string | null; line: number; }} item Selected item value.
 * @returns {boolean} Operation result.
 */
          item => taskIdentities(item.raw)[0] === stored.id,
        )
        if (item) {
          displayedTasks.add(item)
          current = this.record(state, stored.id, 'task', stored.source, item.raw, item.due)
          current.completedAt = stored.done && current.done
            ? stored.completedAt || null
            : null
          current.completionKnown = stored.done && current.done
            ? stored.completionKnown ?? false
            : false
        }
      }
      else if (stored.archivePath && ['article', 'link'].includes(stored.kind)) {
        /** Only this already-owned archive is read; no root discovery.
         * @type {string | null}
         */
        const raw = await this.read(stored.archivePath)
        if (raw !== null) {
          /** User-editable material without generated metadata.
           * @type {string} */
          const body = this.archiveBody(stored, raw)
          current.sourceAvailable = true
          current.revision = hash(raw)
          if (stored.kind === 'article') {
            current.content = body
            current.hash = hash(body)
            if (current.hash !== stored.hash)
              current.tagStatus = 'pending'
          }
          else {
            current = this.bookmarkMaterial(stored, raw)
          }
        }
      }
      else if (stored.kind === 'article' && !stored.archivePath && !stored.source.includes('/')) {
        /** Current raw value.
 * @type {string | null}
 */
        const raw = await this.read(stored.source)
        if (raw !== null && raw.match(markerPattern)?.[1] === stored.id)
          current = this.record(state, stored.id, 'article', stored.source, raw)
      }
      if (current.archivePath || (current.sourceAvailable && (current.kind === 'task' || current.tagStatus === 'tagged' || Boolean(stored.taggedHash) || stored.tags.length > 0)))
        records.push(toPublic(current))
    }
    if (!parsedTasks.errors.length) {
      /** Keep identical unindexed tasks distinct without depending on their line numbers.
       * @type {Map<string, number>} */
      const occurrences = new Map()
      for (/** Source-only tasks are visible without becoming persisted records.
       * @type {(typeof tasks)[number]} */ const item of tasks) {
        if (displayedTasks.has(item))
          continue
        /** Deterministic material identity survives repeated reads and unrelated insertions.
         * @type {string} */
        const fingerprint = hash(`${item.due || ''}\0${stripMarker(item.raw)}`)
        /** Duplicate prose remains separate rather than sharing a Vue key or reader address.
         * @type {number} */
        const occurrence = occurrences.get(fingerprint) || 0
        occurrences.set(fingerprint, occurrence + 1)
        /** An orphaned persisted marker can retain its identity, but cannot claim another record.
         * @type {string|undefined} */
        const marker = taskIdentities(item.raw)[0]
        /** Temporary identities are never inserted into the Markdown or the index.
         * @type {string} */
        const id = marker && !state.records[marker]
          ? marker
          : `task-preview-${fingerprint}-${occurrence}`
        /** Construct display material in memory only; a checked box is not a recorded completion.
         * @type {import('./shared.js').StoredRecord} */
        const current = this.record(state, id, 'task', 'todos.md', item.raw, item.due)
        current.completedAt = null
        current.completionKnown = false
        records.push(toPublic(current))
      }
    }
    /** Current model configured value.
 * @type {boolean}
 */
    let modelConfigured = false
    try {
      modelConfigured = readModelConfig() !== null
    }
    catch { /* Explicit operations expose configuration errors. */ }
    records.sort(/** Handle the selected workflow values.
 * @param {import('./shared.js').NoteRecord} a Selected a value.
 * @param {import('./shared.js').NoteRecord} b Selected b value.
 * @returns {number} Operation result.
 */
      (a, b) => (b.done
        ? b.completedAt || b.createdAt
        : b.createdAt).localeCompare(a.done
        ? a.completedAt || a.createdAt
        : a.createdAt),
    )
    return {
      records,
      sources,
      tags: XEUtils.uniq(records.flatMap(/** Handle the selected workflow values.
 * @param {import('./shared.js').NoteRecord} record Selected record value.
 * @returns {string[]} Operation result.
 */
        record => record.tags,
      )).sort(/** Handle the selected workflow values.
 * @param {string} a Selected a value.
 * @param {string} b Selected b value.
 * @returns {number} Operation result.
 */
        (a, b) => a.localeCompare(b, 'zh-CN'),
      ),
      timeZone: state.timeZone,
      modelConfigured,
    }
  }

  /** Render each completed task from its own frozen timestamps and deadline.
   * @param {string} id Archived task identity.
   * @param {import('./shared.js').ArchivedProjection | null} archived Last successful task projection.
   * @returns {string} Complete daily-file section.
   */
  taskSection(id, archived) {
    if (!archived)
      throw new WorkspaceError('缺少已完成任务归档材料')
    return `## ${archived.title}\n\n[ln:${id}]: #\n\n<!-- lazynote:task ${JSON.stringify({
      createdAt: archived.createdAt || null,
      date: archived.date,
      due: archived.due || null,
      tags: archived.tags,
      completedAt: archived.completedAt || null,
      completionKnown: archived.completionKnown ?? false,
    })} -->\n\n首次收录：${archived.createdAt || '未知'}\n截止日期：${archived.due || '待安排'}\n完成记录：${archived.completedAt || '未知'}${archived.completionKnown ? '' : '（实际完成时间未知）'}\n\n${archived.body}`
  }

  /** Format a daily archive from its owned projections.
   * @param {string} day Completion recording day.
   * @param {{id:string,archived:import('./shared.js').ArchivedProjection|null}[]} projections Ordered owners.
   * @returns {string} Exact generated Markdown.
   */
  #todoArchive(day, projections) {
    return `---\n${yaml({
      lazynote_generated: true,
      date: day,
      tags: XEUtils.uniq(projections.flatMap(/** Collect the current owners' tags.
       * @param {typeof projections[number]} item Archive owner.
       * @returns {string[]} Tags.
       */ item => item.archived?.tags || [])),
    })}---\n\n${projections.map(/** Render one owner.
     * @param {typeof projections[number]} item Archive owner.
     * @returns {string} Task section.
     */ item => this.taskSection(item.id, item.archived)).join('\n\n---\n\n')}\n`
  }

  /** Withdraw an explicitly reopened task, without overwriting edited archive content.
   * @param {import('./shared.js').State} state Current index under its lock.
   * @param {import('./shared.js').StoredRecord} record Existing completion.
   * @returns {Promise<void>} Removes only this task's generated section and clears its completion metadata.
   */
  async #retractTodoArchive(state, record) {
    /** Archive path from the stored completion.
     * @type {string}
     */
    const path = record.archivePath
    /** Persisted completion day in the generated path.
     * @type {string}
     */
    const day = path.slice('dones/'.length, -3).replaceAll('/', '-')
    /** Other records in their known order. The file's marker order determines generated byte order.
     * @type {Map<string,{id:string,archived:import('./shared.js').ArchivedProjection|null}>}
     */
    const owners = new Map()
    for (/** Indexed owner.
     * @type {import('./shared.js').StoredRecord}
     */ const task of Object.values(state.records)) {
      if (task.archivePath === path && task.archived)
        owners.set(task.id, { id: task.id, archived: task.archived })
    }
    /** Original daily file, if the user has kept it.
     * @type {string|null}
     */
    const previous = await this.read(path)
    if (previous !== null) {
      /** Preserve the file's existing section order.
       * @type {string[]}
       */
      const ids = taskIdentities(previous)
      /** Expected owners after retracting the old completion.
       * @type {{id:string,archived:import('./shared.js').ArchivedProjection|null}[]}
       */
      const remaining = []
      /** Expected owners before the retraction if it has not been written yet.
       * @type {typeof remaining}
       */
      const original = []
      for (/** Archive identity.
       * @type {string}
       */ const id of ids) {
        /** Known owner or an unrecognized edit.
         * @type {typeof remaining[number]|undefined}
         */
        const owner = owners.get(id)
        if (!owner)
          throw new WorkspaceError('撤销完成遇到无主归档内容，未覆盖', 409)
        original.push(owner)
        if (id !== record.id)
          remaining.push(owner)
      }
      /** Deterministic output also identifies a previous completed retraction after a crash.
       * @type {string}
       */
      const next = this.#todoArchive(day, remaining)
      if (new Set(ids).size !== ids.length || remaining.length !== owners.size - 1
        || (previous !== next && (!ids.includes(record.id) || previous !== this.#todoArchive(day, original))))
        throw new WorkspaceError('完成归档已被编辑，撤销时未覆盖，请保留备份并检查归档', 409)
      await this.replaceSource(path, previous, next)
    }
    record.archivePath = null
    record.archived = null
    record.archivedAt = null
    record.completedAt = null
    record.archiveStatus = 'pending'
    record.archiveError = null
    await this.saveState(state)
  }

  /** Reconcile personal Habitica To-Dos, then use the same local completion archiver as `todo`.
   * @param {import('./habitica.js').HabiticaClient} habitica Authenticated account interface.
   * @param {import('./todo-sync.js').Resolution} [resolution] User-selected winner for one conflicting task.
   * @returns {Promise<import('./shared.js').OperationReport>} Sync results with local archival errors.
   */
  async syncTodos(habitica, resolution) {
    return this.lock('write', /** Keep reconciliation and local processing under the same lease.
     * @returns {Promise<import('./shared.js').OperationReport>} Combined report.
     */ async () => {
      /** Checked Markdown and any tasks that must remain untouched.
       * @type {Awaited<ReturnType<typeof reconcileTodos>>}
       */
      const { report, processLocal, blocked } = await reconcileTodos(this, habitica, resolution, /** Use the normal identity spelling and whitespace.
       * @param {string} raw Task span.
       * @param {string} id Stable local identity.
       * @param {string} eol File newline.
       * @returns {string} Marked task.
       */ (raw, id, eol) => withTaskMarker(stripMarker(raw), id, eol))
      if (processLocal) {
        /** Actual local archive results, not separate sync successes.
         * @type {import('./shared.js').OperationReport}
         */
        const archived = await this.#todoPass(blocked)
        report.failed += archived.failed
        report.errors.push(...archived.errors)
      }
      return report
    })
  }

  /** Validate and index grouped todos, archiving only successfully persisted completions.
   * @returns {Promise<import('./shared.js').OperationReport>} Task outcomes.
   */
  async todo() {
    return this.lock('write', /** Serialize local writes.
     * @returns {Promise<import('./shared.js').OperationReport>} Todo outcomes.
     */ () => this.#todoPass())
  }

  /** Process source tasks under the caller's existing write lock.
   * @param {Set<string>} [blocked] Failed synced identities that must not be archived now.
   * @returns {Promise<import('./shared.js').OperationReport>} Local processing outcomes.
   */
  async #todoPass(blocked) {
      /** Current report value.
 * @type {import('./shared.js').OperationReport}
 */
        const report = this.report()
        /** Current original value.
 * @type {string}
 */
        const original = await this.read('todos.md') || ''
        /** Current parsed value.
 * @type {{ items: (import('./shared.js').Segment & { due: string | null; line: number; })[]; errors: { line: number; message: string; }[]; }}
 */
        const parsed = parseTodos(original)
        if (parsed.errors.length) {
          for (/** Current error value.
 * @type {{ line: number; message: string; }}
 */
            const error of parsed.errors)
            this.failure(report, `line:${error.line}`, `todos.md:${error.line}`, new Error(error.message))
          return report
        }
        /** Current state value.
 * @type {import('./shared.js').State}
 */
        const state = await this.state()
        /** Current identified value.
 * @type {{ id: any; start: number; end: number; raw: string; due: string | null; line: number; }[]}
 */
        const identified = parsed.items.map(/** Handle the selected workflow values.
 * @param {import('./shared.js').Segment & { due: string | null; line: number; }} item Selected item value.
 * @returns {{ id: any; start: number; end: number; raw: string; due: string | null; line: number; }} Operation result.
 */
          item => ({ ...item, id: taskIdentities(item.raw)[0] || randomUUID() }),
        )
        for (/** Current item value.
 * @type {{ id: any; start: number; end: number; raw: string; due: string | null; line: number; }}
 */
          const item of identified) {
        /** Current owner value.
 * @type {import('./shared.js').StoredRecord}
 */
          const owner = state.records[item.id]
          if (owner && (owner.kind !== 'task' || owner.source !== 'todos.md'))
            throw new WorkspaceError('任务标识已被其他来源使用', 409)
        }
        /** Current marked value.
 * @type {string}
 */
        let marked = original
        /** Keep authored line endings while normalizing only task boundary spacing.
         * @type {string} */
        const newline = original.includes('\r\n') ? '\r\n' : '\n'
        for (/** Current item value.
 * @type {{ id: any; start: number; end: number; raw: string; due: string | null; line: number; }}
 */
          const item of [...identified].reverse()) {
          marked = `${marked.slice(0, item.start) + withTaskMarker(stripMarker(item.raw), item.id, newline)}${newline}${item.end < original.length ? newline : ''}${marked.slice(item.end)}`
        }
        await this.replaceSource('todos.md', original, marked)
        /** Current items value.
 * @type {(import('./shared.js').Segment & { due: string | null; line: number; })[]}
 */
        const items = parseTodos(marked).items
        /** Current successful value.
 * @type {Set<any>}
 */
        const successful = new Set()
        for (/** Current item value.
 * @type {import('./shared.js').Segment & { due: string | null; line: number; }}
 */
          const item of items) {
        /** Current id value.
 * @type {string | undefined}
 */
          const id = taskIdentities(item.raw)[0]
          if (!id)
            throw new WorkspaceError('任务缺少标识')
          if (blocked?.has(id))
            continue
          /** The old completion is withdrawn only after its task is safely back in the source.
           * @type {import('./shared.js').StoredRecord|undefined}
           */
          const previousRecord = state.records[id]
          if (blocked && previousRecord?.archivePath && !/^- \[x\]/i.test(item.raw)) {
            try {
              await this.#retractTodoArchive(state, previousRecord)
            }
            catch (error) {
              this.failure(report, id, previousRecord.title, error)
              continue
            }
          }
          /** Current record value.
 * @type {import('./shared.js').StoredRecord}
 */
          const record = this.record(state, id, 'task', 'todos.md', item.raw, item.due)
          record.revision = hash(marked)
          await this.preserve(id, record.content)
          state.records[id] = record
          if (!record.done) {
            report.processed++
            continue
          }
          try {
            if (await this.read('todos.md') !== marked)
              throw new WorkspaceError('待办源文件发生变化，未删除任何新内容', 409)
            /** Current day value.
 * @type {string}
 */
            const day = localDate(record.completedAt || this.now(), state.timeZone)
            /** Current destination value.
 * @type {string}
 */
            const destination = record.archivePath || `dones/${day.replaceAll('-', '/')}.md`
            /** Current previous value.
 * @type {string | null}
 */
            const previous = await this.read(destination)
            if (previous !== null && !previous.startsWith('---\nlazynote_generated: true\n'))
              throw new WorkspaceError(`目标已有非生成文件，未覆盖：${destination}`, 409)
            /** Current frozen value.
 * @type {import('./shared.js').ArchivedProjection}
 */
            const frozen = archiveProjection(record)
            /** Current members value.
 * @type {import('./shared.js').StoredRecord[]}
 */
            const members = Object.values(state.records).filter(/** Handle the selected workflow values.
 * @param {import('./shared.js').StoredRecord} other Selected other value.
 * @returns {boolean | null} Operation result.
 */
              other => other.archivePath === destination && other.archived && other.id !== id,
            )
            /** Current projections value.
 * @type {{ id: string; archived: import('./shared.js').ArchivedProjection | null; }[]}
 */
            const projections = [
              ...members.map(/** Handle the selected workflow values.
 * @param {import('./shared.js').StoredRecord} other Selected other value.
 * @returns {{ id: string; archived: import('./shared.js').ArchivedProjection | null; }} Operation result.
 */
                other => ({ id: other.id, archived: other.archived }),
              ),
              { id, archived: frozen },
            ]
            if (previous !== null) {
            /** Verify every existing daily-file member before shared replacement.
             * @type {string[]}
             */
              const identities = taskIdentities(previous)
              if ((!identities.length && previous !== this.#todoArchive(day, [])) || identities.some(/** Unknown members must never be discarded.
             * @param {string} identity Existing section identity.
             * @returns {boolean} Whether another owner would be overwritten.
             */ identity => identity !== id && state.records[identity]?.archivePath !== destination,
              )) {
                throw new WorkspaceError('完成归档包含无主内容，未覆盖', 409)
              }
            }
            /** Current output value.
 * @type {string}
 */
            const output = this.#todoArchive(day, projections)
            if (await this.read(destination) !== previous)
              throw new WorkspaceError('完成归档发生变化，未覆盖', 409)
            if (previous === null)
              await this.exclusive(destination, output)
            else
              await this.atomic(destination, output)
            record.archived = frozen
            record.archivePath = destination
            record.archivedAt ||= this.now().toISOString()
            record.archiveStatus = 'archived'
            record.archiveError = null
            await this.saveState(state)
            successful.add(id)
            report.processed++
          }
          catch (error) {
            record.archiveStatus = 'error'
            record.archiveError = message(error)
            this.failure(report, id, record.title, error)
          }
        }
        await this.saveState(state)
        /** Current remaining value.
 * @type {string}
 */
        let remaining = marked
        for (/** Current item value.
 * @type {import('./shared.js').Segment & { due: string | null; line: number; }}
 */
          const item of [...items].reverse()) {
          if (successful.has(taskIdentities(item.raw)[0]))
            remaining = remaining.slice(0, item.start) + remaining.slice(item.end)
        }
        try {
          await this.replaceSource('todos.md', marked, remaining)
          for (/** Current id value.
 * @type {any}
 */
            const id of successful)
            state.records[id].sourceAvailable = false
          await this.saveState(state)
        }
        catch (error) { this.failure(report, 'todos.md', 'todos.md', error) }
        return report
  }

  /** Prepare every required stage before publishing one bookmark; retries retain existing successful material.
   * @param {string} url Normalized original or known resolved URL.
   * @param {string|null} expected Captured links.md bytes, or null for a stored-only retry.
   * @returns {Promise<{record: import('./shared.js').StoredRecord; changed: boolean}>} Safely persisted bookmark and whether its material changed.
   * @throws {Error} Leaves the source and existing bookmark unchanged when metadata, required body, or tags fail.
   */
  async saveBookmark(url, expected) {
    /** Captured index used to reject concurrent commits.
     * @type {import('./shared.js').State} */
    const state = await this.state()
    /** Existing identity, including metadata-only and partially enriched bookmarks.
     * @type {import('./shared.js').StoredRecord|undefined} */
    let stored = Object.values(state.records).find(/** Match either durable URL identity.
     * @param {import('./shared.js').StoredRecord} item Indexed bookmark.
     * @returns {boolean} Whether the URL is already indexed.
     */ item => matchesResource(item, url),
    )
    /** Captured owned archive revision.
     * @type {string|null} */
    let raw = stored?.archivePath
      ? await this.read(stored.archivePath)
      : null
    if (stored?.archivePath && raw === null && (stored.archiveStatus === 'archived' || typeof stored.pendingArchiveRevision === 'string'))
      throw new WorkspaceError('已收藏链接的归档缺失，来源已保留', 409)
    /** Mutable independent material, never shared with the captured index.
     * @type {import('./shared.js').StoredRecord} */
    let candidate = stored && raw !== null
      ? this.bookmarkMaterial(stored, raw)
      : stored
        ? {
            ...stored,
            tags: [...stored.tags],
          }
        : this.record(state, randomUUID(), 'link', 'links.md', '')
    candidate.url = stored?.url || url
    candidate.title = candidate.collectedTitle || candidate.url
    candidate.resourceType ||= 'unknown'
    candidate.metadataStatus ||= 'error'
    candidate.metadataError ||= candidate.metadataStatus === 'error'
      ? '公开元数据尚未获取'
      : null
    /** Collector results are consumed only for incomplete public stages.
     * @type {import('./shared.js').CollectedResource|null} */
    let collected = null
    if (candidate.metadataStatus !== 'saved' || (candidate.resourceType === 'article' && candidate.collectionStatus !== 'saved')) {
      if (!this.services.collector)
        throw new WorkspaceError('公开资源获取尚未配置')
      collected = await this.services.collector(url, { resourceType: candidate.resourceTypeOverride, metadataOnly: candidate.collectionStatus === 'saved' })
      /** Normalize once outside the identity callback.
       * @type {string} */
      const resolvedUrl = normalizeLink(collected.url)
      /** A newly discovered redirect may already belong to a durable bookmark.
       * @type {import('./shared.js').StoredRecord|undefined} */
      const resolvedOwner = Object.values(state.records).find(/** Deduplicate aliases after checked redirect resolution.
       * @param {import('./shared.js').StoredRecord} item Indexed candidate.
       * @returns {boolean} Whether the final URL identifies another stored bookmark.
       */ item => matchesResource(item, resolvedUrl),
      )
      if (!stored && resolvedOwner) {
        stored = resolvedOwner
        raw = stored.archivePath
          ? await this.read(stored.archivePath)
          : null
        if (!stored.archivePath || raw === null)
          throw new WorkspaceError('已收藏链接的归档缺失，来源已保留', 409)
        candidate = this.bookmarkMaterial(stored, raw)
      }
    }
    if (collected) {
      candidate.resolvedUrl = normalizeLink(collected.url)
      candidate.resourceType = candidate.resourceTypeOverride || (stored?.resourceType && stored.resourceType !== 'unknown'
        ? candidate.resourceType
        : collected.resourceType)
      if (candidate.metadataStatus !== 'saved') {
        candidate.metadataStatus = collected.metadataError ? 'error' : 'saved'
        candidate.metadataError = collected.metadataError
        candidate.collectedTitle ||= collected.title
        candidate.title = candidate.collectedTitle || candidate.url || url
        /** Existing manually edited metadata wins over fetched enrichment.
         * @type {Record<string, unknown>} */
        const metadata = raw === null
          ? {}
          : articleMetadata(raw)
        if (!stored || metadata.description === stored.description)
          candidate.description = collected.description ?? candidate.description ?? null
        if (!stored || metadata.site_name === stored.siteName)
          candidate.siteName = collected.siteName ?? candidate.siteName ?? null
        if (!stored || metadata.author === stored.author)
          candidate.author = collected.author ?? candidate.author ?? null
      }
      if (candidate.resourceType === 'article' && candidate.collectionStatus !== 'saved') {
        /** The last generated body is the only revision safe to replace automatically.
         * @type {string} */
        const generatedBody = stored?.archived?.collectedContent || stored?.archived?.body || ''
        /** Current local body may contain authored notes added since the last archive.
         * @type {boolean} */
        const edited = Boolean(candidate.content.trim()) || (raw !== null && this.archiveBody(candidate, raw) !== generatedBody)
        if (collected.resourceType === 'article' && !collected.collectionError && collected.content?.trim() && !edited) {
          candidate.collectedContent = collected.content
          candidate.content = ''
          candidate.collectionStatus = 'saved'
          candidate.collectionError = null
        }
        else {
          candidate.collectionStatus = 'error'
          candidate.collectionError = edited
            ? '本地正文已修改，未覆盖；请保留本地笔记后自行处理正文'
            : collected.collectionError || '公开文章正文不可用'
        }
      }
    }
    if (candidate.resourceType !== 'article') {
      candidate.collectedContent = null
      candidate.collectionStatus = 'none'
      candidate.collectionError = null
    }
    if (candidate.metadataStatus !== 'saved')
      throw new WorkspaceError(candidate.metadataError || '公开元信息未获取，未收藏')
    if (candidate.resourceType === 'article' && candidate.collectionStatus !== 'saved')
      throw new WorkspaceError(candidate.collectionError || '公开文章正文未保存，未收藏')
    /** Never submit URL-only or fabricated resource text to a classifier.
     * @type {string} */
    const content = resourceTagText(candidate)
    /** Successful classifier input on an existing bookmark can be reused.
     * @type {string} */
    const digest = tagDigest(content, null)
    if (candidate.tagStatus !== 'tagged') {
      if (!content)
        throw new WorkspaceError('公开信息不足，请补充描述或正文后重试')
      if (!this.services.tagger)
        throw new WorkspaceError(`模型 API 未配置，请编辑 ${modelConfigPath()}，填写 OPENAI_API_KEY 和 OPENAI_MODEL；未收藏，请配置后重试`)
      candidate.tags = XEUtils.uniq([
        ...candidate.tags,
        ...await this.services.tagger({ title: candidate.collectedTitle || candidate.url || url, content }),
      ])
      candidate.tagStatus = 'tagged'
      candidate.tagError = null
      candidate.taggedHash = digest
    }
    candidate.hash = hash(candidate.content)
    candidate.sourceAvailable = stored?.sourceAvailable || false
    candidate.archivedAt ||= this.now().toISOString()
    candidate.archiveStatus = 'archived'
    candidate.archiveError = null
    if (!candidate.archivePath) {
      /** A URL-only bookmark gets a neutral filename, not a fabricated collected title.
       * @type {string} */
      const title = (candidate.collectedTitle || '收藏').replace(/[<>:"/\\|?*\p{Cc}]/gu, '-').replace(/^\.+|[. ]+$/g, '').slice(0, 60) || '收藏'
      candidate.archivePath = `links/${candidate.date.slice(0, 7).replace('-', '/')}/${title}-${candidate.id}.md`
    }
    /** Stable nonnullable destination is retained across the commit callback.
     * @type {string} */
    const destination = candidate.archivePath
    candidate.archived = archiveProjection(candidate)
    /** Rendered bytes determine revisions even when only stage metadata changed.
     * @type {string} */
    const output = this.render(candidate, raw || '')
    candidate.revision = hash(output)
    delete candidate.pendingArchiveRevision
    /** No successful body/model stage is repeated just to clean up a duplicate input.
     * @type {boolean} */
    const changed = !stored || output !== raw || !XEUtils.isEqual(candidate, stored)
    if (!changed)
      return { record: candidate, changed: false }
    await this.lock('write', /** Commit only the captured owned source and index revision.
     * @returns {Promise<void>} Persists recoverable stage identity, archive, then final index before cleanup.
     */ async () => {
        if (expected !== null && await this.read('links.md') !== expected)
          throw new WorkspaceError('链接源文件发生变化，结果未提交', 409)
        /** Current index may contain independent operations completed during network work.
       * @type {import('./shared.js').State} */
        const current = await this.state()
        if (!XEUtils.isEqual(current.records[candidate.id], stored))
          throw new WorkspaceError('收藏期间索引发生变化，请重试', 409)
        if (!stored && Object.values(current.records).some(/** Prevent concurrent identity collisions.
       * @param {import('./shared.js').StoredRecord} item Latest indexed record.
       * @returns {boolean} Whether either URL is already owned.
       */ item => matchesResource(item, url) || Boolean(candidate.resolvedUrl && matchesResource(item, candidate.resolvedUrl)),
        )) {
          throw new WorkspaceError('收藏期间链接已被其他操作保存，请重试', 409)
        }
        await this.preserve(candidate.id, candidate.resourceType === 'article'
          ? candidate.collectedContent || candidate.content
          : candidate.content)
        if (raw !== null && await this.read(destination) !== raw)
          throw new WorkspaceError('归档文件发生变化，未覆盖', 409)
        try {
          current.records[candidate.id] = {
            ...candidate,
            archiveStatus: 'pending',
            pendingArchiveRevision: raw === null
              ? null
              : hash(raw),
          }
          await this.saveState(current)
          await this.writeStandalone(current, candidate, destination, raw)
          current.records[candidate.id] = candidate
          await this.saveState(current)
        }
        catch (error) {
          if (stored)
            current.records[candidate.id] = stored
          else
            delete current.records[candidate.id]
          await this.saveState(current)
          // Roll back only our exact bytes; never replace a concurrent local edit.
          if (await this.read(destination) === output)
            await this.replaceSource(destination, output, raw)
          throw error
        }
      })
    return { record: candidate, changed: true }
  }

  /** Re-fetch only one explicitly selected owned article, without metadata or model enrichment.
   * @param {string} file Existing owned article archive path relative to the workspace.
   * @returns {Promise<import('./shared.js').OperationReport>} Reversible body replacement or an unchanged failure.
   */
  async refreshLink(file) {
    /** Failed network or ownership checks must not change successful stages.
     * @type {import('./shared.js').OperationReport} */
    const report = this.report()
    try {
      /** Capture the exact indexed owner and file under the shared publication lock.
       * @type {{stored:import('./shared.js').StoredRecord,record:import('./shared.js').StoredRecord,url:string,source:string,raw:string,start:number,end:number}} */
      const input = await this.lock('write', /** Read only the explicitly selected article.
       * @returns {Promise<{stored:import('./shared.js').StoredRecord,record:import('./shared.js').StoredRecord,url:string,source:string,raw:string,start:number,end:number}>} Immutable operation inputs.
       */ async () => {
        /** Current ownership index, never written before collection succeeds.
         * @type {import('./shared.js').State} */
          const state = await this.state()
          /** Validated selected Markdown path.
         * @type {{source:string,raw:string,id:string,archived:boolean}} */
          const selected = await this.selected(file, state)
          /** Existing durable bookmark owner.
         * @type {import('./shared.js').StoredRecord|undefined} */
          const stored = state.records[selected.id]
          if (!selected.archived || stored?.kind !== 'link' || stored.resourceType !== 'article' || !stored.url)
            throw new WorkspaceError('正文重新获取仅支持已收藏的单篇文章归档')
          /** Reconcile user-owned YAML and validate the archive ownership and body delimiters.
         * @type {import('./shared.js').StoredRecord} */
          const record = this.bookmarkMaterial(stored, selected.raw)
          if (record.resourceType !== 'article')
            throw new WorkspaceError('正文重新获取仅支持已收藏的单篇文章归档')
          /** Locate the body independently from custom YAML or authored surrounding notes.
         * @type {{contentStart:number,markerStart:number,start:number,end:number}} */
          const range = this.archiveRange(stored, selected.raw)
          return {
            stored,
            record,
            url: stored.url,
            source: selected.source,
            raw: selected.raw,
            start: range.start,
            end: range.end,
          }
        })
      if (!this.services.collector)
        throw new WorkspaceError('公开资源获取尚未配置')
      /** Only the saved source URL is fetched, with full article extraction explicitly enabled.
       * @type {import('./shared.js').CollectedResource} */
      const collected = await this.services.collector(input.url, { resourceType: 'article' })
      if (collected.resourceType !== 'article' || collected.collectionError || !collected.content?.trim())
        throw new WorkspaceError(collected.collectionError || '公开文章正文不可用，原归档未修改')
      await this.lock('write', /** Publish only if both captured inputs still belong to this operation.
       * @returns {Promise<void>} Saves immutable history before recoverable publication.
       */ async () => {
        /** Merge with independent operations while rejecting edits to this owner.
         * @type {import('./shared.js').State} */
          const current = await this.state()
          if (!XEUtils.isEqual(current.records[input.stored.id], input.stored))
            throw new WorkspaceError('正文重新获取期间索引发生变化，未覆盖', 409)
          if (await this.read(input.source) !== input.raw)
            throw new WorkspaceError('正文重新获取期间归档文件发生变化，未覆盖', 409)
          if (input.raw.slice(input.start, input.end) === collected.content) {
            report.skipped++
            return
          }
          /** Replace only the bounded body; metadata updates are limited to affected processing stages.
         * @type {string} */
          const output = withArticleMetadata(
            input.raw.slice(0, input.start) + collected.content + input.raw.slice(input.end),
            {
              collection_status: 'saved',
              collection_error: null,
              tag_status: 'pending',
              tag_error: null,
            },
          )
          /** Reconcile the retained trailer and manual metadata using the existing bookmark projection.
         * @type {import('./shared.js').StoredRecord} */
          const candidate = this.bookmarkMaterial({
            ...input.record,
            resourceType: 'article',
            collectionStatus: 'saved',
          }, output)
          candidate.collectionStatus = 'saved'
          candidate.collectionError = null
          candidate.tagStatus = 'pending'
          candidate.tagError = null
          candidate.updatedAt = this.now().toISOString()
          candidate.archiveStatus = 'archived'
          candidate.archiveError = null
          candidate.archived = archiveProjection(candidate)
          candidate.revision = hash(output)
          delete candidate.pendingArchiveRevision
          await this.preserve(candidate.id, input.raw)
          current.records[candidate.id] = {
            ...candidate,
            archiveStatus: 'pending',
            pendingArchiveRevision: hash(input.raw),
          }
          await this.saveState(current)
          await this.writeStandalone(current, candidate, input.source, input.raw, output)
          current.records[candidate.id] = candidate
          await this.saveState(current)
          report.processed++
        })
    }
    catch (error) {
      this.failure(report, file, file, error)
    }
    return report
  }

  /** Save pending input URLs, or retry only incomplete stored bookmarks without touching links.md.
   * @param {{retry?: boolean}} [options] Stored-only retry selection.
   * @returns {Promise<import('./shared.js').OperationReport>} Fully prepared durable bookmarks and failed inputs.
   */
  async link(options = {}) {
    return this.lock('link', /** Keep source-order processing exclusive across link invocations.
     * @returns {Promise<import('./shared.js').OperationReport>} Complete selected workflow outcomes.
     */ async () => {
      /** Independent failures never roll back prior bookmarks.
       * @type {import('./shared.js').OperationReport} */
        const report = this.report()
        if (options.retry) {
        /** Stored retry does not synthesize or consume pending source lines.
         * @type {import('./shared.js').State} */
          const state = await this.state()
          for (/** Inspect only durable bookmarks, reconciling manual overrides before stage selection.
         * @type {import('./shared.js').StoredRecord} */
            const stored of Object.values(state.records)) {
            if (stored.kind !== 'link' || !stored.url)
              continue
            try {
            /** Current owned metadata determines retry eligibility.
             * @type {string|null} */
              const raw = stored.archivePath
                ? await this.read(stored.archivePath)
                : null
              /** Manual resource type and description edits are authoritative.
             * @type {import('./shared.js').StoredRecord} */
              const material = raw === null
                ? stored
                : this.bookmarkMaterial(stored, raw)
              if (raw !== null && material.archiveStatus === 'archived' && material.metadataStatus === 'saved' && (material.resourceType !== 'article' || material.collectionStatus === 'saved') && material.tagStatus === 'tagged' && XEUtils.isEqual(material, { ...stored, sourceAvailable: true })) {
                report.skipped++
                continue
              }
              /** Reuse the same staged pipeline as ordinary repeated input.
             * @type {{record: import('./shared.js').StoredRecord; changed: boolean}} */
              const result = await this.saveBookmark(normalizeLink(stored.url), null)
              if (result.changed)
                report.processed++
              else
                report.skipped++
            }
            catch (error) { this.failure(report, stored.id, stored.title, error) }
          }
          return report
        }
        /** Captured input advances only after FILE and INDEX are both durable.
       * @type {string} */
        let expected = await this.read('links.md') || ''
        /** Preserve all original source bytes, including comments rejected as invalid URLs.
       * @type {RegExpMatchArray|[]} */
        const lines = expected.match(/[^\n]*(?:\n|$)/g) || []
        /** Search position accounts for retained invalid lines and removed successful lines.
       * @type {number} */
        let offset = 0
        for (/** Original line index remains stable for diagnostics.
       * @type {number} */
          let index = 0; index < lines.length; index++) {
        /** Exact source line removed only after durable persistence.
         * @type {string} */
          const raw = lines[index]
          if (!raw.trim())
            continue
          try {
            if (await this.read('links.md') !== expected)
              throw new WorkspaceError('链接源文件发生变化，请重新运行', 409)
            /** Collection security failures throw before any bookmark can be created.
           * @type {{record: import('./shared.js').StoredRecord; changed: boolean}} */
            const result = await this.saveBookmark(normalizeLink(raw.trim()), expected)
            if (result.changed)
              report.processed++
            else
              report.skipped++
            /** Source guards apply again after the archive and index commit.
           * @type {number} */
            const position = expected.indexOf(raw, offset)
            if (position < 0)
              throw new WorkspaceError('链接源行已变化', 409)
            /** Remove this exact input line, leaving unrelated pending bytes unchanged.
           * @type {string} */
            const remaining = expected.slice(0, position) + expected.slice(position + raw.length)
            await this.lock('write', /** Guard source cleanup independently of persisted enrichment.
           * @returns {Promise<void>} Removes only the captured successful line.
           */ async () => this.replaceSource('links.md', expected, remaining))
            expected = remaining
            offset = position
          }
          catch (error) {
            this.failure(report, `links.md:${index + 1}`, raw.trim(), error)
            offset = expected.indexOf(raw, offset) + raw.length
          }
        }
        return report
      })
  }

  /** Classify exactly one authored file; never crawl its embedded URLs or write archives.
   * @param {string} file Explicit root draft or owned archived article.
   * @returns {Promise<import('./shared.js').OperationReport>} Single-file result.
   */
  async tag(file) {
    return this.lock('tag', /** Handle the selected workflow values.
 * @returns {Promise<import('./shared.js').OperationReport>} Operation result.
 */
      async () => {
      /** Current report value.
 * @type {import('./shared.js').OperationReport}
 */
        const report = this.report()
        /** Current input value.
 * @type {{ record: import('./shared.js').StoredRecord; source: string; raw: string; id: string; archived: boolean; }}
 */
        const input = await this.lock('write', /** Handle the selected workflow values.
 * @returns {Promise<{ record: import('./shared.js').StoredRecord; source: string; raw: string; id: string; archived: boolean; }>} Operation result.
 */
          async () => {
            /** Current state value.
 * @type {import('./shared.js').State}
 */
            const state = await this.state()
            /** Current selected value.
 * @type {{ source: string; raw: string; id: string; archived: boolean; }}
 */
            const selected = await this.selected(file, state)
            /** Current body value.
 * @type {string}
 */
            const body = selected.archived
              ? this.archiveBody(state.records[selected.id], selected.raw)
              : selected.raw
            /** Owned collections retain their URL, category and original source.
             * @type {import('./shared.js').StoredRecord | undefined} */
            const owner = state.records[selected.id]
            /** Reconcile authored prose without treating a collected article as a blog.
             * @type {import('./shared.js').StoredRecord} */
            const record = selected.archived && owner?.kind === 'link'
              ? this.bookmarkMaterial(owner, selected.raw)
              : this.record(state, selected.id, 'article', selected.source, body)
            if (selected.archived) {
              record.source = state.records[selected.id].source
            }
            else if (!markerPattern.test(selected.raw)) {
              /** Current marked value.
 * @type {string}
 */
              const marked = withMarker(selected.raw, selected.id)
              await this.replaceSource(selected.source, selected.raw, marked)
              selected.raw = marked
            }
            record.revision = hash(selected.raw)
            await this.preserve(record.id, selected.archived ? body : record.content)
            state.records[record.id] = record
            await this.saveState(state)
            return { ...selected, record }
          })
        /** Only local readable article text is sent to the classifier.
         * @type {string} */
        const content = input.record.kind === 'link'
          ? resourceTagText(input.record)
          : input.record.content
        /** Shared article-text digest avoids repeated classification after collection.
         * @type {string} */
        const digest = tagDigest(content, null)
        /** Reuse successful classification while still materializing missing frontmatter.
         * @type {boolean} */
        const fresh = input.record.taggedHash === digest && input.record.tagStatus === 'tagged'
        /** Whether both classification and file metadata were already current.
         * @type {boolean} */
        let unchanged = false
        /** Current tags value.
 * @type {string[]}
 */
        let tags = input.record.tags
        /** Retain successful tags when the model or configuration fails.
         * @type {unknown} */
        let failure = null
        try {
          if (!fresh) {
            if (input.record.kind === 'link' && !content)
              throw new WorkspaceError('公开信息不足，请先在收藏文件中补充 description 或正文，再运行 tag')
            if (!this.services.tagger)
              throw new WorkspaceError(`模型 API 未配置，请编辑 ${modelConfigPath()}，填写 OPENAI_API_KEY 和 OPENAI_MODEL；配置属于当前笔记项目，不是 CLI 安装目录`)
            tags = await this.services.tagger({ title: input.record.title, content })
          }
        }
        catch (error) { failure = error }
        try {
          await this.lock('write', /** Handle the selected workflow values.
 * @returns {Promise<void>} Operation result.
 */
            async () => {
              if (await this.read(input.source) !== input.raw)
                throw new WorkspaceError('打标签期间源文件发生变化，本次结果未覆盖新内容', 409)
              /** Current state value.
 * @type {import('./shared.js').State}
 */
              const state = await this.state()
              /** Current record value.
 * @type {import('./shared.js').StoredRecord}
 */
              const record = state.records[input.id]
              if (!record || record.hash !== input.record.hash)
                throw new WorkspaceError('打标签期间索引发生变化', 409)
              if (!failure) {
                /** Current manual value.
 * @type {unknown}
 */
                const manual = articleMetadata(record.kind === 'link'
                  ? input.raw
                  : content).tags
                record.tags = XEUtils.uniq([
                  ...tags,
                  ...(Array.isArray(manual)
                    ? manual.filter(/** Handle the selected workflow values.
 * @param {any} value Selected value value.
 * @returns {boolean} Operation result.
 */
                        value => typeof value === 'string' && (record.kind !== 'link' || !record.archived?.tags.includes(value)),
                      )
                    : []),
                ])
                /** Existing user-authored metadata must not be replaced by inferred values.
                 * @type {Record<string, unknown>} */
                const metadata = articleMetadata(input.raw)
                /** Calendar date of this successful metadata update.
                 * @type {string} */
                const today = localDate(this.now(), state.timeZone)
                /** Only the leading metadata changes; body and identity stay in place.
                 * @type {string} */
                const next = withArticleMetadata(input.raw, {
                  title: record.kind === 'link'
                    ? record.collectedTitle
                    : metadata.title ?? record.title,
                  created: metadata.created ?? localDate(record.createdAt, state.timeZone),
                  updated: fresh
                    ? metadata.updated ?? today
                    : today,
                  tags: record.tags,
                  ...(record.kind === 'link'
                    ? { tag_status: 'tagged', tag_error: null }
                    : {}),
                })
                unchanged = fresh && next === input.raw
                if (next !== input.raw) {
                  await this.replaceSource(input.source, input.raw, next)
                  record.revision = hash(next)
                  record.updatedAt = this.now().toISOString()
                  if (!input.archived) {
                    record.content = stripMarker(next)
                    record.hash = hash(record.content)
                  }
                }
                record.taggedHash = tagDigest(record.kind === 'link'
                  ? resourceTagText(record)
                  : record.content, null)
                record.tagStatus = 'tagged'
                record.tagError = null
                if (record.archivePath && !unchanged)
                  record.archiveStatus = 'pending'
              }
              else {
                record.tagStatus = 'error'
                record.tagError = message(failure)
              }
              await this.saveState(state)
            })
          if (failure)
            this.failure(report, input.id, input.record.title, failure)
          else if (unchanged)
            report.skipped++
          else
            report.processed++
        }
        catch (error) { this.failure(report, input.id, input.record.title, error) }
        return report
      })
  }

  /** Move one root original to its first successful monthly archive, without AI.
   * @param {string} file Root Markdown original.
   * @returns {Promise<import('./shared.js').OperationReport>} Move outcome.
   */
  async blog(file) {
    return this.lock('write', /** Handle the selected workflow values.
 * @returns {Promise<import('./shared.js').OperationReport>} Operation result.
 */
      async () => {
      /** Current state value.
 * @type {import('./shared.js').State}
 */
        const state = await this.state()
        /** Current selected value.
 * @type {{ source: string; raw: string; id: string; archived: boolean; }}
 */
        const selected = await this.selected(file, state, true)
        /** Current report value.
 * @type {import('./shared.js').OperationReport}
 */
        const report = this.report()
        try {
        /** Current record value.
 * @type {import('./shared.js').StoredRecord}
 */
          const record = this.record(state, selected.id, 'article', selected.source, selected.raw)
          if (record.archivePath) {
          /** Current indexed value.
 * @type {import('./shared.js').StoredRecord}
 */
            const indexed = state.records[selected.id]
            /** Current archived value.
 * @type {string | null}
 */
            const archived = await this.read(record.archivePath)
            if (indexed.revision === hash(selected.raw) && archived !== null && this.render(indexed, archived) === archived) {
              await this.replaceSource(selected.source, selected.raw, null)
              indexed.sourceAvailable = false
              await this.saveState(state)
              report.skipped++
              return report
            }
            throw new WorkspaceError('此原稿已有归档，请先解决来源冲突', 409)
          }
          /** Current date value.
 * @type {string}
 */
          const date = localDate(this.now(), state.timeZone)
          /** Current destination value.
 * @type {string}
 */
          const destination = `blogs/${date.slice(0, 7).replace('-', '/')}/${basename(selected.source)}`
          /** Current content value.
 * @type {string}
 */
          const content = relocateReferences(record.content, '../../../')
          await this.preserve(record.id, record.content)
          record.content = content
          record.hash = hash(content)
          record.date = date
          record.archivedAt = this.now().toISOString()
          record.archivePath = destination
          record.archived = archiveProjection(record)
          if (content !== stripMarker(selected.raw)) {
            record.taggedHash = record.tagStatus === 'tagged'
              ? tagDigest(content, null)
              : record.taggedHash
          }
          await this.writeStandalone(state, record, destination, await this.read(destination))
          record.archiveStatus = 'archived'
          record.archiveError = null
          record.sourceAvailable = false
          state.records[record.id] = record
          await this.saveState(state)
          await this.replaceSource(selected.source, selected.raw, null)
          report.processed++
        }
        catch (error) { this.failure(report, selected.id, selected.source, error) }
        return report
      })
  }

  /** Refresh existing article/link archives locally; never intake fixed inputs or drafts.
   * @returns {Promise<import('./shared.js').OperationReport>} Refresh outcomes.
   */
  async archive() {
    return this.lock('write', /** Handle the selected workflow values.
 * @returns {Promise<import('./shared.js').OperationReport>} Operation result.
 */
      async () => {
      /** Current state value.
 * @type {import('./shared.js').State}
 */
        const state = await this.state()
        /** Current report value.
 * @type {import('./shared.js').OperationReport}
 */
        const report = this.report()
        for (/** Current stored value.
 * @type {import('./shared.js').StoredRecord}
 */
          const stored of Object.values(state.records)) {
          if (!stored.archivePath || !['article', 'link'].includes(stored.kind)) {
            report.skipped++
            continue
          }
          try {
          /** Current raw value.
 * @type {string | null}
 */
            const raw = await this.read(stored.archivePath)
            if (raw === null)
              throw new WorkspaceError(`归档文件缺失：${stored.archivePath}`, 409)
            /** Current content value.
 * @type {string}
 */
            const content = this.archiveBody(stored, raw)
            /** Current candidate value.
 * @type {import('./shared.js').StoredRecord}
 */
            const candidate = {
              ...stored,
              tags: [...stored.tags],
            }
            if (stored.kind === 'article') {
              candidate.content = content
              candidate.hash = hash(content)
              if (candidate.hash !== stored.hash) {
                candidate.updatedAt = this.now().toISOString()
                candidate.tagStatus = 'pending'
                candidate.tagError = null
              }
              /** Current manual value.
 * @type {unknown}
 */
              const manual = articleMetadata(content).tags
              if (Array.isArray(manual)) {
                candidate.tags = XEUtils.uniq([
                  ...candidate.tags,
                  ...manual.filter(/** Handle the selected workflow values.
 * @param {any} value Selected value value.
 * @returns {boolean} Operation result.
 */
                    value => typeof value === 'string',
                  ),
                ])
              }
              await this.preserve(candidate.id, content)
            }
            else {
              Object.assign(candidate, this.bookmarkMaterial(stored, raw))
              if (content !== (stored.resourceType === 'article'
                ? stored.collectedContent || stored.content
                : stored.content)) {
                await this.preserve(candidate.id, content)
              }
            }
            candidate.archived = archiveProjection(candidate)
            if (this.render(candidate, raw) === raw && candidate.archiveStatus === 'archived' && XEUtils.isEqual(candidate.archived, stored.archived)) {
              report.skipped++
              continue
            }
            await this.writeStandalone(state, candidate, stored.archivePath, raw)
            candidate.archiveStatus = 'archived'
            candidate.archiveError = null
            candidate.revision = hash(this.render(candidate, raw))
            delete candidate.pendingArchiveRevision
            state.records[candidate.id] = candidate
            await this.saveState(state)
            report.processed++
          }
          catch (error) {
            stored.archiveStatus = 'error'
            stored.archiveError = message(error)
            this.failure(report, stored.id, stored.title, error)
            await this.saveState(state)
          }
        }
        return report
      })
  }
}
