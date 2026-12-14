import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'
import { useWorkspace } from './workspace.js'

/** A result sequence belongs to a single visit, not to a file or browser history entry.
 * @typedef {{previous:string|null,next:string|null,index:number,total:number}} ReadingCursor
 */

/** Keep only identities, never a duplicate of the snapshot's bodies or search terms.
 * @type {import('pinia').SetupStoreDefinition<'reading',ReturnType<typeof createReading>>} */
const useReading = defineStore('reading', createReading)
export { useReading }

/** Separate result navigation from filters, pagination and refreshed record metadata.
 * @returns {{order:import('vue').ShallowRef<string[]>,cursor:import('vue').ComputedRef<ReadingCursor|null>,start:(ids:string[])=>void}} Current visit.
 */
function createReading() {
  /** The route updates the selection independently of list pagination.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = useWorkspace()
  /** Snapshot supplied by the entry control, in full display order across all pages.
   * @type {import('vue').ShallowRef<string[]>} */
  const order = shallowRef([])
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
    order.value = ids
  }
  return { order, cursor, start }
}

/** Only the identified local reader may remember an offset; never persist list or search state.
 * @param {string|null} workspaceId Private workspace identity, independent of the server port.
 * @param {string} id Stable record identity.
 * @returns {{read:()=>number,save:(top:number)=>void}} Browser-only bookmark for this record.
 */
export function readingPosition(workspaceId, id) {
  /** Keep each record independent even when the same workspace is open in multiple tabs.
   * @type {string|null} */
  const key = workspaceId ? `lazynote:reading:${encodeURIComponent(workspaceId)}:${id}` : null

  /** Ignore corrupt values or blocked storage rather than blocking direct links.
   * @returns {number} Previous offset in the layout's main scroll area.
   */
  function read() {
    if (!key)
      return 0
    try {
      /** Other browser sessions may have changed the stored value.
       * @type {number} */
      const top = Number(localStorage.getItem(key))
      return Number.isFinite(top) && top > 0 ? top : 0
    }
    catch (error) {
      if (!(error instanceof DOMException))
        throw error
      return 0
    }
  }

  /** Returning to the beginning also discards the saved offset.
   * @param {number} top Outgoing scroll position.
   * @returns {void}
   */
  function save(top) {
    if (!key)
      return
    try {
      if (top > 0)
        localStorage.setItem(key, String(top))
      else
        localStorage.removeItem(key)
    }
    catch (error) {
      if (!(error instanceof DOMException))
        throw error
    }
  }
  return { read, save }
}
