import { resolve } from 'node:path'
import process from 'node:process'

/** Resolve the selected content workspace.
 * @returns {string} Absolute workspace directory selected by LAZYNOTE_ROOT or the current directory.
 */
export function workspaceRoot() {
  return resolve(process.env.LAZYNOTE_ROOT || process.cwd())
}
