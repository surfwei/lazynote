<script setup>
import { computed } from 'vue'
import { recordRoute } from '../../../publication.js'
import { useReading } from '../../../stores/reading.js'
import { useWorkspace } from '../../../stores/workspace.js'
import { titleOf } from '../../../titles.js'

/** Only the sequence of IDs is frozen; titles still follow the latest local files.
 * @type {ReturnType<typeof useReading>} */
const reading = useReading()
/** The list must resolve records on other pages without changing list pagination.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Index the latest metadata once per snapshot, not once per row or scroll event.
 * @type {import('vue').ComputedRef<Map<string,import('../../../../shared.js').NoteRecord>>} */
const byId = computed(/** Keep references to the existing records, not copies of their bodies.
 * @returns {Map<string,import('../../../../shared.js').NoteRecord>} Current visible records.
 */ () => {
  /** The order can include a file removed since the reader opened.
   * @type {Map<string,import('../../../../shared.js').NoteRecord>} */
  const index = new Map()
  for (/** One available record.
   * @type {import('../../../../shared.js').NoteRecord} */ const record of store.records)
    index.set(record.id, record)
  return index
})
/** Let a drawer close when an entry is selected, including the current route.
 * @type {(event:'select')=>void} */
const emit = defineEmits(['select'])
</script>

<template>
  <ol>
    <li v-for="(id, index) in reading.order" :key="id">
      <RouterLink replace :to="recordRoute(id)" @click="emit('select')">
        <span>{{ index + 1 }}</span>
        {{ byId.has(id) ? titleOf(byId.get(id)) : '记录已移除' }}
      </RouterLink>
    </li>
  </ol>
</template>

<style scoped>
a { display: flex; align-items: baseline; gap: .75rem; border-inline-start: 3px solid transparent; padding: .75rem 1rem .75rem .5rem; color: var(--muted); overflow-wrap: anywhere; line-height: 1.5; }
a:hover { color: var(--ink); background: var(--paper-inset); }
a[aria-current] { color: var(--ink); background: var(--accent-wash); font-weight: 600; border-inline-start-color: var(--accent-rule); }
a:focus-visible { outline-offset: -2px; }
span { flex: none; min-inline-size: 2ch; color: var(--muted); font: .875rem/1.5 var(--mono); text-align: end; }
</style>
