import { createRouter, createWebHashHistory } from 'vue-router'
import ReaderPage from '../features/workspace/ReaderPage.vue'
import TopicPage from '../features/workspace/TopicPage.vue'
import WorkspacePage from '../features/workspace/WorkspacePage.vue'
import { homeRoute, isPublic } from '../public-mode.js'
/** Keep at most twenty route positions in memory; never persist private navigation state.
 * @type {Map<string,number>}
 */
const positions = new Map()
/** Route the card workspace while leaving all scrolling in the layout-owned main element.
 * @type {import('vue-router').Router}
 */
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: { name: homeRoute } },
    {
      path: '/links',
      name: 'links',
      component: WorkspacePage,
      meta: { category: 'link' },
    },
    {
      path: '/blogs',
      name: 'blogs',
      component: WorkspacePage,
      meta: { category: 'article' },
    },
    ...isPublic ? [] : [{
      path: '/topics/:tag',
      name: 'topic',
      component: TopicPage,
      props: true,
      meta: { topic: true },
    }],
    { path: '/record/:id', name: 'record', component: ReaderPage },
    { path: '/:pathMatch(.*)*', redirect: { name: homeRoute } },
  ],
  scrollBehavior: restoreScroll,
})
/** Restore history navigation only; normal route entries start at the top.
 * @param {import('vue-router').RouteLocationNormalized} to Destination route.
 * @param {import('vue-router').RouteLocationNormalized} from Previous route.
 * @param {import('vue-router').ScrollPosition|null} saved Browser history restoration marker.
 * @returns {false} Prevent Vue Router from scrolling the document window.
 */
function restoreScroll(to, from, saved) {
  /** Remembered main-root position is only used for history traversal.
   * @type {number}
   */
  const top = saved
    ? positions.get(to.fullPath) || 0
    : 0
  /** Wait for the routed content to mount before applying the layout position.
   * @returns {void}
   */
  function restore() {
    document.querySelector('[data-scroll-root]')?.scrollTo({ top })
    if (saved && from.meta.topic && typeof from.params.tag === 'string')
      document.getElementById(`topic-${encodeURIComponent(from.params.tag)}`)?.focus({ preventScroll: true })
    if (saved && (to.meta.category || to.meta.topic) && typeof from.params.id === 'string') {
      /** Wait one additional frame for the restored list layout.
       * @returns {void} Restores keyboard context when the original card is still present.
       */
      function focusCard() {
        document.getElementById(`record-${from.params.id}`)?.focus({ preventScroll: true })
      }
      requestAnimationFrame(focusCard)
    }
  }
  requestAnimationFrame(restore)
  return false
}
/** Save the outgoing layout position without leaving unbounded route caches.
 * @param {import('vue-router').RouteLocationNormalized} to Destination route.
 * @param {import('vue-router').RouteLocationNormalized} from Outgoing route.
 * @returns {boolean} Continue navigation.
 */
function saveScroll(to, from) {
  positions.set(from.fullPath, document.querySelector('[data-scroll-root]')?.scrollTop || 0)
  if (positions.size > 20)
    positions.delete(positions.keys().next().value)
  return true
}
/** Return to the top through the same layout scroll policy, respecting reduced motion.
 * @returns {void}
 */
export function scrollToTop() {
  document.querySelector('[data-scroll-root]')?.scrollTo({
    top: 0,
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth',
  })
}
router.beforeEach(saveScroll)
export { router }
