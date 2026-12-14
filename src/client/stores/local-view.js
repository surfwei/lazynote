import { defineStore } from 'pinia'
import { reactive, ref, toRefs, watch } from 'vue'
import { preferences } from '../preferences.js'

/** Only presentation settings belong here, never search terms, filters or page numbers.
 * @typedef {{collapsed:boolean,theme:string,density:string,fontSize:number,readingWidth:number,views:Partial<Record<import('../types.js').Navigation,import('../types.js').ListView>>,sorts:Partial<Record<import('../types.js').Navigation,import('../types.js').ListSort>>}} LocalView
 */

/** Read overrides for one identified workspace without blocking startup on denied storage.
 * @param {string|null} key Local browser namespace.
 * @returns {Partial<LocalView>} Saved settings or a fresh start.
 */
function readView(key) {
  if (!key)
    return {}
  try {
    return JSON.parse(localStorage.getItem(key) || '{}') ?? {}
  }
  catch (error) {
    if (error instanceof SyntaxError || error instanceof DOMException)
      return {}
    throw error
  }
}

/** Defaults come from workspace settings; local choices affect only this browser.
 * @returns {import('vue').ToRefs<LocalView> & {focus:import('vue').Ref<boolean>}} Display controls.
 */
function createLocalView() {
  /** Preferences are resolved before the first local route is mounted.
   * @type {typeof preferences.value} */
  const defaults = preferences.value
  /** Never fall back to an origin-wide namespace when identification failed.
   * @type {string|null} */
  const key = defaults?.workspaceId ? `lazynote:view:${defaults.workspaceId}` : null
  /** Untrusted values from an earlier visit.
   * @type {Partial<LocalView>} */
  const saved = readView(key)
  /** Validate each setting independently so one obsolete choice cannot break browsing.
   * @type {LocalView} */
  const state = reactive({
    collapsed: saved.collapsed === true,
    theme: ['system', 'light', 'dark'].includes(saved.theme) ? saved.theme : defaults?.theme ?? 'system',
    density: ['comfortable', 'compact'].includes(saved.density) ? saved.density : defaults?.density ?? 'comfortable',
    fontSize: Number.isInteger(saved.fontSize) && saved.fontSize >= 12 && saved.fontSize <= 32 ? saved.fontSize : defaults?.fontSize ?? 18,
    readingWidth: Number.isInteger(saved.readingWidth) && saved.readingWidth >= 320 && saved.readingWidth <= 1600 ? saved.readingWidth : defaults?.lineWidth ?? 760,
    views: {},
    sorts: {},
  })
  for (/** Each section owns its presentation independently.
    * @type {import('../types.js').Navigation} */ const section of ['note', 'article', 'link', 'categories', 'tags', 'archives']) {
    /** Only notes have a directory presentation.
     * @type {import('../types.js').ListView|undefined} */
    const view = saved.views?.[section]
    /** Sorting is validated separately from view choice.
     * @type {import('../types.js').ListSort|undefined} */
    const sort = saved.sorts?.[section]
    if (view === 'table' || view === 'cards' || (view === 'tree' && section === 'note'))
      state.views[section] = view
    if (['newest', 'oldest', 'updated', 'title-asc', 'title-desc'].includes(sort) || (sort === 'path' && section === 'note'))
      state.sorts[section] = sort
  }
  if (key)
    watch(state, save)
  /** Save display choices; private browsing may permit reading but deny writes.
   * @returns {void}
   */
  function save() {
    try {
      // A view change must not pin unrelated workspace defaults across future visits.
      localStorage.setItem(key, JSON.stringify({
        collapsed: state.collapsed,
        views: state.views,
        sorts: state.sorts,
        theme: state.theme === defaults.theme ? undefined : state.theme,
        density: state.density === defaults.density ? undefined : state.density,
        fontSize: state.fontSize === defaults.fontSize ? undefined : state.fontSize,
        readingWidth: state.readingWidth === defaults.lineWidth ? undefined : state.readingWidth,
      }))
    }
    catch (error) {
      if (!(error instanceof DOMException))
        throw error
    }
  }
  return { ...toRefs(state), focus: ref(false) }
}

/** Shared local UI state, separate from file-backed workspace settings.
 * @type {import('pinia').SetupStoreDefinition<'local-view',ReturnType<typeof createLocalView>>} */
const useLocalView = defineStore('local-view', createLocalView)
export { useLocalView }
