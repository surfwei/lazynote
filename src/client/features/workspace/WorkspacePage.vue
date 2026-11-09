<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useEventListener, useInterval, useVirtualList } from 'vue-hooks-plus'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import XEUtils from 'xe-utils'
import BaseIcon from '../../components/base/BaseIcon.vue'
import { kinds } from '../../presentation.js'
import { scrollToTop } from '../../router/index.js'
import { useWorkspace } from '../../stores/workspace.js'
import ReaderDialog from './components/ReaderDialog.vue'
import RecordCard from './components/RecordCard.vue'

/** All user filters and request state live in the shared store.
 * @type {ReturnType<typeof useWorkspace>}
 */
const store = useWorkspace()
/** Compact categories replace the former sidebar.
 * @type {import('../../types.js').Navigation[]}
 */
const navigation = [
  'all',
  'note',
  'article',
  'link',
  'task',
]
/** Attach to the layout-owned scroll element; this page creates no second scroll container.
 * @type {import('vue').Ref<HTMLElement|null>}
 */
const root = ref(null)
/** Measure available card width rather than guessing device categories.
 * @type {import('vue').Ref<HTMLElement|null>}
 */
const content = ref(null)
/** Include the real filter height in virtual row offsets.
 * @type {import('vue').Ref<HTMLElement|null>}
 */
const heading = ref(null)
/** Virtual-list spacer owned by the shared hook.
 * @type {import('vue').Ref<HTMLElement|null>}
 */
const wrapper = ref(null)
/** Responsive row width is shared by normal and virtual grids.
 * @type {import('vue').Ref<number>}
 */
const columns = ref(3)
/** Controls are represented by a single virtual spacer row.
 * @type {import('vue').Ref<number>}
 */
const headerHeight = ref(160)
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
/** Small collections use ordinary semantic card grids.
 * @type {import('vue').ComputedRef<boolean>}
 */
const virtual = computed(isVirtual)
/** Shared task-aware rows avoid a separate large-list implementation per category.
 * @type {import('vue').ComputedRef<import('../../types.js').CardRow[]>}
 */
const rows = computed(makeRows)
/** Delegate range calculations and spacer updates to vue-hooks-plus.
 * @type {ReturnType<typeof useVirtualList<import('../../types.js').CardRow>>}
 */
const [visible, container] = useVirtualList(rows, {
  wrapperTarget: wrapper,
  itemHeight: rowHeight,
  overscan: 4,
})

/** Switch large matching collections to bounded DOM rendering.
 * @returns {boolean} Whether more than 200 results match.
 */
function isVirtual() {
  return store.filtered.length > 200
}
/** Assemble section headings and responsive rows in their existing display order.
 * @returns {import('../../types.js').CardRow[]} Header spacer followed by grouped card rows.
 */
function makeRows() {
  /** The leading spacer aligns range calculations with controls above the cards.
   * @type {import('../../types.js').CardRow[]}
   */
  const result = [
    { name: '', records: [], heading: false },
  ]
  for (/** Current task section or the unnamed all-content section.
   * @type {import('../../types.js').RecordGroup}
   */ const group of store.groups) {
    if (group.name)
      result.push({ name: group.name, records: [], heading: true })
    for (/** One complete responsive card row.
     * @type {import('../../../shared.js').NoteRecord[]}
     */ const records of XEUtils.chunk(group.records, columns.value))
      result.push({ name: '', records, heading: false })
  }
  return result
}
/** Index-based heights avoid the hook's reused-data argument during offset summing.
 * @param {number} index Row position including the controls spacer.
 * @returns {number} Stable pixel height with reserved card gaps.
 */
function rowHeight(index) {
  return index === 0
    ? headerHeight.value
    : rows.value[index]?.heading ? 44 : 300
}
/** Recalculate only after Vue has attached conditional spacer nodes.
 * @returns {Promise<void>} Completion after the DOM update.
 */
async function recalculate() {
  await nextTick()
  scheduleScroll()
}
/** Throttle all scroll calculations to one animation frame.
 * @returns {void}
 */
function scheduleScroll() {
  if (!frame)
    frame = requestAnimationFrame(updateRange)
}
/** Pass a synthetic event because the list hook calls preventDefault internally.
 * @returns {void}
 */
function updateRange() {
  frame = 0
  if (virtual.value)
    container.onScroll(new Event('scroll'))
  showTop.value = (root.value?.scrollTop || 0) > 600
}
/** Measure actual content width and filter height for both layout modes.
 * @returns {void}
 */
function measure() {
  columns.value = Math.max(
    1,
    Math.min(4, Math.floor(((content.value?.clientWidth || 1000) + 20) / 300)),
  )
  headerHeight.value = heading.value?.offsetHeight || 160
  scheduleScroll()
}
/** Attach layout resources, then read files without modifying the current scroll position.
 * @returns {Promise<void>} Completion of layout attachment.
 */
