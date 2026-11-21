<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useEventListener, useInterval } from 'vue-hooks-plus'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute } from 'vue-router'
import BaseIcon from '../../components/base/BaseIcon.vue'
import DateRangePicker from '../../components/base/DateRangePicker.vue'
import FilterSelect from '../../components/base/FilterSelect.vue'
import { categoryRoutes, kinds, resourceTypes } from '../../presentation.js'
import { isPublic } from '../../public-mode.js'
import { scrollToTop } from '../../router/index.js'
import { useWorkspace } from '../../stores/workspace.js'
import RecordCard from './components/RecordCard.vue'
import TaskRow from './components/TaskRow.vue'
import ArticleFilters from './components/ArticleFilters.vue'
import WorkspacePagination from './components/WorkspacePagination.vue'

/** All user filters and request state live in the shared store.
 * @type {ReturnType<typeof useWorkspace>}
 */
const store = useWorkspace()
/** Route metadata owns category selection, including direct entry with fresh state.
 * @type {ReturnType<typeof useRoute>}
 */
const route = useRoute()
watch(routeCategory, selectCategory, { immediate: true, flush: 'sync' })
/** Top-level category navigation stays above the content filters.
 * @type {import('../../types.js').Navigation[]}
 */
const navigation = isPublic ? ['article', 'link'] : ['task', 'link', 'article']
/** Attach to App's main scroll element; only the filter sidebar scrolls independently.
 * @type {import('vue').Ref<HTMLElement|null>}
 */
const root = ref(null)
/** Measure the result column itself, excluding the linked filter sidebar.
 * @type {import('vue').Ref<HTMLElement|null>}
 */
const content = ref(null)
/** The parent owns the sticky filter scrollport passed to its filter component.
 * @type {import('vue').Ref<HTMLElement|null>} */
const sidebar = ref(null)
/** Restore keyboard context to the result count after explicit pagination.
 * @type {import('vue').Ref<HTMLElement|null>}
 */
const heading = ref(null)
/** Responsive grid column count follows the measured available width.
 * @type {import('vue').Ref<number>}
 */
const columns = ref(3)
/** Share one container-width decision with the filter component and page layout.
 * @type {import('vue').Ref<boolean>} */
const narrow = ref(false)
/** Bound the sticky sidebar to the actual layout-owned scroll viewport.
 * @type {import('vue').Ref<number>}
 */
const filterHeight = ref(600)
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
 * @returns {string[]} Active category and its article-filter signature.
 */
function filterContext() {
  return [store.nav, store.query, JSON.stringify(store.selectedTags), store.dateStart, store.dateEnd, store.resourceFilter, store.blogFilter, store.source]
}
/** Reveal the first result without stealing filter focus or changing sidebar scroll.
 * @param {string[]} current New active constraints.
 * @param {string[]} previous Previous constraints.
 * @returns {void}
 */
