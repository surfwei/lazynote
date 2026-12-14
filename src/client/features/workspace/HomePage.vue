<script setup>
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useEventListener } from 'vue-hooks-plus'
import BaseIcon from '../../components/base/BaseIcon.vue'
import { preferences } from '../../preferences.js'
import { categoryRoutes, kinds, titleOf } from '../../presentation.js'
import { readingHistory, recentActivity } from '../../stores/home.js'
import { useReading } from '../../stores/reading.js'
import { displayDate, useWorkspace } from '../../stores/workspace.js'

/** Use the unfiltered snapshot without disturbing any list's page or filters.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Each activity group starts its own continuous reading sequence.
 * @type {ReturnType<typeof useReading>} */
const reading = useReading()
/** Loaded by the local shell before the router starts.
 * @type {ReturnType<typeof readingHistory>} */
const history = readingHistory(preferences.value?.workspaceId ?? null)
/** Failing to read browser history must not prevent browsing the actual workspace.
 * @type {import('vue').Ref<string>} */
const historyError = ref('')
/** Only the mounted workspace can supply display titles.
 * @type {import('vue').ShallowRef<import('../../stores/home.js').RecentRead[]>} */
const visits = shallowRef([])
/** Focus target when returning to the overview or clearing recent reading.
 * @type {import('vue').TemplateRef<HTMLHeadingElement>} */
const heading = useTemplateRef('heading')
/** Reuse the shell dialog and its search history without putting queries into URLs.
 * @type {(query:string)=>void} */
const openSearch = inject('openSearch')
/** A starting query is not a filter on the recent sections.
 * @type {import('vue').Ref<string>} */
const query = ref('')
/** Keep the overview up to date after other tabs open a record.
 * @returns {void}
 */
