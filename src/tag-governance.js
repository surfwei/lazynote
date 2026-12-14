import { createHash } from 'node:crypto'
import { parseDocument } from 'yaml'
import { countTags, reserveSlug, validName } from './candidates.js'
import { readTaxonomy, taxonomyIndex, termKey, validateTaxonomy } from './taxonomy.js'
import { archiveProjection, articleMetadata, tagDigest, withArticleMetadata, WorkspaceError } from './workspace.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */
/** @typedef {{action:'normalize'}|{action:'rename'|'merge',from:string,to:string}} TagRequest */
/** @typedef {import('./taxonomy.js').Taxonomy} Taxonomy */
/** @typedef {import('./candidates.js').TagUsage} TagUsage */
/** @typedef {{from:string,to:string,slug:string,aliases:string[]}} DictionaryChange */
/** @typedef {{path:string,before:string[],after:string[]}} TagChange */
/** @typedef {{from:string,to:string}} Suggestion */
/** @typedef {{revision:string,changes:TagChange[],suggestions:Suggestion[],dictionary:DictionaryChange|null}} TagPreview */
/** @typedef {{path:string,id:string,raw:string|null,next:string}} Replacement */
/** @typedef {{preview:TagPreview,edits:Replacement[],taxonomy:Taxonomy,next:string|null}} Plan */

/** Shared, user-editable dictionary.
 * @type {string} */
const dictionaryPath = 'config/taxonomy.yml'

/** Ignore visual separators only for suggestions, never in the canonical lookup.
 * @param {string} name A topic spelling.
 * @returns {string} Approximate comparison key.
 */
function similarKey(name) {
  return termKey(name).normalize('NFKC').replace(/[\s._-]+/gu, '')
}

/** Present possible alternate spellings without adding them to the write plan.
 * @param {import('./candidates.js').TagUsage[]} rows Live topics including unused formal entries.
 * @returns {Suggestion[]} Similar names for manual comparison.
 */
function suggestions(rows) {
  /** Prefer a formal or frequently used term as the comparison point for a spelling group.
   * @type {Map<string,string>} */
  const matches = new Map()
  /** Keep the number of suggestions linear even in a large group of near-duplicates.
   * @type {Suggestion[]} */
  const result = []
  for (/** The usage report already orders each group by reference count.
   * @type {string} */ const status of ['formal', 'pending']) {
    for (/** Disabled terms cannot be merge targets.
     * @type {TagUsage} */ const row of rows) {
      if (row.status !== status)
        continue
      for (/** Consider standard names and their declared alternate spellings.
       * @type {string} */ const name of [row.name, ...row.aliases]) {
        /** This approximate key never participates in writes.
         * @type {string} */
        const key = similarKey(name)
        if (!key)
          continue
        /** Earlier entries are possible matches, not inferred aliases.
         * @type {string|undefined} */
        const to = matches.get(key)
        if (!to)
          matches.set(key, row.name)
        else if (to !== row.name)
          result.push({ from: row.name, to })
      }
    }
  }
  return result
}

/** Compare authored labels against the dictionary without mutating unrelated topics.
 * @param {string} raw Exact Markdown revision.
 * @param {Map<string,import('./taxonomy.js').Term>} names Permitted spelling replacements.
 * @param {string} path Relative document path for diagnostics.
 * @returns {TagChange|null} Public diff when at least one spelling changes.
 */
function compare(raw, names, path) {
  /** Read source tags, not already canonicalized search terms.
   * @type {unknown} */
  const before = articleMetadata(raw).tags
  if (!Array.isArray(before))
    return null
  /** Collapse only confirmed aliases and only in their first occurrence position.
   * @type {Set<string>} */
  const seen = new Set()
  /** Manual unrecognized terms keep their original order and spelling.
   * @type {string[]} */
  const after = []
  for (/** Authored YAML may contain an unexpected non-string value.
   * @type {unknown} */ const value of before) {
    if (typeof value !== 'string')
      throw new WorkspaceError(`${path}：tags 含非文字值，请先修正`)
    /** A missing match is never an invitation to merge a near synonym.
     * @type {string|undefined} */
    const name = names.get(termKey(value))?.name
    if (!name)
      after.push(value)
    else if (!seen.has(name)) {
      seen.add(name)
      after.push(name)
    }
  }
  return before.length === after.length && before.every(/** Preserve untouched documents byte for byte.
   * @param {string} name Original label.
   * @param {number} i Original position.
   * @returns {boolean} Whether the label remains unchanged.
   */ (name, i) => name === after[i]) ? null : { path, before, after }
}

