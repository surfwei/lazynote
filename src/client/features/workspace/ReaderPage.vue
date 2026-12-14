<script setup>
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useEventListener } from 'vue-hooks-plus'
import { useRoute, useRouter } from 'vue-router'
import { createReferences } from '../../../references.js'
import { archiveCommand, categoryRoutes, kinds, recordMetadata, resourceTypes, safeUrl } from '../../presentation.js'
import { publication, recordId, recordRoute } from '../../publication.js'
import { useLocalView } from '../../stores/local-view.js'
import { useReading } from '../../stores/reading.js'
import { displayDate, useWorkspace } from '../../stores/workspace.js'
import { titleOf } from '../../titles.js'
import MarkdownContent from './components/MarkdownContent.vue'
import ReaderBacklinks from './components/ReaderBacklinks.vue'
import ReaderList from './components/ReaderList.vue'
import ReaderOutline from './components/ReaderOutline.vue'
import ReaderRail from './components/ReaderRail.vue'
import ReaderToolbar from './components/ReaderToolbar.vue'
import ReaderTopics from './components/ReaderTopics.vue'
import RecordTags from './components/RecordTags.vue'
import { useReadingPosition } from './reading-position.js'

/** Shared readonly snapshot and retrieval actions.
 * @type {ReturnType<typeof useWorkspace>}
 */
const store = useWorkspace()
/** The original results remain independent of refreshed files and list pagination.
 * @type {ReturnType<typeof useReading>} */
const reading = useReading()
/** The shell also hides its header while reading in focus mode.
 * @type {ReturnType<typeof useLocalView>} */
const view = useLocalView()
/** The rendered body, including retained Markdown from a bookmark.
 * @type {import('vue').TemplateRef<InstanceType<typeof MarkdownContent>>} */
const markdown = useTemplateRef('markdown')
/** The source remains available at the end of the article and from the toolbar.
 * @type {import('vue').TemplateRef<HTMLDetailsElement>} */
const source = useTemplateRef('source')
/** Do not reserve a column for documents without section headings.
 * @type {import('vue').ComputedRef<import('./reader-outline.js').Outline|undefined>} */
const outline = computed(() => markdown.value?.outline ?? undefined)
/** Restore the rendered record, not the list that happens to precede it.
 * @type {ReturnType<typeof useReadingPosition>} */
const { active, backToTop, jump } = useReadingPosition(outline)
/** Keep desktop choices independent from temporary narrow-screen drawers.
 * @type {import('vue').Ref<boolean>} */
const listExpanded = ref(true)
/** Collapsing one column never changes the other.
 * @type {import('vue').Ref<boolean>} */
const outlineExpanded = ref(true)
/** Two panels need enough space to preserve a useful text column.
 * @type {MediaQueryList} */
const compact = matchMedia('(width < 68rem)')
/** Follow viewport changes without a resize listener for every pixel.
 * @type {import('vue').Ref<boolean>} */
const narrow = ref(compact.matches)
/** Focus mode still offers either navigation on demand, without permanently revealing a column.
 * @type {import('vue').ComputedRef<boolean>} */
const overlay = computed(() => narrow.value || view.focus)
/** Never stack two drawer surfaces on the same article.
 * @type {import('vue').Ref<'list'|'outline'|null>} */
const drawer = ref(null)
/** Direct links have no implied list order.
 * @type {import('vue').ComputedRef<boolean>} */
const listOpen = computed(() => !!reading.order.length && (overlay.value ? drawer.value === 'list' : listExpanded.value))
/** The outline is based only on actual rendered sections.
 * @type {import('vue').ComputedRef<boolean>} */
const outlineOpen = computed(() => !!outline.value?.sections.length && (overlay.value ? drawer.value === 'outline' : outlineExpanded.value))
/** Reuse previous reader history for internal references and related content.
 * @type {import('vue').Ref<boolean>} */
const fromReader = ref(false)
/** Current record route.
 * @type {ReturnType<typeof useRoute>}
 */
const route = useRoute()
/** Navigation keeps the list's filters and scroll context intact.
 * @type {ReturnType<typeof useRouter>}
 */
const router = useRouter()
/** Replacing the snapshot invalidates both the clickable destinations and incoming links.
 * @type {import('vue').ComputedRef<ReturnType<typeof createReferences>>}
 */
const references = computed(/** Index the full workspace, not just filtered cards.
 * @returns {ReturnType<typeof createReferences>} Current visible documents.
 */ () => createReferences(store.snapshot.records))
