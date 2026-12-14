<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { useEventListener, useInterval } from 'vue-hooks-plus'
import { useRoute } from 'vue-router'
import BaseIcon from '../../components/base/BaseIcon.vue'
import DateRangePicker from '../../components/base/DateRangePicker.vue'
import FilterSelect from '../../components/base/FilterSelect.vue'
import { categoryRoutes, kinds, resourceTypes } from '../../presentation.js'
import { isPublic } from '../../public-mode.js'
import { scrollToTop } from '../../router/index.js'
import { useReading } from '../../stores/reading.js'
import { useWorkspace } from '../../stores/workspace.js'
import LibraryBrowse from './components/LibraryBrowse.vue'
import NoteDirectory from './components/NoteDirectory.vue'
import RecordCard from './components/RecordCard.vue'
import ArticleFilters from './components/ArticleFilters.vue'
import TopicLinks from './components/TopicLinks.vue'
import WorkspacePagination from './components/WorkspacePagination.vue'

/** All user filters and request state live in the shared store.
 * @type {ReturnType<typeof useWorkspace>}
 */
const store = useWorkspace()
/** Both the tree and the cards open the same complete, already sorted result set.
 * @type {ReturnType<typeof useReading>} */
const reading = useReading()
provide('startReading', /** Capture only on activation, not on every filter change.
 * @returns {void}
 */ () => reading.start(store.filtered.map(record => record.id)))
/** Route metadata owns category selection, including direct entry with fresh state.
 * @type {ReturnType<typeof useRoute>}
 */
const route = useRoute()
/** Keep the names of mixed browsing sections separate from record kinds.
 * @type {Record<import('../../types.js').Navigation,string>} */
const labels = {
  note: kinds.note.label, article: kinds.article.label, link: kinds.link.label,
  categories: '分类', tags: '标签', archives: '时间归档',
}
/** The side index shows only categories available in the active workspace.
 * @type {import('../../types.js').Navigation[]}
 */
const navigation = isPublic ? ['article', 'link'] : ['note', 'article', 'link', 'categories', 'tags', 'archives']
watch(routeCategory, selectCategory, { immediate: true, flush: 'sync' })
/** An empty collection needs guidance, while an empty intersection needs a reset.
 * @type {import('vue').ComputedRef<boolean>} */
const hasFilters = computed(/** Check only the active section's constraints.
 * @returns {boolean} Whether clearing the current filters can change results.
 */ () => Boolean(store.query || store.selectedTags.length || store.dateStart || store.dateEnd
  || store.kindFilter || store.category !== '' || store.period
  || (store.nav === 'link' && store.resourceFilter) || (store.nav === 'article' && store.blogFilter !== 'all')))
/** Attach to App's shared list and reader scroll element.
 * @type {import('vue').Ref<HTMLElement|null>}
 */
const root = ref(null)
/** Desktop sidebar also owns the linked category filters' scroll position.
 * @type {import('vue').Ref<HTMLElement|null>} */
const sidebar = ref(null)
/** Restore keyboard context to the result count after explicit pagination.
 * @type {import('vue').Ref<HTMLElement|null>}
 */
const heading = ref(null)
/** Share one container-width decision with the filter component and page layout.
 * @type {import('vue').Ref<boolean>} */
const narrow = ref(false)
/** Show the floating return control only after meaningful scrolling.
 * @type {import('vue').Ref<boolean>}
 */
const showTop = ref(false)
/** Release responsive observers when this routed page leaves.
 * @type {ResizeObserver|null}
 */
let observer = null
/** At most one range recalculation is scheduled per animation frame.
 * @type {number}
 */
let frame = 0

watch(filterContext, revealFilteredResults, { flush: 'post' })

/** Observe article constraints only; candidate-name search never moves article results.
 * @returns {(string|null)[]} Active category and its article-filter signature.
 */
function filterContext() {
  return [store.nav, store.query, JSON.stringify(store.selectedTags), store.dateStart, store.dateEnd, store.resourceFilter, store.blogFilter, store.category, store.kindFilter, store.period]
}
/** Reveal the first result without stealing filter focus or changing sidebar scroll.
 * @param {(string|null)[]} current New active constraints.
 * @param {(string|null)[]} previous Previous constraints.
 * @returns {void}
 */
