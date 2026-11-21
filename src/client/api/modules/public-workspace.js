import { sanitizePublicMarkup } from '../../public-markup.js'

/** Published article and bookmark projections; no local source data is serialized.
 * @typedef {{id:string,title:string,tags:string[]} & ({kind:'article',date:string,archivePath?:string,publishedHtml:string}|{kind:'link',url:string})} PublishedRecord
 */

/** Read the root catalog beside the HTML shell, including on a project subpath.
 * @param {AbortSignal} signal Request cancellation signal.
 * @returns {Promise<import('../../../shared.js').WorkspaceSnapshot>} Records for the existing workspace store.
 */
export async function readPublicWorkspace(signal) {
  /** Resolve relative to the current page without treating hash routes as paths.
   * @type {URL}
   */
  const root = new URL('./', globalThis.location.href)
  /** Public month index paths only; validate the whole catalog before fetching any of them.
   * @type {{months: string[]}}
   */
  const catalog = await readJson(new URL('workspace.json', root), signal)
  if (!Array.isArray(catalog?.months) || !catalog.months.every(isMonthPath))
    throw new Error('公开内容目录无效。')
  /** Load independent months concurrently, preserving catalog order until the store sorts records.
   * @type {import('../../../shared.js').NoteRecord[][]}
   */
  const months = await Promise.all(catalog.months.map(/** Read a single validated month.
   * @param {string} path Workspace-relative month index path.
   * @returns {Promise<import('../../../shared.js').NoteRecord[]>} The month's projected records.
   */ path => readMonth(root, path, signal)))
  return { records: months.flat(), sources: [], tags: [], timeZone: '', modelConfigured: false }
}

/** Exclude absolute paths, queries, escapes and any source other than an archive month index.
 * @param {unknown} value Catalog entry.
 * @returns {boolean} Whether the entry can be resolved below the publication root.
 */
function isMonthPath(value) {
  return typeof value === 'string' && /^(?:blogs|links)\/\d{4}\/(?:0[1-9]|1[0-2])\/index\.json$/.test(value)
}

/** Fetch an explicitly selected static JSON file without following redirects off the archive path.
 * @param {URL} url Static asset URL.
 * @param {AbortSignal} signal Request cancellation signal.
 * @returns {Promise<*>} Decoded JSON for the caller to check.
 */
async function readJson(url, signal) {
  /** Response is reused for status handling and parsing.
   * @type {Response}
   */
  const response = await fetch(url, { signal, redirect: 'error' })
  if (!response.ok)
    throw new Error(`无法读取公开内容（HTTP ${response.status}）。`)
  return response.json()
}

/** Adapt the public fields to the store's readonly record shape without exposing local workflows.
 * @param {URL} root Publication asset base.
 * @param {string} path Validated path to one archive month.
 * @param {AbortSignal} signal Request cancellation signal.
 * @returns {Promise<import('../../../shared.js').NoteRecord[]>} Normalized archive month.
 */
async function readMonth(root, path, signal) {
  /** The month file publishes raw projections, never complete local records.
   * @type {PublishedRecord[]}
   */
  const month = await readJson(new URL(path, root), signal)
  if (!Array.isArray(month))
    throw new Error('公开月份索引无效。')
  /** Category is determined by the validated archive path.
   * @type {'article'|'link'}
   */
  const kind = path.startsWith('blogs/') ? 'article' : 'link'
  return month.map(/** Verify the projection and provide only the data needed by the shared UI.
   * @param {PublishedRecord} record Exported record object.
   * @returns {import('../../../shared.js').NoteRecord & {publishedHtml?:string}} Readonly workspace record.
   */ (record) => {
    if (!record || record.kind !== kind || typeof record.id !== 'string' || typeof record.title !== 'string'
      || !Array.isArray(record.tags) || !record.tags.every(/** Check an individual topic.
       * @param {unknown} tag Exported topic.
       * @returns {boolean} Whether the topic is displayable text.
       */ tag => typeof tag === 'string')
      || (record.kind === 'article' && (typeof record.date !== 'string' || typeof record.publishedHtml !== 'string'))
      || (record.kind === 'link' && (typeof record.url !== 'string' || !/^https?:\/\//i.test(record.url))))
      throw new Error('公开记录无效。')
    return {
      id: record.id,
      kind: record.kind,
      title: record.title,
      tags: record.tags,
      date: record.kind === 'article' ? record.date : `${path.slice(6, 13).replace('/', '-')}-01`,
      archivePath: record.kind === 'article' ? record.archivePath ?? null : null,
      url: record.kind === 'link' ? record.url : null,
      content: record.kind === 'article' ? sanitizePublicMarkup(record.publishedHtml).textContent ?? '' : '',
      ...(record.kind === 'article' && { publishedHtml: record.publishedHtml }),
      source: '',
      revision: '',
      sourceAvailable: false,
      createdAt: '',
      updatedAt: '',
      tagStatus: 'tagged',
      tagError: null,
      archiveStatus: 'archived',
      archiveError: null,
      collectedTitle: null,
      collectedContent: null,
      collectionStatus: 'none',
      collectionError: null,
      done: false,
      due: null,
    }
  })
}