/** The reader owns route creation; Markdown cannot provide a raw internal URL.
 * @param {import('../../../references.js').DocumentRecord} target Resolved document.
 * @returns {string} Native URI for the current router history.
 */
function readerHref(target) {
  return router.resolve(recordRoute(target.id)).href
}
/** Share the canonical reader route, never transient query parameters or private filter state.
 * @returns {string} Absolute address usable in a new browser tab.
 */
function readerLink() {
  return new URL(readerHref(store.selected), window.location.origin + window.location.pathname).href
}
/** Supply both ordinary and collected Markdown with the same lookup.
 * @type {import('vue').ComputedRef<import('../../../references.js').ReferenceContext>}
 */
const referenceContext = computed(/** Bind the source directory to the current selection.
 * @returns {import('../../../references.js').ReferenceContext} Current rendering context.
 */ () => ({ references: references.value, record: store.selected, href: readerHref }))
/** Published references were resolved before export. Never infer them again from search text.
 * @type {import('vue').ComputedRef<import('../../../shared.js').NoteRecord[]>} */
const backlinks = computed(/** Read only the prevalidated incoming edges on public pages.
 * @returns {import('../../../shared.js').NoteRecord[]} Visible sources.
 */ () => publication
  ? (store.selected.backlinks ?? []).map(index => store.records[index])
  : references.value.backlinks(store.selected))
/** Suppress missing-record states until the route's first read settles.
 * @type {import('vue').Ref<boolean>}
 */
const pending = ref(true)
/** Invalidate late request continuations on route changes and unmount.
 * @type {number}
 */
let generation = 0
/** Restore the application's original title when leaving the article.
 * @type {string}
 */
const originalTitle = document.title
/** Last title owned by this page, without overwriting later layout changes.
 * @type {string}
 */
let pageTitle = originalTitle
/** Missing records can only be identified after a snapshot has been read.
 * @type {import('vue').ComputedRef<boolean>}
 */
const missingRecord = computed(isMissingRecord)
/** A fallback title may require parsing the body, so share it across heading, outline and tab.
 * @type {import('vue').ComputedRef<string>} */
const title = computed(selectedTitle)
/** A heading change while scrolling does not change dates or collection status.
 * @type {import('vue').ComputedRef<string[]>} */
const metadata = computed(() => store.selected ? recordMetadata(store.selected, store.zone) : [])

/** Show or hide a column without forgetting the desktop arrangement on mobile.
 * @param {'list'|'outline'} panel Navigation to toggle.
 * @returns {void}
 */
function toggle(panel) {
  if (overlay.value)
    drawer.value = drawer.value === panel ? null : panel
  else if (panel === 'list')
    listExpanded.value = !listExpanded.value
  else
    outlineExpanded.value = !outlineExpanded.value
}

/** Do not reinterpret Escape while a native overlay, composition or another control owns it.
 * @param {KeyboardEvent} event Application keyboard event.
 * @returns {void}
 */
function exitFocus(event) {
  if (view.focus && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !event.repeat
    && !document.querySelector('dialog[open], :popover-open'))
    view.focus = false
}

/** Reveal the existing disclosure rather than creating a second copy of maintenance information.
 * @returns {void}
 */
function showSource() {
  source.value.open = true
  jump(source.value.querySelector('summary'))
}

useEventListener('keydown', exitFocus, { target: window })
useEventListener('change', /** Switch between side columns and drawers at the available-width boundary.
 * @returns {void}
 */ () => { narrow.value = compact.matches }, { target: compact })
watch(overlay, /** Discard transient drawer state on layout changes.
 * @returns {void}
 */ () => { drawer.value = null })

/** Observe only record identity, never unrelated route state.
 * @returns {string|string[]} Current route identifier.
 */
function routeId() {
  return recordId(route)
}
/** Synchronize direct links and reused route instances before reading fresh files.
 * @param {string|string[]} value Route identifier.
 * @returns {Promise<void>} Resolves after the current snapshot request settles.
 */
async function readRecord(value) {
  /** Identity of this route read, invalidated when this page leaves.
   * @type {number}
   */
  const current = ++generation
  store.selectedId = Array.isArray(value)
    ? value[0] || ''
    : value
  drawer.value = null
  reading.visit(router.options.history.state.position)
  /** The two deployments use different URL formats for the same route.
   * @type {unknown} */
  const back = router.options.history.state.back
  fromReader.value = typeof back === 'string' && router.resolve(back).name === 'record'
  pending.value = true
  try {
    await store.refresh()
  }
  finally {
    if (current === generation)
      pending.value = false
  }
}
/** Distinguish an unavailable record from a pending or failed read.
 * @returns {boolean} Whether a loaded snapshot lacks the requested record.
 */
