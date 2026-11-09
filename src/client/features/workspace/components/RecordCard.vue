<script setup>
import BaseIcon from '../../../components/base/BaseIcon.vue'
import { excerpt, kinds, titleOf } from '../../../presentation.js'
import { displayDate, useWorkspace } from '../../../stores/workspace.js'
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
/** Open the independent reader at this stable record identity.
 * @returns {void}
 */
function open() {
  store.selectedId = props.record.id
}
</script>

<template>
  <article class="record-card" :class="{ completed: record.kind === 'task' && record.done }">
    <div class="record-topline">
      <span class="record-kind"><i
        class="inline-block shrink-0 text-sm"
        :class="kinds[record.kind].icon"
        aria-hidden="true"
      />{{ kinds[record.kind].label }}</span><time :datetime="record.date">{{ displayDate(record.date, store.zone) }}</time>
    </div>
    <h2>
      <button class="record-open" type="button" aria-haspopup="dialog" @click="open">
        <span class="record-title">{{ titleOf(record) }}</span><span class="sr-only">，打开全文阅读</span>
      </button>
    </h2>
    <p class="record-excerpt">
      {{ excerpt(record) }}
    </p>
    <div v-if="record.kind === 'task'" class="record-task-meta">
      <span><BaseIcon :name="record.done ? 'check' : 'circle'" />{{
        record.done ? "已完成" : "未完成"
      }}</span><span v-if="record.due">截止 {{ displayDate(record.due, store.zone) }}</span>
    </div>
    <div class="record-tags">
      <button
        v-for="value in record.tags.slice(0, 3)"
        :key="value"
        class="tag z-10"
        :aria-label="`筛选标签：${value}`"
        @click="store.applyTag(value)"
      >
        #{{ value }}
      </button><span v-if="record.tags.length > 3">+{{ record.tags.length - 3 }}</span>
    </div>
    <footer class="record-bottom">
      <span class="record-source" :title="record.source">{{
        record.sourceAvailable ? record.source : "源文件不可用"
      }}</span><span :class="{ 'error-text': record.tagStatus === 'error' }">{{
        record.tagStatus === "tagged" ? "已打标签" : record.tagStatus === "error" ? "打标签失败" : "待打标签"
      }}</span><span :class="{ 'error-text': record.archiveStatus === 'error' }">{{
        record.archiveStatus === "archived" ? "已归档" : record.archiveStatus === "error" ? "归档失败" : "待归档"
      }}</span>
    </footer>
  </article>
</template>