function revealFilteredResults(current, previous) {
  if (current[0] !== previous[0] || !root.value || !heading.value)
    return
  /** Heading location in the shared scroll coordinate space.
   * @type {number} */
  const top = root.value.scrollTop + heading.value.getBoundingClientRect().top - root.value.getBoundingClientRect().top
  /** Keep expanded filters in view while exposing the result heading and first card.
   * @type {number} */
  const visibleTop = root.value.scrollTop
  if (top < visibleTop || top + 160 > visibleTop + root.value.clientHeight)
    root.value.scrollTo({ top: Math.max(0, top - root.value.clientHeight + 160) })
}
/** Read only route metadata so retained filters never decide the active page.
 * @returns {import('../../types.js').Navigation|undefined} Declared section of the current list route.
 */
function routeCategory() {
  return route.meta.category
}
/** Select the routed category before rendering and leave reader titles to its own page.
 * @param {import('../../types.js').Navigation|undefined} category Section declared by a canonical list route.
 * @returns {void}
 */
function selectCategory(category) {
  if (navigation.includes(category)) {
    store.nav = category
    document.title = `${labels[category]} · 懒记`
  }
}
/** Change pages through the shared scroll root and restore keyboard context.
 * @param {number} page Requested one-based page number.
 * @returns {Promise<void>} Completion after the new cards render.
 */
async function changePage(page) {
  store.page = page
  await nextTick()
  root.value?.scrollTo({ top: 0 })
  heading.value?.focus({ preventScroll: true })
}
/** Throttle all scroll calculations to one animation frame.
 * @returns {void}
 */
function scheduleScroll() {
  if (!frame)
    frame = requestAnimationFrame(updateRange)
}
/** Update the floating return control after scrolling.
 * @returns {void}
 */
function updateRange() {
  frame = 0
  showTop.value = (root.value?.scrollTop || 0) > 600
}
/** Match the filter disclosure to the width available inside the app shell.
 * @returns {void}
 */
function measure() {
  narrow.value = (root.value?.clientWidth || window.innerWidth) <= 900
  scheduleScroll()
}
/** Attach layout resources, then read files without modifying the current scroll position.
 * @returns {Promise<void>} Completion of layout attachment.
 */
async function mount() {
  store.selectedId = ''
  await nextTick()
  root.value = document.querySelector('[data-scroll-root]')
  observer = new ResizeObserver(measure)
  observer.observe(root.value)
  measure()
  void store.refresh()
}
/** Commit both inclusive endpoints from one completed calendar selection.
 * @param {{start:string,end:string}} range Completed or explicitly cleared range.
 * @returns {void} Updates category-local filters in the same Vue render batch.
 */
function setDateRange(range) {
  store.dateStart = range.start
  store.dateEnd = range.end
}
/** Release DOM measurements, pending frames and requests on page removal.
 * @returns {void}
 */
function dispose() {
  observer?.disconnect()
  cancelAnimationFrame(frame)
  store.cancel()
}
useEventListener('scroll', scheduleScroll, { target: root, passive: true })
useInterval(store.updateClock, 60000)
onMounted(mount)
onBeforeUnmount(dispose)
</script>