/** Modify just the requested dictionary concept and validate the prospective namespace.
 * @param {Extract<TagRequest,{from:string}>} request Explicit source and destination.
 * @param {TagUsage[]} rows Canonical entries and live candidates.
 * @param {Taxonomy} current Validated authored order.
 * @param {string|null} original Editable YAML.
 * @returns {{dictionary:DictionaryChange,taxonomy:Taxonomy,next:string}} Changes including preserved comments and public address.
 */
function editDictionary(request, rows, current, original) {
  if (typeof request.from !== 'string' || typeof request.to !== 'string' || !validName(request.to))
    throw new WorkspaceError('请指定有效的原词和目标词')
  /** A canonical name or an existing candidate, never an alias pointing elsewhere.
   * @type {Map<string,TagUsage>} */
  const topics = new Map()
  /** Reserve every existing topic address.
   * @type {Set<string>} */
  const reserved = new Set()
  for (/** Counted concepts include the complete formal namespace.
   * @type {TagUsage} */ const row of rows) {
    topics.set(termKey(row.name), row)
    if (row.slug)
      reserved.add(termKey(row.slug))
  }
  /** Renames must start from a single, unambiguous current concept.
   * @type {TagUsage|undefined} */
  const source = topics.get(termKey(request.from))
  if (!source || source.status === 'disabled')
    throw new WorkspaceError('原词不存在、已禁用或是别名，请指定规范名称或候选标签后重新预览', 409)
  /** A merge needs an existing destination; a rename must not accidentally merge.
   * @type {TagUsage|undefined} */
  const destination = topics.get(termKey(request.to))
  /** A merge retains the destination spelling, slug, description and direct aliases.
   * @type {boolean} */
  const merge = request.action === 'merge'
  if (merge && (!destination || destination.status === 'disabled' || source === destination))
    throw new WorkspaceError('合并目标必须是另一个规范词或候选标签，不能是别名、禁用词或原词，请重新预览', 409)
  if (!merge && destination && (destination !== source || request.to.trim() === source.name))
    throw new WorkspaceError('目标名称已存在或与原词相同，请检查是否需要合并后重新预览', 409)
  /** Retain user capitalization on a deliberate case-only correction.
   * @type {string} */
  const to = merge ? destination.name : request.to.trim()
  /** The surviving identity keeps its public address even if the display name changes.
   * @type {TagUsage} */
  const target = merge ? destination : source
  /** Keep prior names directly searchable, without chains or self references.
   * @type {string[]} */
  const aliases = merge ? [...target.aliases, source.name, ...source.aliases]
    : termKey(to) === termKey(source.name) ? source.aliases : [...source.aliases, source.name]
  /** Explicitly accepting a candidate gives it an address under the same rules as promotion.
   * @type {string} */
  const slug = target.slug ?? reserveSlug(to, reserved)
  /** Modify only the selected fields, preserving category data, comments and descriptions.
   * @type {import('yaml').Document} */
  const document = parseDocument(original ?? '{}')
  /** Locate entries in authored order, not the count-sorted report.
   * @param {string} address Existing stable slug.
   * @returns {number} Position in the original flat tag list.
   */
  function position(address) {
    return current.tags.findIndex(/** Names may change, slugs may not.
     * @param {import('./taxonomy.js').Term} item Original entry.
     * @returns {boolean} Whether this is the requested identity.
     */ item => item.slug === address)
  }
  if (target.slug) {
    /** Change the target before deleting anything so positions remain stable.
     * @type {number} */
    const index = position(slug)
    if (!merge)
      document.setIn(['tags', index, 'name'], to)
    document.setIn(['tags', index, 'aliases'], document.createNode(aliases))
  }
  else {
    if (!document.has('tags'))
      document.set('tags', document.createNode([]))
    document.addIn(['tags'], document.createNode({ name: to, slug, aliases }))
  }
  if (merge && source.slug)
    document.deleteIn(['tags', position(source.slug)])
  /** Reject name, alias or disabled-word collisions using the shared validator.
   * @type {Taxonomy} */
  let taxonomy
  try {
    taxonomy = validateTaxonomy(document.toJS({ maxAliasCount: 0 }))
  }
  catch (error) {
    throw new WorkspaceError(`${error.message}，请检查词典后重新预览`, 409)
  }
  return { dictionary: { from: source.name, to, slug, aliases }, taxonomy, next: document.toString() }
}

