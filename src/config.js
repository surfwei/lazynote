import { resolve } from 'node:path'
import process from 'node:process'
import 'dotenv/config'

/** Locate dotenv's selected file relative to the CLI invocation project.
 * @returns {string} Absolute user-project configuration path, never the installation directory.
 */
export function modelConfigPath() {
  return resolve(process.env.DOTENV_CONFIG_PATH || '.env')
}

/** Read complete model credentials and validate the configured endpoint.
 * @param {NodeJS.ProcessEnv} [environment] Environment containing optional OpenAI-compatible model settings.
 * @returns {import('./shared.js').ModelConfig | null} Complete model configuration, or null when a key or model name is absent.
 * @throws {Error} Rejects a configured base URL that is malformed, unsupported, or contains credentials.
 */
export function readModelConfig(environment = process.env) {
  /** Optional trimmed bearer credential; classification stays unconfigured when it is absent.
 * @type {string | undefined} */
  const apiKey = environment.OPENAI_API_KEY?.trim()
  /** Optional trimmed model identifier required together with the bearer credential.
 * @type {string | undefined} */
  const model = environment.OPENAI_MODEL?.trim()
  if (!apiKey || !model)
    return null
  /** Normalized OpenAI-compatible API base address with trailing separators removed.
 * @type {string} */
  const baseURL = (environment.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '')
  /** Parsed model base address checked for supported transport and embedded credentials.
 * @type {URL} */
  const parsed = new URL(baseURL)
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('OPENAI_BASE_URL 必须是不含用户名或密码的 HTTP(S) 地址')
  }
  return { baseURL, apiKey, model }
}

/** Resolve the selected content workspace.
 * @returns {string} Absolute workspace directory selected by LAZYNOTE_ROOT or the current directory.
 */
export function workspaceRoot() {
  return resolve(process.env.LAZYNOTE_ROOT || process.cwd())
}
