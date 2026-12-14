/** Keep each home section short and independent of list pagination.
 * @type {number} */
const limit = 6

/** Keep at most six references in snapshot order for ties, without sorting or copying the full collection.
 * @param {import('../../shared.js').NoteRecord[]} group A single activity section.
 * @param {import('../../shared.js').NoteRecord} record Candidate from the current snapshot.
 * @param {'updatedAt'|'archivedAt'} field ISO timestamp defining this section.
 * @returns {void}
 */
function insertRecent(group, record, field) {
  /** Older archives may only have their original calendar day.
   * @type {string} */
  const date = record[field] || record.date
  /** Look back only as far as this item can move.
   * @type {number} */
  let index = group.length
  while (index > 0 && (group[index - 1][field] || group[index - 1].date) < date)
    index--
  if (index < limit) {
    if (group.length === limit)
      group.pop()
    group.splice(index, 0, record)
  }
}

/** Keep first collection distinct from later edits, independent of the last list's filters.
 * @param {import('../../shared.js').NoteRecord[]} records Complete workspace snapshot.
 * @returns {{modified:import('../../shared.js').NoteRecord[],bookmarks:import('../../shared.js').NoteRecord[]}} Newest records in each section.
 */
export function recentActivity(records) {
  /** Changes across every local record type.
   * @type {import('../../shared.js').NoteRecord[]} */
  const modified = []
  /** Collected resources only, by first successful archive time.
   * @type {import('../../shared.js').NoteRecord[]} */
  const bookmarks = []
  for (/** Current visible record.
   * @type {import('../../shared.js').NoteRecord} */ const record of records) {
    insertRecent(modified, record, 'updatedAt')
    if (record.kind === 'link')
      insertRecent(bookmarks, record, 'archivedAt')
  }
  return { modified, bookmarks }
}

/** @typedef {{id:string,day:string}} Visit */
/** @typedef {{record:import('../../shared.js').NoteRecord,day:string}} RecentRead */

/** Retain only recent identities and calendar days, never titles, paths, queries or content.
 * @param {string|null} workspaceId Opaque local identity, unavailable for public or unidentified workspaces.
 * @returns {{recent:(records:import('../../shared.js').NoteRecord[])=>RecentRead[],remember:(id:string,day:string)=>void,clear:()=>void}} Browser-only reading history.
 */
export function readingHistory(workspaceId) {
  /** Never share a default bucket across workspaces.
   * @type {string|null} */
  const key = workspaceId ? `lazynote:recent:${workspaceId}` : null

  /** Read afresh because another tab may have visited or cleared a record.
   * @returns {Visit[]} Most recent first.
   * @throws {DOMException} The browser may deny access to storage.
   */
  function read() {
    if (!key)
      return []
    try {
      /** Browser data may be malformed or from an earlier version.
       * @type {unknown} */
      const saved = JSON.parse(localStorage.getItem(key) || '[]')
      if (!Array.isArray(saved))
        return []
      /** Never redisplay or persist extra fields from another storage format.
       * @type {Visit[]} */
      const visits = []
      for (/** Only inspect the bounded history window.
       * @type {number} */ let index = 0; index < limit && index < saved.length; index++) {
        /** Untrusted storage entry.
         * @type {Partial<Visit>|null} */
        const item = saved[index]
        if (typeof item?.id === 'string' && typeof item.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.day)
          && !visits.some(visit => visit.id === item.id))
          visits.push({ id: item.id, day: item.day })
      }
      return visits
    }
    catch (error) {
      if (error instanceof SyntaxError)
        return []
      throw error
    }
  }

  /** Resolve live records only. A rename should show the new title, removal should hide the link.
   * @param {import('../../shared.js').NoteRecord[]} records Current readable snapshot.
   * @returns {RecentRead[]} Recently read records still present.
   * @throws {DOMException} The browser may deny access to storage.
   */
  function recent(records) {
    /** At most six visits, independently ordered from the snapshot.
     * @type {RecentRead[]} */
    const results = []
    for (/** Identity and local day of the last visit.
     * @type {Visit} */ const { id, day } of read()) {
      /** Stable IDs follow moved notes and drafts that have since been archived.
       * @type {import('../../shared.js').NoteRecord|undefined} */
      const record = records.find(item => item.id === id)
      if (record)
        results.push({ record, day })
    }
    return results
  }

  /** Move a successfully opened record to the front, bounding browser retention.
   * @param {string} id Rendered record identity.
   * @param {string} day Workspace calendar day of the visit.
   * @returns {void}
   * @throws {DOMException} The browser may deny storage access or lack space.
   */
  function remember(id, day) {
    if (!key)
      return
    /** Reopening the latest item on the same day needs no write.
     * @type {Visit[]} */
    const visits = read()
    if (visits[0]?.id === id && visits[0].day === day)
      return
    /** Keep the order of all other visits.
     * @type {number} */
    const index = visits.findIndex(item => item.id === id)
    if (index !== -1)
      visits.splice(index, 1)
    else if (visits.length === limit)
      visits.pop()
    visits.unshift({ id, day })
    localStorage.setItem(key, JSON.stringify(visits))
  }

  /** Do not erase reading offsets or searches when clearing the recent list.
   * @returns {void}
   * @throws {DOMException} The browser may deny deletion.
   */
  function clear() {
    if (key)
      localStorage.removeItem(key)
  }

  return { recent, remember, clear }
}