/** Resolve exact file ownership and revisions from live sources for preview or confirmation.
 * @param {Workspace} workspace Current content root.
 * @param {TagRequest} request Explicit action.
 * @param {boolean} prepare Whether this pass needs the private replacement bytes.
 * @returns {Promise<Plan>} Confirmable evidence and private edits.
 */
async function plan(workspace, request, prepare) {
  if (request?.action !== 'normalize' && request?.action !== 'rename' && request?.action !== 'merge')
    throw new WorkspaceError('未知的标签操作')
  /** Include comments and formatting in the revision check.
   * @type {string|null} */
  const original = await workspace.read(dictionaryPath)
  /** One spelling namespace for declarations and live candidate counts.
   * @type {import('./taxonomy.js').Taxonomy} */
  let current
  try {
    current = await readTaxonomy(workspace)
  }
  catch (error) {
    if (error.message.startsWith(`${dictionaryPath}：`))
      throw new WorkspaceError(`${error.message}，请检查词典后重新预览`, 409)
    throw error
  }
  /** Live records, including unsynchronized notes and drafts.
   * @type {import('./shared.js').NoteRecord[]} */
  const { records } = await workspace.liveRecords({ strict: true, taxonomy: current })
  /** The same live usage and disabled words as tags check and candidate promotion.
   * @type {TagUsage[]} */
  const { tags } = countTags(records, current)
  /** Normalization never edits the dictionary itself.
   * @type {{dictionary:DictionaryChange|null,taxonomy:Taxonomy,next:string|null}} */
  const { dictionary, taxonomy, next } = request.action === 'normalize'
    ? { dictionary: null, taxonomy: current, next: original }
    : editDictionary(request, tags, current, original)
  /** Reuse the full namespace for normalization; otherwise only touch the selected concept.
   * @type {Map<string,import('./taxonomy.js').Term>} */
  const names = dictionary ? new Map() : taxonomyIndex(taxonomy).tags
  if (dictionary) {
    /** All inherited names now resolve directly to the surviving identity.
     * @type {import('./taxonomy.js').Term} */
    const target = taxonomyIndex(taxonomy).tags.get(termKey(dictionary.to))
    for (/** Only explicit spellings are eligible for replacement.
     * @type {string} */ const name of [target.name, ...target.aliases])
      names.set(termKey(name), target)
  }
  /** Only files that will actually change belong in this list.
   * @type {TagChange[]} */
  const changes = []
  /** Bind the requested operation and exact dictionary bytes to this preview.
   * @type {import('node:crypto').Hash} */
  const digest = createHash('sha256').update(JSON.stringify([request.action, original, dictionary]))
  /** Keep full bytes only for the confirmed write pass.
   * @type {Replacement[]} */
  const edits = []
  records.sort(/** Newly discovered records have transient creation times; use stable identities instead.
   * @param {import('./shared.js').NoteRecord} a First record.
   * @param {import('./shared.js').NoteRecord} b Second record.
   * @returns {number} Deterministic order across processes.
   */ (a, b) => a.id.localeCompare(b.id))
  for (/** Include only owned archives and live source documents.
   * @type {import('./shared.js').NoteRecord} */ const record of records) {
    if (!record.sourceAvailable || !record.tags.some(/** Skip records with no recognized tags.
     * @param {string} tag Live spelling.
     * @returns {boolean} Whether any alias might have been used.
     */ tag => names.has(termKey(tag))))
      continue
    /** Archive source names can be URLs or the path of a removed draft.
     * @type {string} */
    const path = record.archivePath ?? record.source
    if (!/^[a-f0-9-]{36}$/.test(record.id) || !/^(notes|drafts|blogs|links)\/.+\.md$/i.test(path)
      || path.includes('\\') || path.split('/').includes('..'))
      throw new WorkspaceError(`请先迁移或修复来源：${path}`, 409)
    /** Authoritative current file, not the rendered record body.
     * @type {string|null} */
    const raw = await workspace.read(path)
    if (raw === null || createHash('sha256').update(raw).digest('hex') !== record.revision)
      throw new WorkspaceError(`${path} 发生变化，请重新预览`, 409)
    /** Compare original alias spelling and order.
     * @type {TagChange|null} */
    const change = compare(raw, names, path)
    if (change) {
      changes.push(change)
      digest.update(JSON.stringify([record.id, path, record.revision]))
      if (prepare)
        edits.push({ path, id: record.id, raw, next: withArticleMetadata(raw, { tags: change.after }) })
    }
  }
  if (await workspace.read(dictionaryPath) !== original)
    throw new WorkspaceError('词典发生变化，请重新预览', 409)
  /** Never return source text, prepared bytes or arbitrary caller-provided paths.
   * @type {TagPreview} */
  const preview = { revision: digest.digest('hex'), changes, suggestions: dictionary ? [] : suggestions(tags), dictionary }
  if (prepare && dictionary)
    edits.push({ path: dictionaryPath, id: 'taxonomy', raw: original, next })
  return { preview, edits, taxonomy, next }
}