async function mount() {
  await nextTick()
  root.value = document.querySelector('[data-scroll-root]')
  container.ref(root.value)
  observer = new ResizeObserver(measure)
  if (content.value)
    observer.observe(content.value)
  if (heading.value)
    observer.observe(heading.value)
  measure()
  void store.refresh()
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
watch([virtual, rows, headerHeight], recalculate, { flush: 'post' })
onMounted(mount)
onBeforeUnmount(dispose)
onBeforeRouteLeave(store.cancel)
onBeforeRouteUpdate(store.cancel)
</script>

<template>
  <div ref="content" class="workspace-content" :style="{ '--columns': columns }">
    <div ref="heading" class="workspace-controls z-100">
      <nav class="content-tabs" aria-label="内容类型">
        <button
          v-for="key in navigation"
          :key="key"
          :class="{ active: store.nav === key }"
          :aria-current="store.nav === key ? 'page' : undefined"
          @click="store.nav = key"
        >
          {{ key === "all" ? "全部" : kinds[key].label }}
        </button>
      </nav>
      <div class="search-toolbar">
        <label class="search-field"><BaseIcon name="search" /><span class="sr-only">搜索标题、正文、收藏正文或标签</span><input v-model="store.query" type="search" placeholder="搜索…"></label>
        <label class="source-filter"><span class="sr-only">来源</span><select v-model="store.source">
          <option value="">全部来源</option>
          <option
            v-if="store.source && !store.sources.includes(store.source)"
            :value="store.source"
          >
            {{ store.source }}（已移除）
          </option>
          <option v-for="source in store.sources" :key="source" :value="source">
            {{ source }}
          </option>
        </select></label>
        <label class="source-filter"><span class="sr-only">标签</span><select v-model="store.tag">
          <option value="">全部标签</option>
          <option v-for="tag in store.snapshot?.tags || []" :key="tag" :value="tag">
            #{{ tag }}
          </option>
        </select></label>
      </div>
      <fieldset v-if="store.nav === 'task'" class="task-filters">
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
      <div class="collection-heading">
        <span role="status">{{ store.snapshot ? `${store.filtered.length} 条` : "" }}</span><button
          v-if="store.query || store.tag || store.source"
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
        <span>正在读取本地文件…</span><template v-if="store.elapsed >= 8">
          <button class="text-button" @click="store.cancel">
            取消读取
          </button><button class="text-button" @click="store.retry">
            重试
          </button>
        </template>
      </div>
    </div>
    <section
      v-if="!store.snapshot && store.loading"
      class="skeleton-grid"
      role="status"
      aria-label="正在读取本地文件"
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
      <h1>还没有记录</h1>
      <p>写入 inbox.md、tasks.md 或 articles/inbox 后刷新。</p>
    </section>
    <section v-else-if="!store.filtered.length" class="results-empty">
      <h1>没有匹配内容</h1>
      <button class="text-button" @click="store.clearFilters">
        清除筛选
      </button><button v-if="store.nav === 'task'" class="text-button" @click="store.taskFilter = 'all'">
        查看全部状态
      </button>
    </section>
    <section
      v-else-if="virtual"
      class="virtual-browser"
      :style="{ '--header-height': `${headerHeight}px` }"
      aria-label="内容卡片"
      :aria-busy="store.loading"
    >
      <div ref="wrapper">
        <div
          v-for="item in visible"
          :key="item.index"
          class="virtual-row"
          :style="{ height: `${rowHeight(item.index)}px` }"
        >
          <template v-if="item.index > 0">
            <h2 v-if="item.data.heading" class="group-heading">
              {{ item.data.name }}
            </h2>
            <div v-else class="card-grid">
              <RecordCard v-for="record in item.data.records" :key="record.id" :record="record" />
            </div>
          </template>
        </div>
      </div>
    </section>
    <section v-else class="card-browser" aria-label="内容卡片" :aria-busy="store.loading">
      <section v-for="group in store.groups" :key="group.name" class="record-group">
        <h2 v-if="group.name" class="group-heading">
          {{ group.name }}
        </h2>
        <div class="card-grid">
          <RecordCard v-for="record in group.records" :key="record.id" :record="record" />
        </div>
      </section>
    </section>
    <div v-if="store.loading && store.snapshot" class="local-loading z-800" role="status">
      <BaseIcon name="refresh" class="spinning" />刷新中
    </div>
  </div>
  <button
    v-if="showTop"
    class="back-top icon-button z-200"
    aria-label="返回顶部"
    @click="scrollToTop"
  >
    <BaseIcon name="top" />
  </button>
  <ReaderDialog v-if="store.selected" :key="store.selected.id" />
</template>
