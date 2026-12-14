import { nextTick, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useEventListener } from 'vue-hooks-plus'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { preferences } from '../../preferences.js'
import { scrollToTop } from '../../router/index.js'
import { readingHistory } from '../../stores/home.js'
import { readingPosition } from '../../stores/reading.js'
import { useWorkspace } from '../../stores/workspace.js'

/** Share the layout's one scroll element, but keep record bookmarks separate from list history.
 * @param {import('vue').ComputedRef<import('./reader-outline.js').Outline|undefined>} outline Current article's rendered headings.
 * @returns {{active:import('vue').ShallowRef<HTMLElement|null>,backToTop:()=>void,jump:(target:HTMLElement)=>void}} Reading controls.
 */
export function useReadingPosition(outline) {
  /** Listen only while this route owns the layout scroll area.
   * @type {import('vue').ShallowRef<HTMLElement|null>} */
  const root = shallowRef(null)
  /** Rendering is deferred until a direct navigation has an actual record.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = useWorkspace()
  /** Track the DOM node, not its label: a document may repeat the same heading.
   * @type {import('vue').ShallowRef<HTMLElement|null>} */
  const active = shallowRef(null)
  /** The sticky toolbar marks the beginning of the visible text.
   * @type {HTMLElement|null} */
  let toolbar = null
  /** Font, width and diagram changes can move a section without a scroll event.
   * @type {ResizeObserver} */
  const layout = new ResizeObserver(updateSection)
  /** Save against the previously rendered identity, not the incoming route parameter.
   * @type {ReturnType<typeof readingPosition>|null} */
  let position = null

  /** Transfer focus from the closed menu to the start of the article.
   * @returns {void}
   */
  function backToTop() {
    position?.save(0)
    document.getElementById('reader-title')?.focus({ preventScroll: true })
    scrollToTop()
  }
  /** Look up the last heading above the reading line, even after large keyboard or scrollbar jumps.
   * @returns {void}
   */
  function updateSection() {
    /** Ordered independently of the outline's nesting levels.
     * @type {HTMLElement[]|undefined} */
    const headings = outline.value?.headings
    if (!headings?.length || !toolbar || !root.value) {
      active.value = null
      return
    }
    /** Leave a little breathing space after jumping under the sticky toolbar.
     * @type {number} */
    const line = toolbar.getBoundingClientRect().bottom + 24
    /** Lower bound after all headings already reached.
     * @type {number} */
    let start = 0
    /** Upper bound excludes headings still below the reading line.
     * @type {number} */
    let end = headings.length
    while (start < end) {
      /** Measure only a logarithmic number of headings, not the full article.
       * @type {number} */
      const middle = Math.floor((start + end) / 2)
      if (headings[middle].getBoundingClientRect().top <= line)
        start = middle + 1
      else
        end = middle
    }
    /** A short final section may never reach the top of the scrollport.
     * @type {HTMLElement} */
    const element = root.value
    active.value = element.scrollTop > 0 && element.scrollTop + element.clientHeight >= element.scrollHeight - 1
      ? headings.at(-1)
      : headings[Math.max(0, start - 1)]
  }

  /** Navigate in the existing scroll root without replacing Vue Router's hash.
   * @param {HTMLElement} target Heading or source disclosure.
   * @returns {void}
   */
  function jump(target) {
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'start' })
  }
  /** Do not restart reading after an in-place refresh of the same record.
   * @param {[HTMLElement|null,string|undefined]} values Mounted layout and rendered record identity.
   * @returns {Promise<void>} Wait for heading extraction and column layout before measuring.
   */
  async function resume([element, id]) {
    position = null
    await nextTick()
    if (!element || !element.isConnected || store.selected?.id !== id)
      return
    position = id ? readingPosition(preferences.value?.workspaceId ?? null, id) : null
    /** Restore only after the article has replaced the loading state.
     * @type {number} */
    const top = position?.read() ?? 0
    element.scrollTo({ top })
    updateSection()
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
      position?.save(root.value.scrollTop, root.value.scrollHeight - root.value.clientHeight)
  }

  onMounted(/** The layout exists by the time the reader mounts.
   * @returns {void}
   */ () => {
    root.value = document.querySelector('[data-scroll-root]')
    toolbar = root.value.querySelector('.reader-toolbar')
    layout.observe(root.value)
    layout.observe(root.value.querySelector('.reader-body'))
  })
  onBeforeUnmount(/** Stop watching nodes that are no longer part of the document.
   * @returns {void}
   */ () => layout.disconnect())
  useEventListener('scroll', updateSection, { target: root, passive: true })
  watch(outline, updateSection, { flush: 'post' })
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
  return { active, backToTop, jump }
}
