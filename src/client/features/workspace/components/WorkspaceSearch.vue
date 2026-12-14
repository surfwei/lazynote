<script setup>
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'
import { useEventListener } from 'vue-hooks-plus'
import { useRoute } from 'vue-router'
import BaseIcon from '../../../components/base/BaseIcon.vue'
import { preferences } from '../../../preferences.js'
import { publication } from '../../../publication.js'
import RecordLink from './RecordLink.vue'
import { kinds } from '../../../presentation.js'
import { searchRecords, searchSnippet } from '../../../search.js'
import { useReading } from '../../../stores/reading.js'
import { useSearchHistory } from '../../../stores/search-history.js'
import { useWorkspace } from '../../../stores/workspace.js'
import { titleOf } from '../../../titles.js'

/** The full snapshot, independent of the current list's query, tags and pagination.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Public searches have no workspace identity and never persist history.
 * @type {ReturnType<typeof useSearchHistory>} */
const { recent, error, remember, clear, sync } = useSearchHistory(preferences.value?.workspaceId ?? null)
/** The workbench has no separate list filter; slash opens the shared search there.
 * @type {ReturnType<typeof useRoute>} */
const route = useRoute()
/** Native dialog owns the focus trap, Escape dismissal and focus return.
 * @type {import('vue').TemplateRef<HTMLDialogElement>} */
const dialog = useTemplateRef('dialog')
/** Query field shared by shortcuts, history and recovery actions.
 * @type {import('vue').TemplateRef<HTMLInputElement>} */
const input = useTemplateRef('input')
/** Scroll only the result pane, not the underlying list or article.
 * @type {import('vue').TemplateRef<HTMLElement>} */
const pane = useTemplateRef('pane')
/** Accessible name for the dialog and field.
 * @type {string} */
const heading = useId()
/** Kept separate from the list's category-local search.
 * @type {import('vue').Ref<string>} */
const query = ref('')
/** Bound the initial DOM even for single-character matches.
 * @type {number} */
const batch = 24
/** Currently rendered window of results.
 * @type {import('vue').Ref<number>} */
const limit = ref(batch)
/** Hits in the latest successful snapshot.
 * @type {import('vue').ComputedRef<Array<import('../../../search.js').SearchMatch & {record:import('../../../../shared.js').NoteRecord}>>} */
const hits = computed(() => searchRecords(store.records, query.value))
/** A search result starts a separate order, independent of the page under the dialog.
 * @type {ReturnType<typeof useReading>} */
const reading = useReading()
/** Keep all hits, not only the batch displayed before the dialog closes.
 * @returns {void}
 */
function openResult() {
  reading.start(hits.value.map(hit => hit.record.id))
  dialog.value.close()
}
/** Derive snippets only for visible rows, without repeating matching titles.
 * @type {import('vue').ComputedRef<Array<ReturnType<typeof resultRow>>>} */
const rows = computed(() => {
  /** Avoid copying the hit list when the entire result fits one batch.
   * @type {typeof hits.value} */
  const visible = hits.value.length > limit.value ? hits.value.slice(0, limit.value) : hits.value
  return visible.map(resultRow)
})

/** Highlight a matching title in place or show context below it.
 * @param {import('../../../search.js').SearchMatch & {record:import('../../../../shared.js').NoteRecord}} hit One matched record.
 * @returns {{record:import('../../../../shared.js').NoteRecord,title:string,snippet:ReturnType<typeof searchSnippet>}} Visible text fragments.
 */
function resultRow(hit) {
  /** Same display title as the reader and ordinary cards.
   * @type {string} */
  const title = titleOf(hit.record)
  return hit.text === title
    ? { record: hit.record, title: '', snippet: searchSnippet(hit, title.length) }
    : { record: hit.record, title, snippet: searchSnippet(hit) }
}

/** Changing the search must not leave the reader halfway down a new result set.
 * @returns {void}
 */
function resetResults() {
  limit.value = batch
  if (pane.value)
    pane.value.scrollTop = 0
}
watch(query, resetResults)

/** Start a fresh global search without touching any list state.
 * @returns {void}
 */
function open() {
  resetResults()
  dialog.value.showModal()
}
defineExpose({ open })

/** Keep one completed query per visit, not partial keystrokes or unsuccessful searches.
 * @returns {void}
 */
function finish() {
  if (hits.value.length)
    remember(query.value)
  query.value = ''
}

/** Return to typing after selecting history or clearing an unsuccessful query.
 * @param {string} term Previous query or empty text.
 * @returns {void}
 */
function editQuery(term) {
  query.value = term
  input.value.focus()
}

