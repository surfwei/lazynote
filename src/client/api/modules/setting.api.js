import axios from 'axios'
import { shallowRef } from 'vue'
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

/** Call only same-origin management endpoints with an explicit listener capability.
 * @param {'GET'|'POST'|'PUT'} method Form operation.
 * @param {string} path Known API route, not a filesystem path.
 * @param {object} [body] Validated form values.
 * @returns {Promise<object>} Unwrapped response, or a recoverable status error.
 */
export async function settingApi(method, path, body) {
  /** The management origin must never forward its capability to a redirect target.
   * @type {import('axios').AxiosResponse<{code:number,data:object,message:string}>} */
  let response
  try {
    response = await axios.request({
      method, url: `${location.origin}/api/${path}`, data: body,
      adapter: 'fetch', fetchOptions: { redirect: 'error' }, withCredentials: false,
      headers: { Authorization: `Bearer ${capability}` },
      timeout: 60000, validateStatus: null,
    })
  }
  catch {
    // Axios errors include the request headers. Do not surface them to callers.
    throw new Error('未收到设置服务响应，请检查终端，重载核对保存结果后再试。')
  }
  /** Only API envelopes are rendered to users.
   * @type {{code:number,data:object,message:string}} */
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
