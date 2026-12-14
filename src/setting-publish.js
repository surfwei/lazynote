import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { parseDocument } from 'yaml'
import { checkedFile, previewPublication, publicationAllowlist } from './publication.js'
import { validateTaxonomy } from './taxonomy.js'
import { publicationExclusions, publicationMapping } from './publication-rules.js'
import { parseSeo, validateSeo } from './seo.js'
import { revision } from './setting-revision.js'
import { WorkspaceError } from './workspace.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */
/** Preserve any BOM in the revision and reject malformed UTF-8, like the publisher.
 * @type {TextDecoder} */
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
/** Only the form's fixed filenames can reach the filesystem.
 * @type {string[]} */
const files = ['config/seo.yml', 'config/publish.yml', 'publish.txt', 'config/settings.yml', 'config/taxonomy.yml']

/** Match the publisher's regular-file checks even when the editor has replaced a path.
 * @param {Workspace} workspace Local workspace.
 * @param {string} path Fixed configuration filename.
 * @returns {Promise<string|null>} Exact contents, distinguishing a missing file from an empty file.
 */
async function read(workspace, path) {
  try {
    return utf8.decode(await readFile(await checkedFile(workspace, path)))
  }
  catch (error) {
    if (error.code === 'ENOENT')
      return null
    throw new WorkspaceError(`无法安全读取 ${path}，请检查文件类型、权限和 UTF-8 编码。`)
  }
}

/** Bind all settings used by the form to a single revision, including general settings.
 * @param {Workspace} workspace Startup workspace.
 * @returns {Promise<{raw:(string|null)[],revision:string}>} Private snapshot.
 */
async function snapshot(workspace) {
  /** Read from disk rather than a cached service configuration.
   * @type {(string|null)[]} */
  const raw = await Promise.all(files.map(/** Read only the known paths.
   * @param {string} path Fixed filename.
   * @returns {Promise<string|null>} Unmodified source.
   */ path => read(workspace, path)))
  return { raw, revision: revision(raw) }
}

/** Never preview or apply a stale form.
 * @param {string} actual Current disk state.
 * @param {string} expected Loaded form state.
 * @returns {void} Proceeds only for the same files.
 * @throws {WorkspaceError} Editor changes require explicit reload.
 */
function check(actual, expected) {
  if (actual !== expected)
    throw new WorkspaceError('设置或发布文件已被修改。请保留输入，重新载入后再核对。', 409)
}

/** An invalid or missing blacklist is never equivalent to explicit empty exclusions.
 * @param {string|null} raw Rules file.
 * @returns {string[]|null} Only null requires deliberate replacement.
 */
function exclusions(raw) {
  try {
    return publicationExclusions(raw ?? '')
  }
  catch {
    return null
  }
}

/** Project only fields intended for the publication panel.
 * @param {Awaited<ReturnType<typeof snapshot>>} state Private snapshot.
 * @returns {object} Current form.
 */
function project({ revision, raw: [seo, rules, manifest, , dictionary] }) {
  try {
    /** The same snapshot determines both legacy ownership and the submitted revision.
     * @type {import('./taxonomy.js').Taxonomy} */
    const taxonomy = validateTaxonomy(dictionary === null ? {} : publicationMapping(dictionary))
    return { revision, seo: parseSeo(seo, taxonomy), exclude: exclusions(rules), manifest: manifest ?? '' }
  }
  catch (error) {
    throw new WorkspaceError(error.message)
  }
}

/** Keep untouched YAML bytes and comments when updating an existing mapping.
 * @param {string|null} raw Exact prior contents.
 * @param {object} previous Effective settings before editing.
 * @param {object} value Validated form values.
 * @returns {string} New document text.
 */
function patch(raw, previous, value) {
  if (raw !== null && isDeepStrictEqual(previous, value))
    return raw
  /** Update only edited keys, retaining file-level comments.
   * @type {import('yaml').Document} */
  const document = parseDocument(raw ?? '{}')
  for (/** Validated form field.
   * @type {[string,unknown]} */ const [key, field] of Object.entries(value)) {
    if (raw === null || !isDeepStrictEqual(previous[key], field))
      document.set(key, field)
  }
  return document.toString()
}

/** Prepare every file before any change to the workspace.
 * @param {(string|null)[]} raw Current configuration.
 * @param {object} body Complete publication form.
 * @returns {string[]} Validated replacements only.
 * @throws {WorkspaceError} Invalid rules or metadata.
 */
