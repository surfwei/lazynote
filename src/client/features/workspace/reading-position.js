import { onMounted, shallowRef, watch } from 'vue'
import { useEventListener } from 'vue-hooks-plus'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { preferences } from '../../preferences.js'
import { isPublic } from '../../public-mode.js'
import { scrollToTop } from '../../router/index.js'
import { readingHistory } from '../../stores/home.js'
import { readingPosition } from '../../stores/reading.js'
import { useWorkspace } from '../../stores/workspace.js'

/** Share the layout's one scroll element, but keep record bookmarks separate from list history.
 * @returns {{showTop:import('vue').ShallowRef<boolean>,backToTop:()=>void}} Reader-only return control.
 */
export function useReadingPosition() {
  /** Listen only while this route owns the layout scroll area.
   * @type {import('vue').ShallowRef<HTMLElement|null>} */
  const root = shallowRef(null)
  /** Rendering is deferred until a direct navigation has an actual record.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = useWorkspace()
  /** Hide the floating button while the title is still nearby.
   * @type {import('vue').ShallowRef<boolean>} */
  const showTop = shallowRef(false)
  /** Save against the previously rendered identity, not the incoming route parameter.
   * @type {ReturnType<typeof readingPosition>|null} */
  let position = null

  /** Preserve keyboard context when scrolling back to the heading hides the control.
   * @returns {void}
   */
  function backToTop() {
    document.getElementById('reader-title')?.focus({ preventScroll: true })
    scrollToTop()
  }
  /** No storage writes during scrolling.
   * @returns {void}
   */
  function updateTop() {
    showTop.value = root.value.scrollTop > 300
  }
  /** Do not restart reading after an in-place refresh of the same record.
   * @param {[HTMLElement|null,string|undefined]} values Mounted layout and rendered record identity.
   * @returns {void}
   */
  function resume([element, id]) {
    if (!element)
      return
    position = id ? readingPosition(preferences.value?.workspaceId ?? null, id) : null
    /** Restore only after the article has replaced the loading state.
     * @type {number} */
    const top = position?.read() ?? 0
    element.scrollTo({ top })
    updateTop()
    if (id) {
      /** A resumed heading may be far offscreen; keep keyboard scrolling in the article.
       * @type {HTMLElement|null} */
      const target = element.scrollTop ? element : document.getElementById('reader-title')
      target?.focus({ preventScroll: true })
      if (preferences.value?.workspaceId) {
        try {
          readingHistory(preferences.value.workspaceId).remember(id, store.today)
        }
        catch (error) {
          if (!(error instanceof DOMException))
            throw error
          store.toast = '无法保存最近阅读，请检查浏览器的存储权限或可用空间。'
        }
      }
    }
  }
  /** Capture before either a reused route updates its DOM or the tab unloads.
   * @returns {void}
   */
  function remember() {
    if (root.value)
      position?.save(root.value.scrollTop)
  }

  onMounted(/** The layout exists by the time the reader mounts.
   * @returns {void}
   */ () => { root.value = document.querySelector('[data-scroll-root]') })
  useEventListener('scroll', updateTop, { target: root, passive: true })
  if (!isPublic) {
    watch([() => root.value, () => store.selected?.id], resume, { flush: 'post' })
    onBeforeRouteUpdate(remember)
    onBeforeRouteLeave(remember)
    useEventListener('visibilitychange', /** Mobile browsers may suspend the tab without a pagehide event.
     * @returns {void}
     */ () => {
      if (document.hidden)
        remember()
    }, { target: document })
    useEventListener('pagehide', remember, { target: window })
  }
  return { showTop, backToTop }
}
