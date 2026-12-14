import { parse as parseEnv } from 'dotenv'
import { parseDocument } from 'yaml'

/** @typedef {{id:string,name:string,model:string,baseURL:string,apiKeyEnv:string}} ModelProfile */
/** @typedef {{default?:string,models:ModelProfile[]}} ModelProfiles */

/** Validate without including rejected input or embedded credentials in the diagnostic.
 * @param {string} value User-configured OpenAI-compatible API base.
 * @returns {string} Normalized absolute HTTP(S) base address.
 * @throws {Error} Unsafe or malformed endpoint.
 */
export function modelBaseURL(value) {
  /** URL parsing must not echo raw input in an error.
   * @type {URL|null} */
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[?#\s]/u.test(value))
    throw new Error('模型 baseURL 必须是不含凭据、查询参数和片段的 HTTP(S) 地址')
  return url.href.replace(/\/+$/, '')
}

/** Check the same public profile shape on direct edits and settings submissions.
 * @param {unknown} input Untrusted parsed document.
 * @returns {ModelProfiles} Credential references only, with one explicit default when populated.
 * @throws {Error} Rejects ambiguous defaults, invalid references and inline secret fields.
 */
export function validateModels(input) {
  if (!input || typeof input !== 'object' || !('models' in input) || !Array.isArray(input.models)
    || Object.keys(input).some(/** Do not allow a second location for model credentials.
     * @param {string} key Submitted field.
     * @returns {boolean} Unknown field.
     */ key => key !== 'models' && key !== 'default'))
    throw new Error('config/models.yml 必须包含 models 列表，仅支持 models 和 default')
  /** Model IDs select exactly one service, never a fallback sequence.
   * @type {Set<string>} */
  const ids = new Set()
  /** Only these validated properties can be returned to a settings client.
   * @type {string[]} */
  const fields = ['id', 'name', 'model', 'baseURL', 'apiKeyEnv']
  /** Names have no effect on provider selection.
   * @type {ModelProfile[]} */
  const models = []
  for (/** Untrusted YAML or settings entry.
   * @type {Record<string,unknown>} */ const item of input.models) {
    if (!item || typeof item !== 'object' || Object.keys(item).length !== fields.length)
      throw new Error('模型只允许 id、name、model、baseURL 和 apiKeyEnv，不可填写密钥')
    for (/** Required single-line string.
     * @type {string} */ const key of fields) {
      if (typeof item[key] !== 'string' || !item[key].trim() || /\p{Cc}/u.test(item[key]))
        throw new Error(`模型 ${key} 需要非空单行文字`)
    }
    /** Explicitly reconstruct to exclude any extra provider data.
     * @type {ModelProfile} */
    const { id, name, model, baseURL, apiKeyEnv } = /** @type {ModelProfile} */ (item)
    if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(id) || ids.has(id))
      throw new Error('模型 id 重复或包含不支持的字符')
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv))
      throw new Error('apiKeyEnv 必须是工作区 .env 中的变量名')
    ids.add(id)
    models.push({ id, name: name.trim(), model: model.trim(), baseURL: modelBaseURL(baseURL), apiKeyEnv })
  }
  if (!models.length && !('default' in input))
    return { models }
  if (!('default' in input) || typeof input.default !== 'string' || !ids.has(input.default))
    throw new Error('config/models.yml 的 default 必须指定唯一已有模型，空列表请移除 default')
  return { default: input.default, models }
}

/** Parse a configuration without exposing source snippets on malformed YAML.
 * @param {string|null} raw Exact file bytes or absent file.
 * @returns {ModelProfiles} Validated profiles or template defaults.
 */
export function parseModels(raw) {
  if (raw === null)
    return { models: [] }
  /** Do not let YAML warnings print raw configuration lines to stderr.
   * @type {import('yaml').Document} */
  const document = parseDocument(raw, { prettyErrors: false })
  if (document.errors.length || document.warnings.length)
    throw new Error('config/models.yml 无法解析，请检查重复字段、缩进和标记')
  /** Decode without alias expansion or raw parser diagnostics.
   * @type {unknown} */
  let input
  try {
    input = document.toJS({ maxAliasCount: 0 })
  }
  catch {
    throw new Error('config/models.yml 无法解析，请检查锚点')
  }
  return validateModels(input)
}

/** Read only the public model definitions in the selected workspace.
 * @param {import('./workspace.js').Workspace} workspace Guarded local file reader.
 * @returns {Promise<ModelProfiles>} Validated profiles, with no secret values.
 */
export async function readModels(workspace) {
  return parseModels(await workspace.read('config/models.yml'))
}

/** Resolve exactly one provider from this workspace, never the invoking folder or another profile.
 * @param {import('./workspace.js').Workspace} workspace Owning workspace.
 * @param {string} [id] Explicit profile for a connection test or sample, otherwise the default.
 * @param {string|null} [saved] Exact server-read file used to verify the user's selection.
 * @returns {Promise<import('./shared.js').ModelConfig|null>} Private credentials or unconfigured.
 * @throws {Error} An explicitly selected model must exist and have a key.
 */
export async function readModelConfig(workspace, id, saved) {
  /** Validate the entire selection before reading any sensitive data.
   * @type {ModelProfiles} */
  const profiles = saved === undefined ? await readModels(workspace) : parseModels(saved)
  /** Explicit unknown selections must not fall back to another model.
   * @type {ModelProfile|undefined} */
  const profile = profiles.models.find(/** Check identity, never list order.
   * @param {ModelProfile} entry Configured profile.
   * @returns {boolean} Whether this is the requested profile.
   */ entry => entry.id === (id ?? profiles.default))
  if (id !== undefined && !profile)
    throw new Error('所选模型不存在，请重新加载模型配置')
  /** Resolve only from the owning workspace, not arbitrary process environment variables.
   * @type {Record<string,string>} */
  const env = parseEnv(await workspace.read('.env') ?? '')
  if (profile) {
    /** A missing key cannot trigger the single-model configuration.
     * @type {string|undefined} */
    const apiKey = Object.hasOwn(env, profile.apiKeyEnv) ? env[profile.apiKeyEnv].trim() : undefined
    if (!apiKey)
      throw new Error('所选模型未配置密钥，请检查工作区 .env')
    return { baseURL: profile.baseURL, model: profile.model, apiKey }
  }
  /** The initial models: [] template supports the documented single-provider .env setup.
   * @type {string|undefined} */
  const apiKey = env.OPENAI_API_KEY?.trim()
  /** A single model is configured only when the template has been filled in.
   * @type {string|undefined} */
  const model = env.OPENAI_MODEL?.trim()
  if (!apiKey || !model)
    return null
  return { apiKey, model, baseURL: modelBaseURL(env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1') }
}
