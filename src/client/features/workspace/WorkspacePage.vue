<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, useTemplateRef, watch } from 'vue'
import { useEventListener, useInterval } from 'vue-hooks-plus'
import { useRoute } from 'vue-router'
import BaseIcon from '../../components/base/BaseIcon.vue'
import FilterSelect from '../../components/base/FilterSelect.vue'
import { kinds } from '../../presentation.js'
import { publication } from '../../publication.js'
import { scrollToTop } from '../../router/index.js'
import { useReading } from '../../stores/reading.js'
import { useWorkspace } from '../../stores/workspace.js'
import ArticleFilters from './components/ArticleFilters.vue'
import CardGridSkeleton from './components/CardGridSkeleton.vue'
import NoteDirectory from './components/NoteDirectory.vue'
import RecordCard from './components/RecordCard.vue'
import RecordTable from './components/RecordTable.vue'
import WorkspacePagination from './components/WorkspacePagination.vue'
import WorkspaceReadStatus from './components/WorkspaceReadStatus.vue'

/** Route changes select an independent list without resetting other sections.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Cards, tables and tree links capture the entire ordered sequence at activation.
 * @type {ReturnType<typeof useReading>} */
const reading = useReading()
provide('startReading', /** Save only on entry, never while typing.
 * @returns {void}
 */ () => reading.start(store.filtered.map(record => record.id)))
/** Canonical section comes from route metadata, not from search state.
 * @type {ReturnType<typeof useRoute>} */
const route = useRoute()
/** Mixed sections share the same tools as content types.
 * @type {Record<import('../../types.js').Navigation,string>} */
const labels = {
  note: kinds.note.label, article: kinds.article.label, link: kinds.link.label,
  categories: '分类', tags: '标签', archives: '时间归档',
}
/** Only path-backed notes can switch to the directory tree.
 * @type {Record<import('../../types.js').ListView,string>} */
const views = { tree: '目录树', cards: '卡片', table: '表格' }
/** The table header and toolbar always reflect the same ordering.
 * @type {{value:import('../../types.js').ListSort,label:string}[]} */
const sorts = [
  { value: 'newest', label: '最新收录' }, { value: 'oldest', label: '最早收录' },
  { value: 'updated', label: '最近更新' }, { value: 'title-asc', label: '标题升序' }, { value: 'title-desc', label: '标题降序' },
]
/** The directory option is not offered for mixed results.
 * @type {typeof sorts} */
const noteSorts = [{ value: 'path', label: '目录顺序' }, ...sorts]
/** Public records do not carry file modification times.
 * @type {typeof sorts} */
const publicSorts = computed(/** Keep the directory order for notes and omit dates for bookmarks.
 * @returns {typeof sorts} Supported orders for this section.
 */ () => (store.nav === 'note' ? noteSorts : sorts).filter(option =>
  store.nav === 'link' ? option.value.startsWith('title-') : option.value !== 'updated'))
/** Distinguish a new empty library from a search that found nothing.
 * @type {import('vue').ComputedRef<boolean>} */
const constrained = computed(/** Include only conditions that affect this section.
 * @returns {boolean} Whether a reset can change the result set.
 */ () => Boolean(store.query.trim() || store.selectedTags.length || store.dateStart || store.dateEnd || store.kindFilter || store.category !== '' || store.period
  || (store.nav === 'link' && store.resourceFilter) || (store.nav === 'article' && store.blogFilter !== 'all')))
/** The layout owns a single scroll surface.
 * @type {import('vue').Ref<HTMLElement|null>} */
const root = ref(null)
/** Restore keyboard context on explicit page changes.
 * @type {import('vue').TemplateRef<HTMLElement>} */
const heading = useTemplateRef('heading')
/** Show a shortcut only after leaving the introductory area.
 * @type {import('vue').Ref<boolean>} */
const showTop = ref(false)

/** Select the destination before rendering a retained page.
 * @param {import('../../types.js').Navigation|undefined} category Active list.
 * @returns {void}
 */
function selectCategory(category) {
  if (Object.hasOwn(labels, category)) {
    store.nav = category
    document.title = `${labels[category]} · ${publication?.title ?? '懒记'}`
    if (route.params.page)
      store.page = Number(route.params.page)
  }
}
/** Bring the new page into view without sending focus to the window.
 * @param {number} page Requested one-based page number.
 * @returns {Promise<void>} Completion after results mount.
 */
async function changePage(page) {
  store.page = page
  await nextTick()
  root.value.scrollTop = 0
  heading.value.focus({ preventScroll: true })
}
/** Move from the local search box to an actual visible result, respecting closed note folders.
 * @param {KeyboardEvent} event Native input key, including IME composition.
 * @returns {void}
 */
function enterResults(event) {
  if (event.isComposing)
    return
  /** Use rendered order for directories rather than guessing the first reachable file.
   * @type {HTMLAnchorElement|undefined} */
  const result = Array.from(root.value.querySelectorAll('a[id^="record-"]')).find(link => link.getClientRects().length)
  if (event.key === 'Enter')
    result?.click()
  else
    result?.focus()
}
/** A passive read of scrollTop avoids layout measurements during scrolling.
 * @returns {void}
 */
function updateRange() {
  showTop.value = root.value.scrollTop > 600
}
/** Attach to the routed shell without resetting a saved list position.
 * @returns {void}
 */
function mount() {
  store.selectedId = ''
  root.value = document.querySelector('[data-scroll-root]')
  updateRange()
  void store.refresh()
}
watch(() => route.meta.category, selectCategory, { immediate: true, flush: 'sync' })
watch(() => store.sort, /** Sorting from a sticky column header should reveal the new first row.
 * @returns {void}
 */ () => root.value?.scrollTo({ top: 0 }))
