<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useEventListener } from 'vue-hooks-plus'
import { useRoute } from 'vue-router'
import { frequentTopics } from '../../../topics.js'
import BaseIcon from '../../components/base/BaseIcon.vue'
import { preferences } from '../../preferences.js'
import { readingHistory, recentActivity } from '../../stores/home.js'
import { readingPosition } from '../../stores/reading.js'
import { useWorkspace } from '../../stores/workspace.js'
import ActivityEntries from './components/ActivityEntries.vue'
import WorkspaceReadStatus from './components/WorkspaceReadStatus.vue'

/** Use the unfiltered snapshot without disturbing any list's page or filters.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Vue Router reuses this page when switching between home and all recent visits.
 * @type {ReturnType<typeof useRoute>} */
const route = useRoute()
/** Only the full history view offers clearing and its own empty state.
 * @type {import('vue').ComputedRef<boolean>} */
const isRecent = computed(/** Distinguish shared home routes without matching URL strings.
 * @returns {boolean} Whether to display all local visits.
 */ () => route.name === 'recent')
/** Focus target on both direct and in-place route changes.
 * @type {import('vue').TemplateRef<HTMLHeadingElement>} */
const heading = useTemplateRef('heading')
/** Identity is loaded before the local router starts; never use a shared fallback key.
 * @type {string|null} */
const workspaceId = preferences.value?.workspaceId ?? null
/** Reading dates are independent of scroll offsets and workspace file timestamps.
 * @type {ReturnType<typeof readingHistory>} */
const history = readingHistory(workspaceId)
/** Storage failures must not prevent browsing the workspace.
 * @type {import('vue').Ref<string>} */
const historyError = ref('')
/** Only live records can supply a title and a destination.
 * @type {import('vue').ShallowRef<import('../../stores/home.js').RecentRead[]>} */
const visits = shallowRef([])
/** Completed articles stay available in recent history without crowding out ongoing reads.
 * @type {import('vue').ComputedRef<import('../../stores/home.js').RecentRead[]>} */
const continuing = computed(/** Only offer to resume when there is a position to restore.
 * @returns {import('../../stores/home.js').RecentRead[]} Most recent incomplete visits.
 */ () => {
  /** Only allocate rows for the overview preview.
   * @type {import('../../stores/home.js').RecentRead[]} */
  const rows = []
  for (/** The latest visit comes first even when dates tie.
   * @type {import('../../stores/home.js').RecentRead} */ const row of visits.value) {
    if (row.progress != null && row.progress < 100)
      rows.push(row)
    if (rows.length === 3)
      break
  }
  return rows
})
/** The most recently collected records need not be the most recently edited.
 * @type {import('vue').ComputedRef<ReturnType<typeof recentActivity>>} */
const additions = computed(/** Keep the server's first-seen order.
 * @returns {ReturnType<typeof recentActivity>} Newest additions.
 */ () => recentActivity(store.records))
/** Count distinct records across the workspace, not just the visible additions.
 * @type {import('vue').ComputedRef<ReturnType<typeof frequentTopics>>} */
const topics = computed(/** Leave the complete directory to the tags page.
 * @returns {ReturnType<typeof frequentTopics>} Frequently used topic names and counts.
 */ () => frequentTopics(store.records).slice(0, 8))

/** Read progress only for visits whose destinations are still present.
 * @returns {void}
 */
function loadVisits() {
  try {
    /** Read browser data anew after another tab opens or clears an article.
     * @type {import('../../stores/home.js').RecentRead[]} */
    const rows = history.recent(store.records)
    for (/** A short article may have no measurable scroll range.
     * @type {import('../../stores/home.js').RecentRead} */ const row of rows)
      row.progress = readingPosition(workspaceId, row.record.id).progress()
    visits.value = rows
    historyError.value = ''
  }
  catch (error) {
    if (!(error instanceof DOMException))
      throw error
    visits.value = []
    historyError.value = '无法读取最近阅读，请检查浏览器的存储权限。'
  }
}
/** Keep the displayed history when the browser rejects a deletion.
 * @returns {void}
 */
function clearVisits() {
  try {
    history.clear()
    visits.value = []
    historyError.value = ''
    heading.value.focus()
  }
  catch (error) {
    if (!(error instanceof DOMException))
      throw error
    historyError.value = '无法清空最近阅读，请检查浏览器的存储权限。'
  }
}
/** Announce the new destination before router-level return focus restoration.
 * @returns {void}
 */
function enterPage() {
  document.title = `${heading.value.textContent} · 懒记`
  heading.value.focus({ preventScroll: true })
}
watch(isRecent, enterPage, { flush: 'post' })
watch(/** Reconcile stored visits against every successful refresh.
 * @returns {import('../../../shared.js').NoteRecord[]} Live workspace records.
 */ () => store.records, loadVisits, { immediate: true })
