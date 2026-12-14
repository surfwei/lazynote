<script setup>
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import BaseIcon from '../../../components/base/BaseIcon.vue'
import { kinds, resourceTypes } from '../../../presentation.js'
import { useWorkspace } from '../../../stores/workspace.js'
import LibraryBrowse from './LibraryBrowse.vue'

/** Each chip represents a removable condition, not the separate live keyword.
 * @typedef {{key:string,label:string,tag?:string}} Condition */
/** Applied list and the isolated drawer transaction.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Stable associations for this toolbar's dialog and tag input.
 * @type {string} */
const id = useId()
/** Native modal handles inert content, Escape and returning focus to the opener.
 * @type {import('vue').Ref<HTMLDialogElement|null>} */
const drawer = ref(null)
/** Always present even when the last condition disappears.
 * @type {import('vue').Ref<HTMLButtonElement|null>} */
const trigger = ref(null)
/** Retain a keyboard target when a chip is removed.
 * @type {import('vue').Ref<HTMLElement|null>} */
const summary = ref(null)
/** Name search stays available when no candidate matches.
 * @type {import('vue').Ref<HTMLInputElement|null>} */
const search = ref(null)
/** Selected tags remain removable even if the draft has no results.
 * @type {import('vue').Ref<HTMLElement|null>} */
const selection = ref(null)
/** Only applied filters appear outside the drawer.
 * @type {import('vue').ComputedRef<Condition[]>} */
const conditions = computed(activeConditions)

/** Name each constraint using the same vocabulary as its input.
 * @returns {Condition[]} Independently removable filters.
 */
function activeConditions() {
  /** Preserve the selected tag order for keyboard removal.
   * @type {Condition[]} */
  const chips = []
  if (store.kindFilter)
    chips.push({ key: 'kind', label: `内容类型：${kinds[store.kindFilter].label}` })
  if (store.category !== '')
    chips.push({ key: 'category', label: `主分类：${store.category ?? '未分类'}` })
  if (store.nav === 'article' && store.blogFilter !== 'all')
    chips.push({ key: 'blog', label: `状态：${store.blogFilter === 'draft' ? '草稿' : '已归档'}` })
  if (store.nav === 'link' && store.resourceFilter)
    chips.push({ key: 'resource', label: `资源类型：${resourceTypes[store.resourceFilter]}` })
  if (store.period)
    chips.push({ key: 'period', label: `归档年月：${store.period}` })
  if (store.dateStart || store.dateEnd)
    chips.push({ key: 'date', label: `日期：${store.dateStart || '不限'} 至 ${store.dateEnd || '不限'}` })
  for (/** Exact tag name, including punctuation.
   * @type {string} */ const tag of store.selectedTags)
    chips.push({ key: `tag:${tag}`, label: tag, tag })
  return chips
}
/** Clear the requested constraint without opening a drawer or changing unrelated filters.
 * @param {number} [index] Chip position, or all conditions if omitted.
 * @returns {Promise<void>} Focus follows the surviving list of controls.
 */
async function remove(index) {
  /** Capture the selected field before the reactive summary changes.
   * @type {Condition|null} */
  const chip = index === undefined ? null : conditions.value[index]
  if (!chip) {
    store.resetFilters()
    store.applyFilters()
    trigger.value.focus()
    return
  }
  if (chip.tag)
    store.toggleTag(chip.tag)
  else if (chip.key === 'kind')
    store.kindFilter = ''
  else if (chip.key === 'category')
    store.category = ''
  else if (chip.key === 'blog')
    store.blogFilter = 'all'
  else if (chip.key === 'resource')
    store.resourceFilter = ''
  else if (chip.key === 'period')
    store.period = ''
  else if (chip.key === 'date') {
    store.dateStart = ''
    store.dateEnd = ''
  }
  await nextTick()
  focusChip(summary.value, index, trigger.value)
}
/** Prefer the next chip or the last remaining chip; otherwise use the group's stable control.
 * @param {HTMLElement|null} group Scope the lookup to the updated group.
 * @param {number} index Preferred chip index.
 * @param {HTMLElement} fallback Control to focus after clearing the group.
 * @returns {void}
 */
