import { client } from '../client.js'

/** Read only presentation settings and the opaque local history namespace.
 * @returns {Promise<import('../../preferences.js').ReaderPreferences>} Validated public settings projection.
 */
export async function readPreferences() {
  /** Bound initial routing delay even if a local service hangs.
   * @type {import('axios').AxiosResponse<import('../../types.js').ApiEnvelope<import('../../preferences.js').ReaderPreferences>>} */
  const response = await client.get('/settings', { timeout: 3000 })
  return response.data.data
}
