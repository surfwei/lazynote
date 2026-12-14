import { stringify } from 'yaml'
import { previewClassifier, testModel, validateTaxonomyPrompt } from './ai.js'
import { parseModels, validateModels } from './models.js'
import { revision } from './setting-revision.js'
import { defaultTaxonomyPrompt } from './templates.js'
import { WorkspaceError } from './workspace.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */
/** @typedef {import('./models.js').ModelProfiles} Profiles */
/** Only credential references are allowed in this file.
 * @type {string} */
const modelsFile = 'config/models.yml'
/** The prompt is independently editable without touching model definitions.
 * @type {string} */
const promptFile = 'config/prompts/taxonomy.md'

/** Serialize one form write with all other workspace writers.
 * @param {Workspace} workspace Current workspace.
 * @param {string} file Fixed route-owned filename.
 * @param {string} expected Revision at load time.
 * @param {string} text Checked replacement.
 * @returns {Promise<string>} New revision.
 * @throws {WorkspaceError} Concurrent editor change.
 */
async function save(workspace, file, expected, text) {
  return workspace.lock('write', /** Check the file inside the write lock.
   * @returns {Promise<string>} Committed revision.
   */ async () => {
    /** Keep the approved bytes for the final comparison after staging.
     * @type {string|null} */
    const raw = await workspace.read(file)
    if (revision(raw) !== expected)
      throw new WorkspaceError(`${file} 已被修改。请保留输入，重新载入后再核对。`, 409)
    await workspace.atomic(file, text, raw)
    return revision(text)
  })
}

/** Read only user-facing profile fields. Never resolve any keys during a form read.
 * @param {Workspace} workspace Selected workspace.
 * @returns {Promise<{profiles:Profiles,revision:string}>} Profiles matching the exact file revision.
 */
async function getProfiles(workspace) {
  /** One read for validation and conflict detection.
   * @type {string|null} */
  const raw = await workspace.read(modelsFile)
  try {
    return { profiles: parseModels(raw), revision: revision(raw) }
  }
  catch (error) {
    throw new WorkspaceError(error.message)
  }
}

/** Save validated definitions without accessing credentials or contacting any provider.
 * @param {Workspace} workspace Selected workspace.
 * @param {object} body Submitted profiles and revision.
 * @returns {Promise<{profiles:Profiles,revision:string}>} Saved profiles and revision.
 */
async function saveProfiles(workspace, body) {
  /** Use exactly the validator used by direct file edits and CLI classification.
   * @type {Profiles} */
  let profiles
  try {
    profiles = validateModels(body?.profiles)
  }
  catch (error) {
    throw new WorkspaceError(error.message)
  }
  return { profiles, revision: await save(workspace, modelsFile, body.revision, stringify(profiles)) }
}

/** Apply the classifier's preference rules without calling a model.
 * @param {unknown} value File text or submitted draft.
 * @returns {string} Validated prompt.
 * @throws {WorkspaceError} Safe validation error.
 */
function preference(value) {
  try {
    return validateTaxonomyPrompt(value)
  }
  catch (error) {
    throw new WorkspaceError(error.message)
  }
}

/** Load both the current preference and the template for local reset.
 * @param {Workspace} workspace Selected workspace.
 * @returns {Promise<object>} Editable draft and its revision.
 */
async function getPrompt(workspace) {
  /** Preserve whitespace in the editable Markdown.
   * @type {string|null} */
  const raw = await workspace.read(promptFile)
  return { prompt: preference(raw ?? defaultTaxonomyPrompt), defaultPrompt: defaultTaxonomyPrompt, revision: revision(raw) }
}

/** Save one preference draft independently of model profiles.
 * @param {Workspace} workspace Selected workspace.
 * @param {object} body Prompt and original revision.
 * @returns {Promise<object>} Saved prompt and revision.
 */
async function savePrompt(workspace, body) {
  /** Preserve exactly the accepted preference.
   * @type {string} */
  const prompt = preference(body?.prompt)
  return { prompt, revision: await save(workspace, promptFile, body.revision, prompt) }
}

/** Pin each explicit action to the exact saved service the user reviewed. A second file
 * read could redirect a private sample to a different provider with the same profile ID.
 * @param {'test'|'preview'} action Explicit operation bound by the route.
 * @param {Workspace} workspace Selected workspace.
 * @param {object} body Explicit profile and optional sample.
 * @returns {Promise<object>} Validated classification or connection status, never a raw completion.
 * @throws {WorkspaceError} Changed configuration, rejected sample or unavailable provider.
 */
async function runModel(action, workspace, body) {
  /** Only server-owned file contents can determine the endpoint or key reference.
   * @type {string|null} */
  const saved = await workspace.read(modelsFile)
  if (revision(saved) !== body?.revision)
    throw new WorkspaceError('模型配置已变化。请重新载入并核对服务地址后再试。', 409)
  try {
    if (action === 'preview') {
      return await previewClassifier(workspace, {
        id: body.id, title: body.title, content: body.content, prompt: preference(body.prompt),
      }, saved)
    }
    await testModel(workspace, body.id, saved)
    return { connected: true }
  }
  catch (error) {
    if (error.code || error instanceof WorkspaceError)
      throw error
    throw new WorkspaceError(error.message)
  }
}

/** Capability-protected model operations only.
 * @type {Record<string,(workspace:Workspace,body:object)=>Promise<object>>} */
const modelRoutes = {
  'GET models': getProfiles,
  'PUT models': saveProfiles,
  'GET models/prompt': getPrompt,
  'PUT models/prompt': savePrompt,
  'POST models/test': runModel.bind(null, 'test'),
  'POST models/preview': runModel.bind(null, 'preview'),
}

export { modelRoutes }