function loadVisits() {
  try {
    visits.value = history.recent(store.records)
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
/** The same record may have different dates in each section.
 * @type {import('vue').ComputedRef<ReturnType<typeof recentActivity>>} */
const activity = computed(() => recentActivity(store.records))
/** Apply the correct event date to each visible row, not the source's first-seen date.
 * @type {import('vue').ComputedRef<Array<{key:string,title:string,empty:string,rows:import('../../stores/home.js').RecentRead[]}>>} */
const sections = computed(() => [
  {
    key: 'reading', title: '最近阅读', rows: visits.value,
    empty: preferences.value?.workspaceId ? '打开一篇内容后，可在此继续阅读。记录只保存在当前浏览器。' : '未能识别工作区，已暂停记录最近阅读。请刷新网页重试。',
  },
  {
    key: 'modified', title: '最近修改', empty: '还没有修改记录。',
    rows: activity.value.modified.map(record => ({ record, day: record.updatedAt || record.date })),
  },
  {
    key: 'bookmarks', title: '最近收藏', empty: '将网址写入 links.md，再运行 lazynote sync 整理收藏。',
    rows: activity.value.bookmarks.map(record => ({ record, day: record.archivedAt || record.date })),
  },
])
/** Capture order before entering the reader, not after reading changes the first section.
 * @param {import('../../stores/home.js').RecentRead[]} rows Visible rows of the selected group.
 * @returns {void}
 */
function startReading(rows) {
  reading.start(rows.map(row => row.record.id))
}
/** Load direct visits and refresh retained content on return from the reader.
 * @returns {void}
 */
function mount() {
  document.title = '工作台 · 懒记'
  heading.value.focus({ preventScroll: true })
  void store.refresh()
}
watch(() => store.records, loadVisits, { immediate: true })
useEventListener('storage', loadVisits, { target: window })
onMounted(mount)
onBeforeUnmount(store.cancel)
</script>

<template>
  <div class="home-page">
    <header class="collection-intro">
      <h1 ref="heading" tabindex="-1">工作台</h1>
      <form class="filter-toolbar" role="search" @submit.prevent="openSearch(query)">
        <label class="search-field">
          <BaseIcon name="search" />
          <span class="sr-only">搜索全部笔记、博客和收藏</span>
          <input v-model="query" type="search" placeholder="搜索标题、正文、标签或网址" autocomplete="off" maxlength="256" aria-keyshortcuts="/">
        </label>
        <button type="submit" aria-haspopup="dialog">搜索</button>
      </form>
    </header>
    <nav class="content-tabs" aria-label="内容浏览">
      <RouterLink :to="{ name: categoryRoutes.note }">笔记</RouterLink>
      <RouterLink :to="{ name: categoryRoutes.article }">博客</RouterLink>
      <RouterLink :to="{ name: categoryRoutes.link }">收藏</RouterLink>
      <RouterLink :to="{ name: categoryRoutes.categories }">分类</RouterLink>
      <RouterLink :to="{ name: categoryRoutes.tags }">标签</RouterLink>
      <RouterLink :to="{ name: categoryRoutes.archives }">时间归档</RouterLink>
    </nav>
    <div v-if="store.error" class="notice notice-error" role="alert">
      <span>{{ store.snapshot ? '刷新失败，保留上次内容。' : '读取失败。' }}{{ store.error }}</span>
      <button class="text-button" @click="store.retry">重试</button>
    </div>
    <div v-else-if="store.loading && (!store.snapshot || store.elapsed >= 3)" class="notice" role="status">
      <span>正在读取本地文件…</span>
      <template v-if="store.elapsed >= 8">
        <button class="text-button" @click="store.cancel">取消读取</button>
        <button class="text-button" @click="store.retry">重试</button>
      </template>
    </div>
    <section v-else-if="!store.snapshot" class="results-empty">
      <h2>读取已取消</h2>
      <button class="button" @click="store.refresh">重新读取</button>
    </section>
    <section v-if="store.snapshot && !store.records.length" class="results-empty">
      <h2>工作区还没有内容</h2>
      <p>把 Markdown 文件放进 <code>notes/</code> 或 <code>drafts/</code>，再刷新文件。</p>
      <button class="text-button" :disabled="store.loading" @click="store.refresh">刷新文件</button>
    </section>
    <div v-else-if="store.snapshot" class="activity" :aria-busy="store.loading">
      <section v-for="section in sections" :key="section.key" :aria-label="section.title">
        <header>
          <h2>{{ section.title }}</h2>
          <button v-if="section.key === 'reading' && visits.length" class="text-button" aria-label="清空最近阅读" @click="clearVisits">清空</button>
          <RouterLink v-if="section.key === 'bookmarks'" class="text-button" :to="{ name: categoryRoutes.link }">全部收藏</RouterLink>
        </header>
        <p v-if="section.key === 'reading' && historyError" role="alert">{{ historyError }}</p>
        <p v-else-if="!section.rows.length">{{ section.empty }}</p>
        <ol v-if="section.rows.length">
          <li v-for="{ record, day } in section.rows" :key="record.id">
            <RouterLink
              :id="`home-${section.key}-${record.id}`"
              data-home-entry
              :to="{ name: 'record', params: { id: record.id } }"
              @click.left.exact="startReading(section.rows)"
            >
              <span>{{ titleOf(record) }}</span>
              <span class="activity-meta">
                <span>{{ record.kind === 'article' && !record.archivePath ? '博客草稿' : kinds[record.kind].label }}</span>
                <time :datetime="day">{{ displayDate(day, store.zone) }}</time>
              </span>
            </RouterLink>
          </li>
        </ol>
      </section>
    </div>
  </div>
</template>

<style scoped>
.home-page { container-type: inline-size; max-inline-size: 76rem; margin: 1.5rem auto 3rem; padding-inline: var(--gutter); overflow-wrap: anywhere; }
header, .activity-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1rem; }
.filter-toolbar { display: flex; flex: 0 1 32rem; min-inline-size: 0; }
.search-field { padding-inline: 0.75rem; background: var(--paper); border-color: var(--muted); }
.search-field:focus-within { outline: 2px solid var(--accent-rule); outline-offset: -2px; }
.search-field input::placeholder { color: var(--muted); }
.filter-toolbar button { padding-inline: 1rem; min-block-size: 48px; background: var(--primary); color: var(--on-primary); font-size: 16px; }
.filter-toolbar button:hover { background: var(--accent-hover); color: var(--paper); }
.content-tabs { grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 1px; margin-block: 1.25rem; }
.content-tabs a { min-block-size: 44px; justify-content: center; padding-inline: 4px; white-space: normal; text-align: center; border: 0; border-radius: 0; color: var(--accent); background: var(--paper); }
.content-tabs a:hover, li a:hover { background: var(--accent-wash); }
.activity { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1.25rem; }
.activity header { min-block-size: 48px; border-block-end: 1px solid var(--rule); }
.activity h2 { font-size: 1.1rem; font-weight: 600; }
.text-button { display: inline-flex; align-items: center; min-block-size: 44px; }
.activity p { padding-block: 1rem; color: var(--muted); font-size: 0.9rem; }
.activity [role='alert'] { color: var(--danger); }
li a { display: grid; gap: 0.5rem; padding: 0.75rem 1rem; background: var(--paper); border-block-end: 1px solid var(--rule); }
li a:focus-visible { outline-offset: -2px; }
li a:hover > :first-child { color: var(--accent); text-decoration: underline; }
.activity-meta { font-size: 14px; color: var(--muted); }
time { font-family: var(--mono); }
@container (inline-size < 50rem) {
  .activity { grid-template-columns: minmax(0, 1fr); }
}
@container (inline-size < 35rem) {
  .content-tabs { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .filter-toolbar { flex-basis: 100%; }
}
</style>