/** Preview without storing a session or writing a cache.
 * @param {Workspace} workspace Current content root.
 * @param {TagRequest} request Explicit action.
 * @returns {Promise<TagPreview>} Public evidence without document bodies.
 */
export async function previewTagChanges(workspace, request) {
  return (await plan(workspace, request, false)).preview
}

/** Rebuild the affected search record from the exact source about to be saved.
 * @param {Workspace} workspace Current content root.
 * @param {import('./shared.js').State} state Index under the exclusive write lock.
 * @param {Replacement} edit Verified owned document.
 * @param {import('./taxonomy.js').Taxonomy} taxonomy New dictionary.
 * @returns {void} Updates only the affected record in memory.
 */
function updateRecord(workspace, state, edit, taxonomy) {
  /** Archive identity and metadata must remain owned by the same record.
   * @type {import('./shared.js').StoredRecord|undefined} */
  const stored = state.records[edit.id]
  if (stored?.archivePath) {
    if (stored.pendingArchiveRevision)
      throw new WorkspaceError(`${edit.path} 有未完成的归档，请先运行 lazynote archive`, 409)
    /** Archive parsers validate ownership and preserve article or collection material.
     * @type {import('./shared.js').StoredRecord} */
    const current = stored.kind === 'link'
      ? workspace.bookmarkMaterial(stored, edit.next, taxonomy)
      : workspace.articleMaterial(stored, edit.next, taxonomy)
    current.archived = archiveProjection(current)
    current.updatedAt = workspace.now().toISOString()
    state.records[edit.id] = current
    return
  }
  /** A local note can be new or moved since the last sync.
   * @type {import('./shared.js').StoredRecord} */
  const current = workspace.record(state, edit.id, edit.path.startsWith('notes/') ? 'note' : 'article', edit.path, edit.next, undefined, taxonomy)
  if (stored?.tagStatus === 'tagged' && stored.revision === createHash('sha256').update(edit.raw).digest('hex')) {
    current.tagStatus = 'tagged'
    current.taggedHash = tagDigest(current.content, null)
  }
  state.records[edit.id] = current
}

