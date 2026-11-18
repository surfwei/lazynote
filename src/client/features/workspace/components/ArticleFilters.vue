<script setup>
import { nextTick, ref, useId } from 'vue'
import { useWorkspace } from '../../../stores/workspace.js'

/** Layout and scroll ownership are supplied by the parent rather than inferred from its CSS.
 * @type {{narrow:boolean,scrollOwner:HTMLElement|null}} */
const props = defineProps({
  narrow: { type: Boolean, required: true },
  scrollOwner: { type: Object, default: null },
})

/** Category-local filters never mutate content files.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Associate the narrow-screen disclosure with its mounted filter panel.
 * @type {string} */
const id = useId()
/** Stable owner for filter controls inside this component.
 * @type {import('vue').Ref<HTMLElement|null>} */
const panelRoot = ref(null)
/** Keep the name-search control mounted as candidates change.
 * @type {import('vue').Ref<HTMLInputElement|null>} */
const search = ref(null)
/** Stable fallback when the final selected tag disappears.
 * @type {import('vue').Ref<HTMLButtonElement|null>} */
const toggle = ref(null)

/** Find an exact selected-tag control without interpolating names into selectors.
 * @param {string} tag Exact source tag, including punctuation.
 * @returns {HTMLButtonElement|undefined} Mounted removal control.
 */
function selectedButton(tag) {
  return Array.from(panelRoot.value?.querySelectorAll('button[data-selected-tag]') || [])
    .find(/** Match a retained tag name.
     * @param {HTMLButtonElement} button Removal control.
     * @returns {boolean} Whether it owns this tag.
     */ button => button.dataset.selectedTag === tag)
}
/** Keep recovery focus visible inside its local scroll owner, never scroll the article page.
 * @param {HTMLButtonElement|HTMLInputElement|null|undefined} target Surviving filter control.
 * @returns {void}
 */
function focusControl(target) {
  target?.focus({ preventScroll: true })
  /** Chips have their own bounded region; other controls use the responsive filter scroll owner.
   * @type {HTMLElement|null|undefined} */
  const region = target?.closest('.tag-list')
    || (props.narrow ? target?.closest('.topic-panel') : props.scrollOwner)
  if (!target || !region)
    return
  /** Actual control bounds after the reactive layout update.
   * @type {DOMRect} */
  const bounds = target.getBoundingClientRect()
  /** Visible scrollport begins below the desktop sidebar's sticky selection summary.
   * @type {number} */
  const viewportTop = region.getBoundingClientRect().top + region.clientTop
  /** Sticky summary must not obscure a recovered search control.
   * @type {number} */
  const summaryBottom = region === props.scrollOwner
    ? panelRoot.value?.querySelector('.topic-summary')?.getBoundingClientRect().bottom || viewportTop
    : viewportTop
  /** Leave space for the focus outline at the visible upper edge.
   * @type {number} */
  const top = Math.max(viewportTop, summaryBottom) + 4
  /** Lower focus boundary within the same scrollport.
   * @type {number} */
  const bottom = viewportTop + region.clientHeight - 4
  if (bounds.top < top)
    region.scrollTop -= top - bounds.top
  else if (bounds.bottom > bottom)
    region.scrollTop += bounds.bottom - bottom
}
/** Mutate selection while retaining sidebar position and a live keyboard target.
 * @param {string} tag Exact tag to add or remove.
 * @returns {Promise<void>} Completion after focus reaches a surviving control.
 */
async function choose(tag) {
  /** Select the next removal control when an existing one is removed.
   * @type {number} */
  const index = store.selectedTags.indexOf(tag)
  /** The outer sidebar scrolls on desktop; the expanded filter panel scrolls on narrow screens.
   * @type {HTMLElement|null|undefined} */
  const sidebar = props.narrow ? null : props.scrollOwner
  /** Preserve both independent scroll contexts through the DOM update.
   * @type {number} */
  const top = sidebar?.scrollTop || 0
  /** Keep the entire narrow-screen filter panel bounded and stable during selection.
   * @type {HTMLElement|null|undefined} */
  const candidates = panelRoot.value?.querySelector('.topic-panel')
  /** Restore the candidate viewport independently of the shared page.
   * @type {number} */
  const candidateTop = candidates?.scrollTop || 0
  store.toggleTag(tag)
  await nextTick()
  if (sidebar)
    sidebar.scrollTop = top
  if (candidates?.isConnected)
    candidates.scrollTop = candidateTop
  /** Added candidates disappear, so focus their selected counterpart instead.
   * @type {HTMLButtonElement|HTMLInputElement|null|undefined} */
  const target = index < 0
    ? selectedButton(tag)
    : selectedButton(store.selectedTags[Math.min(index, store.selectedTags.length - 1)])
      || (store.tagView.expanded || !props.narrow ? search.value : toggle.value)
  focusControl(target)
}
/** Clear only topics and return focus to an always-available filter control.
 * @returns {Promise<void>} Completion after the removed controls have unmounted.
 */
