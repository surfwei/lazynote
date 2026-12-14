import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { posix } from 'node:path'
import MarkdownIt from 'markdown-it'
import XEUtils from 'xe-utils'
import { countTags } from './candidates.js'
import { documentPaths, reconcileDocuments } from './documents.js'
import { frontMatter } from './front-matter.js'
import { localReference } from './publication-references.js'
import { readTaxonomy } from './taxonomy.js'
import { archiveProjection, articleMetadata, WorkspaceError } from './workspace.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */
/** @typedef {import('./shared.js').StoredRecord} RecordData */
/** @typedef {{kind:string,path:string,detail:string}} Issue */
/** @typedef {{checked:number,issues:Issue[]}} Health */
/** @typedef {import('./shared.js').State} State */
/** @typedef {{issues:Issue[],records:RecordData[],covers:Map<string,unknown>,state:State|null,previous:RecordData[],affected:Map<string,string|null>}} Inspection */
/** @typedef {{changes:Issue[],revision:string}} Preview */
/** UUID-shaped names only: never accept an index entry as an arbitrary history path.
 * @type {RegExp} */
const historyId = /^[a-f0-9-]{36}$/
export { historyId }
/** Use Markdown's own reference resolution, not matches inside code samples.
 * @type {InstanceType<typeof MarkdownIt>} */
const markdown = new MarkdownIt({ html: false })

/** Collect local image and file destinations, including reference-style links.
 * @param {import('markdown-it').Token[]} tokens Parsed Markdown.
 * @param {Set<string>} links Unique destinations in this document.
 * @returns {void} Adds links in reading order.
 */
