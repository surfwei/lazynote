import { createHash } from 'node:crypto'
import { parseDocument } from 'yaml'
import { countTags } from './candidates.js'
import { applyTagChanges, previewTagChanges } from './tag-governance.js'
import { validateTaxonomy } from './taxonomy.js'
import { WorkspaceError } from './workspace.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */
/** @typedef {import('./taxonomy.js').Taxonomy} Taxonomy */
/** The only file editable by the taxonomy form.
 * @type {string} */
const file = 'config/taxonomy.yml'

/** Include comments and distinguish an absent file from an empty file.
 * @param {string|null} raw Exact source revision.
 * @returns {string} Optimistic concurrency token.
 */
function revision(raw) {
  return createHash('sha256').update(JSON.stringify(raw)).digest('hex')
}

/** Share the CLI schema and expose only its validation diagnostics.
 * @param {unknown} value Parsed configuration or form input.
 * @returns {Taxonomy} Checked, indexed taxonomy.
 */
function checked(value) {
  try {
    return validateTaxonomy(value)
  }
  catch (error) {
    throw new WorkspaceError(error.message)
  }
}

/** Keep the parsed document paired with the exact revision the maintainer saw.
 * @param {string|null} raw Current file, possibly absent before migration.
 * @returns {{document:import('yaml').Document,taxonomy:Taxonomy}} Comment-preserving document and validated fields.
 */
function parseFile(raw) {
  /** Never expose YAML source lines in an HTTP error.
   * @type {import('yaml').Document} */
  const document = parseDocument(raw ?? '{}')
  /** No YAML alias expansion, just as in readTaxonomy.
   * @type {unknown} */
  let input
  try {
    input = document.toJS({ maxAliasCount: 0 })
  }
  catch {
    throw new WorkspaceError(`${file}：不支持 YAML 锚点`)
  }
  if (document.errors.length)
    throw new WorkspaceError(`${file}：请检查 YAML 缩进与重复字段`)
  return { document, taxonomy: checked(input) }
}

/** Read the live candidate report without syncing, promoting or returning document bodies.
 * @param {Workspace} workspace Bound content root.
 * @returns {Promise<object>} Editable configuration, revision and usage rows.
 */
async function overview(workspace) {
  /** Read once for both the taxonomy and the revision.
   * @type {string|null} */
  const raw = await workspace.read(file)
  /** Use this dictionary for every record and the final count.
   * @type {{taxonomy:Taxonomy}} */
  const { taxonomy } = parseFile(raw)
  /** No model needed for usage counts.
   * @type {{records:import('./shared.js').NoteRecord[]}} */
  const { records } = await workspace.snapshot({ taxonomy, checkModel: false })
  return { revision: revision(raw), taxonomy, usage: countTags(records, taxonomy).tags }
}

/** Commit only the edited groups. Promotion and document updates are separate operations.
 * @param {Workspace} workspace Explicit management root.
 * @param {{revision:string,taxonomy:Partial<Taxonomy>}} body Form changes and revision.
 * @returns {Promise<{revision:string}>} Resulting configuration revision.
 */
async function update(workspace, body) {
  if (!body?.taxonomy || typeof body.taxonomy !== 'object' || Array.isArray(body.taxonomy) || !Object.keys(body.taxonomy).length)
    throw new WorkspaceError('请提交要修改的分类或标签规则')
  return workspace.lock('write', /** Serialize changes with sync and tag governance.
   * @returns {Promise<{revision:string}>} Written revision.
   */ async () => {
    /** Check before parsing so conflicting edits are never overwritten, even invalid YAML.
     * @type {string|null} */
    const raw = await workspace.read(file)
    if (revision(raw) !== body.revision)
      throw new WorkspaceError('分类词典已被修改。请保留输入，重新载入后再核对。', 409)
    /** Preserve comments and configuration outside the submitted groups.
     * @type {ReturnType<typeof parseFile>} */
    const { document, taxonomy } = parseFile(raw)
    /** Validate names across all groups, including untouched ones.
     * @type {Taxonomy} */
    const next = checked({ ...taxonomy, ...body.taxonomy })
    for (/** The shared validator rejects every unknown key.
     * @type {string} */ const key of Object.keys(body.taxonomy))
      document.set(key, document.createNode(next[key]))
    /** Keep an exact prior version for recovery.
     * @type {string} */
    const text = document.toString()
    if (raw === null)
      await workspace.exclusive(file, text)
    else if (text !== raw) {
      await workspace.preserve('taxonomy', raw)
      await workspace.replaceSource(file, raw, text)
    }
    return { revision: revision(text) }
  })
}

/** Only available via the protected settings listener.
 * @type {Record<string,(workspace:Workspace,body:object)=>Promise<object>>} */
const taxonomyRoutes = {
  'GET taxonomy': overview,
  'PUT taxonomy': update,
  'POST taxonomy/preview': previewTagChanges,
  'POST taxonomy/apply': /** Never trust a submitted list of files; rebuild the plan under the governance lock.
   * @param {Workspace} workspace Bound workspace.
   * @param {import('./tag-governance.js').TagRequest & {revision:string}} body Operation and preview token.
   * @returns {Promise<import('./tag-governance.js').TagPreview>} Confirmed scope.
   */ (workspace, body) => applyTagChanges(workspace, body, body?.revision),
}

export { taxonomyRoutes }