function revealFilteredResults(current, previous) {
  if (current[0] === 'task' || current[0] !== previous[0] || !root.value || !heading.value)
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
 * @returns {unknown} Declared category of the current list route.
 */
function routeCategory() {
  return route.meta.category
}
/** Select the routed category before rendering and leave reader titles to its own page.
 * @param {unknown} category Category declared by a canonical list route.
 * @returns {void}
 */
function selectCategory(category) {
  if (category === 'task' || category === 'link' || category === 'article') {
    store.nav = category
    document.title = `${kinds[category].label} · 懒记`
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
/** Measure actual content width for the bounded card grid.
 * @returns {void}
 */
function measure() {
  narrow.value = (root.value?.clientWidth || window.innerWidth) <= 900
  filterHeight.value = Math.min(440, Math.max(0, (root.value?.clientHeight || 624) * 0.55))
  columns.value = Math.max(
    1,
    Math.min(4, Math.floor(((content.value?.clientWidth || 1000) + 20) / 340)),
  )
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
  if (content.value)
    observer.observe(content.value)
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
/** Keep a shared list read alive between category pages, matching former tab switches.
 * @param {import('vue-router').RouteLocationNormalized} to Destination route.
 * @returns {void} Cancel only when leaving the list for an independent page.
 */
function leaveWorkspace(to) {
  if (!to.meta.category)
    store.cancel()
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
onBeforeRouteLeave(leaveWorkspace)
onBeforeRouteUpdate(store.cancel)
</script>

<template>
  <div class="workspace-content" :class="{ 'workspace-content--linked': store.nav !== 'task', 'workspace-content--narrow': store.nav !== 'task' && narrow }" :style="{ '--columns': columns, '--filter-height': `${filterHeight}px` }">
    <div class="workspace-controls">
      <nav class="content-tabs" aria-label="内容类型">
        <RouterLink
          v-for="key in navigation"
          :key="key"
          :to="{ name: categoryRoutes[key] }"
          active-class="active"
          :aria-current="store.nav === key ? 'page' : undefined"
        >
          {{ kinds[key].label }}
        </RouterLink>
      </nav>
      <template v-if="store.nav === 'task'">
      <div class="search-toolbar">
        <label class="search-field"><BaseIcon name="search" /><span class="sr-only">搜索标题、正文、公开描述、站点、作者或标签</span><input v-model="store.query" type="search" placeholder="搜索…"></label>
        <FilterSelect :model-value="store.selectedTags[0] || ''" label="主题" :options="[{ value: '', label: '全部标签' }, ...store.tags.map(tag => ({ value: tag, label: `#${tag}` }))]" @update:model-value="store.applyTag" />
      </div>
      <div class="date-filters">
        <span>{{ store.taskFilter === 'open' ? '截止日期' : store.taskFilter === 'done' ? '完成日期' : '截止 / 完成日期' }}</span>
        <DateRangePicker :key="store.nav" :start="store.dateStart" :end="store.dateEnd" :today="store.today" @change="setDateRange" />
      </div>
      <fieldset class="task-filters">
        <legend class="sr-only">
          待办完成状态筛选
        </legend>
        <label :class="{ active: store.taskFilter === 'open' }"><input
          v-model="store.taskFilter"
          type="radio"
          name="task-filter"
          value="open"
        >未完成</label>
        <label :class="{ active: store.taskFilter === 'done' }"><input
          v-model="store.taskFilter"
          type="radio"
          name="task-filter"
          value="done"
        >已完成</label>
        <label :class="{ active: store.taskFilter === 'all' }"><input
          v-model="store.taskFilter"
          type="radio"
          name="task-filter"
          value="all"
        >全部</label>
      </fieldset>
      </template>
    </div>
    <section v-if="store.nav !== 'task'" ref="sidebar" class="workspace-filter-bar" aria-label="文章筛选">
      <ArticleFilters :key="store.nav" :narrow="narrow" :scroll-owner="sidebar">
        <template #search>
          <label class="search-field"><BaseIcon name="search" /><span class="sr-only">{{ isPublic ? (store.nav === 'link' ? '搜索标题、网址或标签' : '搜索标题、正文或标签') : '搜索标题、正文、公开描述、站点、作者或标签' }}</span><input v-model="store.query" type="search" :placeholder="store.nav === 'link' && isPublic ? '搜索收藏…' : '搜索文章…'"></label>
        </template>
        <div class="linked-filters">
          <div v-if="!isPublic || store.nav === 'article'" class="date-filters" role="group" :aria-label="isPublic ? '日期' : '归档日期'">
            <DateRangePicker :key="store.nav" :start="store.dateStart" :end="store.dateEnd" :today="store.today" @change="setDateRange" />
            <span v-if="!isPublic && store.nav === 'article' && (store.dateStart || store.dateEnd)" class="reader-hint">草稿无归档日期</span>
          </div>
          <FilterSelect v-if="!isPublic && store.nav === 'link'" v-model="store.resourceFilter" label="收藏资源类型" :options="[{ value: '', label: '全部资源类型' }, ...Object.entries(resourceTypes).map(([value, label]) => ({ value, label }))]" />
          <fieldset v-if="!isPublic && store.nav === 'article'" class="task-filters blog-filters">
            <legend>博客归档状态</legend>
            <label :class="{ active: store.blogFilter === 'all' }"><input v-model="store.blogFilter" type="radio" name="blog-filter" value="all">全部</label>
            <label :class="{ active: store.blogFilter === 'draft' }"><input v-model="store.blogFilter" type="radio" name="blog-filter" value="draft">草稿</label>
            <label :class="{ active: store.blogFilter === 'archived' }"><input v-model="store.blogFilter" type="radio" name="blog-filter" value="archived">已归档</label>
          </fieldset>
        </div>
      </ArticleFilters>
    </section>
    <div ref="content" class="workspace-results">
      <div ref="heading" class="collection-heading" tabindex="-1">
        <span role="status">{{ store.snapshot ? `${store.filtered.length} 条 · 每页 24 条` : "" }}</span><button
          v-if="store.query || store.selectedTags.length || (store.nav === 'link' && store.resourceFilter) || store.source || store.dateStart || store.dateEnd"
          class="text-button"
          @click="store.clearFilters"
        >
          清除筛选
        </button>
      </div>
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
    <WorkspacePagination
      v-if="store.snapshot && store.pageCount > 1"
      :page="store.page"
      :page-count="store.pageCount"
      @change="changePage"
    />
    <section
      v-if="!store.snapshot && store.loading"
      class="skeleton-grid"
      :class="{ 'task-skeleton': store.nav === 'task' }"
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
      <h1>尚未读取</h1>
      <button class="button" @click="store.refresh">
        重新读取
      </button>
    </section>
    <section v-else-if="!store.records.length" class="results-empty">
      <h1>{{ isPublic ? '还没有公开内容' : '还没有记录' }}</h1>
      <p v-if="!isPublic">在 todos.md 记录待办后刷新即可查看，运行 lazynote todo 持久化和归档；在 links.md 写入网址后运行 lazynote link。博客使用 lazynote tag 文件.md 生成标签并显示草稿，使用 lazynote blog 文件.md 归档。</p>
    </section>
    <section v-else-if="!store.filtered.length" class="results-empty">
      <h1>没有匹配内容</h1>
      <button class="text-button" @click="store.clearFilters">
        清除筛选
      </button><button v-if="store.nav === 'task'" class="text-button" @click="store.taskFilter = 'all'">
        查看全部状态
      </button>
      <p v-if="store.nav === 'task'">
        在 <code>todos.md</code> 的日期或“待安排”标题下记录任务，保存后刷新即可查看；运行 <code>lazynote todo</code> 持久化索引并归档完成项。
      </p>
      <p v-if="!isPublic && store.nav === 'link'">
        在 <code>links.md</code> 每行写一个 HTTP(S) 网址，然后运行 <code>lazynote link</code> 收藏。
      </p>
      <p v-if="!isPublic && store.nav === 'article'">
        根目录博客须先执行 <code>lazynote tag 文件.md</code> 才会显示草稿；归档使用 <code>lazynote blog 文件.md</code>。
      </p>
      <button v-if="!isPublic && store.nav === 'article'" class="text-button" @click="store.blogFilter = 'all'">
        查看全部归档状态
      </button>
    </section>
    <section v-else class="card-browser" :aria-label="store.nav === 'task' ? '待办清单' : '内容卡片'" :aria-busy="store.loading">
      <section v-for="group in store.pagedGroups" :key="group.name" class="record-group">
        <h2 v-if="group.name" class="group-heading">
          {{ group.name }}
        </h2>
        <div v-if="store.nav === 'task'" class="task-list">
          <TaskRow v-for="record in group.records" :key="record.id" :record="record" />
        </div>
        <div v-else class="card-grid">
          <RecordCard v-for="record in group.records" :key="record.id" :record="record" />
        </div>
      </section>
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
.workspace-content--linked { display: grid; grid-template-columns: minmax(0, 1fr); align-items: start; gap: 16px; }
.workspace-filter-bar { min-inline-size: 0; max-block-size: var(--filter-height); overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable; padding: 0 4px 14px; border-block-end: 1px solid var(--rule); }
.linked-filters { display: contents; }
.linked-filters .date-filters { margin: 0; gap: 8px; align-items: stretch; min-inline-size: 0; }
.blog-filters { flex-wrap: wrap; gap: 8px 18px; margin: 0; min-inline-size: 0; }
.blog-filters legend { position: absolute; inline-size: 1px; block-size: 1px; clip-path: inset(50%); overflow: hidden; }
.blog-filters label { display: inline-flex; align-items: center; min-block-size: 44px; }
.workspace-content--linked .collection-heading { flex-wrap: wrap; gap: 8px 16px; }
.workspace-content--narrow { grid-template-columns: minmax(0, 1fr); gap: 16px; }
.workspace-content--narrow .workspace-filter-bar { max-block-size: none; overflow: visible; padding: 0 0 16px; }
.workspace-content--narrow .linked-filters { display: contents; }
</style>
