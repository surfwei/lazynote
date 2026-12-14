import { lstat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'

/** Resolve the selected content workspace.
 * @returns {string} Absolute workspace directory selected by LAZYNOTE_ROOT or the current directory.
 */
export function workspaceRoot() {
  return resolve(process.env.LAZYNOTE_ROOT || process.cwd())
}

/** Recognize an initialized workspace or a legacy index, not an incidental lock directory.
 * @param {string} root Absolute candidate root.
 * @returns {Promise<boolean>} Whether durable workspace storage exists.
 * @throws {Error} Reject redirected or malformed markers rather than searching past them.
 */
export async function isWorkspaceRoot(root) {
  /** Check the containing directory before looking inside it.
   * @type {string} */
  const directory = join(root, '.lazynote')
  /** A marker symlink must never be followed.
   * @type {import('node:fs').Stats|undefined} */
  const marker = await lstat(directory, { throwIfNoEntry: false })
  if (!marker)
    return false
  if (!marker.isDirectory())
    throw new Error(`${directory} 不是安全的工作区目录`)
  /** Initialization creates history even before a first index is saved.
   * @type {import('node:fs').Stats|undefined} */
  const history = await lstat(join(directory, 'history'), { throwIfNoEntry: false })
  if (history?.isDirectory())
    return true
  /** An earlier workspace can have an index without any saved history yet.
   * @type {import('node:fs').Stats|undefined} */
  const index = await lstat(join(directory, 'state.json'), { throwIfNoEntry: false })
  if (history || (index && !index.isFile()))
    throw new Error(`${directory} 工作区标识不安全`)
  return Boolean(index)
}

/** Recognize an existing workspace by durable storage, never by a generic Markdown file.
 * @param {boolean} [searchParents] Only sync may look above the invocation directory.
 * @returns {Promise<string|null>} Closest workspace, or null without creating anything.
 * @throws {Error} Unsafe or unreadable markers cannot be skipped in favor of a parent.
 */
export async function existingRoot(searchParents = false) {
  /** A root override is a selection, not a search starting point.
   * @type {string} */
  let root = workspaceRoot()
  for (;;) {
    if (await isWorkspaceRoot(root))
      return root
    if (!searchParents || process.env.LAZYNOTE_ROOT || dirname(root) === root)
      return null
    root = dirname(root)
  }
}
