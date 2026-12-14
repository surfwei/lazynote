import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'
import { useWorkspace } from './workspace.js'
import { publication } from '../publication.js'

/** Each reader visit follows its originating results, not the latest list filters.
 * @typedef {{previous:string|null,next:string|null,index:number,total:number}} ReadingCursor
 */

/** Keep only identities, never a duplicate of the snapshot's bodies or search terms.
 * @type {import('pinia').SetupStoreDefinition<'reading',ReturnType<typeof createReading>>} */
const useReading = defineStore('reading', createReading)
export { useReading }

/** Separate result navigation from filters, pagination and refreshed record metadata.
 * @returns {{order:import('vue').ShallowRef<string[]>,cursor:import('vue').ComputedRef<ReadingCursor|null>,start:(ids:string[])=>void,visit:(position:number)=>void}} Current visit.
 */
function createReading() {
  /** The route updates the selection independently of list pagination.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = useWorkspace()
  /** Snapshot supplied by the entry control, in full display order across all pages.
   * @type {import('vue').ShallowRef<string[]>} */
  const order = shallowRef([])
  /** Match the router's in-memory retention limit; never put result identities in browser history.
   * @type {Map<number,{id:string,order:string[]}>} */
  const visits = new Map()
  /** A fresh result click wins even when the browser reuses a discarded forward position.
   * @type {boolean} */
  let newResults = false
  /** A direct visit or a reference outside the results has no implied neighbors.
   * @type {import('vue').ComputedRef<ReadingCursor|null>} */
  const cursor = computed(/** Resolve adjacent destinations without re-sorting on refresh.
   * @returns {ReadingCursor|null} One-based position and available destinations.
   */ () => {
    /** Index within the originating results, not the current list page.
     * @type {number} */
    const index = order.value.indexOf(store.selectedId)
    return index < 0 ? null : {
      previous: order.value[index - 1] ?? null,
      next: order.value[index + 1] ?? null,
      index: index + 1,
      total: order.value.length,
    }
  })

  /** Adopt a newly captured sequence, or clear the visit on leaving the reader.
   * @param {string[]} ids All result identities in their original order.
   * @returns {void}
   */
  function start(ids) {
    // Public bookmarks are external destinations, not steps in a continuous article visit.
    order.value = publication ? ids.filter(/** Only public documents have a directory address.
     * @param {string} id Published URL or web route.
     * @returns {boolean} Whether this item can be read on the site.
     */ id => !/^https?:\/\//i.test(id)) : ids
    newResults = order.value.length > 0
  }

  /** Restore the result set after detours, including a second reader opened from a topic.
   * @param {number} position Vue Router's current history index, unchanged by previous/next.
   * @returns {void}
   */
  function visit(position) {
    /** A back traversal may revisit the same document from two independent result lists.
     * @type {{id:string,order:string[]}|undefined} */
    const previous = visits.get(position)
    if (!newResults && previous?.id === store.selectedId)
      order.value = previous.order
    newResults = false
    visits.delete(position)
    if (order.value.length)
      visits.set(position, { id: store.selectedId, order: order.value })
    if (visits.size > 20)
      visits.delete(visits.keys().next().value)
  }
  return { order, cursor, start, visit }
}

/** Only the identified local reader may remember an offset; never persist list or search state.
 * @param {string|null} workspaceId Private workspace identity, independent of the server port.
 * @param {string} id Stable record identity.
 * @returns {{read:()=>number,progress:()=>number|null,save:(top:number,range?:number)=>void}} Browser-only bookmark for this record.
 */
export function readingPosition(workspaceId, id) {
  /** Keep each record independent even when the same workspace is open in multiple tabs.
   * @type {string|null} */
  const key = workspaceId ? `lazynote:reading:${encodeURIComponent(workspaceId)}:${id}` : null

  /** Read the previous pixel-only bookmark as well as bookmarks with a measured scroll range.
   * @returns {{top:number,range?:number}|null} Valid bookmark, if storage is available.
   */
  function bookmark() {
    if (!key)
      return null
    try {
      /** Numeric offsets predate the home page progress display.
       * @type {number|{top:number,range?:number}|null} */
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (typeof saved === 'number')
        return Number.isFinite(saved) && saved > 0 ? { top: saved } : null
      return Number.isFinite(saved?.top) && saved.top > 0 ? saved : null
    }
    catch (error) {
      if (!(error instanceof DOMException || error instanceof SyntaxError))
        throw error
      return null
    }
  }

  /** Resume at the exact scroll offset, independent of percentage rounding.
   * @returns {number} Previous offset in the layout's main scroll area.
   */
  function read() {
    return bookmark()?.top ?? 0
  }

  /** Avoid inventing progress for a short document or an older pixel-only bookmark.
   * @returns {number|null} Percentage reached during the previous visit.
   */
  function progress() {
    /** Browser zoom and font preferences may differ from the previous visit.
     * @type {ReturnType<typeof bookmark>} */
    const saved = bookmark()
    return Number.isFinite(saved?.range) && saved.range > 0
      ? Math.min(100, Math.round(saved.top / saved.range * 100))
      : null
  }

  /** Returning to the beginning also discards the saved offset.
   * @param {number} top Outgoing scroll position.
   * @param {number} [range] Document height less the visible layout height.
   * @returns {void}
   */
  function save(top, range) {
    if (!key)
      return
    try {
      if (top > 0)
        localStorage.setItem(key, JSON.stringify({ top, range }))
      else
        localStorage.removeItem(key)
    }
    catch (error) {
      if (!(error instanceof DOMException))
        throw error
    }
  }
  return { read, progress, save }
}