function prepare([seo, rules], body) {
  /** Repairing a missing or malformed file requires an explicit choice in this form.
   * @type {string[]|null} */
  const exclude = exclusions(rules)
  if (exclude === null && body.replaceInvalid !== true)
    throw new WorkspaceError('config/publish.yml 缺失或无效，请先修复文件或确认重设排除列表。')
  if (!Array.isArray(body.exclude) || typeof body.manifest !== 'string' || !body.seo
    || Object.keys(body).length !== (exclude === null ? 5 : 4))
    throw new WorkspaceError('请提交站点设置、笔记排除列表和博客与收藏许可。')
  try {
    publicationAllowlist(body.manifest)
    /** Verify serialized YAML against the same rules as a direct file edit.
     * @type {string} */
    const nextSeo = patch(seo, parseSeo(seo), validateSeo(body.seo))
    parseSeo(nextSeo)
    /** Never treat a missing rules file as an empty list.
     * @type {string} */
    const nextRules = patch(exclude === null ? null : rules, { exclude }, { exclude: body.exclude })
    publicationExclusions(nextRules)
    return [nextSeo, nextRules, body.manifest]
  }
  catch (error) {
    throw new WorkspaceError(error.message)
  }
}

/** Commit under the common writer lock. Do not undo someone else's concurrent edit.
 * @param {Workspace} workspace Local workspace.
 * @param {object} body Revision and publication form.
 * @returns {Promise<object>} Fresh projection and revision.
 */
async function save(workspace, body) {
  return workspace.lock('write', /** Check all files before starting any replacement.
   * @returns {Promise<object>} Reloaded form.
   */ async () => {
    /** All displayed files must still match even if the user edited only one field.
     * @type {Awaited<ReturnType<typeof snapshot>>} */
    const { revision, raw } = await snapshot(workspace)
    check(revision, body?.revision)
    /** Validate the entire form before the first write.
     * @type {string[]} */
    const next = prepare(raw, body)
    /** Changed files already installed by this save.
     * @type {number[]} */
    const installed = []
    try {
      for (/** Each replacement is preceded by its own final byte check.
       * @type {number} */ let i = 0; i < next.length; i++) {
        if (next[i] !== raw[i]) {
          await workspace.atomic(files[i], next[i], raw[i])
          installed.push(i)
        }
      }
      /** Catch concurrent edits to unchanged files while replacements were being made.
       * @type {Awaited<ReturnType<typeof snapshot>>} */
      const saved = await snapshot(workspace)
      if (!isDeepStrictEqual(saved.raw, [...next, ...raw.slice(next.length)]))
        throw new WorkspaceError('保存时设置文件发生变化，请重新载入核对。', 409)
      return project(saved)
    }
    catch (error) {
      /** A second editor may own one destination, not the rest of the rollback.
       * @type {unknown} */
      let failure = error
      for (/** Restore in reverse order, only if our own bytes are still in place.
       * @type {number} */ const i of installed.reverse()) {
        try {
          await workspace.atomic(files[i], raw[i], next[i])
        }
        catch (restoreError) {
          if (!(restoreError instanceof WorkspaceError && restoreError.status === 409))
            failure = restoreError
        }
      }
      throw failure
    }
  })
}

/** Review the same saved rules as the CLI without accepting checkout or command parameters.
 * @param {Workspace} workspace Local workspace.
 * @param {object} body Displayed revision only.
 * @returns {Promise<object>} Selected paths, warnings and public counts.
 */
async function preview(workspace, body) {
  if (!body?.revision || Object.keys(body).length !== 1)
    throw new WorkspaceError('预览只接受已保存的设置修订。')
  check((await snapshot(workspace)).revision, body.revision)
  /** Only public scope and operator warnings; never record bodies.
   * @type {Awaited<ReturnType<typeof previewPublication>>} */
  let report
  try {
    report = await previewPublication(workspace)
  }
  catch (error) {
    if (error instanceof WorkspaceError)
      throw error
    throw new WorkspaceError(error.code ? '预览失败，请检查归档与附件的文件权限。' : error.message)
  }
  check((await snapshot(workspace)).revision, body.revision)
  return report
}

/** No route for export, arbitrary commands or checkout access.
 * @type {Record<string,(workspace:Workspace,body:object)=>Promise<object>>} */
const publishRoutes = {
  'GET publish': /** Load only the safe projection.
   * @param {Workspace} workspace Local workspace.
   * @returns {Promise<object>} Current settings.
   */ async workspace => project(await snapshot(workspace)),
  'PUT publish': save,
  'POST publish/preview': preview,
}

export { publishRoutes }