function isMissingRecord() {
  return !!store.snapshot && !pending.value && !store.loading && !store.error && !store.selected
}
/** Observe the selected record title as refreshed snapshots replace its object.
 * @returns {string} Article title or a neutral loading title.
 */
function selectedTitle() {
  return store.selected
    ? titleOf(store.selected)
    : '原文阅读'
}
/** Keep the browser title aligned with the article being read.
 * @param {string} title Current article title.
 * @returns {void}
 */
function updateTitle(title) {
  pageTitle = `${title} · ${publication?.title ?? '懒记'}`
  document.title = pageTitle
}
/** Restore list history for live records; missing records return to this shell's home.
 * @returns {void}
 */
function backToList() {
  /** Vue Router records its previous location in history state.
   * @type {unknown}
   */
  const back = router.options.history.state.back
  /** Each result page owns its original context, including the home activity sections.
   * @type {import('vue-router').RouteMeta|undefined} */
  const origin = typeof back === 'string' ? router.resolve(back).meta : undefined
  if (fromReader.value || (!missingRecord.value && (origin?.category || origin?.topic || origin?.home)))
    router.back()
  else
    void router.replace({ name: store.selected ? categoryRoutes[store.selected.kind] : publication ? 'blogs' : 'home' })
}

/** Quote a path as one literal POSIX-shell argument, including names derived from untrusted page titles.
 * @param {string} path Exact workspace-relative file path.
 * @returns {string} Shell-safe argument with no command substitution or variable expansion.
 */
function quotePath(path) {
  return `'${path.replaceAll('\'', '\'\\\'\'')}'`
}

/** Release page-owned reads and title without clearing a newer route selection.
 * @returns {void}
 */
function dispose() {
  generation += 1
  reading.start([])
  view.focus = false
  store.cancel()
  if (document.title === pageTitle)
    document.title = originalTitle
}
watch(routeId, readRecord, { immediate: true })
watch(title, updateTitle, { immediate: true })
onBeforeUnmount(dispose)
</script>

