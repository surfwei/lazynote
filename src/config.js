import { lstat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'

/** Resolve the selected content workspace.
 * @returns {string} Absolute workspace directory selected by LAZYNOTE_ROOT or the current directory.
 */
export function workspaceRoot() {
  return resolve(process.env.LAZYNOTE_ROOT || process.cwd())
}

/** Recognize an existing workspace by its private directory, never by a generic Markdown file.
 * @param {boolean} [searchParents] Only sync may look above the invocation directory.
 * @returns {Promise<string|null>} Closest workspace, or null without creating anything.
 * @throws {Error} Unsafe or unreadable markers cannot be skipped in favor of a parent.
 */
export async function existingRoot(searchParents = false) {
  /** A root override is a selection, not a search starting point.
   * @type {string} */
  let root = workspaceRoot()
  for (;;) {
    /** Reject a redirected marker before any workflow can acquire a lock.
     * @type {import('node:fs').Stats|undefined} */
    const marker = await lstat(join(root, '.lazynote'), { throwIfNoEntry: false })
    if (marker) {
      if (!marker.isDirectory())
        throw new Error(`${root}/.lazynote 不是安全的工作区目录`)
      return root
    }
    if (!searchParents || process.env.LAZYNOTE_ROOT || dirname(root) === root)
      return null
    root = dirname(root)
  }
}
