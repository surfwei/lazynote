<script setup>
import { publication } from '../../../publication.js'
import { computed, useId } from 'vue'
import DateRangePicker from '../../../components/base/DateRangePicker.vue'
import FilterSelect from '../../../components/base/FilterSelect.vue'
import { kinds, resourceTypes } from '../../../presentation.js'
import { useWorkspace } from '../../../stores/workspace.js'

/** Section controls always bind to a pending transaction, never the underlying list.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Associate section labels with their controls without using file metadata in IDs.
 * @type {string} */
const id = useId()
/** Optional resource type for bookmark lists only.
 * @type {{value:string,label:string}[]} */
const resources = [{ value: '', label: '全部资源类型' }, ...Object.entries(resourceTypes).map(/** Use the same labels as the resulting cards and table.
 * @param {[string,string]} entry Resource type and display name.
 * @returns {{value:string,label:string}} Bookmark filter choice.
 */ ([value, label]) => ({ value, label }))]
/** Whole years and individual months share one calendar prefix filter.
 * @type {import('vue').ComputedRef<{value:string,label:string}[]>} */
const periods = computed(listPeriods)

/** Retain a selected month that disappeared on refresh so it can be explicitly cleared.
 * @returns {{value:string,label:string}[]} Calendar choices.
 */
function listPeriods() {
  /** Start with the unrestricted timeline.
   * @type {{value:string,label:string}[]} */
  const options = [{ value: '', label: '全部年月' }]
  /** Keep the proposed month available until the user removes it.
   * @type {string} */
  const period = store.filterDraft.period
  if (period && !store.archivePeriods.includes(period))
    options.push({ value: period, label: period })
  for (/** Year or year-month in workspace order.
   * @type {string} */ const value of store.archivePeriods)
    options.push({ value, label: value.length === 4 ? `${value} 年` : `${value.slice(0, 4)} 年 ${value.slice(5)} 月` })
  return options
}
/** The calendar emits both inclusive endpoints together, never an unfinished range.
 * @param {{start:string,end:string}} range Selected or cleared date range.
 * @returns {void}
 */
function updateRange(range) {
  store.filterDraft.start = range.start
  store.filterDraft.end = range.end
}
</script>

<template>
  <div class="browse-controls">
    <fieldset v-if="!publication && store.nav === 'link'">
      <legend>资源类型</legend>
      <FilterSelect v-model="store.filterDraft.resource" label="收藏资源类型" :options="resources" />
    </fieldset>
    <fieldset v-else-if="!kinds[store.nav]">
      <legend>内容类型</legend>
      <div class="choices">
        <label><input v-model="store.filterDraft.kind" type="radio" :name="id" value="">全部</label>
        <label v-for="(kind, value) in kinds" :key="value"><input v-model="store.filterDraft.kind" type="radio" :name="id" :value="value">{{ kind.label }}</label>
      </div>
    </fieldset>
    <fieldset v-if="store.nav === 'archives'">
      <legend>归档年月</legend>
      <FilterSelect v-model="store.filterDraft.period" label="归档年月" :options="periods" />
    </fieldset>
    <fieldset v-if="!publication || store.nav !== 'link'">
      <legend>{{ store.nav === 'note' ? '笔记日期' : store.nav === 'link' ? '收藏日期' : '日期范围' }}</legend>
      <DateRangePicker :start="store.filterDraft.start" :end="store.filterDraft.end" :today="store.today" @change="updateRange" />
      <p v-if="!kinds[store.nav]">{{ publication ? '仅显示日期范围内的公开笔记。' : '按笔记日期或收藏日期筛选。' }}</p>
    </fieldset>
  </div>
</template>

<style scoped>
.browse-controls { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; }
fieldset { min-inline-size: 0; }
legend { display: block; font-weight: 600; margin-block-end: .5rem; }
.choices, .choices label { display: flex; align-items: center; }
.choices { flex-wrap: wrap; gap: 0 1.25rem; }
.choices label { min-block-size: var(--row-height); gap: .5rem; cursor: pointer; }
.choices input { inline-size: 1rem; block-size: 1rem; }
.browse-controls :deep(.range-trigger), .browse-controls :deep(.filter-select-trigger) {
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: var(--row-height);
  padding: .5rem .75rem;
  border-block-end: 1px solid var(--muted);
  background: var(--canvas);
  font-size: .875rem;
  text-align: start;
}
.browse-controls :deep(.source-filter) { min-inline-size: 0; max-inline-size: none; }
p { margin-block-start: .5rem; color: var(--muted); }
</style>
