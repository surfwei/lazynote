/** Bound the browser's private history to one page, independent of the shorter home preview.
 * @type {number} */
const limit = 24

/** @typedef {{id:string,day:string}} Visit */
/** @typedef {{record:import('../../shared.js').NoteRecord,day:string,progress?:number|null}} RecentRead */

/** The snapshot is already newest first by initial collection. Editing a document or
 * archiving a draft later must not move it up the home list or change its displayed date.
 * @param {import('../../shared.js').NoteRecord[]} records Complete unfiltered snapshot.
 * @returns {RecentRead[]} First-seen dates and records in the server's stable order.
 */
export function recentActivity(records) {
  /** Keep the overview small without copying bodies or sorting the collection.
   * @type {RecentRead[]} */
  const rows = []
  for (/** Only the first screenful of additions.
   * @type {number} */ let index = 0; index < 8 && index < records.length; index++) {
    /** Use the same instant for ordering and display, including archived blogs.
     * @type {import('../../shared.js').NoteRecord} */
    const record = records[index]
    rows.push({ record, day: record.createdAt })
  }
  return rows
}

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
    /** History order remains independent of the server's first-seen order.
     * @type {Visit[]} */
    const visits = read()
    if (!visits.length)
      return []
    /** Allocate only for the bounded history, not the complete workspace.
     * @type {Map<string,import('../../shared.js').NoteRecord|null>} */
    const matches = new Map()
    for (/** Current or deleted identity.
     * @type {Visit} */ const { id } of visits)
      matches.set(id, null)
    /** Stop scanning once every recorded visit is accounted for.
     * @type {number} */
    let remaining = visits.length
    for (/** The live title and path follow renames.
     * @type {import('../../shared.js').NoteRecord} */ const record of records) {
      if (matches.get(record.id) === null) {
        matches.set(record.id, record)
        remaining--
        if (!remaining)
          break
      }
    }
    /** Discard missing documents rather than linking to unavailable content.
     * @type {RecentRead[]} */
    const results = []
    for (/** Current or deleted identity.
     * @type {Visit} */ const { id, day } of visits) {
      /** Current snapshot's title, URL and other metadata.
       * @type {import('../../shared.js').NoteRecord|null} */
      const record = matches.get(id)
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
