import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'
import lockfile from 'proper-lockfile'
import XEUtils from 'xe-utils'
import { isMap, parseDocument, parse as parseYaml, stringify as yaml } from 'yaml'
import { isWorkspaceRoot } from './config.js'
import { archiveContent, archiveNotes, archiveReferences, documentId, documentPaths, isLocalDocument, moveDocument, noteDate, reconcileDocuments, sourceMarker } from './documents.js'
import { frontMatter, startsFrontMatter } from './front-matter.js'
import { readModelConfig } from './models.js'
import { aiExcluded, parseSettings, readAiExclusions } from './settings.js'
import { readTaxonomy, taxonomyFields, taxonomyIndex, termKey } from './taxonomy.js'
import { workspaceTemplates } from './templates.js'
import { normalizeLink } from './workflow.js'
import { hash, isBookmarkPath, isMissing, WorkspaceError } from './workspace-files.js'

export { WorkspaceError }

dayjs.extend(utc)
dayjs.extend(timezone)

/** Identity comment pattern used to recover stable record UUIDs from source Markdown.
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
/** Format an instant in the workspace time zone.
 * @param {Date | string} instant Absolute instant whose workspace calendar date is needed.
 * @param {string} timeZone IANA time zone stored in the workspace index.
 * @returns {string} Calendar date formatted as YYYY-MM-DD in the selected time zone.
 */
export function localDate(instant, timeZone) {
  return dayjs(instant).tz(timeZone).format('YYYY-MM-DD')
}

/** Remove article identity comments without changing authored prose.
 * @param {string} text Source Markdown that may contain a LazyNote identity comment.
 * @returns {string} Marker-free Markdown.
 */
export function stripMarker(text) {
  return text.replace(/\n<!-- lazynote:[a-f0-9-]{36} -->(?:\r?\n)?$/, '').replace(/<!-- lazynote:[a-f0-9-]{36} -->/g, '')
}


/** Read optional YAML front matter without accepting non-object metadata.
 * @param {string} content Article Markdown that may begin with YAML front matter.
 * @returns {Record<string, unknown>} Parsed mapping, or an empty mapping when front matter is absent or invalid.
 */
