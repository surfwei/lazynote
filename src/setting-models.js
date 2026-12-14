import { createHash } from 'node:crypto'
import { stringify } from 'yaml'
import { previewClassifier, testModel, validateTaxonomyPrompt } from './ai.js'
import { parseModels, validateModels } from './models.js'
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

/** Distinguish absent files from existing empty files.
 * @param {string|null} raw Exact current text.
 * @returns {string} Opaque file revision.
 */
function revision(raw) {
  return createHash('sha256').update(JSON.stringify(raw)).digest('hex')
}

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
    if (revision(await workspace.read(file)) !== expected)
      throw new WorkspaceError(`${file} 已被修改。请保留输入，重新载入后再核对。`, 409)
    await workspace.atomic(file, text)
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
 * @param {Workspace} workspace Selected workspace.
 * @param {object} body Explicit profile and optional sample.
 * @param {boolean} preview True only for the dedicated sample endpoint.
 * @returns {Promise<object>} Validated classification or connection status, never a raw completion.
 * @throws {WorkspaceError} Changed configuration, rejected sample or unavailable provider.
 */
async function runModel(workspace, body, preview) {
  /** Only server-owned file contents can determine the endpoint or key reference.
   * @type {string|null} */
  const saved = await workspace.read(modelsFile)
  if (revision(saved) !== body?.revision)
    throw new WorkspaceError('模型配置已变化。请重新载入并核对服务地址后再试。', 409)
  try {
    if (preview) {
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

/** Send only the classifier's fixed connection probe.
 * @param {Workspace} workspace Selected workspace.
 * @param {object} body Selection and revision.
 * @returns {Promise<object>} Successful connection status.
 */
function connect(workspace, body) {
  return runModel(workspace, body, false)
}

/** Preview only the submitted sample and preference draft.
 * @param {Workspace} workspace Selected workspace.
 * @param {object} body Selection and sample.
 * @returns {Promise<object>} Validated preview.
 */
function preview(workspace, body) {
  return runModel(workspace, body, true)
}

/** Capability-protected model operations only.
 * @type {Record<string,(workspace:Workspace,body:object)=>Promise<object>>} */
const modelRoutes = {
  'GET models': getProfiles,
  'PUT models': saveProfiles,
  'GET models/prompt': getPrompt,
  'PUT models/prompt': savePrompt,
  'POST models/test': connect,
  'POST models/preview': preview,
}

export { modelRoutes }