<template>
  <article class="reader-page" aria-labelledby="reader-title" :aria-busy="store.loading || pending">
    <ReaderToolbar
      :reader-link="readerLink" :back-label="fromReader ? '返回上页' : '返回列表'"
      :list-open="listOpen" :outline-open="outlineOpen" :has-outline="!!outline?.sections.length"
      @back="backToList" @list="toggle('list')" @outline="toggle('outline')" @top="backToTop" @source="showSource"
    />
    <ReaderRail
      v-if="listOpen" :key="`list-${overlay}`" label="当前列表" class="results" :drawer="overlay"
      :current="store.selectedId" @dismiss="toggle('list')"
    >
      <template #count><span class="reader-count">{{ reading.order.length }}</span></template>
      <template #default="{ dismiss }">
        <ReaderList @select="overlay && dismiss()" />
      </template>
    </ReaderRail>
    <section class="reader-body" aria-label="原文阅读区">
      <div v-if="store.error" class="notice notice-error" role="alert">
        <span>{{ store.selected ? '刷新失败，保留上次内容。' : '读取失败。' }}{{ store.error }}</span>
        <button class="text-button" @click="store.retry">
          重试
        </button>
      </div>
      <div v-if="store.loading && store.elapsed >= 3" class="notice reader-request-status" role="status">
        <span>正在读取最新文件…</span>
        <template v-if="store.elapsed >= 8">
          <button class="text-button" @click="store.cancel">
            取消读取
          </button>
          <button class="text-button" @click="store.retry">
            重试
          </button>
        </template>
      </div>
      <template v-if="store.selected">
        <h1 id="reader-title" tabindex="-1">
          {{ title }}
        </h1>
        <div v-if="!view.focus" class="reader-meta">
          <span>{{ kinds[store.selected.kind].label }}</span>
          <span v-for="label in metadata" :key="label">{{ label }}</span>
          <span v-if="store.selected.kind === 'link'" class="record-status">{{ resourceTypes[store.selected.resourceType || 'unknown'] }}</span>
          <span v-if="store.selected.kind === 'link' && store.selected.tagStatus === 'pending'">{{ store.selected.tags.length ? '标签待更新' : '标签待生成' }}</span>
          <span v-else-if="store.selected.kind === 'link' && store.selected.tagStatus === 'error'">标签未生成</span>
        </div>
        <RecordTags v-if="!view.focus" class="reader-tags" :tags="store.selected.tags" />
        <div v-if="store.selected.kind === 'link' && (store.selected.siteName || store.selected.author)" class="reader-byline">
          <span v-if="store.selected.siteName">{{ store.selected.siteName }}</span>
          <span v-if="store.selected.author">{{ store.selected.author }}</span>
        </div>
        <p v-if="store.selected.kind === 'link' && store.selected.description" class="reader-lead">
          {{ store.selected.description }}
        </p>
        <p v-if="!store.selected.sourceAvailable && store.selected.kind === 'article'" class="notice">
          {{ store.selected.archivePath ? "入口内容已归档，显示保留的原文。" : "源文件不可用，显示保留的原文。" }}
        </p>
        <div v-if="store.selected.kind === 'article' && store.selected.tagStatus === 'error'" class="notice notice-error">
          <span>打标签失败：{{ store.selected.tagError || "请检查模型配置" }}。
            <code>lazynote tag {{ quotePath(store.selected.archivePath || store.selected.source) }}</code>
          </span>
        </div>
        <div v-if="store.selected.archiveStatus === 'error'" class="notice notice-error">
          <span>归档失败：{{ store.selected.archiveError || "请检查归档路径" }} · <code>{{ archiveCommand(store.selected) }}</code> 重试</span>
        </div>
        <template v-if="store.selected.kind !== 'link'">
          <MarkdownContent
            v-if="publication ? store.selected.html.trim() : store.selected.content.trim()"
            ref="markdown"
            :key="store.selected.id"
            :title="title"
            :content="store.selected.content"
            :published-html="publication ? store.selected.html : undefined"
            :context="publication ? undefined : referenceContext"
          />
          <p v-else class="reader-hint">
            原文为空。
          </p>
        </template>
        <section v-if="store.selected.kind === 'link' && store.selected.resourceType === 'article'" class="collected-section" aria-label="收藏文章正文">
          <MarkdownContent
            v-if="store.selected.collectedContent?.trim()"
            ref="markdown" :key="store.selected.id"
            :title="title" :content="store.selected.collectedContent" :context="referenceContext"
          />
          <p v-else class="notice" :class="{ 'notice-error': store.selected.collectionStatus === 'error' }" role="status">
            已收藏，正文未保存{{ store.selected.collectionError ? `：${store.selected.collectionError}` : "" }}。运行 <code>lazynote link --retry</code> 补全正文。
          </p>
        </section>
        <p v-if="store.selected.kind === 'link' && store.selected.metadataStatus !== 'saved'" class="reader-hint" role="status">
          页面元信息未获取，已保留网址；原因与处理方式见下方“来源与维护信息”。
        </p>
        <p v-if="store.selected.kind === 'link' && (!store.selected.resourceType || store.selected.resourceType === 'unknown')" class="reader-hint">
          资源类型待识别，已保留原链接及可用元信息。
        </p>
        <ReaderBacklinks v-if="!view.focus" :records="backlinks" />
        <ReaderTopics v-if="!view.focus" />
        <footer v-if="!publication" class="source-footer">
          <details ref="source" :key="store.selected.id" class="reader-details">
            <summary>{{ store.selected.kind === 'link' ? '来源与维护信息' : '来源信息' }}</summary>
            <dl>
              <div v-if="store.selected.kind === 'link' && store.selected.url">
                <dt>原链接</dt>
                <dd><a :href="safeUrl(store.selected.url) || undefined" target="_blank" rel="noopener noreferrer">{{ store.selected.url }}</a></dd>
              </div>
              <div v-if="store.selected.kind === 'link' && store.selected.resolvedUrl && store.selected.resolvedUrl !== store.selected.url">
                <dt>最终地址</dt>
                <dd><a :href="safeUrl(store.selected.resolvedUrl) || undefined" target="_blank" rel="noopener noreferrer">{{ store.selected.resolvedUrl }}</a></dd>
              </div>
              <div>
                <dt>来源</dt>
                <dd><code>{{ store.selected.source }}</code></dd>
              </div>
              <div>
                <dt>{{ store.selected.archivePath ? "归档文件" : "归档" }}</dt>
                <dd>{{ store.selected.archivePath || "尚未归档" }}</dd>
              </div>
              <div>
                <dt>收录</dt>
                <dd>{{ displayDate(store.selected.createdAt, store.zone) }}</dd>
              </div>
              <div>
                <dt>修改</dt>
                <dd>{{ displayDate(store.selected.updatedAt, store.zone) }}</dd>
              </div>
            </dl>
            <p v-if="store.selected.kind === 'article' && !store.selected.archivePath" class="reader-hint">
              归档：<code>{{ archiveCommand(store.selected) }}</code>。成功后移走草稿。
              <template v-if="store.selected.tagStatus === 'pending'">
                生成标签：<code>lazynote tag {{ quotePath(store.selected.source) }}</code>。
              </template>
            </p>
            <template v-if="store.selected.kind === 'article' && store.selected.archivePath">
              <p v-if="store.selected.tagStatus === 'pending'" class="reader-hint">
                生成标签：<code>lazynote tag {{ quotePath(store.selected.archivePath) }}</code>。
              </p>
              <p class="reader-hint">
                编辑本地归档后运行 <code>lazynote archive</code> 刷新。
              </p>
            </template>
            <template v-if="store.selected.kind === 'link'">
              <p v-if="store.selected.metadataStatus !== 'saved'" class="reader-hint">
                元信息未获取：{{ store.selected.metadataError || "网页未提供可用元信息" }}。运行 <code>lazynote link --retry</code> 重试。
              </p>
              <p v-if="store.selected.tagStatus === 'error'" class="reader-hint">
                标签未生成：{{ store.selected.tagError || "请检查模型配置" }}。可运行 <code>lazynote tag {{ quotePath(store.selected.archivePath || store.selected.source) }}</code>。
              </p>
              <p v-else-if="store.selected.tagStatus === 'pending'" class="reader-hint">
                {{ store.selected.tags.length ? '标签待更新，已有标签保留' : '标签待生成' }}：<code>lazynote tag {{ quotePath(store.selected.archivePath || store.selected.source) }}</code>。
              </p>
              <p v-if="store.selected.archivePath && store.selected.resourceType === 'article'" class="reader-hint">
                重新获取此文章：<code>lazynote link --refresh {{ quotePath(store.selected.archivePath) }}</code>。显式刷新会替换正文，原文件保留在本地历史中；不会调用 AI。
              </p>
              <p v-if="!store.selected.resourceType || store.selected.resourceType === 'unknown'" class="reader-hint">
                可在归档文件头修改 <code>resource_type</code>，再运行 <code>lazynote archive</code> 同步类型。
              </p>
              <p class="reader-hint">
                本地编辑后运行 <code>lazynote archive</code> 同步。
              </p>
            </template>
          </details>
        </footer>
      </template>
      <section v-else-if="pending || store.loading" class="reader-empty" role="status">
        <h1 id="reader-title">
          正在读取原文…
        </h1>
        <p class="reader-hint">
          正在读取本地文件，请稍候。
        </p>
      </section>
      <section v-else-if="store.error" class="reader-empty">
        <h1 id="reader-title">
          暂时无法读取记录
        </h1>
        <p class="reader-hint">
          请重试，或返回列表查看其他记录。
        </p>
        <button class="text-button" @click="backToList">
          返回列表
        </button>
      </section>
      <section v-else-if="missingRecord" class="reader-empty">
        <h1 id="reader-title">
          记录不存在或已移除
        </h1>
        <p class="reader-hint">
          最新文件中没有这条记录，列表筛选条件仍然保留。
        </p>
        <button class="text-button" @click="backToList">
          返回列表
        </button>
      </section>
      <section v-else class="reader-empty">
        <h1 id="reader-title">
          读取已取消
        </h1>
        <button class="text-button" @click="store.retry">
          重新读取
        </button>
        <button class="text-button" @click="backToList">
          返回列表
        </button>
      </section>
    </section>
    <ReaderRail
      v-if="outlineOpen" :key="`outline-${overlay}`" class="outline" label="文章目录" :drawer="overlay"
      :current="active" @dismiss="toggle('outline')"
    >
      <template #default="{ dismiss }">
        <ReaderOutline :sections="outline.sections" :active="active" @select="overlay && dismiss(); jump($event)" />
      </template>
    </ReaderRail>
  </article>
</template>

<style scoped>
.reader-count { color: var(--muted); font-variant-numeric: tabular-nums; }
</style>