useEventListener('scroll', updateRange, { target: root, passive: true })
useInterval(store.updateClock, 60000)
onMounted(mount)
onBeforeUnmount(store.cancel)
</script>

<template>
  <div class="workspace-results">
    <header ref="heading" tabindex="-1" class="collection-heading">
      <div class="collection-intro">
        <h1>{{ labels[store.nav] }}</h1>
        <span v-if="store.snapshot" role="status">{{ store.filtered.length }} 条</span>
      </div>
      <div class="list-views" role="group" :aria-label="`${labels[store.nav]}视图`">
        <template v-for="(label, mode) in views" :key="mode">
          <button v-if="mode !== 'tree' || store.nav === 'note'" type="button" :aria-label="label" :title="label" :aria-pressed="store.listView === mode" @click="store.listView = mode">
            <BaseIcon :name="mode" /><span>{{ label }}</span>
          </button>
        </template>
      </div>
    </header>
    <div class="filter-toolbar">
      <label class="search-field">
        <BaseIcon name="search" />
        <input v-model="store.query" type="search" :aria-label="`搜索${labels[store.nav]}`" :placeholder="`搜索${kinds[store.nav]?.label || '当前列表'}…`" @keydown.down="enterResults" @keydown.enter="enterResults">
      </label>
      <FilterSelect v-model="store.sort" label="排序方式" :options="publication ? publicSorts : store.nav === 'note' ? noteSorts : sorts" />
      <ArticleFilters :key="store.nav" />
    </div>
    <WorkspaceReadStatus />
    <div v-if="store.notice" class="notice" role="status">
      <span>{{ store.notice }}</span><button class="icon-button" aria-label="关闭提示" @click="store.notice = ''"><BaseIcon name="close" /></button>
    </div>
    <CardGridSkeleton v-if="!store.snapshot && store.loading" />
    <template v-else-if="store.snapshot">
      <section v-if="!store.filtered.length" class="results-empty">
        <template v-if="constrained">
          <h2>没有找到匹配的{{ kinds[store.nav]?.label || '内容' }}</h2>
          <p v-if="store.dateStart || store.dateEnd">试试扩大日期范围。</p>
          <p v-else-if="store.selectedTags.length">试试移除部分标签。</p>
          <p v-else>试试更短的关键词，或调整筛选条件。</p>
          <button class="text-button" @click="store.clearFilters">清除搜索和筛选</button>
        </template>
        <template v-else>
          <h2>暂无{{ labels[store.nav] }}记录</h2>
          <button v-if="!publication" class="text-button" @click="store.refresh">刷新文件</button>
        </template>
      </section>
      <WorkspacePagination v-if="store.pageCount > 1" class="workspace-pagination--top" :page="store.page" :page-count="store.pageCount" @change="changePage" />
      <section v-if="store.filtered.length && store.listView === 'tree'" aria-label="笔记目录树" :aria-busy="store.loading">
        <NoteDirectory :entries="store.noteTree" />
      </section>
      <RecordTable v-else-if="store.filtered.length && store.listView === 'table'" :label="labels[store.nav]" :records="store.pagedRecords" :aria-busy="store.loading" />
      <section v-else-if="store.filtered.length" class="card-browser card-grid" aria-label="内容卡片" :aria-busy="store.loading">
        <RecordCard v-for="record in store.pagedRecords" :key="record.id" :record="record" />
      </section>
      <WorkspacePagination v-if="store.pageCount > 1" :page="store.page" :page-count="store.pageCount" @change="changePage"><span>每页 24 条</span></WorkspacePagination>
    </template>
    <button v-if="showTop" class="back-top icon-button" aria-label="返回顶部" @click="scrollToTop"><BaseIcon name="top" /></button>
  </div>
</template>

<style scoped>
.workspace-results { padding: 1.5rem clamp(1rem, 2vw, 2rem) 3rem; container: library / inline-size; }
.collection-heading, .collection-intro, .list-views, .list-views button, .filter-toolbar { display: flex; align-items: center; }
.collection-heading:focus { outline: none; }
.collection-intro { gap: .75rem; }
.collection-intro h1 { margin: 0; }
.collection-intro span { font-variant-numeric: tabular-nums; }
.list-views button { min-block-size: var(--row-height); padding-inline: .875rem; gap: .5rem; border-bottom: 2px solid var(--rule); white-space: nowrap; }
.list-views button:hover { background: var(--paper-inset); color: var(--ink); }
.list-views button[aria-pressed="true"] { background: var(--paper); color: var(--accent); font-weight: 600; border-color: var(--accent-rule); }
.filter-toolbar { flex-wrap: wrap; gap: .5rem; margin-block-end: var(--space); }
.search-field { background: var(--paper); min-block-size: var(--row-height); padding-inline: .875rem; }
.search-field input { min-block-size: calc(var(--row-height) - 1px); }
.source-filter { inline-size: 9rem; }
.workspace-pagination--top { justify-content: flex-end; margin: -.375rem 0 .625rem; }
.workspace-pagination--top :deep(button) { min-height: 2rem; border: none; background: transparent; }
.workspace-pagination--top :deep(button:not(:disabled)) { color: var(--accent); }
@container library (width < 35rem) {
  .list-views button { padding-inline: .875rem; min-height: 44px; }
  .list-views span { display: none; }
  .search-field { flex-basis: 100%; }
  .source-filter { flex: 1; max-width: none; }
  .workspace-pagination--top { justify-content: center; margin-top: 0; }
  .workspace-pagination--top :deep(button) { min-height: 44px; }
}
</style>
