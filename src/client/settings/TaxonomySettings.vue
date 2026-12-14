<script setup>
import { computed, nextTick, ref, shallowRef } from 'vue'
import { settingApi } from '../api/modules/setting.api.js'
import TaxonomyEditor from './TaxonomyEditor.vue'
import TagChanges from './TagChanges.vue'

/** @typedef {import('../../candidates.js').TagUsage} TagUsage */
/** @typedef {import('../../taxonomy.js').Category} Category */
/** @typedef {{revision:string,taxonomy:import('../../taxonomy.js').Taxonomy,usage:TagUsage[]}} Overview */
/** @typedef {{mode:string,term?:Category|TagUsage,parent?:Category}} Selection */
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
/** Distinguish the two namespaces and the states reported by tags.
 * @type {Record<string,string>} */
const labels = { all: '全部标签', formal: '正式', pending: '候选', disabled: '使用中的禁用词', categories: '主分类' }
/** Selected dictionary scope.
 * @type {import('vue').Ref<string>} */
const scope = ref('all')
/** Local search retains the current scope and accepts aliases.
 * @type {import('vue').Ref<string>} */
const query = ref('')
/** Keep child terms paired with their editable parent, even when filtered.
 * @type {import('vue').ComputedRef<{term:Category|TagUsage,parent?:Category}[]>} */
const rows = computed(/** Filter the server's count order or the authored tree order.
 * @returns {{term:Category|TagUsage,parent?:Category}[]} Visible rows.
 */ () => {
  /** Preserve identity rather than cloning the entire tree for each search.
   * @type {{term:Category|TagUsage,parent?:Category}[]} */
  const visible = []
  /** Match names with case and canonical Unicode differences ignored.
   * @type {string} */
  const key = query.value.trim().normalize('NFC').toLowerCase()
  /** Include parent information so a category search can reveal its children.
   * @param {Category|TagUsage} term Active item.
   * @param {Category} [parent] Only for a second-level category.
   * @returns {void} Append matching items in display order.
   */
  function include(term, parent) {
    if (!key || [term.name, term.slug, parent?.name, ...term.aliases].some(/** Compare an individual spelling.
     * @param {string|undefined|null} value Display name, alias or slug.
     * @returns {boolean} Whether this value contains the query.
     */ value => value?.normalize('NFC').toLowerCase().includes(key)))
      visible.push({ term, parent })
  }
  if (scope.value === 'categories') {
    for (/** Authored top-level category.
     * @type {Category} */ const category of info.value.taxonomy.categories) {
      include(category)
      for (/** Only one level of children is allowed.
       * @type {Category} */ const child of category.children ?? [])
        include(child, category)
    }
  }
  else {
    for (/** Live formal, pending and disabled usage.
     * @type {TagUsage} */ const tag of info.value.usage) {
      if (scope.value === 'all' || tag.status === scope.value)
        include(tag)
    }
  }
  return visible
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
    if (selection.value) {
      if (message && selection.value.mode === 'category')
        scope.value = 'categories'
      else if (message && selection.value.mode === 'tag' && scope.value === 'categories')
        scope.value = 'all'
    }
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
 * @param {Category|TagUsage} [term] Original term, absent for a new entry.
 * @param {Category} [parent] Owning category for a child.
 * @returns {void} Displays one task at a time.
 */
function open(event, mode, term, parent) {
  trigger = event.currentTarget
  notice.value = ''
  selection.value = { mode, term, parent }
}
load()
</script>

<template>
  <h1>分类与词典</h1>
  <p v-if="notice" role="status">{{ notice }}</p>
  <p v-if="loading" role="status">正在读取分类与标签引用…</p>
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
      <div class="filters" role="search">
        <label for="term-query">搜索名称、别名或 slug
          <input id="term-query" ref="search" v-model="query" type="search" name="query" autocomplete="off" spellcheck="false">
        </label>
        <label for="term-scope">筛选范围
          <select id="term-scope" v-model="scope" name="scope">
            <option v-for="(label, id) in labels" :key="id" :value="id">{{ label }}</option>
          </select>
        </label>
      </div>
      <div class="tools">
        <button type="button" class="primary" @click="open($event, 'tag')">新增标签</button>
        <button type="button" @click="open($event, 'category')">新增分类</button>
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
        <li v-for="{ term, parent } in rows" :key="term.status ? `tag:${term.name}` : `category:${term.slug}`">
          <div>
            <span v-if="parent">{{ parent.name }} / </span><strong>{{ term.name }}</strong>
            <code v-if="term.slug">{{ term.slug }}</code>
            <p v-if="term.aliases.length">别名：{{ term.aliases.join('、') }}</p>
            <p v-if="term.issues?.length">{{ term.issues.join('、') }}</p>
          </div>
          <div v-if="term.status">
            {{ term.status === 'disabled' ? '禁用' : labels[term.status] }} · {{ term.count }} 条引用
            <details v-if="term.count">
              <summary :aria-label="`查看 ${term.name} 的来源`">查看来源</summary>
              <p v-for="path in term.sources" :key="path"><code>{{ path }}</code></p>
            </details>
          </div>
          <div class="tools">
            <template v-if="!term.status">
              <button type="button" :aria-label="`编辑分类 ${term.name}`" @click="open($event, 'category', term, parent)">编辑</button>
              <button v-if="!parent" type="button" :aria-label="`新增子分类到 ${term.name}`" @click="open($event, 'category', undefined, term)">新增子分类</button>
            </template>
            <button v-else-if="term.status === 'disabled'" type="button" :aria-label="`编辑禁用词 ${term.name}`" @click="open($event, 'rules')">编辑禁用词</button>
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
