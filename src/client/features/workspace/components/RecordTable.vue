<script setup>
import { inject } from 'vue'
import { publication } from '../../../publication.js'
import RecordLink from './RecordLink.vue'
import { kinds, recordMetadata, resourceTypes } from '../../../presentation.js'
import { displayDate, useWorkspace } from '../../../stores/workspace.js'
import { titleOf } from '../../../titles.js'
import BaseIcon from '../../../components/base/BaseIcon.vue'
import SearchMatch from './SearchMatch.vue'
import RecordTags from './RecordTags.vue'

/** The table receives the exact same ordered page as the card grid.
 * @type {{records:import('../../../../shared.js').NoteRecord[],label:string}} */
const props = defineProps({
  records: { type: Array, required: true },
  label: { type: String, required: true },
})
/** Use the current category's active tags and calendar zone.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Preserve the list's reading order for previous and next navigation.
 * @type {()=>void} */
const startReading = inject('startReading')
</script>

<template>
  <section class="record-table" :aria-label="`${label}表格`">
    <table>
      <caption class="sr-only">{{ props.label }}列表</caption>
      <thead>
        <tr>
          <th scope="col" :aria-sort="store.sort === 'title-asc' ? 'ascending' : store.sort === 'title-desc' ? 'descending' : undefined">
            <button type="button" aria-description="点击按标题排序" @click="store.sort = store.sort === 'title-asc' ? 'title-desc' : 'title-asc'">标题<BaseIcon name="top" /></button>
          </th>
          <th scope="col">类型</th>
          <th scope="col">标签</th>
          <th v-if="!publication || store.nav !== 'link'" scope="col" :aria-sort="store.sort === 'newest' ? 'descending' : store.sort === 'oldest' ? 'ascending' : undefined">
            <button type="button" aria-description="点击按首次收录时间排序" @click="store.sort = store.sort === 'newest' ? 'oldest' : 'newest'">收录日期<BaseIcon name="top" /></button>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="record in props.records" :key="record.id">
          <th scope="row">
            <RecordLink :id="`record-${record.id}`" :record="record" @click.left.exact="startReading">{{ titleOf(record) }}</RecordLink>
            <SearchMatch v-if="store.query.trim()" :record="record" />
            <div class="row-meta">
              <span v-if="record.kind !== 'link'">{{ publication ? record.category : record.source }}</span>
              <template v-if="record.kind !== 'note'"><span v-for="text in recordMetadata(record, store.zone, false)" :key="text">{{ text }}</span></template>
              <span v-if="record.tagStatus === 'error'" class="error-text">标签未生成</span>
              <span v-if="record.archiveStatus === 'error'" class="error-text">归档失败</span>
            </div>
          </th>
          <td>{{ !publication && record.kind === 'link' && store.nav === 'link' ? resourceTypes[record.resourceType || 'unknown'] : kinds[record.kind].label }}</td>
          <td>
            <RecordTags v-if="record.tags.length" :tags="record.tags" :record-id="record.id" />
            <span v-else>无标签</span>
          </td>
          <td v-if="!publication || store.nav !== 'link'"><time v-if="!publication || record.date" :datetime="record.createdAt || record.date">{{ displayDate(record.createdAt || record.date, store.zone) }}</time></td>
        </tr>
      </tbody>
    </table>
  </section>
</template>

<style scoped>
.record-table { container: records / inline-size; background: var(--paper); }
table { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; font-size: .875rem; line-height: 1.55; }
th, td { text-align: start; padding: calc(.75 * var(--space)) 1rem; vertical-align: middle; overflow-wrap: anywhere; border-block-end: 1px solid var(--paper-inset); }
.row-meta { display: flex; flex-wrap: wrap; gap: .125rem .75rem; margin-block-start: .25rem; color: var(--muted); font-weight: 400; }
thead th:has(button) { padding: 0; }
thead button { display: flex; gap: .5rem; align-items: center; width: 100%; min-height: var(--row-height); padding-inline: 1rem; }
thead button:is(:focus-visible,:hover) { background: var(--rule); outline-offset: -2px; }
th[aria-sort] i { color: var(--accent); }
th[aria-sort="descending"] i { transform: rotate(180deg); }
th:not([aria-sort]) i { opacity: .4; }
thead th { position: sticky; inset-block-start: 0; z-index: 11; background: var(--paper-inset); font-weight: 600; }
thead th:first-child { width: 48%; }
thead th:nth-child(2) { width: 6rem; }
thead th:nth-child(4) { width: 8.5rem; }
tbody tr:is(:hover, :focus-within) { background: var(--canvas); }
a { display: block; color: var(--ink); font-size: 1rem; font-weight: 600; scroll-margin-block-start: 4rem; }
a:hover, a:focus-visible { color: var(--accent); text-decoration: underline; }
td { color: var(--muted); font-variant-numeric: tabular-nums; }
td > span { display: block; }
.record-table :deep(.tag) { scroll-margin-block-start: 4rem; }
@container records (width < 46rem) {
  thead { display: none; }
  table, tbody { display: block; }
  tbody tr { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px 12px; padding: .875rem; border-block-end: 1px solid var(--rule); }
  th, td { border: 0; padding: 0; }
  tbody th, td:nth-child(3) { grid-column: 1 / -1; }
  td:nth-child(3) { grid-row: 3; }
  td:nth-child(4) { text-align: end; }
  td:nth-child(4):has(time)::before { content: '收录于 '; }
}
</style>
