<script setup>
import { computed, nextTick, ref, shallowRef } from 'vue'
import { settingApi } from '../api/modules/setting.api.js'
import TaxonomyEditor from './TaxonomyEditor.vue'
import TagChanges from './TagChanges.vue'

/** @typedef {import('../../candidates.js').TagUsage} TagUsage */
/** @typedef {{revision:string,taxonomy:import('../../taxonomy.js').Taxonomy,usage:TagUsage[]}} Overview */
/** @typedef {{mode:string,term?:TagUsage}} Selection */
/** The report and dictionary must remain on the same revision until a successful reload.
 * @type {import('vue').ShallowRef<Overview|null>} */
const info = shallowRef(null)
/** A single task owns any in-progress edits; filtering never mutates the draft.
 * @type {import('vue').ShallowRef<Selection|null>} */
const selection = shallowRef(null)
/** Original trigger for restoring keyboard focus after cancellation.
 * @type {HTMLElement|null} */
let trigger = null
/** The filter is also a fallback after a successful operation removes a row.
 * @type {import('vue').Ref<HTMLInputElement|null>} */
const search = ref(null)
/** Load failures never turn a stale report into a writable form.
 * @type {import('vue').Ref<string>} */
const error = ref('')
/** Inform the user even if the reload after a successful save fails.
 * @type {import('vue').Ref<string>} */
const notice = ref('')
/** Prevent overlapping reads.
 * @type {import('vue').Ref<boolean>} */
const loading = ref(false)
/** Filter tag usage by dictionary status.
 * @type {Record<string,string>} */
const labels = { all: '全部标签', formal: '正式', pending: '候选', disabled: '使用中的禁用词' }
/** Selected dictionary scope.
 * @type {import('vue').Ref<string>} */
const scope = ref('all')
/** Local search retains the current scope and accepts aliases.
 * @type {import('vue').Ref<string>} */
const query = ref('')
/** Preserve the report's order and original terms for editing.
 * @type {import('vue').ComputedRef<TagUsage[]>} */
const rows = computed(/** Search canonical names, aliases and stable addresses.
 * @returns {TagUsage[]} Visible terms.
 */ () => {
  /** Match case and canonical Unicode differences consistently.
   * @type {string} */
  const key = query.value.trim().normalize('NFC').toLowerCase()
  if (!key && scope.value === 'all')
    return info.value.usage
  /** Compare one name, address or alias against the current search.
   * @param {string|null} value A spelling or absent candidate slug.
   * @returns {boolean} Whether this spelling contains the query.
   */
  function matches(value) {
    return !!value?.normalize('NFC').toLowerCase().includes(key)
  }
  return info.value.usage.filter(/** Restrict the search to the selected scope.
   * @param {TagUsage} term Formal, pending or disabled tag.
   * @returns {boolean} Whether the tag belongs in this view.
   */ term => (scope.value === 'all' || term.status === scope.value)
    && (!key || matches(term.name) || matches(term.slug) || term.aliases.some(matches)))
})

/** Return to the same filtered list after cancel, reload or save.
 * @returns {Promise<void>} Focus restored after rendering.
 */
async function close() {
  selection.value = null
  await nextTick()
  if (trigger?.isConnected)
    trigger.focus()
  else
    search.value?.focus()
  trigger = null
}

/** Re-read usage after writes, without treating a failed refresh as a failed mutation.
 * @param {string} [message] Success message, omitted on reloading or retrying.
 * @returns {Promise<void>} A fresh report or a recoverable error.
 */
async function load(message = '') {
  loading.value = true
  error.value = ''
  notice.value = message
  try {
    info.value = await settingApi('GET', 'taxonomy')
  }
  catch (failure) {
    error.value = failure.message
  }
  finally {
    loading.value = false
  }
  if (selection.value && (!error.value || message))
    await close()
}

/** Set the editing context without modifying live rows.
 * @param {Event} event Initiating button.
 * @param {string} mode Configuration operation or explicit batch action.
 * @param {TagUsage} [term] Original term, absent for a new entry.
 * @returns {void} Displays one task at a time.
 */
function open(event, mode, term) {
  trigger = event.currentTarget
  notice.value = ''
  selection.value = { mode, term }
}
load()
</script>

