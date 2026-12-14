import { readdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import dayjs from 'dayjs'
import { isWorkspaceRoot } from './config.js'
import { hash, isMissing, WorkspaceError } from './workspace-files.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */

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
    /** Nested workspaces own their entire tree, even files directly under their root.
     * @type {string} */
    const path = await workspace.safePath(directory)
    if (await isWorkspaceRoot(path))
      return
    entries = await readdir(path, { withFileTypes: true })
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
export function documentId(source, state) {
  for (/** Never reuse another record's UUID when its old path becomes occupied again.
   * @type {number} */
    let attempt = 0; ; attempt++) {
    /** SHA-256 path digest with UUID version and variant bits.
     * @type {string} */
    const hex = hash(`${source}\0${attempt}`)
    /** Local reading route, not a publication identifier.
     * @type {string} */
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
    if (!state.records[id] && !state.retiredDocumentIds?.[id])
      return id
  }
}

/** Identify locally managed documents without taking ownership of old root drafts or archives.
 * @param {import('./shared.js').StoredRecord} record Indexed entry.
 * @returns {boolean} Whether the record belongs to the recursive document scan.
 */
export function isLocalDocument(record) {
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
  const taxonomyRevision = hash(`front-matter-v2:${JSON.stringify(taxonomy)}`)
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
        const modified = owner?.revision === revision ? owner.updatedAt : dayjs(file.mtimeMs).toISOString()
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
    state.retiredDocumentIds ??= {}
    state.retiredDocumentIds[owner.id] = true
    if (changes)
      changes.removed++
    report.processed++
  }
  return report
}
