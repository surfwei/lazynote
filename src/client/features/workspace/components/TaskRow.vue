<script setup>
import { icons } from '../../../icons.js'
import { titleOf } from '../../../presentation.js'
import { displayDate, useWorkspace } from '../../../stores/workspace.js'
import RecordTags from './RecordTags.vue'
/** Readonly task; navigation and tag filters never change the underlying file.
 * @type {{record:import('../../../../shared.js').NoteRecord}}
 */
defineProps({
  record: { type: Object, required: true },
})
/** Shared category filters and workspace-local calendar.
 * @type {ReturnType<typeof useWorkspace>}
 */
const store = useWorkspace()
</script>

<template>
  <article class="task-row" :class="{ completed: record.done }">
    <i class="task-row-state" :class="record.done ? icons.check : icons.circle" aria-hidden="true" />
    <div class="task-row-content">
      <h3>
        <RouterLink :id="`record-${record.id}`" class="task-row-open" :to="{ name: 'record', params: { id: record.id } }">
          <span class="sr-only">{{ record.done ? '已完成：' : '未完成：' }}</span><span class="record-title">{{ titleOf(record) }}</span>
        </RouterLink>
      </h3>
      <RecordTags v-if="record.tags.length" :tags="record.tags" :active-tags="store.selectedTags" @select="store.applyTag" />
      <p v-if="record.archiveStatus === 'error'" class="error-text" role="status">归档失败 · 打开查看原因</p>
      <p v-else-if="!record.sourceAvailable && !record.archivePath" class="error-text" role="status">源文件不可用</p>
    </div>
    <span v-if="record.done" class="task-row-date">{{ record.completedAt ? `完成 ${displayDate(record.completedAt, store.zone)}` : '完成时间未记录' }}</span>
    <span v-else-if="record.due" class="task-row-date" :class="{ 'error-text': record.due < store.today }">截止 {{ displayDate(record.due, store.zone) }}</span>
  </article>
</template>