export function articleMetadata(content) {
  /** Optional opening YAML front-matter block extracted from article Markdown.
 * @type {RegExpMatchArray | null} */
  const front = content.match(frontMatter)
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
export function withArticleMetadata(raw, values) {
  /** Existing metadata block including its closing newline, but not body whitespace.
   * @type {RegExpMatchArray | null} */
  const front = raw.match(frontMatter)
  if (!front && startsFrontMatter.test(raw))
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
  /** Keep the original preamble outside the updated header, not in the body.
   * @type {string} */
  const prefix = front ? raw.slice(0, raw.indexOf('---')) : raw.startsWith('\uFEFF') ? '\uFEFF' : ''
  return `${prefix}---${newline}${document.toString().replace(/\n/g, newline)}---${newline}${raw.slice(front?.[0].length ?? prefix.length)}`
}

/** Freeze every locally available value that contributes to generated archive bytes.
 * @param {import('./shared.js').NoteRecord} record Current record whose explicit archive material is needed.
 * @returns {import('./shared.js').ArchivedProjection} Independent archive material, including a copied tag list.
 */
export function archiveProjection(record) {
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
    return record.content
  return [
    record.collectedTitle,
    record.description,
    record.siteName,
    record.author,
    record.content,
  ].filter(Boolean).join('\n\n')
}

/** Exclude the leading YAML block from classification and freshness.
 * @param {string} content Selected classifier material.
 * @returns {string} Prose eligible for the model.
 */
function tagProse(content) {
  return content.replace(frontMatter, '')
}

/** Preview only files with enough material for the single-file classifier.
 * @param {import('./shared.js').NoteRecord} record Live document or bookmark.
 * @returns {boolean} Whether a request could include nonblank prose.
 */
export function hasTagText(record) {
  return Boolean(tagProse(record.kind === 'link' ? resourceTagText(record) : record.content).trim())
}

/** Check URL identity without letting unrelated invalid inbox entries prevent a capture.
 * @param {string|null|undefined} value Pending or indexed address.
 * @param {string} url Normalized target URL.
 * @returns {boolean} Whether this is the same resource address.
 */
function matchesLink(value, url) {
  try {
    return Boolean(value && (value === url || normalizeLink(value) === url))
  }
  catch { return false }
}

/** Compare original and validated redirect URLs using the intake normalization rules.
 * @param {import('./shared.js').StoredRecord} record Indexed bookmark candidate.
 * @param {string} url Already normalized input or redirect URL.
 * @returns {boolean} Whether either stored URL identifies the same bookmark.
 */
function matchesResource(record, url) {
  return record.kind === 'link' && (matchesLink(record.url, url) || matchesLink(record.resolvedUrl, url))
}

/** Repeated intake acknowledges a durable bookmark without fetching again.
 * @param {Workspace} workspace Guarded archive reader.
 * @param {import('./shared.js').StoredRecord} owner Direct or redirected URL identity.
 * @returns {Promise<{record:import('./shared.js').StoredRecord,changed:false}>} Existing durable bookmark.
 * @throws {WorkspaceError} Do not consume the line when its saved copy is missing or interrupted.
 */
async function duplicateBookmark(workspace, owner) {
  /** Verify current ownership before acknowledging a duplicate, including redirects.
   * @type {string|null} */
  const existing = owner.archivePath ? await workspace.read(owner.archivePath) : null
  if (existing === null)
    throw new WorkspaceError('已收藏链接的归档缺失，来源已保留', 409)
  workspace.archiveRange(owner, existing)
  return { record: owner, changed: false }
}

/** Identify classification input without treating filename-only article renames as new text.
 * @param {string} content Exact marker-free source body.
 * @param {string | null} collectedContent Last successfully collected public body for the current URL.
 * @returns {string} Digest of both text inputs used by classification.
 */
export function tagDigest(content, collectedContent) {
  return hash(JSON.stringify([tagProse(content), collectedContent]))
}

/** Keep read-only and persisted views of manually edited archives in agreement.
 * @param {Workspace} workspace Owner and archive validators.
 * @param {import('./shared.js').StoredRecord} stored Last indexed revision.
 * @param {string} raw Current archive bytes.
 * @param {import('./taxonomy.js').Taxonomy} taxonomy Validated dictionary for the scan.
 * @param {number} mtimeMs Modification time observed during the guarded read.
 * @returns {import('./shared.js').StoredRecord} Current material with an independent first archive date.
 */
function projectArchive(workspace, stored, raw, taxonomy, mtimeMs) {
  /** A dictionary-only change must not advance the modification date.
   * @type {import('./shared.js').StoredRecord} */
  const current = workspace.bookmarkMaterial(stored, raw, taxonomy)
  if (current.revision !== stored.revision)
    current.updatedAt = dayjs(mtimeMs).toISOString()
  return current
}

/** Exclude internal freshness and frozen archive material from a public record.
 * @param {import('./shared.js').StoredRecord} record Persisted record containing independent stage metadata.
 * @returns {import('./shared.js').NoteRecord} Readonly public record without private stage bookkeeping.
 */
function toPublic(record) {
  /** Public projection omitting private index fields and obsolete completion metadata.
   * @type {import('./shared.js').NoteRecord} */
  const {
    hash: _hash, taggedHash: _taggedHash, generatedTags: _generatedTags, archived: _archived,
    done: _done, due: _due, completedAt: _completedAt, completionKnown: _completionKnown,
    ...dto
  } = record
  if (record.kind === 'note')
    dto.date = noteDate(articleMetadata(record.content).created, record.date)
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
      const directory of [
        '.lazynote', '.lazynote/history', 'notes', 'links',
        'assets', 'config', 'config/prompts',
      ]) {
      /** Safe absolute directory location checked for traversal and symbolic-link components.
 * @type {string} */
      const path = await this.safePath(directory)
      await mkdir(path, { recursive: true })
    }
    /** Per-template initialization outcomes without overwriting existing bytes.
     * @type {{created: string[]; existing: string[]}} */
    const report = { created: [], existing: [] }
    /** Preserve the calendar of an existing index when adding its first settings file.
     * @type {string} */
    const initialZone = await this.read('config/settings.yml') === null
      ? (await this.state()).timeZone
      : dayjs.tz.guess()
    for (/** User-project entry or configuration created only when absent.
     * @type {[string,string]} */
      const [file, content] of Object.entries(workspaceTemplates(initialZone))) {
      /** Reject linked paths before attempting exclusive creation.
       * @type {string} */
      const path = await this.safePath(file)
      try {
        await writeFile(path, content, { flag: 'wx', mode: 0o600 })
        report.created.push(file)
      }
      catch (/** Entry-creation failure; an already-existing fixed entry is left untouched.
 * @type {unknown} */
        error) {
        if ((/** @type {NodeJS.ErrnoException} */ (error)).code !== 'EEXIST')
          throw error
        if (!(await lstat(path)).isFile())
          throw new WorkspaceError(`工作区入口必须是普通文件：${file}`)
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
 * @param {{mtimeMs?:number}} [file] Receive the guarded leaf's modification time when reading live content.
 * @returns {Promise<string>} Absolute path contained within the workspace and free of existing symlink components.
 * @throws {Error} Rejects root access, traversal outside the workspace, or symbolic-link components.
 */
  async safePath(path, file) {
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
    /** Private migration backups intentionally mirror .lazynote/state.json inside their own tree.
     * @type {boolean} */
    const contentPath = !rel.startsWith(`.lazynote${sep}`)
    for (/** Next path component appended before the symlink inspection.
 * @type {string} */
      const segment of rel.split(sep)) {
      current = join(current, segment)
      try {
        /** Reuse the inspected attributes only after rejecting links, never those of a parent directory.
         * @type {import('node:fs').Stats} */
        const stats = await lstat(current)
        if (stats.isSymbolicLink())
          throw new WorkspaceError('内容路径不能使用符号链接')
        if (contentPath && current !== absolute && stats.isDirectory() && await isWorkspaceRoot(current))
          throw new WorkspaceError('内容路径不能跨越嵌套工作区')
        if (file && current === absolute)
          file.mtimeMs = stats.mtimeMs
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
 * @param {{mtimeMs?:number}} [file] Receive the last modification time for a successful read.
 * @returns {Promise<string | null>} UTF-8 file contents, or null when the file does not exist.
 * @throws {Error} Propagates unsafe paths and read failures other than missing files.
 */
  async read(path, file) {
    try {
      if (file)
        file.mtimeMs = undefined
      /** A file missing at inspection is not eligible for this scan, even if it appears during the read.
       * @type {string} */
      const absolute = await this.safePath(path, file)
      if (file && file.mtimeMs === undefined)
        return null
      return await readFile(absolute, 'utf8')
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
 * @param {string|null} content Exact UTF-8 contents, or null to roll back an exclusive creation.
 * @param {string|null} [expected] Require these exact bytes after staging, or null for exclusive creation.
 * @returns {Promise<void>} Resolves after atomic replacement and temporary-file cleanup.
 * @throws {WorkspaceError} An editor changed the destination while the replacement was being prepared.
 */
  async atomic(path, content, expected) {
    /** Validated absolute destination for the atomic content replacement.
 * @type {string} */
    const destination = await this.safePath(path)
    if (content === null && typeof expected !== 'string')
      throw new WorkspaceError('移除文件前必须核对原内容')
    /** Only a replacement needs a staged sibling. Never unlink an unverified destination.
     * @type {string|null} */
    let temporary = content === null ? null : `${destination}.tmp-${randomUUID()}`
    try {
      if (temporary) {
        await mkdir(dirname(destination), { recursive: true })
        await writeFile(temporary, content, { flag: 'wx', mode: 0o600 })
        if (expected !== undefined)
          await this.safePath(path)
      }
      if (expected !== undefined) {
        /** Compare raw bytes, not UTF-8 decoded with replacement characters.
         * @type {boolean} */
        let matches = false
        try {
          if (expected === null) {
            // Unlike rename, link cannot overwrite a file created during the save.
            await link(temporary, destination)
            return
          }
          matches = Buffer.from(expected).equals(await readFile(destination))
        }
        catch (error) {
          if (expected === null ? error.code !== 'EEXIST' : !isMissing(error))
            throw error
        }
        if (!matches)
          throw new WorkspaceError('文件已被修改。请保留输入，重新载入后再核对。', 409)
      }
      if (temporary) {
        await rename(temporary, destination)
        temporary = null
      }
      else {
        await unlink(destination)
      }
    }
    finally {
      if (temporary)
        await rm(temporary, { force: true })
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
 * @param {string} [settingsOverride] Validated replacement settings during migration.
 * @returns {Promise<import('./shared.js').State>} Current workspace index.
 * @throws {Error} Reports corrupt JSON or unsupported persisted index structure as HTTP 500.
 */
  async state(settingsOverride) {
    /** Independent index and editing preferences, neither of which is required on first read.
     * @type {[string|null,string|null]} */
    const [raw, settings] = await Promise.all([this.read('.lazynote/state.json'), settingsOverride ?? this.read('config/settings.yml')])
    if (!raw) {
      return {
        version: 2,
        timeZone: parseSettings(settings).timeZone,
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
    if (settings !== null)
      state.timeZone = parseSettings(settings, state.timeZone).timeZone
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
   * @param {string} raw Exact source Markdown.
   * @param {string} [revision] Complete source digest, if already computed during scanning.
   * @param {import('./taxonomy.js').Taxonomy} [taxonomy] Shared dictionary for this pass.
   * @returns {import('./shared.js').StoredRecord} Current material.
   */
  record(state, id, kind, source, raw, revision = hash(raw), taxonomy) {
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
    /** Marker-free source digest used for freshness and persistence.
     * @type {string} */
    const contentHash = content === raw ? revision : hash(content)
    /** Whether the authored content differs from the previous revision.
     * @type {boolean} */
    const changed = previous?.hash !== contentHash
    /** Keep all other authored fields in the unmodified Markdown.
     * @type {Record<string, unknown>} */
    const metadata = articleMetadata(content)
    return {
      id,
      kind,
      source,
      content,
      title: kind === 'note' && typeof metadata.title === 'string' && metadata.title.trim()
        ? metadata.title.trim()
        : kind === 'link' ? '' : basename(source).replace(/\.md$/i, ''),
      ...taxonomyFields(metadata, taxonomy),
      revision,
      sourceAvailable: true,
      createdAt: previous?.createdAt || now,
      updatedAt: changed || previous?.source !== source
        ? now
        : previous.updatedAt,
      date: previous?.date || localDate(now, state.timeZone),
      archivedAt: previous?.archivedAt || null,
      hash: contentHash,
      taggedHash: previous?.taggedHash || null,
      ...(previous?.generatedTags ? { generatedTags: previous.generatedTags } : {}),
      archived: previous?.archived || null,
      tagStatus: changed && previous?.taggedHash !== tagDigest(content, null) ? 'pending' : previous.tagStatus,
      tagError: changed ? null : previous.tagError,
      archiveStatus: previous?.archivedAt ? 'archived' : 'pending',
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
    const front = raw.match(frontMatter)
    /** Authored material begins immediately after the metadata.
     * @type {number} */
    const boundary = front?.[0].length ?? 0
    /** Exclude the generated separator line, preserving any further authored text.
     * @type {number} */
    const contentStart = boundary + (raw.startsWith('\r\n', boundary) ? 2 : raw[boundary] === '\n' ? 1 : 0)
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
   * @param {import('./taxonomy.js').Taxonomy} [taxonomy] Dictionary for this pass.
   * @returns {import('./shared.js').StoredRecord} Independent current bookmark material.
   */
  bookmarkMaterial(stored, raw, taxonomy) {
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
      revision: hash(raw),
      sourceAvailable: true,
    }
    Object.assign(current, taxonomyFields(metadata, taxonomy))
    if (isResourceType(metadata.resource_type))
      current.resourceType = metadata.resource_type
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

  /** Serialize a newly collected resource. Never interpret remote prose as file metadata.
   * @param {import('./shared.js').StoredRecord} record Bookmark owner.
   * @returns {string} Standalone Markdown.
   */
  render(record) {
    /** Explicitly allow only metadata produced by collection.
     * @type {string} */
    const header = yaml({
      title: record.collectedTitle,
      lazynote_generated: true,
      lazynote_id: record.id,
      tags: record.tags,
      date: record.date,
      source: record.source,
      url: record.url,
      resource_type: record.resourceType,
      description: record.description ?? null,
      site_name: record.siteName ?? null,
      author: record.author ?? null,
      resolved_url: record.resolvedUrl ?? null,
      metadata_status: record.metadataStatus,
      metadata_error: record.metadataError,
      collection_status: record.collectionStatus,
      collection_error: record.collectionError,
      tag_status: record.tagStatus,
      tag_error: record.tagError,
    })
    return `---\n${header}---\n\n<!-- lazynote:body -->\n${record.collectedContent ?? ''}\n<!-- lazynote:end -->\n`
  }
  /** Resolve only eligible paths; never discover arbitrary root files or unowned archives.
   * @param {string} file Explicit relative path or basename with optional extension.
   * @param {import('./shared.js').State} state Current ownership index.
   * @returns {Promise<{source:string,raw:string,id:string,archived:boolean}>} One safe source revision.
   * @throws {WorkspaceError} Reports ambiguous, unsupported, unsafe or conflicting sources.
   */
  async selected(file, state) {
    /** Only a leading ./ may qualify a root file as an explicit path.
     * @type {string} */
    const path = file.replace(/^\.\//, '')
    if (!path || /[\\\0]/.test(path) || /(?:^|\/)(?:\.|\/|$)/.test(path) || file.startsWith('-'))
      throw new WorkspaceError('必须指定工作区内的 Markdown 文件')
    /** Omitted extensions still select Markdown, never a similarly named non-document.
     * @type {string} */
    const name = /\.md$/i.test(path) ? path : `${path}.md`
    /** Bare basenames must be unique across all allowed trees.
     * @type {boolean} */
    const shorthand = !file.includes('/')
    /** Indexed owners are the only permitted archive inputs.
     * @type {import('./shared.js').StoredRecord[]} */
    const records = Object.values(state.records)
    /** Collect paths only; do not read content until the choice is unambiguous.
     * @type {string[]} */
    const matches = []
    if (!shorthand && name.startsWith('notes/'))
      matches.push(name)
    if (shorthand) {
      /** Do not resolve a shorthand against unrelated workspace files.
       * @type {import('./shared.js').OperationReport} */
      const scan = this.report()
      for await (/** Indexed tree candidate.
       * @type {string} */ const source of documentPaths(this, 'notes', scan)) {
        if (basename(source) === name)
          matches.push(source)
      }
    }
    for (/** Durable collection owner.
     * @type {import('./shared.js').StoredRecord} */ const record of records) {
      if (record.kind === 'link' && isBookmarkPath(record.archivePath)
        && (shorthand ? basename(record.archivePath) : record.archivePath) === name)
        matches.push(record.archivePath)
    }
    if (!matches.length)
      throw new WorkspaceError('未找到此命令支持的 Markdown 文件')
    if (matches.length > 1)
      throw new WorkspaceError(`文件名不唯一，请指定相对路径：\n${matches.sort().join('\n')}`, 409)
    /** Unambiguous path, guarded again when reading.
     * @type {string} */
    const [source] = matches
    /** Exact bytes for optimistic write checks.
     * @type {string|null} */
    const raw = await this.read(source)
    if (!raw?.trim())
      throw new WorkspaceError('指定的 Markdown 文件不存在或为空')
    /** A marker must agree with the path owner.
     * @type {string|undefined} */
    const marker = source.startsWith('notes/') ? sourceMarker(raw) : undefined
    /** Path owner before considering marker-free moves.
     * @type {import('./shared.js').StoredRecord|undefined} */
    const owner = records.find(/** Match archive paths only for archived records.
     * @param {import('./shared.js').StoredRecord} record Indexed content.
     * @returns {boolean} Whether it owns the selection.
     */ record => (record.archivePath ?? record.source) === source)
    if (owner && marker && marker !== owner.id)
      throw new WorkspaceError('文章标识与现有来源冲突', 409)
    if (owner)
      return { source, raw, id: owner.id, archived: Boolean(owner.archivePath) }
    /** Only potential moves need a full live comparison, never persist unrelated changes.
     * @type {string} */
    const revision = hash(raw)
    if (marker || records.some(/** A disappeared document could have moved here.
     * @param {import('./shared.js').StoredRecord} record Previous owner.
     * @returns {boolean} Whether the revision could represent a move.
     */ record => isLocalDocument(record) && record.revision === revision)) {
      /** Reuse the same one-to-one move and duplicate-marker rules as local reading.
       * @type {import('./shared.js').State} */
      const view = { ...state, records: { ...state.records } }
      await reconcileDocuments(this, view, await readTaxonomy(this))
      /** Accept only this exact revision.
       * @type {import('./shared.js').StoredRecord|undefined} */
      const found = Object.values(view.records).find(/** Select the live identity.
       * @param {import('./shared.js').StoredRecord} record Live record.
       * @returns {boolean} Whether this document was reconciled.
       */ record => isLocalDocument(record) && record.source === source && record.revision === revision)
      if (!found)
        throw new WorkspaceError('文章标识冲突或来源已变化', 409)
      return { source, raw, id: found.id, archived: false }
    }
    return { source, raw, id: documentId(source, state), archived: false }
  }

  /** Reconcile local notes under the shared write lock, without rewriting sources.
   * @param {{added:number,removed:number}} [changes] Optional counters for additions and removals within processed records.
   * @returns {Promise<import('./shared.js').OperationReport>} Local changes and per-document failures.
   */
  async syncDocuments(changes) {
    return this.lock('write', /** Persist one complete local view only when it changed.
     * @returns {Promise<import('./shared.js').OperationReport>} Scan outcomes.
     */ async () => {
        /** Latest index, including unrelated archives.
         * @type {import('./shared.js').State} */
        const state = await this.state()
        /** Document changes only; no archive or collection work.
         * @type {import('./shared.js').OperationReport} */
        const report = await reconcileDocuments(this, state, await readTaxonomy(this), changes)
        if (report.processed)
          await this.saveState(state)
        return report
      })
  }

  /** Read current local content without touching the inbox or model configuration.
   * @param {{strict?:boolean,taxonomy?:import('./taxonomy.js').Taxonomy}} [options] Reject partial scans for governance and reuse its validated dictionary.
   * @returns {Promise<{records:import('./shared.js').NoteRecord[],timeZone:string,taxonomy:import('./taxonomy.js').Taxonomy}>} Live records with the vocabulary used for this pass.
   */
  async liveRecords(options = {}) {
    /** Persisted index may contain entries from older versions that are not supported for browsing.
     * @type {import('./shared.js').State} */
    const state = await this.state()
    /** Eligible tracked records, refreshed only in memory.
     * @type {import('./shared.js').NoteRecord[]} */
    const records = []
    /** Use one shared dictionary for live documents and already-owned archives.
     * @type {import('./taxonomy.js').Taxonomy} */
    const taxonomy = options.taxonomy ?? await readTaxonomy(this)
    /** The reader can omit conflicted sources; a bulk edit must not silently miss them.
     * @type {import('./shared.js').OperationReport} */
    const scan = await reconcileDocuments(this, state, taxonomy)
    if (options.strict && scan.failed)
      throw new WorkspaceError(`文稿扫描冲突：${scan.errors[0].title}，请检查来源后重新预览`, 409)
    /** Only current archive bytes can change their last modification time.
     * @type {{mtimeMs?:number}} */
    const file = {}
    for (/** Indexed record; unsupported kinds remain untouched on disk.
     * @type {import('./shared.js').StoredRecord} */
      const stored of Object.values(state.records)) {
      if (isLocalDocument(stored)) {
        if (stored.sourceAvailable)
          records.push(toPublic(stored))
        continue
      }
      if (stored.kind !== 'link' || !isBookmarkPath(stored.archivePath))
        continue
      /** Current tracked material; this copy is never persisted by GET.
       * @type {import('./shared.js').StoredRecord}
       */
      let current = { ...stored, sourceAvailable: false }
      if (stored.archivePath) {
        /** Only this already-owned archive is read; no root discovery.
         * @type {string | null}
         */
        const raw = await this.read(stored.archivePath, file)
        if (raw !== null)
          current = projectArchive(this, stored, raw, taxonomy, file.mtimeMs)
      }
      records.push(toPublic(current))
    }
    records.sort(/** Handle the selected workflow values.
 * @param {import('./shared.js').NoteRecord} a Selected a value.
 * @param {import('./shared.js').NoteRecord} b Selected b value.
 * @returns {number} Operation result.
 */
      (a, b) => b.createdAt.localeCompare(a.createdAt),
    )
    return { records, timeZone: state.timeZone, taxonomy }
  }

  /** Read indexed content without consuming intake files or changing the workspace.
   * @returns {Promise<import('./shared.js').WorkspaceSnapshot>} Readonly view.
   */
  async snapshot() {
    /** Only the interactive view needs a model availability indicator.
     * @type {Pick<import('./shared.js').WorkspaceSnapshot,'records'|'timeZone'>} */
    const { records, timeZone } = await this.liveRecords()
    /** Current model configuration status.
     * @type {boolean} */
    let modelConfigured = false
    try {
      modelConfigured = await readModelConfig(this) !== null
    }
    catch { /* Explicit operations expose configuration errors. */ }
    return {
      records,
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
      timeZone,
      modelConfigured,
    }
  }

  /** Choose an unused title without ever claiming a previously owned path.
   * @param {import('./shared.js').State} state Current ownership index under the write lock.
   * @param {string} directory Destination directory.
   * @param {string} stem Portable display name without extension.
   * @returns {Promise<string>} Relative filename; creation must still be exclusive.
   */
  async bookmarkPath(state, directory, stem) {
    /** A missing file can still have an owner.
     * @type {Set<string|null>} */
    const reserved = new Set(Object.values(state.records).map(/** Indexed path.
     * @param {import('./shared.js').StoredRecord} item Owner.
     * @returns {string|null} Claimed destination.
     */ item => item.archivePath))
    for (/** First occurrence has no suffix.
     * @type {number} */ let number = 1; ; number++) {
      /** Unsuffixed or numbered file.
       * @type {string} */
      const path = directory + '/' + stem + (number === 1 ? '' : '-' + number) + '.md'
      if (!reserved.has(path) && !await lstat(await this.safePath(path), { throwIfNoEntry: false }))
        return path
    }
  }

  /** Store a bookmark independently of optional network results. Never retry an existing URL.
   * @param {string} url Normalized URL.
   * @param {string} expected Exact inbox revision.
   * @returns {Promise<{record:import('./shared.js').StoredRecord,changed:boolean}>} Durable owner.
   */
  async saveBookmark(url, expected) {
    /** Captured index used to reject concurrent commits.
     * @type {import('./shared.js').State} */
    const state = await this.state()
    /** Existing identity, including metadata-only and partially enriched bookmarks.
     * @type {import('./shared.js').StoredRecord|undefined} */
    const stored = Object.values(state.records).find(/** Match either durable URL identity.
     * @param {import('./shared.js').StoredRecord} item Indexed bookmark.
     * @returns {boolean} Whether the URL is already indexed.
     */ item => matchesResource(item, url),
    )
    if (stored)
      return duplicateBookmark(this, stored)
    /** The collection date belongs to intake, not a later archive run.
     * @type {import('./shared.js').StoredRecord} */
    const candidate = this.record(state, randomUUID(), 'link', 'links.md', '')
    candidate.url = url
    candidate.title = url
    candidate.resourceType = 'unknown'
    candidate.metadataStatus = 'error'
    candidate.metadataError = '未获取公开元信息'
    candidate.collectionStatus = 'none'
    if (this.services.collector) {
      /** A failed public fetch cannot cancel the local bookmark.
       * @type {import('./shared.js').CollectedResource|null} */
      let collected = null
      try {
        collected = await this.services.collector(url)
      }
      catch (error) { candidate.metadataError = message(error) }
      if (collected) {
        candidate.resolvedUrl = normalizeLink(collected.url)
        candidate.resourceType = collected.resourceType
        candidate.metadataStatus = collected.metadataError ? 'error' : 'saved'
        candidate.metadataError = collected.metadataError
        candidate.collectedTitle = collected.title || null
        candidate.title = candidate.collectedTitle || url
        candidate.description = collected.description
        candidate.siteName = collected.siteName
        candidate.author = collected.author
        if (candidate.resourceType === 'article') {
          candidate.collectedContent = !collected.collectionError && collected.content?.trim() ? collected.content : null
          candidate.collectionStatus = candidate.collectedContent ? 'saved' : 'error'
          candidate.collectionError = candidate.collectedContent ? null : collected.collectionError || '公开文章正文不可用'
        }
      }
    }
    return this.lock('write', /** Resolve redirects and names against the latest ownership map.
     * @returns {Promise<{record:import('./shared.js').StoredRecord,changed:boolean}>} Commit result.
     */ async () => {
      if (await this.read('links.md') !== expected)
        throw new WorkspaceError('链接源文件发生变化，结果未提交', 409)
      /** Current durable URL identities, including redirect aliases.
       * @type {import('./shared.js').State} */
      const current = await this.state()
      /** An earlier line or concurrent command may already own this URL.
       * @type {import('./shared.js').StoredRecord|undefined} */
      const owner = Object.values(current.records).find(/** Match original or verified final address.
       * @param {import('./shared.js').StoredRecord} item Indexed owner.
       * @returns {boolean} Whether both identify one resource.
       */ item => matchesResource(item, url) || Boolean(candidate.resolvedUrl && matchesResource(item, candidate.resolvedUrl)))
      if (owner)
        return duplicateBookmark(this, owner)
      /** Keep file names portable even without a public title.
       * @type {string} */
      const stem = (candidate.collectedTitle || new URL(url).hostname).replace(/[<>:"/\\|?*\p{Cc}]/gu, '-').trim().slice(0, 60).replace(/^\.+|[. ]+$/g, '') || '收藏'
      candidate.archivePath = await this.bookmarkPath(current, 'links', stem)
      candidate.archived = archiveProjection(candidate)
      /** Only a valid, unambiguous envelope can be persisted.
       * @type {string} */
      const output = this.render(candidate)
      this.archiveRange(candidate, output)
      candidate.revision = hash(output)
      await this.atomic(candidate.archivePath, output, null)
      try {
        current.records[candidate.id] = candidate
        await this.saveState(current)
      }
      catch (error) {
        if (await this.read(candidate.archivePath) === output)
          await this.atomic(candidate.archivePath, null, output)
        throw error
      }
      return { record: candidate, changed: true }
    })
  }

  /** Save only URLs explicitly present in the inbox.
   * @returns {Promise<import('./shared.js').OperationReport>} Saved, duplicate and invalid inputs.
   */
  async link() {
    return this.lock('link', /** Keep source-order processing exclusive across link invocations.
     * @returns {Promise<import('./shared.js').OperationReport>} Complete selected workflow outcomes.
     */ async () => {
      /** Independent failures never roll back prior bookmarks.
       * @type {import('./shared.js').OperationReport} */
        const report = this.report()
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
            /** Only remove an input after its bookmark is durable.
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
            /** A rejected URL can contain credentials; locate the line without echoing its bytes.
             * @type {string} */
            const source = `links.md:${index + 1}`
            this.failure(report, source, source, error)
            offset = expected.indexOf(raw, offset) + raw.length
          }
        }
        return report
      })
  }

  /** Apply one classification to a private candidate, retaining authored terms from the current file only.
   * @param {import('./shared.js').StoredRecord} record Staged record, never an indexed object.
   * @param {string} content Current article prose or public resource material.
   * @param {Record<string,unknown>} metadata Current outer header, never historical tags.
   * @param {import('./taxonomy.js').Taxonomy} taxonomy Validated vocabulary for the whole classification.
   * @returns {Promise<void>} Updates only unlocked taxonomy fields and generated-topic ownership.
   * @throws {WorkspaceError} No usable source or classifier.
   */
  async generateClassification(record, content, metadata, taxonomy) {
    if (!this.services.tagger)
      throw new WorkspaceError('模型 API 未配置，请检查工作区 config/models.yml 和 .env')
    /** Normalize current manual spellings against the same vocabulary as this generation.
     * @type {import('./taxonomy.js').TaxonomyIndex} */
    const index = taxonomyIndex(taxonomy)
    /** A missing file uses the same preference as a new workspace.
     * @type {string|undefined} */
    const prompt = await this.read('config/prompts/taxonomy.md') ?? undefined
    /** Only a human or collected title is evidence, never a fallback path or URL.
     * @type {string} */
    const title = record.kind === 'link' ? record.collectedTitle ?? '' : typeof metadata.title === 'string' ? metadata.title : ''
    /** Only the prose reviewed for classification may be sent.
     * @type {string} */
    const prose = tagProse(content)
    if (!prose.trim())
      throw new WorkspaceError('请先补充正文或公开简介，再运行 tag')
    /** The model sees no path, previous terms, identity, or custom metadata.
     * @type {import('./shared.js').Classification|string[]} */
    const result = await this.services.tagger({ title, content: prose }, {
      taxonomy, prompt, tagsLocked: record.tagsLocked,
    })
    /** Generated spellings are replaceable, unlike terms authored in the same header.
     * @type {Set<string>} */
    const previous = new Set(record.generatedTags?.map(/** A later alias assignment need not turn an old suggestion into a manual topic.
     * @param {string} value Spelling at the last successful generation.
     * @returns {string} Current canonical lookup key.
     */ value => termKey(index.tags.get(termKey(value))?.name ?? value)))
    /** Manual tags are never truncated or restored from an old record.
     * @type {Map<string,string>} */
    const manual = new Map()
    for (/** Current term, including previously generated ones still present.
     * @type {string} */ const tag of record.tags) {
      /** Canonicalize an explicit alias even on first classification.
       * @type {string} */
      const name = index.tags.get(termKey(tag))?.name ?? tag
      if (!previous.has(termKey(name)))
        manual.set(termKey(name), name)
    }
    /** Remove only model-owned topics when the next revision is tagged.
     * @type {Map<string,string>} */
    const merged = new Map()
    record.generatedTags = []
    for (/** Validated model topic, in order of relevance.
     * @type {string} */ const tag of Array.isArray(result) ? result : result.tags) {
      /** Only confirmed aliases are equivalent.
       * @type {string} */
      const name = index.tags.get(termKey(tag))?.name ?? tag.trim()
      /** Preserve a manual spelling when the provider repeats the same topic.
       * @type {string} */
      const key = termKey(name)
      if (!key || merged.has(key))
        continue
      merged.set(key, manual.get(key) ?? name)
      if (!manual.has(key))
        record.generatedTags.push(name)
      if (merged.size === 5)
        break
    }
    if (!merged.size)
      throw new WorkspaceError('模型未返回有效标签')
    for (/** Remaining manual terms keep their relative order.
     * @type {[string,string]} */ const [key, name] of manual)
      merged.set(key, name)
    record.tags = [...merged.values()]
  }

  /** Prepare portable metadata on a private candidate; commit only after checking its source.
   * @param {import('./shared.js').StoredRecord} record Staged note or bookmark.
   * @param {string} raw Complete current Markdown.
   * @param {string} timeZone Workspace calendar.
   * @param {import('./taxonomy.js').Taxonomy} taxonomy Same vocabulary used to resolve manual terms.
   * @returns {Promise<string>} Proposed portable Markdown.
   */
  async classify(record, raw, timeZone, taxonomy) {
    /** Only the selected material contributes to classifier freshness.
     * @type {string} */
    const content = record.kind === 'link' ? resourceTagText(record) : record.content
    /** Validate metadata before sharing any prose; a broken header might conceal locks or private values.
     * @type {Record<string,unknown>} */
    const metadata = articleMetadata(raw)
    if (startsFrontMatter.test(raw) && !Object.keys(metadata).length)
      withArticleMetadata(raw, {})
    await this.generateClassification(record, content, metadata, taxonomy)
    /** Calendar date of the successful update.
     * @type {string} */
    const today = localDate(this.now(), timeZone)
    /** Locked fields are not even reserialized from the normalized index values.
     * @type {string} */
    const next = withArticleMetadata(raw, {
      title: record.kind === 'link' ? record.collectedTitle : metadata.title ?? record.title,
      created: metadata.created ?? localDate(record.createdAt, timeZone),
      updated: today,
      tags: record.tags,
      ...(record.kind === 'link' ? { tag_status: 'tagged', tag_error: null } : {}),
    })
    record.tagStatus = 'tagged'
    record.tagError = null
    return next
  }

  /** Process changed prose only. Manual tag always bypasses this freshness check.
   * @returns {Promise<import('./shared.js').OperationReport>} Aggregated per-file outcomes.
   */
  async autoTag() {
    /** Unpersisted note scan also covers newly written files.
     * @type {import('./shared.js').State} */
    const state = await this.state()
    /** Shared topic dictionary for projecting edited sources.
     * @type {import('./taxonomy.js').Taxonomy} */
    const taxonomy = await readTaxonomy(this)
    /** Scan errors are reported by archive and document reconciliation.
     * @type {import('./shared.js').OperationReport} */
    const report = this.report()
    await reconcileDocuments(this, state, taxonomy)
    for (/** Visible sources with an independently tracked revision.
     * @type {import('./shared.js').StoredRecord} */ const stored of Object.values(state.records)) {
      if (!(isLocalDocument(stored) && stored.sourceAvailable) && !(stored.kind === 'link' && isBookmarkPath(stored.archivePath)))
        continue
      /** Actual owned content, never the inbox.
       * @type {string} */
      const path = stored.archivePath ?? stored.source
      try {
        /** Read the current bookmark body before deciding if it changed.
         * @type {import('./shared.js').StoredRecord} */
        const record = stored.kind === 'link' ? this.bookmarkMaterial(stored, await this.read(path) ?? '', taxonomy) : stored
        /** Digest matches exactly the prose submitted, not the mutable header.
         * @type {string} */
        const content = record.kind === 'link' ? resourceTagText(record) : record.content
        if (record.tagsLocked || !hasTagText(record) || record.taggedHash === tagDigest(content, null)) {
          report.skipped++
          continue
        }
        /** Revalidate the selected file immediately before sending it.
         * @type {import('./shared.js').OperationReport} */
        const result = await this.tag(path, record)
        report.processed += result.processed
        report.skipped += result.skipped
        report.failed += result.failed
        report.errors.push(...result.errors)
      }
      catch (error) { this.failure(report, stored.id, path, error) }
    }
    return report
  }

  /** Classify exactly one authored file, even when previously tagged.
   * @param {string} file Relative source path or unique Markdown basename.
   * @param {{id:string,revision:string}} [expected] Approved identity and exact bytes for a queued batch item.
   * @returns {Promise<import('./shared.js').OperationReport>} Single-file result.
   * @throws {WorkspaceError} The file cannot be selected or changed since its batch preview.
   */
  async tag(file, expected) {
    /** Resolve and reject invalid requests without creating private storage or holding a lock during scans.
     * @type {import('./shared.js').State} */
    const initial = await this.state()
    /** Stable selection for both tagging phases.
     * @type {Awaited<ReturnType<Workspace['selected']>>} */
    const selected = await this.selected(file, initial)
    return this.lock('tag', /** Do not alter the original, even its identity marker, before success.
     * @returns {Promise<import('./shared.js').OperationReport>} One selected outcome.
     */ async () => {
        /** Per-file report also used for a fully locked skip.
         * @type {import('./shared.js').OperationReport} */
        const report = this.report()
        /** The current outer archive header takes precedence over the original embedded one.
         * @type {import('./shared.js').StoredRecord|undefined} */
        const owner = initial.records[selected.id]
        /** Resolve even locked spellings for the index, never for rewriting protected fields.
         * @type {import('./taxonomy.js').Taxonomy} */
        const taxonomy = await readTaxonomy(this)
        /** Work on an independent candidate outside the short write lock.
         * @type {import('./shared.js').StoredRecord} */
        const record = !selected.archived
          ? this.record(initial, selected.id, 'note', selected.source, selected.raw, undefined, taxonomy)
          : this.bookmarkMaterial(owner, selected.raw, taxonomy)
        if (expected && (selected.id !== expected.id || record.revision !== expected.revision))
          throw new WorkspaceError('预览后来源发生变化，未发送，请核对文件后重试', 409)
        if (record.tagsLocked || articleMetadata(selected.raw).ai === false || aiExcluded(selected.source, await readAiExclusions(this))) {
          report.skipped++
          return report
        }
        try {
          if (await this.read(selected.source) !== selected.raw)
            throw new WorkspaceError('打标签前来源发生变化，请重新运行', 409)
          /** Apply metadata without changing authored prose.
           * @type {string} */
          const next = await this.classify(record, selected.raw, initial.timeZone, taxonomy)
          await this.lock('write', /** Reject any intervening editor or index change.
           * @returns {Promise<void>} Publishes the checked revision and metadata.
           */ async () => {
              /** Preserve independent operations that finished during generation.
               * @type {import('./shared.js').State} */
              const state = await this.state()
              if (!XEUtils.isEqual(state.records[record.id], owner) || await this.read(selected.source) !== selected.raw)
                throw new WorkspaceError('打标签期间来源或索引发生变化，本次结果未覆盖新内容', 409)
              if (next !== selected.raw) {
                await this.preserve(record.id, selected.raw)
                await this.replaceSource(selected.source, selected.raw, next)
                record.revision = hash(next)
                record.updatedAt = this.now().toISOString()
                if (!selected.archived) {
                  record.content = stripMarker(next)
                  record.hash = hash(record.content)
                }
              }
              record.taggedHash = tagDigest(record.kind === 'link' ? resourceTagText(record) : record.content, null)
              if (record.archivePath)
                record.archived = archiveProjection(record)
              state.records[record.id] = record
              await this.saveState(state)
              report.processed++
            })
        }
        catch (error) { this.failure(report, record.id, record.title, error) }
        return report
      })
  }

  /** Reconcile current content, then move root notes and bookmarks into their respective months.
   * @returns {Promise<import('./shared.js').OperationReport>} Refresh outcomes.
   */
  async archive() {
    if (!await isWorkspaceRoot(this.root))
      throw new WorkspaceError('未找到工作区，请先运行 lazynote init')
    return this.lock('write', /** Handle the selected workflow values.
 * @returns {Promise<import('./shared.js').OperationReport>} Operation result.
 */
      async () => {
      /** Current state value.
 * @type {import('./shared.js').State}
 */
        const state = await this.state()
        /** Scan before moving so new notes have durable identities even without AI.
         * @type {import('./shared.js').OperationReport} */
        const report = this.report()
        /** All owned archives use the same validated vocabulary.
         * @type {import('./taxonomy.js').Taxonomy} */
        const taxonomy = await readTaxonomy(this)
        /** Persist the scan independently from the individual move transactions.
         * @type {import('./shared.js').OperationReport} */
        const scan = await reconcileDocuments(this, state, taxonomy)
        report.failed += scan.failed
        report.errors.push(...scan.errors)
        if (scan.processed)
          await this.saveState(state)
        /** Reuse a single inbound-link index during all moves.
         * @type {ReturnType<typeof archiveReferences>} */
        const references = archiveReferences(state)
        await archiveNotes(this, state, report, references)
        /** Reuse the guarded leaf's modification date when a local revision changed.
         * @type {{mtimeMs?:number}} */
        const file = {}
        for (/** Current stored value.
 * @type {import('./shared.js').StoredRecord}
 */
          const stored of Object.values(state.records)) {
          if (stored.kind !== 'link' || !isBookmarkPath(stored.archivePath))
            continue
          try {
          /** Current raw value.
 * @type {string | null}
 */
            const raw = await this.read(stored.archivePath, file)
            if (raw === null)
              throw new WorkspaceError(`归档文件缺失：${stored.archivePath}`, 409)
            /** Archive refresh reconciles the index, never reserializes an author's current file.
             * @type {import('./shared.js').StoredRecord} */
            const candidate = projectArchive(this, stored, raw, taxonomy, file.mtimeMs)
            if (dirname(stored.archivePath) === 'links') {
              /** Resolve collisions without replacing any existing month entry.
               * @type {string} */
              const destination = await this.bookmarkPath(state, 'links/' + dayjs(stored.date).format('YYYY/MM'), basename(stored.archivePath, '.md'))
              /** Preserve attachment targets and exclusions as the path changes.
               * @type {string} */
              const output = await archiveContent(this, stored.archivePath, destination, raw)
              /** Source ownership is checked again by moveDocument before removal.
               * @type {import('./shared.js').StoredRecord} */
              const moved = output === raw ? candidate : this.bookmarkMaterial(candidate, output, taxonomy)
              if (output !== raw && candidate.tagStatus === 'tagged') {
                moved.tagStatus = 'tagged'
                moved.taggedHash = tagDigest(resourceTagText(moved), null)
              }
              moved.archivePath = destination
              moved.archivedAt = this.now().toISOString()
              moved.archiveStatus = 'archived'
              moved.archiveError = null
              moved.archived = archiveProjection(moved)
              await moveDocument(this, state, moved, destination, output, raw, references)
            }
            else {
              candidate.archived = archiveProjection(candidate)
              candidate.archiveStatus = 'archived'
              candidate.archiveError = null
              if (XEUtils.isEqual(candidate, stored)) {
                report.skipped++
                continue
              }
              if (await this.read(stored.archivePath) !== raw)
                throw new WorkspaceError('归档文件发生变化，未更新', 409)
              state.records[candidate.id] = candidate
              await this.saveState(state)
            }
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