/** Native form submission handles IME confirmation before opening the first result.
 * @returns {void}
 */
function submit() {
  pane.value.querySelector('a')?.click()
}

/** Load another batch and keep the next unread result in keyboard order.
 * @returns {Promise<void>} Resolves when new links have rendered.
 */
async function showMore() {
  /** Index of the first new result.
   * @type {number} */
  const first = limit.value
  limit.value += batch
  await nextTick()
  pane.value.querySelectorAll('a')[first]?.focus()
}

/** Move between actual links or history buttons; Tab retains native behavior.
 * @param {KeyboardEvent} event Dialog key press.
 * @returns {void}
 */
function navigate(event) {
  if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey)
    return
  // A search input can consume Esc to clear its text. Elsewhere let the native
  // dialog handle it, but never let the same key exit the underlying reading mode.
  if (event.key === 'Escape') {
    event.stopPropagation()
    if (event.target === input.value) {
      event.preventDefault()
      dialog.value.close()
    }
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
    return
  /** Only move focus from the field or a result, never from secondary actions.
   * @type {NodeListOf<HTMLElement>} */
  const choices = pane.value.querySelectorAll('[data-choice]')
  /** The input precedes the first result.
   * @type {number} */
  const index = Array.prototype.indexOf.call(choices, event.target)
  if (!choices.length || (index === -1 && event.target !== input.value))
    return
  event.preventDefault()
  if (event.key === 'ArrowDown' && index === choices.length - 1 && hits.value.length > limit.value)
    void showMore()
  else if (event.key === 'ArrowDown')
    choices[Math.min(index + 1, choices.length - 1)].focus()
  else if (index === 0)
    input.value.focus()
  else
    choices[index < 0 ? choices.length - 1 : index - 1].focus()
}

/** Reserve slash for the visible list or home search; never intercept typing or composition.
 * @param {KeyboardEvent} event Application-level key press.
 * @returns {void}
 */
function shortcut(event) {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey || dialog.value.open)
    return
  if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('dialog, [popover], input, textarea, select, [role="textbox"], [role="searchbox"], [role="combobox"]')))
    return
  if (event.metaKey || event.ctrlKey) {
    if (event.key.toLowerCase() === 'k') {
      event.preventDefault()
      open()
    }
    return
  }
  if (event.key !== '/')
    return
  if (route.name === 'home') {
    event.preventDefault()
    open()
    return
  }
  /** Do not accidentally target the independent tag-name filter or a reader page.
   * @type {HTMLInputElement|null} */
  const field = document.querySelector('.filter-toolbar > .search-field input[type="search"]')
  if (field) {
    event.preventDefault()
    field.focus()
  }
}
useEventListener('keydown', shortcut, { target: window })
useEventListener('storage', sync, { target: window })
</script>

<template>
  <dialog ref="dialog" class="workspace-search" :aria-labelledby="heading" @close="finish" @keydown="navigate">
    <header class="search-heading">
      <h2 :id="heading">全局搜索</h2>
      <button class="icon-button" type="button" aria-label="关闭搜索" @click="dialog.close()">
        <BaseIcon name="close" />
      </button>
    </header>
    <form role="search" @submit.prevent="submit">
      <BaseIcon name="search" />
      <input
        ref="input"
        v-model="query"
        :aria-labelledby="heading"
        type="search"
        placeholder="搜索标题、正文、标签或网址"
        enterkeyhint="go"
        autocomplete="off"
        maxlength="256"
        autofocus
      >
    </form>
    <div ref="pane" class="search-pane">
      <p v-if="store.error || (!store.loading && !store.snapshot)" role="alert">
        {{ store.snapshot ? '刷新失败，正在搜索上次读取的内容。' : '尚未读取工作区内容。' }}
        <button type="button" class="text-button" @click="store.retry">重新读取</button>
      </p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="store.loading && !store.snapshot" role="status">正在读取工作区…</p>
      <template v-else-if="query.trim() && store.snapshot">
        <div class="summary">
          <span role="status">{{ hits.length ? `找到 ${hits.length} 条内容` : '没有匹配的内容，请换个关键词。' }}</span>
          <button type="button" class="text-button" @click="editQuery('')">清空搜索</button>
        </div>
        <ul>
          <li v-for="{ record, title, snippet } in rows" :key="record.id">
            <RecordLink
              :record="record"
              class="choice"
              data-choice
              @click.left.exact="openResult"
            >
              <span class="kind">{{ record.kind === 'article' && !record.archivePath ? '博客草稿' : kinds[record.kind].label }}</span>
              <span class="excerpt">
                <strong v-if="title">{{ title }}</strong>
                <span :class="{ 'matched-title': !title }">{{ snippet.before }}<mark>{{ snippet.match }}</mark>{{ snippet.after }}</span>
              </span>
            </RecordLink>
          </li>
        </ul>
        <button v-if="hits.length > limit" type="button" class="more text-button" @click="showMore">显示更多结果（剩余 {{ hits.length - limit }} 条）</button>
      </template>
      <template v-else-if="recent.length">
        <div class="summary">
          <h3>最近搜索</h3>
          <button type="button" class="text-button" @click="clear(); input.focus()">清空历史</button>
        </div>
        <ul>
          <li v-for="term in recent" :key="term">
            <button class="choice history" data-choice type="button" @click="editQuery(term)">
              <BaseIcon name="search" />
              <span>{{ term }}</span>
            </button>
          </li>
        </ul>
      </template>
      <p v-else-if="store.snapshot">{{ publication ? '输入关键词，查找公开笔记、博客和收藏。' : '输入关键词，查找笔记、博客、草稿和收藏。' }}</p>
    </div>
    <footer>
      <span v-if="query.trim() ? hits.length : recent.length"><kbd>↑</kbd> <kbd>↓</kbd> 选择</span>
      <span v-if="query.trim() && hits.length"><kbd>Enter</kbd> 打开</span>
      <span><kbd>Esc</kbd> 关闭</span>
    </footer>
  </dialog>
