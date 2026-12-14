import axios from 'axios'
import { shallowReactive, shallowRef } from 'vue'
import { applyLocale } from '../../locale.js'

/** The authorized entry opens General first. Share its validated appearance without a second workspace scan.
 * @type {import('vue').ShallowRef<import('../../appearance.js').Appearance|null>} */
const savedSettings = shallowRef(null)
export { savedSettings }

/** Fragment is removed before the router starts; never persist it to browser storage.
 * @type {string} */
const capability = new URLSearchParams(location.hash.slice(1)).get('token')
if (capability)
  history.replaceState(null, '', location.pathname)

/** @typedef {{key:symbol,result:Promise<object>,cancel:()=>void,retry:()=>void}} SettingRead */
/** Controls are per endpoint: model profiles and the prompt can load independently.
 * @type {Map<string,SettingRead>} */
const pendingReads = shallowReactive(new Map())
export { pendingReads }

/** Share a pending read without giving the shell control over writes or provider calls.
 * @param {'GET'|'POST'|'PUT'} method Form operation.
 * @param {string} path Known API route.
 * @param {object} [body] Validated form values.
 * @returns {Promise<object>} The original form awaits the final attempt, even after retry.
 */
export async function settingApi(method, path, body) {
  if (method !== 'GET')
    return request(method, path, body)
  if (pendingReads.has(path))
    return pendingReads.get(path).result
  /** Each attempt owns its network request and delay indicators.
   * @type {AbortController} */
  const controller = new AbortController()
  /** Remove a cancelled read immediately so navigation can load the same endpoint again.
   * @returns {void}
   */
  function cancel() {
    if (pendingReads.get(path) === read)
      pendingReads.delete(path)
    controller.abort()
  }
  /** Interrupt the old transport, not the awaiting form.
   * @returns {void}
   */
  function retry() {
    controller.abort('retry')
  }
  /** Ignore stale completions, including a retry superseded by navigation.
   * @returns {Promise<object>} Only the active read can update the form.
   */
  async function load() {
    try {
      return await request('GET', path, undefined, controller.signal)
    }
    catch (error) {
      if (!controller.signal.aborted)
        throw error
      if (controller.signal.reason === 'retry' && pendingReads.get(path) === read) {
        pendingReads.delete(path)
        return settingApi('GET', path)
      }
      throw new Error('读取已取消。')
    }
    finally {
      if (pendingReads.get(path) === read)
        pendingReads.delete(path)
    }
  }
  /** The reactive map never contains credentials or submitted values.
   * @type {SettingRead} */
  const read = { key: Symbol(path), cancel, retry, result: load() }
  pendingReads.set(path, read)
  return read.result
}

/** Call only same-origin management endpoints with an explicit listener capability.
 * @param {'GET'|'POST'|'PUT'} method Form operation.
 * @param {string} path Known API route, not a filesystem path.
 * @param {object} [body] Validated form values.
 * @param {AbortSignal} [signal] Only GET requests support interruption.
 * @returns {Promise<object>} Unwrapped response, or a recoverable status error.
 */
async function request(method, path, body, signal) {
  /** The management origin must never forward its capability to a redirect target.
   * @type {import('axios').AxiosResponse<import('../../../shared.js').ApiResponse<object>>} */
  let response
  try {
    response = await axios.request({
      method, url: `${location.origin}/api/${path}`, data: body, signal,
      adapter: 'fetch', fetchOptions: { redirect: 'error' }, withCredentials: false,
      headers: { Authorization: `Bearer ${capability}` },
      timeout: 60000, validateStatus: null,
    })
  }
  catch {
    // Axios errors include the request headers. Do not surface them to callers.
    throw new Error('未收到设置服务响应，请检查终端，重载核对保存结果后再试。')
  }
  signal?.throwIfAborted()
  /** Only API envelopes are rendered to users.
   * @type {import('../../../shared.js').ApiResponse<object>} */
  const result = response.data
  if (response.status !== 200 || result?.code !== 0)
    throw Object.assign(new Error(result?.message || '设置服务响应无效'), { status: response.status })
  if (path === 'settings') {
    applyLocale(result.data.settings)
    /** Keep the shell independent of each form's mutable draft.
     * @type {import('../../appearance.js').Appearance} */
    const { theme, density, fontSize, lineWidth } = result.data.settings
    savedSettings.value = { theme, density, fontSize, lineWidth }
  }
  return result.data
}