<template>
  <div class="workspace-content" :class="{ 'workspace-content--narrow': narrow }">
    <aside ref="sidebar" class="workspace-sidebar" aria-label="分类与筛选">
      <h2 class="workspace-side-title">
        浏览
      </h2>
      <nav class="content-tabs" aria-label="内容浏览">
        <RouterLink
          v-for="key in navigation"
          :key="key"
          :to="{ name: categoryRoutes[key] }"
          active-class="active"
          :aria-current="store.nav === key ? 'page' : undefined"
        >
          {{ labels[key] }}
        </RouterLink>
      </nav>
      <ArticleFilters :key="store.nav" :narrow="narrow" :scroll-owner="sidebar">
        <template #search>
          <label class="search-field"><BaseIcon name="search" /><span class="sr-only">{{ isPublic ? (store.nav === 'link' ? '搜索标题、网址或标签' : '搜索标题、正文或标签') : '搜索标题、正文、公开描述、站点、作者或标签' }}</span><input v-model="store.query" type="search" :placeholder="`搜索${kinds[store.nav]?.label || '当前列表'}…`"></label>
        </template>
        <div class="linked-filters">
          <div v-if="!isPublic || store.nav === 'article'" class="date-filters" role="group" :aria-label="isPublic || store.nav === 'note' ? '日期' : '归档日期'">
            <DateRangePicker :key="store.nav" :start="store.dateStart" :end="store.dateEnd" :today="store.today" @change="setDateRange" />
            <span v-if="!isPublic && store.nav !== 'link' && store.nav !== 'note' && (store.dateStart || store.dateEnd)" class="reader-hint">草稿无归档日期</span>
          </div>
          <FilterSelect v-if="!isPublic && store.nav === 'link'" v-model="store.resourceFilter" label="收藏资源类型" :options="[{ value: '', label: '全部资源类型' }, ...Object.entries(resourceTypes).map(([value, label]) => ({ value, label }))]" />
          <fieldset v-if="!isPublic && store.nav === 'article'" class="archive-filters">
            <legend class="sr-only">博客归档状态</legend>
            <label :class="{ active: store.blogFilter === 'all' }"><input v-model="store.blogFilter" type="radio" name="blog-filter" value="all">全部</label>
            <label :class="{ active: store.blogFilter === 'draft' }"><input v-model="store.blogFilter" type="radio" name="blog-filter" value="draft">草稿</label>
            <label :class="{ active: store.blogFilter === 'archived' }"><input v-model="store.blogFilter" type="radio" name="blog-filter" value="archived">已归档</label>
          </fieldset>
        </div>
      </ArticleFilters>
    </aside>
    <div class="workspace-results">
      <header ref="heading" class="collection-heading" tabindex="-1">
        <div class="collection-intro">
          <h1>{{ labels[store.nav] }}</h1>
          <span v-if="store.snapshot" role="status">{{ store.filtered.length }} 条 · 每页 24 条</span>
          <p v-if="!isPublic && store.nav !== 'categories' && store.nav !== 'tags'" class="workflow-note">
            <template v-if="store.nav === 'link'">
              在 <code>links.md</code> 每行写一个网址。收藏：<code>lazynote link</code>
            </template>
            <template v-else-if="store.nav === 'article'">
              在 <code>drafts/</code> 写草稿。归档：<code>lazynote blog 文件.md</code>
            </template>
            <template v-else-if="store.nav === 'note'">
              在 <code>notes/</code> 中按目录存放 Markdown 笔记。
            </template>
            <template v-else>
              按笔记收录日期、博客和收藏归档日期浏览，不含草稿。
            </template>
          </p>
        </div>
        <div class="collection-actions">
          <div v-if="store.nav === 'note'" role="group" aria-label="笔记视图" class="note-views">
            <button type="button" :aria-pressed="store.noteView === 'tree'" @click="store.noteView = 'tree'">目录树</button>
            <button type="button" :aria-pressed="store.noteView === 'cards'" @click="store.noteView = 'cards'">卡片</button>
          </div>
          <button
            v-if="hasFilters"
            class="text-button"
            @click="store.clearFilters"
          >
            清除筛选
          </button>
          <WorkspacePagination
            v-if="store.snapshot && store.pageCount > 1"
            class="workspace-pagination--top"
            :page="store.page"
            :page-count="store.pageCount"
            @change="changePage"
          />
        </div>
      </header>
      <TopicLinks v-if="!isPublic" heading="常用主题" />
      <div v-if="store.error" class="notice notice-error" role="alert">
        <span>{{ store.snapshot ? "刷新失败，保留上次内容。" : "读取失败。" }} {{ store.error }}</span><button class="text-button" @click="store.retry">
          重试
        </button>
      </div>
      <div v-if="store.notice" class="notice" role="status">
        <span>{{ store.notice }}</span><button class="icon-button" aria-label="关闭提示" @click="store.notice = ''">
          <BaseIcon name="close" />
        </button>
      </div>
      <div v-if="store.loading && store.elapsed >= 3" class="notice" role="status">
        <span>{{ isPublic ? '正在读取公开内容…' : '正在读取本地文件…' }}</span><template v-if="store.elapsed >= 8">
          <button class="text-button" @click="store.cancel">
            取消读取
          </button><button class="text-button" @click="store.retry">
            重试
          </button>
        </template>
      </div>
    <LibraryBrowse v-if="store.snapshot && !kinds[store.nav]" />
    <section
      v-if="!store.snapshot && store.loading"
      class="skeleton-grid"
      role="status"
      :aria-label="isPublic ? '正在读取公开内容' : '正在读取本地文件'"
    >
      <article v-for="n in 6" :key="n" class="skeleton-card">
        <div class="skeleton-line short" />
        <div class="skeleton-line title" />
        <div class="skeleton-line" />
        <div class="skeleton-line" />
        <div class="skeleton-line short bottom" />
      </article>
    </section>
    <section v-else-if="!store.snapshot" class="results-empty">
      <h2>尚未读取</h2>
      <button class="button" @click="store.refresh">
        重新读取
      </button>
    </section>
    <section v-else-if="!store.filtered.length && !hasFilters" class="results-empty">
      <h2>{{ isPublic ? '还没有公开内容' : `暂无${labels[store.nav]}记录` }}</h2>
      <button class="text-button" @click="store.refresh">{{ isPublic ? '刷新内容' : '刷新文件' }}</button>
    </section>
    <section v-else-if="!store.filtered.length" class="results-empty">
      <h2>没有匹配内容</h2>
      <button class="text-button" @click="store.clearFilters">
        清除筛选
      </button>
    </section>
    <section v-else-if="store.nav === 'note' && store.noteView === 'tree'" aria-label="笔记目录树" :aria-busy="store.loading">
      <NoteDirectory :entries="store.noteTree" />
    </section>
    <section v-else class="card-browser card-grid" aria-label="内容卡片" :aria-busy="store.loading">
      <RecordCard v-for="record in store.pagedRecords" :key="record.id" :record="record" />
    </section>
    <WorkspacePagination
      v-if="store.snapshot && store.pageCount > 1"
      :page="store.page"
      :page-count="store.pageCount"
      @change="changePage"
    />
    <div v-if="store.loading && store.snapshot" class="local-loading" role="status">
      <BaseIcon name="refresh" class="spinning" />刷新中
    </div>
    </div>
  </div>
  <button
    v-if="showTop"
    class="back-top icon-button"
    aria-label="返回顶部"
    @click="scrollToTop"
  >
    <BaseIcon name="top" />
  </button>
