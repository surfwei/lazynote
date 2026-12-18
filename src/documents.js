import { readdir } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import dayjs from 'dayjs'
import { isWorkspaceRoot } from './config.js'
import { exclusionMatcher, publicationExclusions } from './publication-rules.js'
import { createReferences } from './references.js'
import { aiExcluded, readAiExclusions } from './settings.js'
import { relocateReferences } from './workflow.js'
import { hash, isBookmarkPath, isMissing, WorkspaceError } from './workspace-files.js'
import { articleMetadata, stripMarker, tagDigest, withArticleMetadata } from './workspace.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */
/** @typedef {import('./shared.js').StoredRecord} StoredRecord */
/** @typedef {import('./shared.js').State} State */
/** @typedef {{previous:StoredRecord,candidate:StoredRecord,raw:string,output:string}} BacklinkEdit */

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

/** Dated and undated notes are both live documents, not generated copies.
 * @param {import('./shared.js').StoredRecord} record Indexed entry.
 * @returns {boolean} Whether the record belongs to the recursive document scan.
 */
export function isLocalDocument(record) {
  return record.kind === 'note' && !record.archivePath && record.source.startsWith('notes/')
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
  const taxonomyRevision = hash(`front-matter-v3:${JSON.stringify(taxonomy)}`)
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
  for await (/** Read the current file, not stale indexed text.
   * @type {string} */
    const source of documentPaths(workspace, 'notes', report)) {
    try {
      /** Markdown is never written back by this pass.
       * @type {string|null} */
      const raw = await workspace.read(source, file)
      if (!raw?.trim())
        continue
      /** Preserve the UUID and first-seen time during in-place edits.
       * @type {StoredRecord|undefined} */
      const owner = absent.get(source)
      /** Compare complete revisions before re-parsing metadata.
       * @type {string} */
      const revision = hash(raw)
      if (sameTaxonomy && owner?.revision === revision && owner.sourceAvailable) {
        absent.delete(source)
        report.skipped++
        continue
      }
      /** A marker can identify a renamed and edited note without touching its bytes.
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
      state.records[owner.id] = workspace.record(state, owner.id, 'note', source, raw, revision, taxonomy)
      state.records[owner.id].updatedAt = modified
      absent.delete(source)
      report.processed++
    }
    catch (error) {
      workspace.failure(report, source, source, error)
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
    state.records[id] = workspace.record(state, id, 'note', source, raw, revision, taxonomy)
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

/** Build the incoming edge index once per archive operation. Remote text is never an edit authority.
 * @param {State} state Reconciled under the workspace write lock.
 * @returns {ReturnType<typeof createReferences>} Stable identities even as the underlying paths move.
 */
export function archiveReferences(state) {
  /** Keep bookmark paths as targets, without parsing untrusted downloaded bodies.
   * @type {import('./references.js').DocumentRecord[]} */
  const sources = []
  for (/** Only local notes can contain incoming references to be updated.
   * @type {StoredRecord} */ const record of Object.values(state.records)) {
    if (isLocalDocument(record) && record.sourceAvailable)
      sources.push(record)
    else if (record.kind === 'link' && isBookmarkPath(record.archivePath))
      sources.push({ id: record.id, source: record.source, archivePath: record.archivePath, title: record.title, content: '' })
  }
  return createReferences(sources)
}

/** Move local media references and explicit document paths without following symlinks.
 * @param {Workspace} workspace Guarded workspace.
 * @param {string} raw Complete file, including any metadata.
 * @param {string} source Current document path.
 * @param {string} destination New document path, or its existing path for backlinks.
 * @param {Map<string,string>} moves Original and resulting document paths.
 * @returns {Promise<string>} Markdown safe to write to the destination.
 */
export async function relocateDocument(workspace, raw, source, destination, moves) {
  /** Check every local path, including parents normalized away by a traversal.
   * @type {Set<string>} */
  const paths = new Set()
  /** Keep unrelated source bytes exact.
   * @type {string} */
  const output = relocateReferences(raw, source, destination, paths, moves)
  for (/** Never probe drafts, even when referenced from a managed file.
   * @type {string} */ const path of paths) {
    if (/^drafts(?:\/|$)/i.test(path))
      throw new WorkspaceError('不能归档指向草稿目录的本地引用')
    await workspace.safePath(path)
  }
  return output
}

/** Resolve full paths and extensionless references just like the reader.
 * @param {Map<string,string>} moves Shared lookup.
 * @param {string} source Current document path.
 * @param {string} destination New document path.
 * @returns {void}
 */
export function registerMove(moves, source, destination) {
  moves.set(source, destination)
  if (!/\.md\.md$/i.test(source))
    moves.set(source.slice(0, -3), destination)
}

/** Keep path exclusions effective when a move would otherwise revoke them.
 * @param {Workspace} workspace Guarded workspace.
 * @param {string} source Original root-level file.
 * @param {string} destination Monthly destination.
 * @param {string} raw Current Markdown bytes.
 * @returns {Promise<string>} Rebased references and, if needed, explicit denials.
 */
export async function archiveContent(workspace, source, destination, raw) {
  /** Handle references to the document itself too.
   * @type {Map<string,string>} */
  const moves = new Map()
  registerMove(moves, source, destination)
  /** Leave the entire header intact unless a permission must follow this document.
   * @type {string} */
  const output = await relocateDocument(workspace, raw, source, destination, moves)
  /** Existing explicit denials take precedence over any new location.
   * @type {Record<string,unknown>} */
  const metadata = articleMetadata(output)
  /** Missing publishing configuration grants no publication permission.
   * @type {string|null} */
  const rules = await workspace.read('config/publish.yml')
  /** Compare path access before and after the move.
   * @type {(path:string)=>boolean|null} */
  const excluded = rules === null ? null : exclusionMatcher(publicationExclusions(rules))
  /** Independent of any publication restrictions.
   * @type {string[]} */
  const ai = await readAiExclusions(workspace)
  /** Update only the affected protections.
   * @type {Record<string,boolean>} */
  const protections = {}
  if (metadata.private !== true && excluded?.(source) && !excluded(destination))
    protections.private = true
  if (metadata.ai !== false && aiExcluded(source, ai) && !aiExcluded(destination, ai))
    protections.ai = false
  return Object.keys(protections).length ? withArticleMetadata(output, protections) : output
}

/** A path-only rewrite is not a new tagging input or a user edit.
 * @param {StoredRecord} record Live note whose author metadata is unchanged.
 * @param {string} output Exact new source bytes, possibly including an identity comment.
 * @returns {StoredRecord} Updated revisions with existing manual and generated tags.
 */
function relocatedNote(record, output) {
  /** Preserve the marker in the file but not the reading projection.
   * @type {string} */
  const content = stripMarker(output)
  /** The same digest serves for marker-free files.
   * @type {string} */
  const revision = hash(output)
  return {
    ...record, content, revision, hash: content === output ? revision : hash(content),
    taggedHash: record.tagStatus === 'tagged' ? tagDigest(content, null) : record.taggedHash,
  }
}

/** Prepare incoming note edits against exact revisions before writing anything.
 * @param {Workspace} workspace Guarded workspace.
 * @param {State} state Latest in-lock view, including previous moves.
 * @param {StoredRecord} previous Owner at the original path.
 * @param {string} destination New location of this owner.
 * @param {ReturnType<typeof archiveReferences>} references Original snapshot's incoming edges.
 * @returns {Promise<BacklinkEdit[]>} Only references that actually need changing.
 */
async function incomingEdits(workspace, state, previous, destination, references) {
  /** Match explicit paths only, not accidental plain text occurrences.
   * @type {Map<string,string>} */
  const moves = new Map()
  registerMove(moves, previous.archivePath ?? previous.source, destination)
  /** Before and after images for guarded commits and rollback.
   * @type {BacklinkEdit[]} */
  const edits = []
  for (/** The referring note itself may already be in a dated folder.
   * @type {import('./references.js').DocumentRecord} */ const { id } of references.backlinks(previous)) {
    /** Always use current bytes and current paths, not the original snapshot.
     * @type {StoredRecord} */
    const note = state.records[id]
    /** Only update the revision scanned under this lock.
     * @type {string|null} */
    const raw = await workspace.read(note.source)
    if (raw === null || hash(raw) !== note.revision)
      throw new WorkspaceError(`引用来源发生变化：${note.source}`, 409)
    /** Relative links to anything else must remain byte-identical.
     * @type {string} */
    const output = await relocateDocument(workspace, raw, note.source, note.source, moves)
    if (output !== raw)
      edits.push({ previous: note, candidate: relocatedNote(note, output), raw, output })
  }
  return edits
}

/** Publish a new path exclusively, persist its ownership, then remove only unchanged input.
 * @param {Workspace} workspace Caller holds the workspace write lock.
 * @param {State} state Shared in-lock view.
 * @param {StoredRecord} record Complete projected candidate at the new path.
 * @param {string} destination Monthly destination.
 * @param {string} output Exact new bytes.
 * @param {string} raw Original bytes.
 * @param {ReturnType<typeof archiveReferences>} [references] Incoming references before any moves.
 * @returns {Promise<void>} Commits the new identity and all affected backlinks.
 */
export async function moveDocument(workspace, state, record, destination, output, raw, references = archiveReferences(state)) {
  /** Owner is independent of the projected destination until the commit.
   * @type {StoredRecord} */
  const previous = state.records[record.id]
  /** The URL inbox is never a move source.
   * @type {string} */
  const source = previous.archivePath ?? previous.source
  if (Object.values(state.records).some(/** Missing files can still have an indexed owner.
   * @param {StoredRecord} owner Existing identity.
   * @returns {boolean} Claimed path.
   */ owner => (owner.archivePath ?? owner.source) === destination))
    throw new WorkspaceError(`归档文件名冲突，未覆盖：${destination}`, 409)
  /** Capture existing note revisions before modifying any file.
   * @type {BacklinkEdit[]} */
  const edits = await incomingEdits(workspace, state, previous, destination, references)
  await workspace.preserve(record.id, raw)
  for (/** History must be durable before changing incoming links.
   * @type {BacklinkEdit} */ const edit of edits)
    await workspace.preserve(edit.previous.id, edit.raw)
  if (await workspace.read(source) !== raw)
    throw new WorkspaceError('归档期间源文件发生变化，未覆盖新内容', 409)
  await workspace.atomic(destination, output, null)
  /** Only revert successfully installed revisions on a failed index commit.
   * @type {number} */
  let installed = 0
  try {
    for (/** Every replacement still checks the original exact bytes after staging.
     * @type {BacklinkEdit} */ const edit of edits) {
      await workspace.atomic(edit.previous.source, edit.output, edit.raw)
      state.records[edit.previous.id] = edit.candidate
      installed++
    }
    if (await workspace.read(source) !== raw || await workspace.read(destination) !== output)
      throw new WorkspaceError('归档期间文件发生变化，已保留源文件', 409)
    state.records[record.id] = record
    await workspace.saveState(state)
  }
  catch (error) {
    state.records[record.id] = previous
    while (installed) {
      /** Never overwrite intervening editor changes during rollback.
       * @type {BacklinkEdit} */
      const edit = edits[--installed]
      state.records[edit.previous.id] = edit.previous
      await workspace.atomic(edit.previous.source, edit.raw, edit.output)
    }
    if (await workspace.read(destination) === output)
      await workspace.atomic(destination, null, output)
    throw error
  }
  if (await workspace.read(destination) !== output)
    throw new WorkspaceError('归档文件发生变化，已保留源文件', 409)
  await workspace.atomic(source, null, raw)
}

/** Choose a real calendar day, never normalize a nonexistent date into another month.
 * @param {unknown} created User-supplied YAML value.
 * @param {string} fallback Local first-seen day.
 * @returns {string} Authored calendar day, otherwise the supplied fallback.
 */
export function noteDate(created, fallback) {
  /** Keep the local calendar component of an explicitly dated ISO timestamp.
   * @type {string|undefined} */
  const day = typeof created === 'string' && dayjs(created).isValid()
    ? created.match(/^\d{4}-\d\d-\d\d(?=$|[T ]\d\d:\d\d)/)?.[0] : undefined
  return day && dayjs(day).format('YYYY-MM-DD') === day ? day : fallback
}

/** Move root-level notes only. Dated files and custom subtrees retain their location.
 * @param {Workspace} workspace Caller holds the workspace write lock.
 * @param {State} state Already reconciled notes.
 * @param {import('./shared.js').OperationReport} report Per-note outcomes.
 * @param {ReturnType<typeof archiveReferences>} [references] Shared initial inbound references.
 * @returns {Promise<void>} Successful moves are durable even if a sibling fails.
 */
export async function archiveNotes(workspace, state, report, references = archiveReferences(state)) {
  for (/** Earlier moves may have rewritten inbound references in later notes.
   * @type {string} */ const id of Object.keys(state.records)) {
    /** Always take the newest source revision inside the write lock.
     * @type {StoredRecord} */
    const note = state.records[id]
    if (!isLocalDocument(note) || !note.sourceAvailable)
      continue
    if (dirname(note.source) !== 'notes') {
      report.skipped++
      continue
    }
    try {
      /** A revision match is required even when no attachment needs relocation.
       * @type {string|null} */
      const raw = await workspace.read(note.source)
      if (raw === null || hash(raw) !== note.revision || raw.includes('\0') || raw.includes('\uFFFD'))
        throw new WorkspaceError('源文件编码无效或已发生变化，未归档', 409)
      /** Validate the author date independently from the first-seen identity.
       * @type {string} */
      const date = noteDate(articleMetadata(raw).created, note.date)
      if (!/^\d{4}-(?:0[1-9]|1[0-2])-\d\d$/.test(date))
        throw new WorkspaceError('首次收录日期无效')
      /** No UUID or generated wrapper is added to an authored source.
       * @type {string} */
      const destination = `notes/${date.slice(0, 7).replace('-', '/')}/${basename(note.source)}`
      /** Preserve code, comments and locally resolved paths.
       * @type {string} */
      const output = await archiveContent(workspace, note.source, destination, raw)
      /** A note remains its own source even after archiving.
       * @type {StoredRecord} */
      const record = {
        ...relocatedNote(note, output), source: destination, archivePath: null, archived: null,
        archivedAt: note.archivedAt ?? workspace.now().toISOString(), archiveStatus: 'archived', archiveError: null,
      }
      await moveDocument(workspace, state, record, destination, output, raw, references)
      report.processed++
    }
    catch (error) {
      workspace.failure(report, note.id, note.source, error)
    }
  }
}