</template>

<style scoped>
.workspace-search {
  margin: min(12dvh, 96px) auto auto;
  inline-size: min(680px, 100% - 2rem);
  max-block-size: 80dvh;
  background: var(--paper);
  color: var(--ink);
  box-shadow: var(--overlay-shadow);
  overscroll-behavior: contain;
}
.workspace-search[open] { display: flex; flex-direction: column; }
.workspace-search::backdrop { background: rgb(0 0 0 / 56%); overflow: hidden; overscroll-behavior: contain; }
.search-heading, .summary, form { display: flex; align-items: center; gap: 12px; padding-inline: 16px; }
.search-heading, .summary { justify-content: space-between; }
.search-heading { flex: none; min-block-size: 52px; padding-inline-end: 4px; }
.search-heading h2 { font-size: 1.125rem; }
h2, strong, .matched-title { font-weight: 600; color: var(--ink); }
button { min-block-size: 44px; flex: none; }
.icon-button { inline-size: 44px; }
form { flex: none; background: var(--canvas); border-block-end: 1px solid var(--muted); }
form:focus-within { outline: 2px solid var(--accent); outline-offset: -2px; }
input { flex: 1; min-inline-size: 0; min-block-size: 48px; font-size: 1rem; }
input:focus-visible { outline: none; }
input::placeholder { color: var(--muted); }
.search-pane { min-block-size: 0; overflow: auto; overscroll-behavior: contain; overflow-wrap: anywhere; }
.summary { gap: .5rem; font-size: .875rem; }
.summary button { white-space: nowrap; }
.summary, p, .kind, .excerpt { color: var(--muted); }
p { padding: 16px; }
[role='alert'] { color: var(--danger); }
.choice, .more { display: flex; inline-size: 100%; gap: var(--space); padding: calc(.75 * var(--space)) 1rem; text-align: start; border-block-start: 1px solid var(--rule); }
.choice:hover { background: var(--canvas); }
.choice:focus-visible { background: var(--accent-wash); }
.choice:focus-visible, .more:focus-visible { outline-offset: -2px; }
.history { align-items: center; }
.history i { color: var(--muted); }
.kind { flex: 0 0 3.5rem; line-height: 24px; font-size: .875rem; }
.excerpt { display: grid; min-inline-size: 0; gap: 4px; line-height: 1.6; font-size: .9375rem; }
strong, .matched-title { font-size: 1rem; line-height: 1.5; }
mark { background: var(--accent-wash); color: var(--accent); font-weight: 600; text-decoration: underline; }
footer { flex: none; display: flex; flex-wrap: wrap; gap: .25rem 1rem; padding: .75rem 1rem; border-block-start: 1px solid var(--rule); color: var(--muted); font-size: .875rem; }
kbd { color: var(--ink); }
@media (pointer: coarse), (height < 400px) {
  footer { display: none; }
}
@media (width < 480px) {
  .workspace-search { margin-block-start: 12px; inline-size: calc(100% - 24px); max-block-size: calc(100dvh - 24px); }
  .choice { gap: .25rem; }
  a.choice { flex-direction: column; }
  .kind { flex-basis: auto; }
  .history { gap: .75rem; }
}
</style>
