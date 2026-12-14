import { createHash } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import { checkHealth, historyId, previewIndex, repairIndex } from './health.js'
import { WorkspaceError } from './workspace.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */
/** @typedef {{id:string,digest:string,path:string,modified:string}} Revision */
/** Only immutable Markdown and vocabulary revisions are readable.
 * @param {unknown} id Selected history namespace.
 * @returns {boolean} A single known namespace, never a path.
 */
function knownOwner(id) {
  return typeof id === 'string' && (id === 'taxonomy' || historyId.test(id))
}

/** Enumerate the private history root without following directory aliases.
 * @param {Workspace} workspace Authorized workspace.
 * @param {string} path Fixed history root or validated owner.
 * @returns {Promise<import('node:fs').Dirent[]>} Children or empty on a workspace without history.
 */
async function children(workspace, path) {
  try {
    return await readdir(await workspace.safePath(path), { withFileTypes: true })
  }
  catch (error) {
    if (error.code === 'ENOENT')
      return []
    throw error
  }
}

/** Offer immutable revisions, including orphaned history after a deletion.
 * @param {Workspace} workspace Authorized workspace.
 * @returns {Promise<{entries:Revision[]}>} Paths and receipt times, no document content.
 */
async function history(workspace) {
  /** Resolve current names when an index is available.
   * @type {Record<string,import('./shared.js').StoredRecord>} */
  let owners = {}
  try {
    owners = (await workspace.state()).records
  }
  catch (error) {
    // A damaged index must not make the independent history inaccessible.
    if (!(error instanceof WorkspaceError))
      throw error
  }
  /** Return only metadata, load text on explicit selection.
   * @type {Revision[]} */
  const entries = []
  for (/** Legacy and unrelated directories are outside the history browser.
   * @type {import('node:fs').Dirent} */ const directory of await children(workspace, '.lazynote/history')) {
    /** Known document identifier or taxonomy.
     * @type {string} */
    const id = directory.name
    if (!directory.isDirectory() || !knownOwner(id))
      continue
    /** Stable current name, or the original identity for deleted documents.
     * @type {string} */
    const path = id === 'taxonomy' ? 'config/taxonomy.yml' : owners[id]?.archivePath ?? owners[id]?.source ?? id
    for (/** Never list symlinks or names not produced by Workspace.preserve.
     * @type {import('node:fs').Dirent} */ const file of await children(workspace, `.lazynote/history/${id}`)) {
      if (!file.isFile() || !/^[a-f0-9]{64}\.md$/.test(file.name))
        continue
      /** History file timestamp only, never a content archive date.
       * @type {import('node:fs').Stats} */
      const info = await lstat(await workspace.safePath(`.lazynote/history/${id}/${file.name}`))
      entries.push({ id, path, digest: file.name.slice(0, -3), modified: info.mtime.toISOString() })
    }
  }
  entries.sort(/** Most recently saved first.
   * @param {Revision} a Left revision.
   * @param {Revision} b Right revision.
   * @returns {number} Descending timestamp order.
   */ (a, b) => b.modified.localeCompare(a.modified))
  return { entries }
}

/** Only an exact, untampered revision may be read; never accept a caller path.
 * @param {Workspace} workspace Bound root.
 * @param {object} body Document identity and content digest.
 * @returns {Promise<{content:string}>} Plain text, not rendered HTML.
 */
async function readHistory(workspace, body) {
  if (!knownOwner(body?.id) || typeof body.digest !== 'string' || !/^[a-f0-9]{64}$/.test(body.digest))
    throw new WorkspaceError('请选择有效的历史版本')
  /** Guard the full path again even for a revision returned by a previous listing.
   * @type {string|null} */
  const content = await workspace.read(`.lazynote/history/${body.id}/${body.digest}.md`)
  if (content === null)
    throw new WorkspaceError('历史版本已不存在，请刷新列表', 404)
  if (createHash('sha256').update(content).digest('hex') !== body.digest)
    throw new WorkspaceError('历史内容与版本不符，请检查备份', 409)
  return { content }
}

/** These operations are mounted only by the authenticated Setting listener.
 * @type {Record<string,Function>} */
const healthRoutes = {
  'GET history': history,
  'POST history/read': readHistory,
  'GET health': checkHealth,
  'POST health/preview': previewIndex,
  'POST health/repair': repairIndex,
}
export { healthRoutes }