function focusChip(group, index, fallback) {
  /** Never interpolate user-authored names into selectors.
   * @type {NodeListOf<HTMLButtonElement>|undefined} */
  const buttons = group?.querySelectorAll('.filter-chip')
  /** Reveal only the nearest edge when a previously focused button disappears.
   * @type {HTMLElement} */
  const target = buttons?.length ? buttons[Math.min(index, buttons.length - 1)] : fallback
  target.focus({ preventScroll: true })
  target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
/** Add or remove one draft tag, then focus a surviving removal control.
 * @param {string} tag Exact name from the local records.
 * @returns {Promise<void>} Completion after the updated selection renders.
 */
async function choose(tag) {
  /** Only the draft array is editable while the dialog is open.
   * @type {string[]} */
  const tags = store.filterDraft.tags
  /** Removing a chip should retain its position in the tab sequence.
   * @type {number} */
  const index = tags.indexOf(tag)
  if (index < 0)
    tags.push(tag)
  else
    tags.splice(index, 1)
  await nextTick()
  focusChip(selection.value, index < 0 ? tags.length - 1 : index, search.value)
}
/** Clear only the proposed tags, preserving other proposed constraints.
 * @returns {void}
 */
function clearTags() {
  store.filterDraft.tags = []
  search.value.focus()
}
/** Populate the controls before native initial-focus selection.
 * @returns {Promise<void>} Completion once the top layer opens.
 */
async function open() {
  store.beginFilters()
  await nextTick()
  drawer.value.showModal()
}
/** Commit explicitly; all other close paths discard the draft.
 * @returns {void}
 */
function apply() {
  store.applyFilters()
  drawer.value.close()
}
/** Support backdrop dismissal where native closedby is unavailable.
 * @param {MouseEvent} event Pointer click targeting the dialog itself.
 * @returns {void}
 */
function backdrop(event) {
  if ('closedBy' in HTMLDialogElement.prototype)
    return
  /** Exclude clicks on the drawer's own background and padding.
   * @type {DOMRect} */
  const rect = drawer.value.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
    drawer.value.close()
}
/** Browser history may switch sections without unmounting the toolbar.
 * @returns {void}
 */
function closeOnNavigation() {
  drawer.value?.close()
  store.cancelFilters()
}
watch(/** Follow route-driven section changes.
 * @returns {import('../../../types.js').Navigation} Current section.
 */ () => store.nav, closeOnNavigation)
onBeforeUnmount(closeOnNavigation)
</script>

<template>
  <button ref="trigger" type="button" class="filter-trigger" :class="{ active: conditions.length }" aria-haspopup="dialog" :aria-controls="id" @click="open">
    <BaseIcon name="filter" />{{ store.nav === 'tags' ? '筛选标签' : store.nav === 'categories' ? '筛选分类' : store.nav === 'archives' ? '筛选年月' : '筛选' }}<span v-if="conditions.length">{{ conditions.length }}</span>
  </button>
  <div v-if="conditions.length" ref="summary" class="filter-summary" role="group" aria-label="已应用的筛选条件">
    <button v-for="(chip, index) in conditions" :key="chip.key" type="button" class="filter-chip" :aria-label="chip.tag ? `移除标签：${chip.tag}` : `移除${chip.label}`" @click="remove(index)">
      <span>{{ chip.label }}</span><BaseIcon name="close" />
    </button>
    <button type="button" class="text-button" @click="remove()">清除筛选</button>
  </div>
  <dialog :id="id" ref="drawer" class="filter-drawer" closedby="any" :aria-labelledby="`${id}-title`" @close="store.cancelFilters" @click.self="backdrop">
    <header class="drawer-heading">
      <h2 :id="`${id}-title`">筛选条件</h2>
      <button class="icon-button" type="button" aria-label="关闭筛选" autofocus @click="drawer.close()"><BaseIcon name="close" /></button>
    </header>
    <template v-if="store.filterDraft">
      <div class="drawer-content">
        <LibraryBrowse v-if="store.nav !== 'tags'" />
        <fieldset class="tag-picker">
          <legend>主题标签</legend>
          <p class="tag-hint">需同时匹配所有已选标签。数字为再选该标签后的结果数。</p>
          <div v-if="store.filterDraft.tags.length" ref="selection" class="draft-tags" role="group" aria-label="已选标签">
            <button v-for="tag in store.filterDraft.tags" :key="tag" type="button" class="filter-chip" :aria-label="`移除标签：${tag}`" @click="choose(tag)">
              <span>{{ tag }}</span><BaseIcon name="close" />
            </button>
            <button type="button" class="text-button" @click="clearTags">清空标签</button>
          </div>
          <label class="search-field" :for="`${id}-search`">
            <BaseIcon name="search" /><span class="sr-only">搜索标签名</span>
            <input :id="`${id}-search`" ref="search" v-model="store.tagView.query" type="search" placeholder="搜索标签名">
          </label>
          <div v-if="store.tagOptions.length" class="tag-options">
            <button v-for="option in store.tagOptions" :key="option.name" type="button" :aria-label="`选择标签：${option.name}，再选后 ${option.count} 条`" @click="choose(option.name)">
              <span>{{ option.name }}</span><span>{{ option.count }}</span>
            </button>
          </div>
          <p v-else class="tag-hint" role="status">
            {{ store.tagCandidateCount ? '没有匹配的标签，请更换搜索词。' : store.previewCount ? '没有可继续组合的标签。' : '没有匹配的内容，请调整筛选条件。' }}
          </p>
        </fieldset>
        <LibraryBrowse v-if="store.nav === 'tags'" />
      </div>
      <footer class="drawer-actions">
        <button type="button" class="reset" @click="store.resetFilters">重置</button>
        <button type="button" class="cancel" @click="drawer.close()">取消</button>
        <button type="button" class="apply" @click="apply">查看 <span aria-live="polite">{{ store.previewCount }}</span> 条结果</button>
      </footer>
    </template>
  </dialog>
</template>

<style scoped>
.filter-trigger, .filter-chip, .filter-summary, .draft-tags, .drawer-heading, .drawer-actions, .tag-options button {
  display: flex;
  align-items: center;
  gap: .5rem;
  font-size: .875rem;
}
.filter-trigger {
  flex: none;
  min-block-size: var(--row-height);
  padding-inline: 1rem;
  background: var(--paper);
  border-block-end: 1px solid var(--muted);
}
.filter-trigger:hover { background: var(--paper-inset); }
.filter-trigger.active, .filter-chip { background: var(--accent-wash); color: var(--accent-hover); }
.filter-trigger.active { border-color: var(--accent-rule); }
.filter-trigger span, .tag-options span:last-child, .drawer-actions span { font-variant-numeric: tabular-nums; }
.filter-summary, .draft-tags { flex-wrap: wrap; min-inline-size: 0; }
.filter-summary { flex-basis: 100%; }
.filter-chip { min-block-size: 2rem; padding: .25rem .625rem; max-inline-size: 100%; text-align: start; }
.filter-chip span, .tag-options span:first-child { overflow-wrap: anywhere; }
.filter-chip:hover, .filter-trigger.active:hover { background: var(--primary-hover); color: var(--on-primary); }
.filter-drawer {
  inset: 0 0 0 auto;
  margin: 0;
  inline-size: min(100%, 28rem);
  max-inline-size: 100%;
  block-size: 100dvh;
  max-block-size: 100dvh;
  overflow: hidden;
  overscroll-behavior: contain;
  background: var(--paper);
  color: var(--ink);
  box-shadow: var(--overlay-shadow);
  font-size: .875rem;
  --drawer-pad: 1.5rem;
}
.filter-drawer[open] { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; grid-template-columns: minmax(0, 1fr); }
.filter-drawer::backdrop { background: rgb(0 0 0 / 40%); overflow: hidden; overscroll-behavior: contain; }
.drawer-heading { justify-content: space-between; padding: .5rem .5rem .5rem var(--drawer-pad); border-block-end: 1px solid var(--rule); }
.drawer-heading h2 { font-size: 1.25rem; }
.drawer-content { overflow-y: auto; overscroll-behavior: contain; padding: var(--drawer-pad); }
.tag-picker { min-inline-size: 0; }
.drawer-content > * + * { margin-block-start: 1.5rem; }
.tag-picker legend { font-weight: 600; }
.tag-hint { color: var(--muted); margin-block-start: .5rem; }
.draft-tags, .search-field { margin-block-start: .75rem; }
.search-field { min-block-size: var(--row-height); padding-inline: .75rem; background: var(--canvas); }
.tag-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: .75rem; }
.tag-options button { min-block-size: var(--row-height); padding: .5rem; text-align: start; justify-content: space-between; border-block-end: 1px solid var(--rule); }
.tag-options button:hover { background: var(--paper-inset); }
.tag-options span:last-child { color: var(--muted); }
.drawer-actions { gap: 0; padding-block-end: env(safe-area-inset-bottom); border-block-start: 1px solid var(--rule); }
.drawer-actions .reset { margin-inline-end: auto; }
.drawer-actions button { min-block-size: 3.5rem; padding-inline: 1.125rem; flex: none; }
.drawer-actions .reset { color: var(--accent); }
.drawer-actions .reset:hover { background: var(--paper-inset); }
.drawer-actions .cancel { background: var(--paper-inset); }
.drawer-actions .cancel:hover { background: var(--rule); }
.drawer-actions .apply { background: var(--primary); color: var(--on-primary); }
.drawer-actions .apply:hover { background: var(--primary-hover); }
.drawer-actions button:focus-visible { outline-offset: -3px; }
.drawer-actions .apply:focus-visible { outline-color: var(--on-primary); }
@media (max-width: 35rem) {
  .filter-drawer { inset: auto 0 0; inline-size: 100%; block-size: 94dvh; --drawer-pad: 1rem; }
  .drawer-actions button { padding-inline: .875rem; min-block-size: 3rem; }
  .filter-trigger { padding-inline: .75rem; }
}
@media (pointer: coarse) {
  .filter-chip, .filter-summary .text-button, .draft-tags .text-button { min-block-size: var(--row-height); }
}
</style>