async function clear() {
  store.clearTags()
  await nextTick()
  if (store.tagView.expanded || !props.narrow)
    focusControl(search.value)
  else
    focusControl(toggle.value)
}
/** Clear candidate-name search without leaving focus on a removed clear button.
 * @returns {void}
 */
function clearSearch() {
  store.tagView.query = ''
  focusControl(search.value)
}
</script>

<template>
  <section ref="panelRoot" class="article-filters" :class="{ 'article-filters--narrow': props.narrow }" aria-label="内容筛选">
    <div class="topic-summary">
      <div class="topic-heading">
        <h2 class="desktop-filter-title">筛选</h2>
        <button ref="toggle" type="button" class="topic-toggle" :aria-expanded="store.tagView.expanded" :aria-controls="id" @click="store.tagView.expanded = !store.tagView.expanded">
          全部筛选<span aria-hidden="true">{{ store.tagView.expanded ? '⌃' : '⌄' }}</span>
        </button>
        <span class="topic-hint">{{ store.selectedTags.length ? `已选 ${store.selectedTags.length} 个 · 全部满足` : '标签可多选 · 全部满足' }}</span>
        <span v-if="store.snapshot" class="mobile-result-count" role="status">{{ store.filtered.length }} 条匹配文章</span>
      </div>
      <div v-if="store.selectedTags.length" class="selected-topics">
        <div class="tag-list" role="group" aria-label="已选标签">
          <button v-for="tag in store.selectedTags" :key="tag" type="button" class="tag tag--active" :data-selected-tag="tag" :aria-label="`移除标签：${tag}`" @click="choose(tag)">
            <span class="tag-prefix" aria-hidden="true">#</span><span class="tag-label">{{ tag }}</span><span aria-hidden="true">×</span>
          </button>
        </div>
        <button type="button" class="text-button clear-topics" @click="clear">清空标签筛选</button>
      </div>
    </div>
    <div :id="id" class="topic-panel" :class="{ 'topic-panel--expanded': store.tagView.expanded }">
      <div class="filter-toolbar">
        <slot name="search" />
        <div class="topic-search">
          <label class="search-field"><span class="tag-search-icon" aria-hidden="true">#</span><span class="sr-only">搜索候选标签名</span><input ref="search" v-model="store.tagView.query" type="search" placeholder="搜索标签…"></label>
          <button v-if="store.tagView.query" type="button" class="text-button" aria-label="清空标签搜索" @click="clearSearch">清空</button>
        </div>
        <slot />
      </div>
      <p class="topic-hint candidate-hint">仅显示当前条件下可继续组合的标签；数量为再选后剩余文章数。</p>
      <fieldset v-if="store.tagOptions.length" class="topic-options">
        <legend>候选标签（全部满足）</legend>
        <div class="topic-choices">
          <button v-for="option in store.tagOptions" :key="option.name" type="button" class="topic-choice" :aria-label="`选择标签：${option.name}，再选后 ${option.count} 条`" @click="choose(option.name)">
            <span class="tag-prefix" aria-hidden="true">#</span><span class="topic-name">{{ option.name }}</span><span class="topic-count">{{ option.count }} 条</span>
          </button>
        </div>
      </fieldset>
      <p v-else class="topic-hint candidate-empty" role="status">
        {{ !store.filtered.length ? '没有匹配文章，请调整筛选或移除已选标签。' : !store.tagCandidateCount ? '当前文章没有可继续组合的标签。' : '名称搜索无匹配标签，可清空标签搜索。' }}
      </p>
    </div>
  </section>
</template>

