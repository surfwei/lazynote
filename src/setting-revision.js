import { createHash } from 'node:crypto'

/** Include comments and distinguish missing files from empty files, even in a combined form.
 * @param {string|null|(string|null)[]} raw Exact file text or ordered publication snapshot.
 * @returns {string} Opaque revision for the settings API.
 */
export function revision(raw) {
  return createHash('sha256').update(JSON.stringify(raw)).digest('hex')
}