useEventListener('storage', loadVisits, { target: window })
onMounted(enterPage)
onMounted(store.refresh)
onBeforeUnmount(store.cancel)
</script>

<template>
  <div class="home-page">
    <header class="collection-intro">
      <h1 ref="heading" tabindex="-1">{{ isRecent ? '最近阅读' : '工作台' }}</h1>
      <button v-if="isRecent && visits.length" type="button" class="text-button" @click="clearVisits">清空最近阅读</button>
    </header>
    <WorkspaceReadStatus />
    <p v-if="historyError" role="alert">{{ historyError }}</p>
    <section v-if="store.snapshot && !store.records.length" class="results-empty">
      <h2>工作区还没有内容</h2>
      <p>把 Markdown 文件放进 <code>notes/</code>，或把网址写入 <code>links.md</code> 后运行 <code>lazynote link</code>，再刷新文件。</p>
      <button class="text-button" :disabled="store.loading" @click="store.refresh">刷新文件</button>
    </section>
    <template v-else-if="store.snapshot && isRecent">
      <p v-if="!workspaceId" role="status">未能识别工作区，已暂停记录最近阅读。请刷新网页重试。</p>
      <div v-else-if="visits.length" :aria-busy="store.loading">
        <p class="history-note">仅保存在此浏览器。清空记录不会删除阅读进度。</p>
        <ActivityEntries section="recent" :rows="visits" />
      </div>
      <section v-else-if="!historyError" class="results-empty">
        <h2>还没有阅读记录</h2>
        <p>打开的内容会显示在这里，记录仅保存在此浏览器。</p>
        <RouterLink class="text-button" :to="{ name: 'home' }">浏览最近收录</RouterLink>
      </section>
    </template>
    <div v-else-if="store.snapshot" class="overview" :aria-busy="store.loading">
      <section v-if="continuing.length" aria-labelledby="continue-heading">
        <header>
          <h2 id="continue-heading">继续阅读</h2>
          <RouterLink class="text-button" :to="{ name: 'recent' }">最近阅读<BaseIcon name="next" /></RouterLink>
        </header>
        <ActivityEntries section="reading" :rows="continuing" />
      </section>
      <div class="browse" :class="{ 'with-topics': topics.length }">
        <section aria-labelledby="added-heading">
          <header><h2 id="added-heading">最近收录</h2></header>
          <ActivityEntries section="added" :rows="additions" />
        </section>
        <section v-if="topics.length" aria-labelledby="frequent-heading">
          <header>
            <h2 id="frequent-heading">常用主题</h2>
            <RouterLink class="text-button" :to="{ name: 'tags' }">全部标签<BaseIcon name="next" /></RouterLink>
          </header>
          <ul class="topics">
            <li v-for="topic in topics" :key="topic.name">
              <RouterLink :id="`topic-${encodeURIComponent(topic.name)}`" :to="{ name: 'topic', params: { tag: topic.name } }">
                <span>{{ topic.name }}</span>
                <span class="count">{{ topic.count }}<span class="sr-only"> 条内容</span></span>
              </RouterLink>
            </li>
          </ul>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.home-page {
  container: workbench / inline-size;
  padding: 1.5rem clamp(1rem, 2vw, 2rem) 3rem;
  overflow-wrap: anywhere;
}
header, .topics a { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .25rem 1rem; }
header { min-block-size: 44px; margin-block-end: .5rem; }
header h2 { font-size: 1.125rem; font-weight: 600; }
.text-button { display: inline-flex; align-items: center; gap: .25rem; min-block-size: 44px; font-size: .875rem; }
.history-note, [role='alert'] { margin-block-end: var(--space); color: var(--muted); font-size: .875rem; }
[role='alert'] { color: var(--danger); }
.overview, .browse { display: grid; grid-template-columns: minmax(0, 1fr); gap: calc(1.5 * var(--space)) var(--space); }
.topics li + li { border-block-start: 1px solid var(--rule); }
.topics a {
  flex-wrap: nowrap;
  color: var(--accent);
  background: var(--paper);
  min-block-size: calc(2.5rem + var(--space));
  padding: calc(.625 * var(--space)) 1rem;
}
.topics a:is(:hover, :focus-visible) { background: var(--accent-wash); outline-offset: -2px; }
.topics a:is(:hover, :focus-visible) > :first-child { text-decoration: underline; }
.count { color: var(--muted); font: .875rem var(--mono); flex: none; }
@container workbench (inline-size >= 51rem) {
  .with-topics { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); }
}
</style>
