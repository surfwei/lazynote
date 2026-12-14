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
  /** No implicit delegation to another local service.
   * @type {Response} */
  const response = await fetch(`/api/${path}`, {
    method, redirect: 'error', credentials: 'omit',
    headers: { Authorization: `Bearer ${capability}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  /** Only API envelopes are rendered to users.
   * @type {{code:number,data:object,message:string}} */
  const result = await response.json()
  if (!response.ok || result.code)
    throw Object.assign(new Error(result.message), { status: response.status })
  return result.data
}
