import { shallowRef } from 'vue'
import { readPreferences } from './api/modules/preferences.api.js'
import { applyAppearance } from './appearance.js'
import { applyLocale } from './locale.js'

/** @typedef {import('../settings.js').Settings & {workspaceId:string}} ReaderPreferences */

/** Never use an unscoped history when the workspace could not be identified.
 * @type {import('vue').ShallowRef<ReaderPreferences|null>} */
const preferences = shallowRef(null)
export { preferences }

/** Apply workspace preferences before resolving the initial local route.
 * @returns {Promise<ReaderPreferences|null>} Settings, or no local history for unavailable workspaces.
 */
export async function loadPreferences() {
  try {
    preferences.value = await readPreferences()
  }
  catch {
    // The shared transport already reports the error. Reading remains available without local history.
    preferences.value = null
  }
  if (preferences.value) {
    applyLocale(preferences.value)
    applyAppearance(preferences.value)
  }
  return preferences.value
}