<style scoped>
.article-filters, .topic-panel, .topic-options, .topic-name { min-inline-size: 0; }
.topic-summary { position: sticky; inset-block-start: 0; z-index: 20; padding-block: 2px 14px; background: white; }
.topic-heading, .topic-search { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
.desktop-filter-title { font-size: 18px; font-weight: 500; }
.topic-toggle { display: none; align-items: center; gap: 12px; min-block-size: 44px; padding-inline: 10px; border: 1px solid var(--rule); border-radius: 8px; font-size: 14px; }
.topic-toggle[aria-expanded="true"] { border-color: #94ad91; background: #f4f6f3; }
.topic-hint { color: var(--muted); font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; }
.mobile-result-count { display: none; color: var(--muted); font-size: 14px; }
.selected-topics { margin-block-start: 10px; }
.selected-topics .tag-list { max-block-size: 24dvh; overflow: auto; overscroll-behavior: contain; padding: 4px; }
.selected-topics .tag { min-block-size: 44px; align-items: center; justify-content: center; }
.selected-topics .tag > :last-child { flex: none; }
.clear-topics { margin-block-start: 6px; }
.topic-panel { display: grid; gap: 18px; }
.article-filters { container: article-filters / inline-size; }
.filter-toolbar { display: grid; grid-template-columns: minmax(220px, 1.5fr) minmax(180px, 1fr) minmax(180px, 1fr) minmax(160px, .8fr); align-items: stretch; gap: 12px; min-inline-size: 0; padding: 8px 4px 4px; }
.filter-toolbar :deep(.search-field) { min-inline-size: 0; block-size: 100%; min-block-size: 44px; padding: 8px 12px; border: 1px solid var(--rule); border-radius: 8px; gap: 8px; }
.filter-toolbar :deep(.search-field:focus-within) { outline: 2px solid #596a5c; outline-offset: 2px; }
.filter-toolbar :deep(.range-trigger), .filter-toolbar :deep(.filter-select-trigger) { inline-size: 100%; min-block-size: 44px; block-size: 100%; border: 1px solid var(--rule); border-radius: 8px; padding: 8px 12px; }
.filter-toolbar :deep(.source-filter) { min-inline-size: 0; max-inline-size: none; }
.topic-search { flex-wrap: nowrap; min-inline-size: 0; gap: 8px; }
.topic-search .search-field { flex: 1 1 0; }
.topic-search .text-button { flex: none; min-inline-size: 44px; min-block-size: 44px; }
.tag-search-icon { flex: none; color: var(--muted); }
.topic-options { margin: 0; padding: 0; border: 0; }
.topic-options legend { margin-block-end: 10px; font-size: 14px; }
.topic-choices { display: flex; flex-wrap: wrap; gap: 8px; max-block-size: 160px; overflow: auto; overscroll-behavior: contain; padding: 4px; }
.topic-choice { display: flex; align-items: center; gap: 8px; min-inline-size: 0; max-inline-size: 100%; min-block-size: 44px; padding: 8px 10px; border: 1px solid #e6ebe6; border-radius: 8px; background: #f4f6f3; font-size: 14px; text-align: start; }
.topic-choice:hover { border-color: #94ad91; background: #e5eee2; }
.topic-choice:focus-visible, .selected-topics .tag:focus-visible { outline: 2px solid #596a5c; outline-offset: 2px; }
.topic-name { overflow-wrap: anywhere; }
.topic-count { flex: none; margin-inline-start: auto; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.candidate-empty { padding-block-end: 8px; }
.article-filters--narrow { display: flex; flex-direction: column; max-block-size: min(44dvh, 360px); }
.article-filters--narrow .topic-summary { position: static; display: flex; flex-direction: column; flex: none; min-block-size: 0; padding-block-end: 0; }
.article-filters--narrow .topic-heading { flex: none; }
.article-filters--narrow .filter-toolbar { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.article-filters--narrow .desktop-filter-title { display: none; }
.article-filters--narrow .topic-toggle { display: inline-flex; }
.article-filters--narrow .mobile-result-count { display: block; flex-basis: 100%; }
.article-filters--narrow .selected-topics { display: flex; flex-direction: column; min-block-size: 0; flex: 0 1 auto; }
.article-filters--narrow .selected-topics .tag-list { flex: 1 1 auto; min-block-size: 44px; max-block-size: min(24dvh, 140px); }
.article-filters--narrow .selected-topics .tag-list:focus-within { min-block-size: min(100px, 14dvh); }
.article-filters--narrow .clear-topics { flex: none; align-self: flex-start; }
.article-filters--narrow .topic-choices { flex-direction: column; flex-wrap: nowrap; max-block-size: none; overflow: visible; }
.article-filters--narrow .topic-panel { display: none; flex: 1 1 auto; min-block-size: 0; max-block-size: min(26dvh, 220px); overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable; margin-block-start: 18px; padding: 4px; }
.article-filters--narrow .topic-panel--expanded { display: grid; }
@container article-filters (width < 560px) {
  .article-filters .filter-toolbar { grid-template-columns: minmax(0, 1fr); }
}
</style>
