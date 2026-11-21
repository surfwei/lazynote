import { isPublic } from '../../public-mode.js'
import { client } from '../client.js'
import { readPublicWorkspace } from './public-workspace.js'
/**
 * Share the single GET workspace request across concurrent API consumers.
 * @type {Promise<import('../../../shared.js').WorkspaceSnapshot>|null}
 */
let pending = null
/**
 * Release an aborted request immediately so a fresh signal can retry without waiting.
 * @type {AbortSignal|null}
 */
let pendingSignal = null
/**
 * Read the workspace using same-key in-flight deduplication at the API seam.
 * @param {AbortSignal} signal Request cancellation signal.
 * @returns {Promise<import('../../../shared.js').WorkspaceSnapshot>} Workspace snapshot.
 */
export function readWorkspace(signal) {
  if (pending && !pendingSignal?.aborted)
    return pending
  pendingSignal = signal
  pending = request(signal)
  return pending
}
/**
 * Execute a validated envelope read and release only this request's shared slot.
 * @param {AbortSignal} signal Request cancellation signal.
 * @returns {Promise<import('../../../shared.js').WorkspaceSnapshot>} Workspace snapshot.
 */
async function request(signal) {
  try {
    if (isPublic)
      return await readPublicWorkspace(signal)
    /**
     * Consume the standard success envelope already validated by the API client.
     * @type {import('axios').AxiosResponse<import('../../types.js').ApiEnvelope<import('../../../shared.js').WorkspaceSnapshot>>}
     */
    const response = await client.get('/workspace', { signal })
    return response.data.data
  }
  finally {
    if (pendingSignal === signal) {
      pending = null
      pendingSignal = null
    }
  }
}
