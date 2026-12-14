import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'
import lockfile from 'proper-lockfile'
import XEUtils from 'xe-utils'
import { isMap, parseDocument, parse as parseYaml, stringify as yaml } from 'yaml'
import { readModelConfig } from './models.js'
import { parseSettings } from './settings.js'
import { readTaxonomy, taxonomyFields, taxonomyIndex, termKey } from './taxonomy.js'
import { workspaceTemplates } from './templates.js'
import { normalizeLink, relocateReferences } from './workflow.js'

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

/** Read the same unambiguous source identity during explicit selection and local discovery.
 * @param {string} raw Unmodified Markdown.
 * @returns {string|undefined} Optional authored marker UUID.
 * @throws {WorkspaceError} A file cannot claim multiple identities.
 */
export function sourceMarker(raw) {
  /** Stop at the second marker even for a malformed file containing many.
   * @type {(RegExpExecArray|undefined)[]} */
  const [first, duplicate] = raw.matchAll(/<!-- lazynote:([a-f0-9-]{36}) -->/g)
  if (duplicate)
    throw new WorkspaceError('文章包含重复标识')
  return first?.[1]
}

/** Remove article identity comments without changing authored prose.
 * @param {string} text Source Markdown that may contain a LazyNote identity comment.
 * @returns {string} Marker-free Markdown.
 */
