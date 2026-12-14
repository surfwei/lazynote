<script>
/** Measure natural card heights once per resize batch. The grid uses 4px tracks;
 * padding on the wrapper includes the current density's gutter in the span.
 * @param {ResizeObserverEntry[]} entries Resized card wrappers.
 * @returns {void}
 */
function sizeCards(entries) {
  for (/** Natural size independent of the allocated grid tracks.
    * @type {ResizeObserverEntry} */ const entry of entries) {
    entry.target.style.gridRowEnd = `span ${Math.ceil(entry.borderBoxSize[0].blockSize / 4)}`
  }
}
/** A single observer serves all mounted cards, including topic sections.
 * @type {ResizeObserver} */
const cardSizes = new ResizeObserver(sizeCards)
</script>

<script setup>
import { inject } from 'vue'
import { publication } from '../../../publication.js'
import RecordLink from './RecordLink.vue'
import { kinds, recordMetadata, resourceTypes } from '../../../presentation.js'
import { titleOf } from '../../../titles.js'
import SearchMatch from './SearchMatch.vue'
import { useWorkspace } from '../../../stores/workspace.js'
import RecordTags from './RecordTags.vue'
/** Immutable source record; object props are fully described by the shared contract.
 * @type {{record:import('../../../../shared.js').NoteRecord}}
 */
const props = defineProps({
  record: { type: Object, required: true },
})
/** Selection changes presentation only, never the underlying file.
 * @type {ReturnType<typeof useWorkspace>}
 */
const store = useWorkspace()
/** Capture the enclosing list or topic's full results without changing native link behavior.
 * @type {(()=>void)|null} */
const startReading = inject('startReading', null)
/** Observe only while this card is visible in a list.
 * @type {import('vue').ObjectDirective<HTMLElement>} */
const vCardSize = {
  /** Track title wraps, font changes and tag rows.
   * @param {HTMLElement} element Grid item.
   * @returns {void}
   */
  mounted(element) {
    cardSizes.observe(element, { box: 'border-box' })
  },
  /** Release paged-out records.
   * @param {HTMLElement} element Grid item.
   * @returns {void}
   */
  unmounted(element) {
    cardSizes.unobserve(element)
  },
}
</script>

<template>
  <div v-card-size class="card-slot">
  <article class="record-card">
    <div class="record-topline">
      <span class="record-kind"><i
        class="record-icon"
        :class="kinds[record.kind].icon"
        aria-hidden="true"
      />{{ kinds[record.kind].label }}</span><span v-if="record.kind === 'link' && !publication" class="record-status">{{ resourceTypes[record.resourceType || 'unknown'] }}</span><span v-else-if="record.kind === 'article'" class="record-status">{{ record.archivePath ? '已归档' : '草稿' }}</span>
    </div>
    <h2>
      <RecordLink :id="`record-${props.record.id}`" class="record-open" :record="record" @click.left.exact="startReading?.()">
        <span class="record-title">{{ titleOf(record) }}</span><span class="sr-only">{{ record.kind === 'link' ? publication ? '，打开原网址' : '，查看收藏详情' : '，打开全文阅读' }}</span>
      </RecordLink>
    </h2>
    <SearchMatch v-if="$route.meta.category && store.query.trim()" :record="record" />
    <div class="record-meta">
      <span v-for="label in recordMetadata(record, store.zone)" :key="label" :title="label">{{ label }}</span>
    </div>
    <RecordTags class="record-tags" :tags="record.tags" :record-id="record.id" />
    <footer v-if="publication && record.category" class="record-bottom">{{ record.category }}</footer>
    <footer v-else-if="!publication && (record.kind !== 'link' || record.tagStatus === 'error' || record.archiveStatus === 'error')" class="record-bottom">
      <span class="record-source" :title="record.source">{{
        record.sourceAvailable ? record.source : record.archivePath ? "已归档" : "源文件不可用"
      }}</span><span v-if="record.tagStatus === 'error'" class="error-text">标签未生成</span><span v-if="record.archiveStatus === 'error'" class="error-text">归档失败</span>
    </footer>
  </article>
  </div>
</template>