/** Apply only the revisions that were confirmed, never accepting source paths from a client.
 * @param {Workspace} workspace Current content root.
 * @param {TagRequest} request Explicit action.
 * @param {string} revision Exact preview digest.
 * @returns {Promise<TagPreview>} Committed changes.
 */
export async function applyTagChanges(workspace, request, revision) {
  return workspace.lock('write', /** Recompute the entire scope inside the shared lock.
   * @returns {Promise<TagPreview>} Evidence for the completed operation.
   */ async () => {
    /** The caller cannot supply replacements or choose arbitrary files.
     * @type {Plan} */
    const { preview, edits, taxonomy, next } = await plan(workspace, request, true)
    if (preview.revision !== revision)
      throw new WorkspaceError('词典或文稿发生变化，未应用，请重新预览', 409)
    if (!edits.length)
      return preview
    /** Preserve unrelated state and prepare all replacements before publishing any.
     * @type {import('./shared.js').State} */
    const state = await workspace.state()
    for (/** Prepare the live index and preserve complete revisions before any replacement.
     * @type {Replacement} */ const edit of edits) {
      if (edit.path !== dictionaryPath)
        updateRecord(workspace, state, edit, taxonomy)
      if (edit.raw !== null)
        await workspace.preserve(edit.id, edit.raw)
    }
    /** Track successful writes so an interrupted batch can be restored safely.
     * @type {number} */
    let written = 0
    try {
      for (/** Check each file again immediately before atomic replacement.
       * @type {Replacement} */ const edit of edits) {
        if (edit.raw === null)
          await workspace.exclusive(edit.path, edit.next)
        else
          await workspace.replaceSource(edit.path, edit.raw, edit.next)
        written++
      }
      if (await workspace.read(dictionaryPath) !== next)
        throw new WorkspaceError('词典发生变化，请重新预览', 409)
      if (preview.changes.length)
        await workspace.saveState(state)
    }
    catch (error) {
      /** Never replace a later editor revision during recovery.
       * @type {string[]} */
      const conflicts = []
      while (written) {
        /** Only undo an edit while it is still our revision.
         * @type {Replacement} */
        const edit = edits[--written]
        try {
          await workspace.replaceSource(edit.path, edit.next, edit.raw)
        }
        catch {
          conflicts.push(edit.path)
        }
      }
      if (conflicts.length)
        throw new WorkspaceError(`无法回退以下文件，已保留历史，请核对：${conflicts.join('、')}`, 409)
      throw error
    }
    return preview
  })
}

/** Keep suggestions visually separate from confirmed edits in the terminal.
 * @param {TagPreview} preview Scope computed from live sources.
 * @param {boolean} [applied] Whether the confirmed scope has been committed.
 * @returns {string} Safe terminal output.
 */
export function governanceSummary(preview, applied = false) {
  /** No body text or control sequences from the workspace enter the terminal.
   * @type {string[]} */
  const lines = []
  if (preview.dictionary) {
    /** The destination identifies the preserved address and inherited alternate spellings.
     * @type {DictionaryChange} */
    const { from, to, slug, aliases } = preview.dictionary
    lines.push(`词典：${from} → ${to} (${slug}) · 别名：${aliases.join('、') || '无'}`)
  }
  lines.push(`确定别名：${preview.changes.length} 个文件`)
  for (/** One change per document.
   * @type {TagChange} */ const change of preview.changes)
    lines.push(`${change.path}：${change.before.join('、')} → ${change.after.join('、')}`)
  for (/** Non-binding topic suggestion.
   * @type {Suggestion} */ const pair of preview.suggestions)
    lines.push(`近义建议（不应用）：${pair.from} → ${pair.to}`)
  lines.push(applied ? `已应用：${preview.changes.length} 个文件` : `仅预览，未写入。确认后在原命令末尾添加 --apply ${preview.revision}`)
  return lines.map(/** Guard user-controlled topic names and paths.
   * @param {string} line Terminal row.
   * @returns {string} Printable characters only.
   */ line => line.replace(/[\p{Cc}\p{Cf}]/gu, '�')).join('\n')
}