</template>

<style scoped>
.workspace-results { min-inline-size: 0; }
.workspace-sidebar {
  position: sticky;
  inset-block-start: 16px;
  min-inline-size: 0;
  max-block-size: calc(100dvh - 96px);
  padding: 16px 14px;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  border: 1px solid var(--rule);
  background: var(--paper-inset);
}
.workspace-sidebar > .content-tabs + * {
  margin-block-start: 16px;
  padding-block-start: 16px;
  border-block-start: 1px solid var(--rule);
}
.workspace-side-title { margin-block-end: 8px; color: var(--muted); font-size: 0.8rem; font-weight: 500; }
.linked-filters { display: contents; }
.linked-filters .date-filters { margin: 0; gap: 8px; align-items: stretch; min-inline-size: 0; }
.linked-filters .reader-hint { margin: 0; }
.workspace-content--narrow .workspace-sidebar { position: static; max-block-size: none; overflow: visible; }
.workspace-content--narrow .workspace-side-title { display: none; }
.content-tabs a { border-radius: 0; min-block-size: 44px; }
.content-tabs [aria-current="page"] { border-inline-start: 3px solid var(--accent-rule); font-weight: 600; }
.workspace-content--narrow .content-tabs { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.workspace-content--narrow .content-tabs a { justify-content: center; padding-inline: 4px; white-space: normal; text-align: center; }
.note-views { display: inline-flex; }
.note-views button { padding-inline: 16px; min-block-size: 44px; color: var(--ink); border-block-end: 2px solid var(--rule); }
.note-views button:hover { background: var(--paper-inset); }
.note-views button[aria-pressed="true"] { border-color: var(--accent-rule); background: var(--accent-wash); color: var(--accent); font-weight: 600; }
</style>
