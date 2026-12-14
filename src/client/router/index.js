import { createRouter, createWebHashHistory, createWebHistory } from 'vue-router'
import { publication, recordId } from '../publication.js'
import HomePage from '../features/workspace/HomePage.vue'
import ReaderPage from '../features/workspace/ReaderPage.vue'
import TopicPage from '../features/workspace/TopicPage.vue'
import WorkspacePage from '../features/workspace/WorkspacePage.vue'
import { preferences } from '../preferences.js'
/** Keep at most twenty route positions in memory; never persist private navigation state.
 * @type {Map<string,{top:number,focusId?:string}>}
 */
const positions = new Map()

/** Resolve after preferences load, never replacing direct links.
 * @returns {{name:string}} Validated startup destination or the shell's own home.
 */
function defaultEntry() {
  return { name: preferences.value?.home ?? 'home' }
}

/** Resolve a generated group by its entire path, including pending tags and year/month pairs.
 * @param {import('vue-router').RouteLocationNormalized} route Mounted group or one of its pages.
 * @returns {{tag:string,group?:import('../publication.js').Directory}} Visible label and optional non-tag group.
 */
function directoryProps(route) {
  /** The page suffix belongs to the window of results, not the topic identity.
   * @type {import('../publication.js').Directory} */
  const group = publication.groups.get(decodeURI(route.path.slice(1)).replace(/page\/\d+\/$/, ''))
  return { tag: group.name, group }
}

/** Each public destination is also a real directory index. Local history pages stay local.
 * @type {import('vue-router').RouteRecordRaw[]} */
const siteRoutes = [
  { path: '/', name: 'blogs', component: WorkspacePage, meta: { category: 'article' } },
  { path: '/search/', name: 'search', component: WorkspacePage, meta: { category: 'article' } },
  { path: '/notes/', name: 'notes', component: WorkspacePage, meta: { category: 'note' } },
  { path: '/links/', name: 'links', component: WorkspacePage, meta: { category: 'link' } },
  { path: '/categories/', name: 'categories', component: WorkspacePage, meta: { category: 'categories' } },
  { path: '/tags/', name: 'tags', component: WorkspacePage, meta: { category: 'tags' } },
  { path: '/archives/', name: 'archives', component: WorkspacePage, meta: { category: 'archives' } },
  { path: '/page/:page/', component: WorkspacePage, meta: { category: 'article' } },
  { path: '/notes/page/:page/', component: WorkspacePage, meta: { category: 'note' } },
  { path: '/links/page/:page/', component: WorkspacePage, meta: { category: 'link' } },
  { path: '/:section(blogs|notes)/:id/', name: 'record', component: ReaderPage },
  { path: '/:section(tags|categories|archives)/:group+/', name: 'topic', component: TopicPage, props: directoryProps, meta: { topic: true } },
  { path: '/:pathMatch(.*)*', redirect: { name: 'blogs' } },
]
/** Route the card workspace while leaving all scrolling in the layout-owned main element.
 * @type {import('vue-router').Router}
 */
const router = createRouter({
  history: publication ? createWebHistory(publication.base) : createWebHashHistory(),
  routes: publication ? siteRoutes : [
    { path: '/', redirect: defaultEntry },
    { path: '/home', name: 'home', component: HomePage, meta: { home: true } },
    { path: '/recent', name: 'recent', component: HomePage, meta: { home: true } },
    { path: '/notes', name: 'notes', component: WorkspacePage, meta: { category: 'note' } },
    { path: '/categories', name: 'categories', component: WorkspacePage, meta: { category: 'categories' } },
    { path: '/tags', name: 'tags', component: WorkspacePage, meta: { category: 'tags' } },
    { path: '/archives', name: 'archives', component: WorkspacePage, meta: { category: 'archives' } },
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
    {
      path: '/topics/:tag',
      name: 'topic',
      component: TopicPage,
      props: true,
      meta: { topic: true },
    },
    { path: '/record/:id', name: 'record', component: ReaderPage },
    { path: '/:pathMatch(.*)*', redirect: defaultEntry },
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
  /** Restore the originating card even if the reader advanced to a different page.
   * @type {{top:number,focusId?:string}|undefined} */
  const position = saved ? positions.get(to.fullPath) : undefined
  /** Only a history traversal inherits scroll.
   * @type {number} */
  const top = position?.top ?? 0
  /** Wait for the routed content to mount before applying the layout position.
   * @returns {void}
   */
  function restore() {
    // Local records resume once the title and body have actually mounted, including on direct visits.
    if (to.name !== 'record')
      document.querySelector('[data-scroll-root]')?.scrollTo({ top })
    if (saved && from.meta.topic && to.name !== 'record' && typeof from.params.tag === 'string')
      document.getElementById(position?.focusId ?? `topic-${encodeURIComponent(from.params.tag)}`)?.focus({ preventScroll: true })
    if (saved && (to.meta.category || to.meta.topic || to.meta.home) && from.name === 'record') {
      /** Wait one additional frame for the restored list layout.
       * @returns {void} Restores keyboard context when the original card is still present.
       */
      function focusCard() {
        /** A refresh may have removed the card while the reader was open.
         * @type {HTMLElement|null} */
        const target = document.getElementById(position?.focusId ?? `record-${recordId(from)}`) ?? document.querySelector('[data-scroll-root]')
        target?.focus({ preventScroll: true })
        if (to.meta.home && target?.id)
          target.scrollIntoView({ block: 'nearest' })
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
  if (from.name === 'record')
    return true
  /** A record can occur in more than one home section. Restore the actual link, even after advancing in the reader.
   * @type {string|undefined} */
  const focusId = to.meta.topic
    ? document.activeElement?.id || undefined
    : from.meta.home
      ? document.activeElement?.closest('[data-home-entry]')?.id
      : (from.meta.category || from.meta.topic) && to.name === 'record' ? `record-${recordId(to)}` : undefined
  positions.set(from.fullPath, {
    top: document.querySelector('[data-scroll-root]')?.scrollTop || 0,
    focusId,
  })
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
