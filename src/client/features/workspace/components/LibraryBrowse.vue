<script setup>
import { computed } from 'vue'
import FilterSelect from '../../../components/base/FilterSelect.vue'
import { kinds } from '../../../presentation.js'
import { useWorkspace } from '../../../stores/workspace.js'

/** Keep each section's main browsing control available even with narrow filters closed.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Choices are restricted to visible record kinds, never navigation sections.
 * @type {{value:string,label:string}[]} */
const types = [{ value: '', label: '全部内容类型' }, ...Object.entries(kinds).map(/** Translate the stable kind into its display label.
 * @param {[string,import('../../../types.js').KindInfo]} entry Kind and presentation.
 * @returns {{value:string,label:string}} Type filter option.
 */ ([value, { label }]) => ({ value, label }))]
/** Keep uncategorized separate even if a canonical category is named 未分类.
 * @type {import('vue').ComputedRef<string[]>} */
const categories = computed(listCategories)
/** Whole years and individual months share one calendar prefix filter.
 * @type {import('vue').ComputedRef<{value:string,label:string}[]>} */
const periods = computed(listPeriods)
/** Choosing a tag adds it to the intersection; the disclosure retains keyboard focus.
 * @type {import('vue').ComputedRef<{value:string,label:string}[]>} */
const tags = computed(/** Show the same prospective counts as the detailed filters.
 * @returns {{value:string,label:string}[]} Candidate labels.
 */ () => store.tagOptions.map(/** A count includes matching records beyond the current page.
 * @param {import('../../../types.js').TagOption} tag Unselected topic.
 * @returns {{value:string,label:string}} Topic filter option.
 */ tag => ({ value: tag.name, label: `${tag.name} · ${tag.count} 条` })))

/** Base available domains on the entire collection so switching remains possible after a miss.
 * @returns {string[]} Sorted canonical category names.
 */
function listCategories() {
  /** A category may occur across all three kinds.
   * @type {Set<string>} */
  const names = new Set()
  for (/** Visible document carrying the canonical category.
   * @type {import('../../../../shared.js').NoteRecord} */ const record of store.records) {
    if (record.category)
      names.add(record.category)
  }
  if (store.category)
    names.add(store.category)
  return [...names].sort(new Intl.Collator('zh-CN').compare)
}
/** Retain a selected month that disappeared on refresh so it can be explicitly cleared.
 * @returns {{value:string,label:string}[]} Calendar choices.
 */
function listPeriods() {
  /** Start with the unrestricted timeline.
   * @type {{value:string,label:string}[]} */
  const options = [{ value: '', label: '全部年月' }]
  if (store.period && !store.archivePeriods.includes(store.period))
    options.push({ value: store.period, label: store.period })
  for (/** Year or year-month in workspace order.
   * @type {string} */ const value of store.archivePeriods) {
    options.push({ value, label: value.length === 4 ? `${value} 年` : `${value.slice(0, 4)} 年 ${value.slice(5)} 月` })
  }
  return options
}
</script>

<template>
  <div class="browse-controls">
    <FilterSelect v-if="store.nav === 'archives'" v-model="store.period" label="归档年月" :options="periods" />
    <template v-if="store.nav === 'tags'">
      <FilterSelect v-if="tags.length" label="添加标签 · 全部满足" :options="tags" @update:model-value="store.toggleTag" />
      <span v-else role="status">{{ store.tagView.query ? '没有匹配的标签名' : '没有可继续组合的标签' }}</span>
    </template>
    <FilterSelect v-model="store.kindFilter" label="内容类型" :options="types" />
    <fieldset v-if="store.nav === 'categories'" class="archive-filters">
      <legend class="sr-only">主分类</legend>
      <label :class="{ active: store.category === '' }"><input v-model="store.category" type="radio" name="category" value="">全部分类</label>
      <label v-for="name in categories" :key="name" :class="{ active: store.category === name }"><input v-model="store.category" type="radio" name="category" :value="name">{{ name }}</label>
      <label :class="{ active: store.category === null }"><input v-model="store.category" type="radio" name="category" :value="null">未分类</label>
    </fieldset>
  </div>
</template>

<style scoped>
.browse-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; margin-block: 0 16px; font-size: 14px; }
.source-filter { flex: 1 1 12rem; min-inline-size: 0; max-inline-size: 100%; }
.archive-filters { flex-basis: 100%; min-inline-size: 0; max-block-size: 10rem; overflow: auto; padding: 6px; border-block: 1px solid var(--rule); }
.archive-filters label { min-block-size: 44px; overflow-wrap: anywhere; padding-inline: 8px; }
.archive-filters label.active, .archive-filters label:hover { background: var(--accent-wash); }
</style>
