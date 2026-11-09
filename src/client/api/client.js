import axios from 'axios'
import { useErrors } from '../stores/errors.js'
/**
 * Reuse one same-origin transport with bounded request time and normalized envelopes.
 * @type {import('axios').AxiosInstance}
 */
const client = axios.create({
  baseURL: '/api',
  timeout: 30000,
  headers: { Accept: 'application/json' },
})
/**
 * Forward an existing session token without adding a login workflow.
 * @param {import('axios').InternalAxiosRequestConfig} config Pending request.
 * @returns {import('axios').InternalAxiosRequestConfig} Authorized configuration.
 */
function authorize(config) {
  /**
   * Forward only a credential already supplied by the current session.
   * @type {string|null}
   */
  const token = sessionStorage.getItem('lazynote.token')
  if (token)
    config.headers.Authorization = `Bearer ${token}`
  return config
}
/**
 * Reject unsuccessful standard envelopes at the reusable transport seam.
 * @param {import('axios').AxiosResponse<import('../types.js').ApiEnvelope<unknown>>} response Service response.
 * @returns {import('axios').AxiosResponse<import('../types.js').ApiEnvelope<unknown>>} Successful envelope.
 */
function acceptResponse(response) {
  if (response.data.code !== 0) {
    /**
     * Preserve the backend's actionable explanation instead of a transport-only status.
     * @type {Error}
     */
    const failure = new Error(response.data.message || '读取工作区失败')
    useErrors().report(failure)
    throw failure
  }
  return response
}
/**
 * Normalize connection and HTTP failures once while leaving cancellation silent.
 * @param {unknown} failure Transport failure.
 * @returns {Promise<never>} Rejected normalized failure.
 */
function rejectResponse(failure) {
  if (axios.isCancel(failure))
    return Promise.reject(failure)
  /**
   * Prefer the standard backend message for HTTP errors, including 401 and 500.
   * @type {string}
   */
  const message = axios.isAxiosError(failure)
    ? failure.response?.data?.message || failure.message
    : failure instanceof Error
      ? failure.message
      : '无法连接本地服务，请运行 lazynote web 后重试。'
  /**
   * Expose the same human-readable failure to notifications and request consumers.
   * @type {Error}
   */
  const normalized = new Error(message)
  useErrors().report(normalized)
  return Promise.reject(normalized)
}
client.interceptors.request.use(authorize)
client.interceptors.response.use(acceptResponse, rejectResponse)
export { client }