function stripMarker(text) {
  return text.replace(/\n<!-- lazynote:[a-f0-9-]{36} -->(?:\r?\n)?$/, '').replace(/<!-- lazynote:[a-f0-9-]{36} -->/g, '')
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
export function articleMetadata(content) {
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
export function withArticleMetadata(raw, values) {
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
    category: record.category,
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
    return ''
  return [
    record.collectedTitle,
    record.description,
    record.siteName,
    record.author,
  ].filter(Boolean).join('\n\n')
}

/** Exclude a leading YAML block, including an original header inside an archived blog.
 * @param {string} content Selected classifier material.
 * @returns {string} Prose eligible for the model.
 */
function tagProse(content) {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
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

/** Intake may acknowledge an existing archive but only explicit retry can classify its local bytes.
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
  if (owner.archiveStatus === 'pending')
    throw new WorkspaceError('收藏归档未完成，来源已保留，请先运行 lazynote archive', 409)
  workspace.archiveRange(owner, existing)
  return { record: owner, changed: false }
}

/** Identify classification input without treating filename-only article renames as new text.
 * @param {string} content Exact marker-free source body.
 * @param {string | null} collectedContent Last successfully collected public body for the current URL.
 * @returns {string} Digest of both text inputs used by classification.
 */
export function tagDigest(content, collectedContent) {
  return hash(JSON.stringify([content, collectedContent]))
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
  const current = stored.kind === 'article'
    ? workspace.articleMaterial(stored, raw, taxonomy)
    : workspace.bookmarkMaterial(stored, raw, taxonomy)
  if (current.revision !== stored.revision)
    current.updatedAt = new Date(mtimeMs).toISOString()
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
    resourceTypeOverride: _resourceTypeOverride, pendingArchiveRevision: _pendingArchiveRevision,
    done: _done, due: _due, completedAt: _completedAt, completionKnown: _completionKnown,
    ...dto
  } = record
  return dto
}

/** Discover ordinary Markdown under a selected workspace tree without following links.
 * @param {Workspace} workspace Root and path guards.
 * @param {string} directory Slash-separated workspace-relative directory.
 * @param {import('./shared.js').OperationReport} report Unsafe or inaccessible subtrees.
 * @returns {AsyncGenerator<string>} Workspace-relative Markdown paths.
 */
export async function* documentPaths(workspace, directory, report) {
  /** Only inspect children after guarding every directory component.
   * @type {import('node:fs').Dirent[]} */
  let entries
  try {
    entries = await readdir(await workspace.safePath(directory), { withFileTypes: true })
  }
  catch (error) {
    if (!isMissing(error))
      workspace.failure(report, directory, directory, error)
    return
  }
  for (/** Ordinary entry; never traverse links or internal directories.
   * @type {import('node:fs').Dirent} */
    const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.includes('\\'))
      continue
    /** Persist forward slashes on every platform.
     * @type {string} */
    const source = `${directory}/${entry.name}`
    if (entry.isSymbolicLink())
      workspace.failure(report, source, source, new WorkspaceError('内容路径不能使用符号链接'))
    else if (entry.isDirectory())
      yield* documentPaths(workspace, source, report)
    else if (entry.isFile() && /\.md$/i.test(entry.name))
      yield source
  }
}

/** Supply a deterministic UUIDv8 for a marker-free document before the first sync.
 * @param {string} source Workspace-relative path.
 * @param {import('./shared.js').State} state Existing owners, including documents moved away from this path.
 * @returns {string} Stable reading route even across processes.
 */
function documentId(source, state) {
  for (/** Never reuse another record's UUID when its old path becomes occupied again.
   * @type {number} */
    let attempt = 0; ; attempt++) {
    /** SHA-256 path digest with UUID version and variant bits.
     * @type {string} */
    const hex = hash(`${source}\0${attempt}`)
    /** Local reading route, not a publication identifier.
     * @type {string} */
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
    if (!state.records[id])
      return id
  }
}

/** Identify locally managed documents without taking ownership of old root drafts or archives.
 * @param {import('./shared.js').StoredRecord} record Indexed entry.
 * @returns {boolean} Whether the record belongs to the recursive document scan.
 */
function isLocalDocument(record) {
  return !record.archivePath && ((record.kind === 'note' && record.source.startsWith('notes/'))
    || (record.kind === 'article' && record.source.startsWith('drafts/')))
}

/** @typedef {{source:string,raw:string,revision:string,marker?:string,modified:string}} LocalSource */

/** Apply live documents to this in-memory view only. The caller decides whether to persist it.
 * @param {Workspace} workspace Reader and authoring rules.
 * @param {import('./shared.js').State} state Freshly loaded private index.
 * @param {import('./taxonomy.js').Taxonomy} taxonomy Current validated dictionary.
 * @param {{added:number,removed:number}} [changes] Optional breakdown of changed documents for the command summary.
 * @returns {Promise<import('./shared.js').OperationReport>} Changed and unchanged documents.
 */
export async function reconcileDocuments(workspace, state, taxonomy, changes) {
  /** A changed alias also changes the search view of an otherwise unchanged file.
   * @type {string} */
  const taxonomyRevision = hash(JSON.stringify(taxonomy))
  /** Reuse cached terms only when the dictionary matches.
   * @type {boolean} */
  const sameTaxonomy = taxonomyRevision === state.documentTaxonomyRevision
  state.documentTaxonomyRevision = taxonomyRevision
  /** Outcome for this scan only.
   * @type {import('./shared.js').OperationReport} */
  const report = workspace.report()
  /** Reserve source paths before trying to recognize moves by content.
   * @type {Map<string, import('./shared.js').StoredRecord>} */
  const absent = new Map()
  for (/** Legacy, archive and bookmark ownership is outside this scan.
   * @type {import('./shared.js').StoredRecord} */
    const record of Object.values(state.records)) {
    if (isLocalDocument(record))
      absent.set(record.source, record)
  }
  /** Reuse the leaf stat already obtained by the safe path check, not a second filesystem pass.
   * @type {{mtimeMs?:number}} */
  const file = {}
  /** Defer only unmatched paths until all existing paths have been seen.
   * @type {LocalSource[]} */
  const additions = []
  /** A copied document cannot uniquely identify which new path is the original.
   * @type {Map<string, boolean>} */
  const unique = new Map()
  for (/** Each local tree has exactly one content kind.
   * @type {string} */
    const directory of ['notes', 'drafts']) {
    for await (/** Read the current file, not stale indexed text.
     * @type {string} */
      const source of documentPaths(workspace, directory, report)) {
      try {
        /** Markdown is never written back by this pass.
         * @type {string|null} */
        const raw = await workspace.read(source, file)
        if (!raw?.trim())
          continue
        /** Preserve the UUID and first-seen time during in-place edits.
         * @type {import('./shared.js').StoredRecord|undefined} */
        const owner = absent.get(source)
        /** Compare complete revisions before re-parsing metadata.
         * @type {string} */
        const revision = hash(raw)
        if (sameTaxonomy && owner?.revision === revision && owner.sourceAvailable) {
          absent.delete(source)
          report.skipped++
          continue
        }
        /** A marker can identify a renamed and edited draft without touching its bytes.
         * @type {string|undefined} */
        const marker = sourceMarker(raw)
        /** A scan or dictionary change is not an edit. First-seen time stays independent.
         * @type {string} */
        const modified = owner?.revision === revision ? owner.updatedAt : new Date(file.mtimeMs).toISOString()
        if (!owner) {
          additions.push({ source, raw, revision, marker, modified })
          unique.set(marker ?? revision, !unique.has(marker ?? revision))
          continue
        }
        if (marker && marker !== owner.id)
          throw new WorkspaceError('文章标识与现有来源冲突')
        state.records[owner.id] = workspace.record(state, owner.id, owner.kind, source, raw, revision, taxonomy)
        state.records[owner.id].updatedAt = modified
        absent.delete(source)
        report.processed++
      }
      catch (error) {
        workspace.failure(report, source, source, error)
      }
    }
  }
  if (report.failed) {
    /** Failure to inspect a path is not evidence of removal. Never serve its old bytes either.
     * @type {Set<string>} */
    const blocked = new Set(report.errors.map(/** Recover an affected file or directory.
     * @param {{id:string}} error Source diagnostic.
     * @returns {string} Relative path.
     */ error => error.id))
    for (/** Owners below an unreadable path keep their identities for the next sync.
     * @type {import('./shared.js').StoredRecord} */
      const owner of absent.values()) {
      for (/** Relative ancestors, including the document itself.
       * @type {string} */
        let path = owner.source; path !== '.'; path = dirname(path)) {
        if (blocked.has(path)) {
          owner.sourceAvailable = false
          absent.delete(owner.source)
          break
        }
      }
    }
  }
  /** Only a one-to-one exact revision match is evidence for a marker-free move.
   * @type {Map<string, import('./shared.js').StoredRecord|null>} */
  const moves = new Map()
  for (/** Multiple disappeared copies make the match ambiguous.
   * @type {import('./shared.js').StoredRecord} */
    const owner of absent.values()) {
    if (unique.get(owner.revision))
      moves.set(owner.revision, moves.has(owner.revision) ? null : owner)
  }
  for (/** New document or uniquely moved original.
   * @type {LocalSource} */
    const { source, raw, revision, marker, modified } of additions) {
    /** An explicit identity has priority over matching by exact content.
     * @type {import('./shared.js').StoredRecord|null|undefined} */
    const moved = marker ? state.records[marker] : moves.get(revision)
    if (marker && (!unique.get(marker) || (moved && absent.get(moved.source) !== moved))) {
      // Keep the missing owner for recovery, but never serve stale prose or guess which copy won.
      if (moved && absent.get(moved.source) === moved) {
        moved.sourceAvailable = false
        absent.delete(moved.source)
      }
      workspace.failure(report, source, source, new WorkspaceError('文章标识已由其他来源使用'))
      continue
    }
    if (moved)
      absent.delete(moved.source)
    else if (changes)
      changes.added++
    /** Independent copies get their own identities.
     * @type {string} */
    const id = marker ?? moved?.id ?? documentId(source, state)
    state.records[id] = workspace.record(state, id, source.startsWith('notes/') ? 'note' : 'article', source, raw, revision, taxonomy)
    state.records[id].updatedAt = modified
    report.processed++
  }
  for (/** Remove only the search index entry; immutable history is independent.
   * @type {import('./shared.js').StoredRecord} */
    const owner of absent.values()) {
    delete state.records[owner.id]
    if (changes)
      changes.removed++
    report.processed++
  }
  return report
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
 * @param {{template?:boolean}} [options] Include starter categories for a new taxonomy only.
 * @returns {Promise<{created: string[]; existing: string[]}>} Fixed entry paths created or preserved.
 * @throws {Error} Propagates unsafe paths and filesystem failures other than already-existing entry files.
 */
  async initialize(options = {}) {
    await mkdir(this.root, { recursive: true })
    for (/** Required internal or article directory that must exist before workspace operations.
 * @type {string} */
      const directory of [
        '.lazynote', '.lazynote/history', 'notes', 'drafts', 'blogs', 'links',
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
      const [file, content] of Object.entries(workspaceTemplates(initialZone, options.template))) {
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
 * @returns {Promise<import('./shared.js').State>} Current workspace index.
 * @throws {Error} Reports corrupt JSON or unsupported persisted index structure as HTTP 500.
 */
  async state() {
    /** Independent index and editing preferences, neither of which is required on first read.
     * @type {[string|null,string|null]} */
    const [raw, settings] = await Promise.all([this.read('.lazynote/state.json'), this.read('config/settings.yml')])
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
    /** Local files are authoritative, including when the author removes the entire header.
     * @type {boolean} */
    const local = kind === 'note' || (kind === 'article' && source.startsWith('drafts/'))
    /** Keep all other authored fields in the unmodified Markdown.
     * @type {Record<string, unknown>} */
    const metadata = articleMetadata(content)
    return {
      id,
      kind,
      source,
      content,
      title: local && typeof metadata.title === 'string' && metadata.title.trim()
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

  /** Read an archived blog's current header separately from its original, possibly headed prose.
   * @param {import('./shared.js').StoredRecord} stored Indexed owner.
   * @param {string} raw Complete archive.
   * @param {import('./taxonomy.js').Taxonomy} taxonomy Dictionary for this pass.
   * @returns {import('./shared.js').StoredRecord} Live index projection without writes.
   */
  articleMaterial(stored, raw, taxonomy) {
    /** Validate archive ownership before accepting any edited fields.
     * @type {string} */
    const content = this.archiveBody(stored, raw)
    /** Classifier freshness follows the prose, not edits to the outer header.
     * @type {string} */
    const digest = hash(content)
    return {
      ...stored,
      ...taxonomyFields(articleMetadata(raw), taxonomy),
      content,
      hash: digest,
      revision: hash(raw),
      sourceAvailable: true,
      ...(digest === stored.hash ? {} : { tagStatus: 'pending', tagError: null }),
    }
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
    if (stored.archiveStatus === 'pending' && stored.pendingArchiveRevision === current.revision)
      return current
    Object.assign(current, taxonomyFields(metadata, taxonomy))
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
    /** Preserve protected author spellings rather than rendering their normalized search labels.
     * @type {Record<string,unknown>} */
    const metadata = { ...articleMetadata(body), ...articleMetadata(existing) }
    return `---\n${yaml({
      title: archived.title,
      ...metadata,
      lazynote_generated: true,
      lazynote_id: record.id,
      ...(!record.categoryLocked && (archived.category || metadata.category !== undefined) ? { category: archived.category } : {}),
      ...(!record.tagsLocked ? { tags: archived.tags } : {}),
      date: archived.date,
      source: archived.kind === 'article' ? basename(archived.source) : archived.source,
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

  /** Resolve only eligible paths; never discover arbitrary root files or unowned archives.
   * @param {string} file Explicit relative path or basename with optional extension.
   * @param {import('./shared.js').State} state Current ownership index.
   * @param {'blog'|'tag'|'refresh'} command Operation defining the selection scope.
   * @returns {Promise<{source:string,raw:string,id:string,archived:boolean}>} One safe source revision.
   * @throws {WorkspaceError} Reports ambiguous, unsupported, unsafe or conflicting sources.
   */
  async selected(file, state, command) {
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
    if (command !== 'refresh') {
      if (!path.includes('/') && /\.md$/i.test(path) && !/^(?:links|readme)\.md$/i.test(path)) {
        try {
          if ((await lstat(await this.safePath(path))).isFile())
            matches.push(path)
        }
        catch (error) {
          if (!isMissing(error))
            throw error
        }
      }
      if (!shorthand && /^(notes|drafts)\//.test(name))
        matches.push(name)
      if (shorthand) {
        /** Non-documents and symlinks are never traversed by document discovery.
         * @type {import('./shared.js').OperationReport} */
        const scan = this.report()
        for (/** Authoring tree.
         * @type {string} */ const directory of ['notes', 'drafts']) {
          for await (/** Candidate Markdown file.
           * @type {string} */ const source of documentPaths(this, directory, scan)) {
            if (basename(source).replace(/\.md$/i, '') === name.slice(0, -3))
              matches.push(source)
          }
        }
      }
    }
    if (command !== 'blog') {
      for (/** Only persisted archives, not files in arbitrary directories.
       * @type {import('./shared.js').StoredRecord} */ const record of records) {
        /** Relative path under the owned monthly archive tree.
         * @type {string|null} */
        const archive = record.archivePath
        if (!archive || !/^(blogs|links)\/\d{4}\/\d{2}\/[^.\\/][^\\/]*\.md$/i.test(archive))
          continue
        if (command === 'refresh' && (record.kind !== 'link' || record.resourceType !== 'article'))
          continue
        if ((shorthand ? basename(archive) : archive) === name)
          matches.push(archive)
      }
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
    const marker = sourceMarker(raw)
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
    if (source.includes('/')) {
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
    if (marker && state.records[marker]) {
      /** A legacy marked draft may have moved but must never adopt an archive or a note.
       * @type {import('./shared.js').StoredRecord} */
      const previous = state.records[marker]
      if (previous.archivePath || previous.kind !== 'article' || await this.read(previous.source) !== null)
        throw new WorkspaceError('文章标识已由其他来源使用', 409)
    }
    return { source, raw, id: marker ?? randomUUID(), archived: false }
  }

  /** Reconcile local notes and drafts under the shared write lock, without rewriting sources.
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
      if (stored.kind !== 'article' && stored.kind !== 'link')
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
      else if (stored.kind === 'article' && !stored.source.includes('/')) {
        /** Current raw value.
 * @type {string | null}
 */
        const raw = await this.read(stored.source)
        if (raw !== null && raw.match(markerPattern)?.[1] === stored.id)
          current = this.record(state, stored.id, 'article', stored.source, raw, undefined, taxonomy)
      }
      if (current.archivePath || (current.sourceAvailable && (current.tagStatus === 'tagged' || Boolean(stored.taggedHash) || stored.tags.length > 0)))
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
    const stored = Object.values(state.records).find(/** Match either durable URL identity.
     * @param {import('./shared.js').StoredRecord} item Indexed bookmark.
     * @returns {boolean} Whether the URL is already indexed.
     */ item => matchesResource(item, url),
    )
    if (stored && expected !== null)
      return duplicateBookmark(this, stored)
    /** Only stored retry may read an existing bookmark for enrichment.
     * @type {string|null} */
    const raw = stored?.archivePath
      ? await this.read(stored.archivePath)
      : null
    if (stored?.archivePath && raw === null && (stored.archiveStatus === 'archived' || typeof stored.pendingArchiveRevision === 'string'))
      throw new WorkspaceError('已收藏链接的归档缺失，来源已保留', 409)
    /** Mutable independent material, never shared with the captured index.
     * @type {import('./shared.js').StoredRecord} */
    const candidate = stored && raw !== null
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
      if (!stored && resolvedOwner)
        return duplicateBookmark(this, resolvedOwner)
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
      if (!(candidate.tagsLocked && candidate.categoryLocked))
        await this.generateClassification(candidate, content, {}, await readTaxonomy(this))
      if (!candidate.tags.length)
        throw new WorkspaceError('收藏需要有效主题标签，请检查文件头和锁定设置')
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
      /** Resolve without creating private lock storage for an invalid file argument.
       * @type {import('./shared.js').State} */
      const state = await this.state()
      /** Only already-owned article bookmarks can reach the collector.
       * @type {Awaited<ReturnType<Workspace['selected']>>} */
      const selected = await this.selected(file, state, 'refresh')
      /** Capture the owner and exact file revision for revalidation before publication.
       * @type {import('./shared.js').StoredRecord} */
      const stored = state.records[selected.id]
      if (!stored.url)
        throw new WorkspaceError('正文重新获取仅支持已收藏的单篇文章归档')
      /** Validate author edits and archive body delimiters before collection.
       * @type {import('./shared.js').StoredRecord} */
      const record = this.bookmarkMaterial(stored, selected.raw)
      if (record.resourceType !== 'article')
        throw new WorkspaceError('正文重新获取仅支持已收藏的单篇文章归档')
      /** Capture the exact body boundaries from the selected file.
       * @type {{start:number,end:number}} */
      const range = this.archiveRange(stored, selected.raw)
      /** Immutable input rechecked inside the publication lock.
       * @type {{stored:import('./shared.js').StoredRecord,record:import('./shared.js').StoredRecord,url:string,source:string,raw:string,start:number,end:number}} */
      const input = { stored, record, url: stored.url, source: selected.source, raw: selected.raw, start: range.start, end: range.end }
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

  /** Capture one URL without normalizing away the user's spelling or touching other entries.
   * @param {string} input Address supplied by the user.
   * @param {{now?:boolean}} [options] Optionally collect only this entry after recording it.
   * @returns {Promise<import('./shared.js').OperationReport|null>} Single-entry outcome, or null when only recording.
   * @throws {Error} Rejects invalid input, missing workspaces and concurrent edits.
   */
  async add(input, { now = false } = {}) {
    /** Trim the pasted text, but keep its query and fragment intact.
     * @type {string} */
    const line = input.trim()
    /** Collection and pending intake share the same validated identity.
     * @type {string} */
    const url = normalizeLink(line)
    /** An absent inbox is not permission to initialize an arbitrary directory.
     * @type {string|null} */
    const raw = await this.read('links.md')
    if (raw === null)
      throw new WorkspaceError('此目录没有 links.md，请选择工作区或先运行 lazynote init')
    /** Reuse a failed capture rather than appending a second copy on every attempt.
     * @type {RegExpExecArray|undefined} */
    const pending = raw.matchAll(/[^\n]+(?:\n|$)/g).find(/** Compare only the URL, preserving the exact original line.
     * @param {RegExpExecArray} entry One pending line with its delimiter.
     * @returns {boolean} Whether this is the requested entry.
     */ entry => matchesLink(entry[0].trim(), url))
    /** Retain the editor's line endings, including an unterminated last entry.
     * @type {string} */
    const newline = raw.includes('\r\n') ? '\r\n' : '\n'
    /** Separate the captured entry from an existing unterminated line.
     * @type {string} */
    const separator = raw && !raw.endsWith('\n') ? newline : ''
    /** Capture first, so a failed or interrupted attempt still has an ordinary pending source.
     * @type {string} */
    const expected = pending ? raw : `${raw}${separator}${line}${newline}`
    return this.lock('link', /** Do not let another intake pass consume the target during collection.
     * @returns {Promise<import('./shared.js').OperationReport|null>} Immediate collection outcome when requested.
     */ async () => {
        await this.lock('write', /** Guard against edits made between selection and capture.
         * @returns {Promise<void>} Persists only this new entry.
         */ () => this.replaceSource('links.md', raw, expected))
        if (!now)
          return null
        /** Only the requested URL participates in the ordinary bookmark commit checks.
         * @type {import('./shared.js').OperationReport} */
        const report = this.report()
        try {
          /** Durable bookmark identity also accounts for previously collected redirects.
           * @type {{changed:boolean}} */
          const result = await this.saveBookmark(url, expected)
          /** Remove the selected existing line or precisely the appended bytes, including their separator.
           * @type {string} */
          const remaining = pending ? raw.slice(0, pending.index) + raw.slice(pending.index + pending[0].length) : raw
          await this.lock('write', /** Never undo an edit that landed while collecting.
           * @returns {Promise<void>} Cleans up only after both archive and index succeed.
           */ () => this.replaceSource('links.md', expected, remaining))
          if (result.changed)
            report.processed++
          else
            report.skipped++
        }
        catch (error) {
          this.failure(report, 'links.md', 'links.md', error)
        }
        return report
      })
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
      taxonomy, prompt, categoryLocked: record.categoryLocked, tagsLocked: record.tagsLocked,
    })
    if (!record.categoryLocked && !Array.isArray(result))
      record.category = result.category ? index.categories.get(termKey(result.category))?.name ?? null : null
    if (record.tagsLocked)
      return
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
   * @param {import('./shared.js').StoredRecord} record Staged article, note or bookmark.
   * @param {string} raw Complete current Markdown.
   * @param {string} timeZone Workspace calendar.
   * @param {import('./taxonomy.js').Taxonomy} taxonomy Same vocabulary used to resolve manual terms.
   * @returns {Promise<{next:string,fresh:boolean}>} Proposed Markdown and reuse status.
   */
  async classify(record, raw, timeZone, taxonomy) {
    /** Only the selected material contributes to classifier freshness.
     * @type {string} */
    const content = record.kind === 'link' ? resourceTagText(record) : record.content
    /** A full header can be reused without contacting any provider.
     * @type {boolean} */
    const fresh = record.tagStatus === 'tagged' && record.taggedHash === tagDigest(content, null)
      && (record.tagsLocked || record.tags.length > 0)
    /** Validate metadata before sharing any prose; a broken header might conceal locks or private values.
     * @type {Record<string,unknown>} */
    const metadata = articleMetadata(raw)
    if (/^---\r?\n/.test(raw) && !Object.keys(metadata).length)
      withArticleMetadata(raw, {})
    if (!fresh)
      await this.generateClassification(record, content, metadata, taxonomy)
    /** Calendar date of the successful update.
     * @type {string} */
    const today = localDate(this.now(), timeZone)
    /** Locked fields are not even reserialized from the normalized index values.
     * @type {string} */
    const next = withArticleMetadata(raw, {
      title: record.kind === 'link' ? record.collectedTitle : metadata.title ?? record.title,
      created: metadata.created ?? localDate(record.createdAt, timeZone),
      updated: fresh ? metadata.updated ?? today : today,
      ...(!record.categoryLocked && !fresh && (record.category || metadata.category !== undefined) ? { category: record.category } : {}),
      ...(!record.tagsLocked && (!fresh || metadata.tags === undefined) ? { tags: record.tags } : {}),
      ...(record.kind === 'link' ? { tag_status: 'tagged', tag_error: null } : {}),
    })
    record.tagStatus = 'tagged'
    record.tagError = null
    return { next, fresh }
  }

  /** Classify exactly one authored file; never crawl its embedded URLs or write archives.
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
    const selected = await this.selected(file, initial, 'tag')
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
          ? this.record(initial, selected.id, selected.source.startsWith('notes/') ? 'note' : 'article', selected.source, selected.raw, undefined, taxonomy)
          : owner.kind === 'link'
            ? this.bookmarkMaterial(owner, selected.raw, taxonomy)
            : this.articleMaterial(owner, selected.raw, taxonomy)
        if (expected && (selected.id !== expected.id || record.revision !== expected.revision))
          throw new WorkspaceError('预览后来源发生变化，未发送，请核对文件后重试', 409)
        if (record.categoryLocked && record.tagsLocked) {
          report.skipped++
          return report
        }
        try {
          if (await this.read(selected.source) !== selected.raw)
            throw new WorkspaceError('打标签前来源发生变化，请重新运行', 409)
          /** Identity comments are necessary only for legacy, unscanned root drafts.
           * @type {string} */
          const raw = !selected.source.includes('/') && !markerPattern.test(selected.raw)
            ? withMarker(selected.raw, selected.id) : selected.raw
          /** Only a complete classification may change the file and index.
           * @type {{next:string,fresh:boolean}} */
          const { next, fresh } = await this.classify(record, raw, initial.timeZone, taxonomy)
          await this.lock('write', /** Reject any intervening editor or index change.
           * @returns {Promise<void>} Publishes the checked revision and metadata.
           */ async () => {
              /** Preserve independent operations that finished during generation.
               * @type {import('./shared.js').State} */
              const state = await this.state()
              if (!XEUtils.isEqual(state.records[record.id], owner) || await this.read(selected.source) !== selected.raw)
                throw new WorkspaceError('打标签期间来源或索引发生变化，本次结果未覆盖新内容', 409)
              if (fresh && next === selected.raw) {
                report.skipped++
                return
              }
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
                record.archiveStatus = 'pending'
              state.records[record.id] = record
              await this.saveState(state)
              report.processed++
            })
        }
        catch (error) { this.failure(report, record.id, record.title, error) }
        return report
      })
  }

  /** Move a draft or independently copy a note to a monthly blog archive.
   * @param {string} file Relative source path or unique Markdown basename.
   * @param {{tag?:boolean}} [options] Explicitly classify before committing the archive.
   * @returns {Promise<import('./shared.js').OperationReport>} Move or copy outcome.
   */
  async blog(file, { tag = false } = {}) {
    /** Selection and any remote work are read-only, outside the short publication lock.
     * @type {import('./shared.js').State} */
    const initial = await this.state()
    /** Exactly one eligible draft or independent note, never an archive.
     * @type {Awaited<ReturnType<Workspace['selected']>>} */
    const selected = await this.selected(file, initial, 'blog')
    /** Only drafts transfer identity. A copy must not own the note's history or route.
     * @type {boolean} */
    const copy = selected.source.startsWith('notes/')
    /** Read authored metadata under the original kind before converting a copy.
     * @type {import('./shared.js').StoredRecord} */
    const record = this.record(initial, copy ? randomUUID() : selected.id, copy ? 'note' : 'article', selected.source, selected.raw)
    /** One result, even when both classification and archive work are requested.
     * @type {import('./shared.js').OperationReport} */
    const report = this.report()
    /** Keep the untouched original for history and optimistic concurrency checks.
     * @type {string} */
    const original = record.content
    try {
      if (tag && !(record.categoryLocked && record.tagsLocked)) {
        /** Use the same local alias resolution as in-place classification.
         * @type {import('./taxonomy.js').Taxonomy} */
        const taxonomy = await readTaxonomy(this)
        Object.assign(record, taxonomyFields(articleMetadata(original), taxonomy))
        /** Stage metadata in memory so failure cannot edit a draft or the retained note.
         * @type {Awaited<ReturnType<Workspace['classify']>>} */
        const result = await this.lock('tag', /** Reuse the single-file classifier without writing its input.
         * @returns {ReturnType<Workspace['classify']>} Portable article metadata.
         */ () => this.classify(record, original, initial.timeZone, taxonomy))
        record.content = result.next
      }
      record.kind = 'article'
      await this.lock('write', /** Publish after validating the selected source, index and archive destination.
       * @returns {Promise<void>} Commits the target before removing any draft.
       */ async () => {
          /** Reload to preserve unrelated updates made while waiting for the model.
           * @type {import('./shared.js').State} */
          const state = await this.state()
          if (!XEUtils.isEqual(state.records[selected.id], initial.records[selected.id]) || state.timeZone !== initial.timeZone)
            throw new WorkspaceError('归档期间索引发生变化，请重新运行', 409)
          /** Archive date belongs to the first successful publication, not draft creation.
           * @type {string} */
          const date = localDate(this.now(), state.timeZone)
          /** Current destination value.
 * @type {string}
 */
          const destination = `blogs/${date.slice(0, 7).replace('-', '/')}/${basename(selected.source)}`
          /** Never carry an attachment through a symlink outside the workspace.
           * @type {Set<string>} */
          const paths = new Set()
          /** Resolve paths from the source directory, not the invocation directory.
           * @type {string} */
          const content = relocateReferences(record.content, '../../../', dirname(selected.source), paths)
          for (/** Distinct local references, excluding code samples.
           * @type {string} */ const path of paths)
            await this.safePath(path)
          await this.preserve(record.id, original)
          record.content = content
          record.hash = hash(content)
          record.date = date
          record.archivedAt = this.now().toISOString()
          record.archivePath = destination
          record.archived = archiveProjection(record)
          if (record.tagStatus === 'tagged')
            record.taggedHash = tagDigest(content, null)
          /** Validate the exact generated bytes before publishing or removing a draft.
           * @type {string} */
          const output = this.render(record)
          this.archiveRange(record, output)
          if (await this.read(selected.source) !== selected.raw)
            throw new WorkspaceError('归档期间源文件发生变化，未覆盖新内容', 409)
          await this.writeStandalone(state, record, destination, await this.read(destination), output)
          record.archiveStatus = 'archived'
          record.archiveError = null
          record.sourceAvailable = false
          state.records[record.id] = record
          await this.saveState(state)
          if (!copy) {
            if (await this.read(destination) !== output)
              throw new WorkspaceError('归档文件发生变化，已保留草稿', 409)
            await this.replaceSource(selected.source, selected.raw, null)
          }
          report.processed++
        })
    }
    catch (error) { this.failure(report, selected.id, selected.source, error) }
    return report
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
        /** All owned archives use the same validated vocabulary.
         * @type {import('./taxonomy.js').Taxonomy} */
        const taxonomy = await readTaxonomy(this)
        /** Reuse the guarded leaf's modification date when a local revision changed.
         * @type {{mtimeMs?:number}} */
        const file = {}
        for (/** Current stored value.
 * @type {import('./shared.js').StoredRecord}
 */
          const stored of Object.values(state.records)) {
          if (stored.kind !== 'article' && stored.kind !== 'link')
            continue
          if (!stored.archivePath) {
            report.skipped++
            continue
          }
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
            /** Only interrupted bookmark commits have staged material to finish writing.
             * @type {boolean} */
            const resume = stored.archiveStatus === 'pending' && stored.pendingArchiveRevision === candidate.revision
            candidate.archived = archiveProjection(candidate)
            if (candidate.archiveStatus === 'archived' && XEUtils.isEqual(candidate, stored)) {
              report.skipped++
              continue
            }
            await this.preserve(candidate.id, candidate.collectedContent ?? candidate.content)
            if (resume) {
              /** Recovery is still conditional on an unchanged destination.
               * @type {string} */
              const output = this.render(candidate, raw)
              await this.writeStandalone(state, candidate, stored.archivePath, raw, output)
              candidate.revision = hash(output)
            }
            else if (await this.read(stored.archivePath) !== raw) {
              throw new WorkspaceError('归档文件发生变化，请重新刷新', 409)
            }
            candidate.archiveStatus = 'archived'
            candidate.archiveError = null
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