function attachments(tokens, links) {
  for (/** Never inspect text tokens as markup.
   * @type {import('markdown-it').Token} */ const token of tokens) {
    if (token.type === 'image')
      links.add(token.attrGet('src'))
    if (token.type === 'link_open') {
      /** Do not classify page references as file attachments.
       * @type {string} */
      const href = token.attrGet('href')
      if (/(?:^|\/)assets\/|\.(?!md$)[^./]+$/i.test(href.split(/[?#]/, 1)[0]))
        links.add(href)
    }
    if (token.children)
      attachments(token.children, links)
  }
}

/** Report only missing or unsafe local files; do not follow links or contact remote hosts.
 * @param {Workspace} workspace Guarded root.
 * @param {string} path Owning source.
 * @param {string} body Prose without front matter.
 * @param {unknown} cover Optional header image.
 * @param {Issue[]} issues Accumulated diagnostics.
 * @returns {Promise<void>} Local file checks completed.
 */
async function checkAttachments(workspace, path, body, cover, issues) {
  /** Deduplicate repeated references from the same source.
   * @type {Set<string>} */
  const links = new Set()
  if (typeof cover === 'string' && cover)
    links.add(cover)
  attachments(markdown.parse(body, {}), links)
  for (/** Keep only workspace-relative targets.
   * @type {string} */ const href of links) {
    if (!href || /^(?:[a-z][\w+.-]*:|\/\/|[#?])/i.test(href))
      continue
    /** Reject malformed encodings before resolving against the workspace.
     * @type {string} */
    let target
    try {
      target = localReference(path, href)
    }
    catch {
      issues.push({ kind: '附件路径无效', path, detail: href })
      continue
    }
    try {
      if (!target.startsWith('.') && (await stat(await workspace.safePath(target))).isFile())
        continue
    }
    catch (error) {
      if (!(error instanceof WorkspaceError || ['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)))
        throw error
    }
    issues.push({ kind: '附件失效', path, detail: href })
  }
}

/** Reconcile in a private copy. Never run archive recovery or update a source during inspection.
 * @param {Workspace} workspace Current root.
 * @param {import('./taxonomy.js').Taxonomy} taxonomy Live canonical names.
 * @returns {Promise<Inspection>} Candidate state and the exact differences to review.
 */
async function inspectIndex(workspace, taxonomy) {
  /** Recheck the exact write set after preserving history.
   * @type {Map<string,string|null>} */
  const affected = new Map()
  /** Keep original records to identify moves and removals.
   * @type {import('./shared.js').State} */
  let original
  try {
    original = await workspace.state()
  }
  catch (error) {
    if (!(error instanceof WorkspaceError))
      throw error
    return {
      issues: [{ kind: '索引冲突', path: '.lazynote/state.json', detail: error.message }],
      records: [], covers: new Map(), state: null, previous: [], affected,
    }
  }
  /** Archive discovery is diagnostic only; never claim a file from its name.
   * @type {Set<string>} */
  const archives = new Set()
  /** Only valid owners may supply history keys and paths.
   * @type {RecordData[]} */
  const previous = []
  for (/** Unsupported legacy kinds are retained verbatim.
   * @type {[string, RecordData]} */ const [id, record] of Object.entries(original.records)) {
    if (!record || (['article', 'note', 'link'].includes(record.kind)
      && (!historyId.test(id) || record.id !== id || typeof record.source !== 'string')))
      throw new WorkspaceError('本地索引标识损坏，请检查 .lazynote/state.json 与备份', 409)
    if (record.archivePath)
      archives.add(record.archivePath)
  }
  /** Bypass revision caching: the cached material itself may be stale.
   * @type {import('./shared.js').State} */
  const state = { ...original, documentTaxonomyRevision: undefined, records: { ...original.records } }
  /** Document identity conflicts must not become removals.
   * @type {import('./shared.js').OperationReport} */
  const scan = await reconcileDocuments(workspace, state, taxonomy)
  /** Safe human-readable evidence only.
   * @type {Issue[]} */
  const issues = []
  for (/** Never probe arbitrary paths supplied by the browser.
   * @type {string} */ const tree of ['blogs', 'links']) {
    for await (/** Detect untracked archive paths without reading their contents.
     * @type {string} */ const path of documentPaths(workspace, tree, scan)) {
      if (!archives.has(path))
        issues.push({ kind: '索引冲突', path, detail: '归档未登记，请核对备份和归档标识' })
    }
  }
  for (/** Name the source, not the possibly sensitive filesystem exception.
   * @type {{title:string}} */ const error of scan.errors)
    issues.push({ kind: '索引冲突', path: error.title, detail: '检查文稿标识、权限与符号链接' })
  /** Live records, excluding unavailable material.
   * @type {RecordData[]} */
  const records = []
  /** Covers on archives live outside the extracted body.
   * @type {Map<string,unknown>} */
  const covers = new Map()
  for (/** Shared identity across moves.
   * @type {RecordData} */ let record of Object.values(state.records)) {
    /** Existing state before reconciliation.
     * @type {RecordData|undefined} */
    const owner = original.records[record.id]
    /** Always display an owned archive rather than its former draft or URL.
     * @type {string} */
    const path = record.archivePath ?? record.source
    if (record.archivePath && ['article', 'link'].includes(record.kind)) {
      try {
        if (!path.startsWith(record.kind === 'article' ? 'blogs/' : 'links/') || posix.normalize(path) !== path || path.includes('\\') || !/\.md$/i.test(path))
          throw new WorkspaceError('归档路径无效')
        /** A missing archive is not proof its identity should be removed.
         * @type {string|null} */
        const raw = await workspace.read(path)
        if (raw === null)
          throw new WorkspaceError('归档文件缺失，请从备份恢复')
        if (record.pendingArchiveRevision !== undefined)
          throw new WorkspaceError('归档尚未完成，请先运行 lazynote archive')
        record = record.kind === 'article' ? workspace.articleMaterial(record, raw, taxonomy) : workspace.bookmarkMaterial(record, raw, taxonomy)
        record.archived = archiveProjection(record)
        if (record.revision !== owner.revision)
          record.updatedAt = workspace.now().toISOString()
        record.archiveStatus = 'archived'
        record.archiveError = null
        covers.set(record.id, articleMetadata(raw).cover)
        state.records[record.id] = record
      }
      catch (error) {
        issues.push({ kind: '索引冲突', path, detail: error instanceof WorkspaceError ? error.message : '无法读取归档，请检查文件权限' })
        continue
      }
    }
    else if (!record.sourceAvailable || !(path.startsWith('notes/') || path.startsWith('drafts/'))) {
      continue
    }
    records.push(record)
    if (!XEUtils.isEqual(owner, record)) {
      affected.set(path, record.revision)
      if (owner) {
        previous.push(owner)
        if (owner.source !== record.source)
          affected.set(owner.source, null)
      }
      /** A move keeps the old ID; a copy is a new entry.
       * @type {string} */
      const detail = !owner ? '新增' : owner.source !== record.source ? `移自 ${owner.source}` : '更新'
      issues.push({ kind: '索引不一致', path, detail })
    }
  }
  for (/** Disappeared local documents only, never archived owners.
   * @type {RecordData} */ const record of Object.values(original.records)) {
    if (!state.records[record.id]) {
      previous.push(record)
      affected.set(record.source, null)
      issues.push({ kind: '索引不一致', path: record.source, detail: '移除索引条目，保留历史' })
    }
  }
  return { issues, records, covers, state, previous, affected }
}

/** Diagnose live files with the same vocabulary and ownership rules as sync.
 * @param {Workspace} workspace Explicit root.
 * @returns {Promise<Health>} Evidence without private source text or index internals.
 */
export async function checkHealth(workspace) {
  /** Resolve aliases once for all checks.
   * @type {import('./taxonomy.js').Taxonomy} */
  const taxonomy = await readTaxonomy(workspace)
  /** Do not persist this view.
   * @type {Awaited<ReturnType<typeof inspectIndex>>} */
  const { issues, records, covers, state } = await inspectIndex(workspace, taxonomy)
  if (!state)
    return { checked: 0, issues }
  /** One earlier path is sufficient evidence, even for a large group of copies.
   * @type {Map<string,string>} */
  const seen = new Map()
  /** Include parents of used child categories.
   * @type {Set<string>} */
  const used = new Set()
  for (/** Never inspect deleted documents or stale archive content.
   * @type {RecordData} */ const record of records) {
    /** Current owning path.
     * @type {string} */
    const path = record.archivePath ?? record.source
    if (record.category)
      used.add(record.category)
    else
      issues.push({ kind: '未分类', path, detail: record.categoryLocked ? '分类已锁定' : '文件头未指定主分类' })
    if (!record.tags.length || record.tagStatus !== 'tagged')
      issues.push({ kind: record.tags.length ? '标签待更新' : '缺失标签', path, detail: record.tagsLocked ? '标签已锁定' : '请核对文件头和正文' })
    /** Compare prose independently of titles and classification.
     * @type {string} */
    const text = record.collectedContent ?? record.content
    /** Omit a leading metadata block but retain Markdown examples.
     * @type {string} */
    const body = text.replace(frontMatter, '')
    /** URL matches also identify bookmarks with different snapshots of the same article.
     * @type {string} */
    const prose = body.trim()
    /** Keep empty documents out of duplicate groups.
     * @type {string|null} */
    const digest = prose ? createHash('sha256').update(prose.replace(/\r\n/g, '\n')).digest('hex') : null
    /** Show at most one matching record for each duplicate.
     * @type {string|null} */
    const match = record.url && seen.has(record.url) ? record.url : digest
    if (match && seen.has(match))
      issues.push({ kind: '疑似重复', path, detail: `${seen.get(match)}（${match === digest ? '正文' : '网址'}相同）` })
    if (digest)
      seen.set(digest, path)
    if (record.url)
      seen.set(record.url, path)
    await checkAttachments(workspace, path, body, covers.get(record.id) ?? articleMetadata(text).cover, issues)
  }
  for (/** Child references also keep a parent category in use.
   * @type {import('./taxonomy.js').Category} */ const parent of taxonomy.categories) {
    for (/** Report each unreferenced canonical category once.
     * @type {import('./taxonomy.js').Term} */ const child of parent.children ?? []) {
      if (used.has(child.name))
        used.add(parent.name)
      else
        issues.push({ kind: '未使用主分类', path: 'config/taxonomy.yml', detail: child.name })
    }
    if (!used.has(parent.name))
      issues.push({ kind: '未使用主分类', path: 'config/taxonomy.yml', detail: parent.name })
  }
  for (/** Alias-aware count shared with the dictionary manager.
   * @type {import('./candidates.js').TagUsage} */ const tag of countTags(records, taxonomy).tags) {
    if (!tag.count)
      issues.push({ kind: '未使用标签', path: 'config/taxonomy.yml', detail: tag.name })
  }
  return { checked: records.length, issues }
}

/** Hash exact index and configuration bytes, including direct edits to formatting.
 * @param {Workspace} workspace Bound root.
 * @returns {Promise<string>} Version of all non-document inputs.
 */
async function indexRevision(workspace) {
  /** Distinguish an absent file from an empty one.
   * @type {import('node:crypto').Hash} */
  const hash = createHash('sha256')
  for (/** No environment or model settings participate in maintenance.
   * @type {string} */ const path of ['.lazynote/state.json', 'config/settings.yml', 'config/taxonomy.yml']) {
    /** Read one file at a time; do not retain a second serialized index.
     * @type {string|null} */
    const raw = await workspace.read(path)
    hash.update(raw === null ? '-' : `${raw.length}:`)
    if (raw)
      hash.update(raw)
  }
  return hash.digest('hex')
}

/** Bind confirmation to the index, configuration, every live identity, path and exact file revision.
 * @param {Workspace} workspace Explicitly selected workspace.
 * @returns {Promise<{preview:Preview,inspection:Inspection,base:string}>} Internal write plan, not an API response.
 */
async function plan(workspace) {
  /** Exclude volatile timestamps on first discovery.
   * @type {string} */
  const base = await indexRevision(workspace)
  /** Fresh candidate built from the files, never a payload from the browser.
   * @type {Inspection} */
  const inspection = await inspectIndex(workspace, await readTaxonomy(workspace))
  /** Do not treat missing archives or unreadable directories as deletions.
   * @type {Issue|undefined} */
  const conflict = inspection.issues.find(/** Stop even if there are also repairable changes.
   * @param {Issue} issue Review item.
   * @returns {boolean} Requires manual resolution.
   */ issue => issue.kind === '索引冲突')
  if (conflict)
    throw new WorkspaceError(`${conflict.path}：${conflict.detail}。处理后请重新检查。`, 409)
  /** Detect moves as well as same-path edits with unchanged findings.
   * @type {import('node:crypto').Hash} */
  const hash = createHash('sha256').update(base)
  for (/** All source changes invalidate the earlier review.
   * @type {RecordData} */ const record of inspection.records)
    hash.update(JSON.stringify([record.id, record.archivePath ?? record.source, record.revision]))
  return { inspection, base, preview: { revision: hash.digest('hex'), changes: inspection.issues } }
}

/** List actual index mutations without issuing a receipt on disk.
 * @param {Workspace} workspace Bound root.
 * @returns {Promise<Preview>} Reviewable paths and opaque confirmation value.
 */
export async function previewIndex(workspace) {
  return (await plan(workspace)).preview
}

/** Serialize index repair with sync and governance. No writes to source Markdown.
 * @param {Workspace} workspace Bound root.
 * @param {{revision:string}} body Confirmed preview, never replacement data.
 * @returns {Promise<Health>} New diagnostics after committing the repaired index.
 */
export async function repairIndex(workspace, body) {
  if (typeof body?.revision !== 'string' || !/^[a-f0-9]{64}$/.test(body.revision))
    throw new WorkspaceError('请先预览索引修复范围')
  await workspace.lock('write', /** Compare under the same lock as publication of the index.
   * @returns {Promise<void>} Atomic replacement or conflict.
   */ async () => {
    /** Build again under lock; never trust preview material from the browser.
     * @type {Awaited<ReturnType<typeof plan>>} */
    const { inspection, preview, base } = await plan(workspace)
    if (body.revision !== preview.revision)
      throw new WorkspaceError('文稿、配置或索引已变化。未修复，请重新预览。', 409)
    if (!preview.changes.length)
      return
    for (/** Preserve even removed documents in content-addressed history.
     * @type {RecordData} */ const record of inspection.previous)
      await workspace.preserve(record.id, record.collectedContent ?? record.content)
    for (/** Editors do not participate in our write lock.
     * @type {[string,string|null]} */ const [path, expected] of inspection.affected) {
      /** Blank documents, like removed files, are not indexed.
       * @type {string|null} */
      const raw = await workspace.read(path)
      if (expected === null ? raw?.trim() : raw === null || createHash('sha256').update(raw).digest('hex') !== expected)
        throw new WorkspaceError(`${path} 已变化。未修复，请重新预览。`, 409)
    }
    if (await indexRevision(workspace) !== base)
      throw new WorkspaceError('索引或配置已变化。未修复，请重新预览。', 409)
    await workspace.saveState(inspection.state)
  })
  return checkHealth(workspace)
}