<template>
  <h1>标签词典</h1>
  <p v-if="notice" role="status">{{ notice }}</p>
  <p v-if="loading" role="status">正在读取词典与标签引用…</p>
  <template v-if="error">
    <p role="alert">{{ error }}</p>
    <button type="button" @click="load()">重试</button>
  </template>
  <template v-if="info">
    <template v-if="selection">
      <TagChanges v-if="['rename', 'merge', 'normalize'].includes(selection.mode)"
        :selection="selection" :usage="info.usage" :loading="loading" @cancel="close" @done="load" />
      <TaxonomyEditor v-else :selection="selection" :info="info" :loading="loading"
        @cancel="close" @done="load" />
    </template>
    <section v-show="!selection && !error" :inert="loading">
      <search class="filters">
        <label for="term-query">搜索名称、别名或 slug
          <input id="term-query" ref="search" v-model="query" type="search" name="query" autocomplete="off" spellcheck="false" autocorrect="off" autocapitalize="none">
        </label>
        <label for="term-scope">筛选范围
          <select id="term-scope" v-model="scope" name="scope">
            <option v-for="(label, id) in labels" :key="id" :value="id">{{ label }}</option>
          </select>
        </label>
      </search>
      <div class="tools">
        <button type="button" class="primary" @click="open($event, 'tag')">新增标签</button>
        <button type="button" @click="open($event, 'rules')">禁用词与转正门槛</button>
        <button type="button" @click="open($event, 'normalize')">预览别名归一</button>
        <button type="button" @click="load()">刷新</button>
      </div>
      <p>候选标签被 {{ info.taxonomy.threshold }} 条不同记录引用后，在统一整理时转正。别名归一覆盖整个工作区，不限于筛选结果。</p>
      <h2>{{ labels[scope] }} · {{ rows.length }}</h2>
      <template v-if="!rows.length">
        <p v-if="query || scope !== 'all'">没有匹配项。可以切换范围或清空搜索。</p>
        <p v-else>还没有标签。可新增正式标签，或在文稿文件头填写 tags 后刷新。</p>
        <button v-if="query || scope !== 'all'" type="button" @click="query = ''; scope = 'all'">清除筛选</button>
      </template>
      <ul v-else role="list">
        <li v-for="term in rows" :key="term.name">
          <div>
            <strong>{{ term.name }}</strong>
            <code v-if="term.slug">{{ term.slug }}</code>
            <p v-if="term.aliases.length">别名：{{ term.aliases.join('、') }}</p>
            <p v-if="term.issues?.length">{{ term.issues.join('、') }}</p>
          </div>
          <div>
            {{ term.status === 'disabled' ? '禁用' : labels[term.status] }} · {{ term.count }} 条引用
            <details v-if="term.count">
              <summary :aria-label="`查看 ${term.name} 的来源`">查看来源</summary>
              <p v-for="path in term.sources" :key="path"><code>{{ path }}</code></p>
            </details>
          </div>
          <div class="tools">
            <button v-if="term.status === 'disabled'" type="button" :aria-label="`编辑禁用词 ${term.name}`" @click="open($event, 'rules')">编辑禁用词</button>
            <template v-else>
              <button v-if="term.status === 'pending'" type="button" :aria-label="`转正 ${term.name}`" @click="open($event, 'tag', term)">转正</button>
              <button v-else type="button" :aria-label="`编辑标签 ${term.name}`" @click="open($event, 'tag', term)">编辑</button>
              <button type="button" :aria-label="`改名 ${term.name}`" @click="open($event, 'rename', term)">改名</button>
              <button type="button" :aria-label="`合并 ${term.name}`" @click="open($event, 'merge', term)">合并</button>
            </template>
          </div>
        </li>
      </ul>
    </section>
  </template>
</template>

<style scoped>
.filters, li, .tools { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
.filters label { flex: 1 1 12rem; min-width: 0; }
.filters label:first-child { flex-grow: 2; }
.filters input, .filters select { font-size: 1rem; }
.tools button { padding-inline: 1rem; }
ul { list-style: none; padding: 0; }
li { gap: 1rem; padding: 1rem; background: var(--paper); border-bottom: 1px solid var(--rule); }
li > div { min-width: 0; }
li > div:first-child { flex: 2 1 13rem; }
li > div:not(:first-child, .tools) { flex: 1 1 9rem; font-size: .9375rem; font-variant-numeric: tabular-nums; }
li p { margin: .25rem 0 0; }
code { font: .875rem var(--mono); color: var(--muted); }
strong + code { margin-inline-start: .75rem; }
summary { cursor: pointer; color: var(--accent); min-height: 1.5rem; }
@media (pointer: coarse) {
  summary, button { min-height: 3rem; }
  summary { padding-block: .75rem; }
}
</style>
