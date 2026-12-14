<script setup>
import { inject } from 'vue'
import { kinds, recordMetadata, resourceTypes, titleOf } from '../../../presentation.js'
import { isPublic } from '../../../public-mode.js'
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
</script>

<template>
  <article class="record-card">
    <div class="record-topline">
      <span class="record-kind"><i
        class="record-icon"
        :class="kinds[record.kind].icon"
        aria-hidden="true"
      />{{ kinds[record.kind].label }}</span><span v-if="!isPublic && record.kind === 'link'" class="record-status">{{ resourceTypes[record.resourceType || 'unknown'] }}</span><span v-else-if="!isPublic && record.kind === 'article'" class="record-status">{{ record.archivePath ? '已归档' : '草稿' }}</span>
    </div>
    <h2>
      <RouterLink :id="`record-${props.record.id}`" class="record-open" :to="{ name: 'record', params: { id: props.record.id } }" @click.left.exact="startReading?.()">
        <span class="record-title">{{ titleOf(record) }}</span><span class="sr-only">{{ record.kind === 'link' ? '，查看收藏详情' : '，打开全文阅读' }}</span>
      </RouterLink>
    </h2>
    <div class="record-meta">
      <span v-for="label in recordMetadata(record, store.zone)" :key="label" :title="label">{{ label }}</span>
    </div>
    <slot name="tags">
      <RecordTags
        class="record-tags"
        :tags="record.tags"
        :active-tags="store.selectedTags"
        @select="store.applyTag"
      />
    </slot>
    <footer v-if="!isPublic" class="record-bottom">
      <span class="record-source" :title="record.source">{{
        record.sourceAvailable ? record.source : record.archivePath ? "已归档" : "源文件不可用"
      }}</span><span v-if="record.tagStatus === 'error'" class="error-text">标签未生成</span><span v-if="record.archiveStatus === 'error'" class="error-text">归档失败</span>
    </footer>
  </article>
</template>
