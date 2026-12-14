<script setup>
import { computed, onBeforeUnmount, ref, watch, watchPostEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { createReferences } from '../../../references.js'
import BaseIcon from '../../components/base/BaseIcon.vue'
import { archiveCommand, categoryRoutes, kinds, recordMetadata, resourceTypes, safeUrl, titleOf } from '../../presentation.js'
import { sanitizePublicMarkup } from '../../public-markup.js'
import { homeRoute, isPublic } from '../../public-mode.js'
import { useReading } from '../../stores/reading.js'
import { displayDate, useWorkspace } from '../../stores/workspace.js'
import MarkdownContent from './components/MarkdownContent.vue'
import ReaderBacklinks from './components/ReaderBacklinks.vue'
import ReaderCopy from './components/ReaderCopy.vue'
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
/** Restore the rendered record, not the list that happens to precede it.
 * @type {ReturnType<typeof useReadingPosition>} */
const { showTop, backToTop } = useReadingPosition()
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
  return router.resolve({ name: 'record', params: { id: target.id } }).href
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
/** The public reader mounts sanitized nodes directly rather than reparsing their HTML.
 * @type {import('vue').Ref<HTMLElement|null>}
 */
const publishedBody = ref(null)

/** Update the article body after Vue mounts its container or the selected record changes.
 * @returns {void}
 */
function showPublishedBody() {
  /** Current selected public article, if one has been loaded.
   * @type {import('../../../shared.js').NoteRecord|undefined}
   */
  const record = store.selected
  if (publishedBody.value && record && 'publishedHtml' in record && typeof record.publishedHtml === 'string')
    publishedBody.value.replaceChildren(sanitizePublicMarkup(record.publishedHtml))
}
if (isPublic)
  watchPostEffect(showPublishedBody)

/** Missing records can only be identified after a snapshot has been read.
 * @type {import('vue').ComputedRef<boolean>}
 */
const missingRecord = computed(isMissingRecord)

/** Observe only record identity, never unrelated route state.
 * @returns {string|string[]} Current route identifier.
 */
function routeId() {
  return route.params.id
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
  pageTitle = `${title} · 懒记`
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
  if (!missingRecord.value && (origin?.category || origin?.topic || origin?.home))
    router.back()
  else
    void router.replace({ name: store.selected ? categoryRoutes[store.selected.kind] : homeRoute })
}
/** Show tag-filtered results in the record's category, never mutate source files.
 * @param {string} tag Selected topic.
 * @returns {void}
 */
function openTag(tag) {
  if (!store.selected)
    return
  /** Read the category of the open record for the filtered destination.
   * @type {import('../../../shared.js').RecordKind}
   */
  const category = store.selected.kind
  store.nav = category
  store.applyTag(tag)
  void router.push({ name: categoryRoutes[category] })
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
  store.cancel()
  if (document.title === pageTitle)
    document.title = originalTitle
}
watch(routeId, readRecord, { immediate: true })
watch(selectedTitle, updateTitle, { immediate: true })
onBeforeUnmount(dispose)
</script>

<template>
  <article class="reader-page" aria-labelledby="reader-title" :aria-busy="store.loading || pending">
    <header class="reader-toolbar">
      <button class="text-button" @click="backToList">
        <BaseIcon name="previous" />返回列表
      </button>
      <span>{{ store.selected ? kinds[store.selected.kind].label : '原文阅读' }} · 只读</span>
      <button class="icon-button" :disabled="store.loading" aria-label="刷新当前阅读内容" @click="store.refresh">
        <BaseIcon name="refresh" :class="{ spinning: store.loading }" />
      </button>
    </header>
    <section class="reader-body" aria-label="原文阅读区">
      <div v-if="store.error" class="notice notice-error" role="alert">
        <span>{{ store.selected ? '刷新失败，保留上次内容。' : '读取失败。' }}{{ store.error }}</span>
        <button class="text-button" @click="store.retry">
          重试
        </button>
      </div>
      <div v-if="store.loading && store.elapsed >= 3" class="notice reader-request-status" role="status">
        <span>{{ isPublic ? '正在读取公开内容…' : '正在读取最新文件…' }}</span>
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
          {{ titleOf(store.selected) }}
        </h1>
        <div class="reader-meta">
          <span v-for="label in recordMetadata(store.selected, store.zone)" :key="label">{{ label }}</span>
          <template v-if="!isPublic">
            <span v-if="store.selected.kind === 'article' && !store.selected.archivePath">草稿</span>
            <span v-if="store.selected.kind === 'link'" class="record-status">{{ resourceTypes[store.selected.resourceType || 'unknown'] }}</span>
            <span v-if="store.selected.tagStatus === 'tagged'">已打标签</span>
            <span v-else-if="store.selected.kind === 'link' && store.selected.tagStatus === 'pending'">{{ store.selected.tags.length ? '标签待更新' : '标签待生成' }}</span>
            <span v-else-if="store.selected.kind === 'link' && store.selected.tagStatus === 'error'">标签未生成</span>
          </template>
        </div>
        <RecordTags class="reader-tags" :tags="store.selected.tags" :active-tags="store.nav === store.selected.kind ? store.selectedTags : []" @select="openTag" />
        <div :key="store.selected.id" class="reader-origin">
          <ReaderCopy label="复制链接" :text="readerLink" />
          <template v-if="store.selected.kind === 'link' && safeUrl(store.selected.url)">
            <a class="original-link" :href="safeUrl(store.selected.url)" :title="store.selected.url" target="_blank" rel="noopener noreferrer">
              阅读原文<BaseIcon name="arrow" />
            </a>
            <ReaderCopy label="复制原网址" :text="() => store.selected.url" />
          </template>
        </div>
        <div v-if="!isPublic && store.selected.kind === 'link' && (store.selected.siteName || store.selected.author)" class="reader-byline">
          <span v-if="store.selected.siteName">{{ store.selected.siteName }}</span>
          <span v-if="store.selected.author">{{ store.selected.author }}</span>
        </div>
        <p v-if="!isPublic && store.selected.kind === 'link' && store.selected.description" class="reader-lead">
          {{ store.selected.description }}
        </p>
        <template v-if="isPublic">
          <div v-if="store.selected.kind === 'article'" ref="publishedBody" class="markdown published-markdown" />
        </template>
        <template v-else>
        <p v-if="!store.selected.sourceAvailable && store.selected.kind === 'article'" class="notice">
          {{ store.selected.archivePath ? "入口内容已归档，显示保留的原文。" : "源文件不可用，显示保留的原文。" }}
        </p>
        <p v-if="store.selected.kind === 'article' && !store.selected.archivePath" class="reader-hint reader-note">
          归档：<code>{{ archiveCommand(store.selected) }}</code>。成功后从根目录移除原稿。
          <template v-if="store.selected.tagStatus === 'pending'">
            生成标签：<code>lazynote tag {{ quotePath(store.selected.source) }}</code>。
          </template>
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
            v-if="store.selected.content.trim()"
            :key="store.selected.id"
            :content="store.selected.content"
            :context="referenceContext"
          />
          <p v-else class="reader-hint">
            原文为空。
          </p>
        </template>
        <section v-if="store.selected.kind === 'link' && store.selected.resourceType === 'article'" class="collected-section" aria-label="收藏文章正文">
          <MarkdownContent v-if="store.selected.collectedContent?.trim()" :key="store.selected.id" :content="store.selected.collectedContent" :context="referenceContext" />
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
        <nav v-if="reading.cursor" class="reader-sequence" aria-label="连续阅读">
          <RouterLink v-if="reading.cursor.previous" replace rel="prev" :to="{ name: 'record', params: { id: reading.cursor.previous } }">
            <BaseIcon name="previous" />上一篇
          </RouterLink>
          <span v-else>已是首篇</span>
          <span>{{ reading.cursor.index }} / {{ reading.cursor.total }}</span>
          <RouterLink v-if="reading.cursor.next" replace rel="next" :to="{ name: 'record', params: { id: reading.cursor.next } }">
            下一篇<BaseIcon name="next" />
          </RouterLink>
          <span v-else>已是末篇</span>
        </nav>
        <ReaderBacklinks :records="references.backlinks(store.selected)" />
        <ReaderTopics />
        <footer class="source-footer">
          <details :key="store.selected.id" class="reader-details" :open="store.selected.kind === 'article'">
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
            <template v-if="store.selected.kind === 'article' && store.selected.archivePath">
              <p v-if="store.selected.tagStatus === 'pending'" class="reader-hint">
                生成标签：<code>lazynote tag {{ quotePath(store.selected.archivePath) }}</code>。
              </p>
              <p class="reader-hint">
                编辑本地归档后运行 <code>lazynote archive</code> 刷新；网页只读，不会自动归档。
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
                本地编辑后运行 <code>lazynote archive</code> 同步；网页只读，不自动抓取或改写文件。
              </p>
            </template>
          </details>
        </footer>
        </template>
      </template>
      <section v-else-if="pending || store.loading" class="reader-empty" role="status">
        <h1 id="reader-title">
          正在读取原文…
        </h1>
        <p class="reader-hint">
          {{ isPublic ? '正在读取公开内容，请稍候。' : '正在读取本地文件，请稍候。' }}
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
          {{ isPublic ? '公开内容中没有这条记录，列表筛选条件仍然保留。' : '最新文件中没有这条记录，列表筛选条件仍然保留。' }}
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
    <button v-if="showTop" type="button" class="back-top icon-button" aria-label="返回顶部" @click="backToTop">
      <BaseIcon name="top" />
    </button>
  </article>
</template>

<style scoped>
.reader-origin, .reader-sequence { display: flex; align-items: center; flex-wrap: wrap; gap: 0.25rem 1rem; }
.reader-origin a, .reader-sequence a { display: inline-flex; align-items: center; min-block-size: 44px; color: var(--accent); }
.reader-sequence { justify-content: space-between; margin-block: 1.5rem; border-block: 1px solid var(--rule); color: var(--muted); font-size: 14px; font-variant-numeric: tabular-nums; }
.reader-sequence a:hover { text-decoration: underline; text-underline-offset: 4px; }
.back-top { min-block-size: 44px; min-inline-size: 44px; }
.published-markdown :deep(img) { max-inline-size: 100%; block-size: auto; }
.published-markdown :deep(.table-scroll) { max-inline-size: 100%; overflow-x: auto; margin-block: 16px; }
.published-markdown :deep(.align-left) { text-align: left; }
.published-markdown :deep(.align-center) { text-align: center; }
.published-markdown :deep(.align-right) { text-align: right; }
</style>
