<script setup>
import { computed } from 'vue'
import { relatedRecords } from '../../../../topics.js'
import { kinds, titleOf } from '../../../presentation.js'
import { useWorkspace } from '../../../stores/workspace.js'
import TopicLinks from './TopicLinks.vue'

/** Resolve suggestions against the same read-only snapshot as the current reader.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Group recommendations independently of the active list and its filters.
 * @type {import('vue').ComputedRef<ReturnType<typeof relatedRecords>>} */
const groups = computed(recommendations)

/** Recalculate after switching articles or refreshing the workspace.
 * @returns {ReturnType<typeof relatedRecords>} Nonempty recommendation groups.
 */
function recommendations() {
  return store.selected ? relatedRecords(store.records, store.selected) : []
}
</script>

<template>
  <div v-if="store.selected && (store.selected.tags.length || groups.length)" class="discovery">
    <TopicLinks heading="查看主题" :tags="store.selected.tags" />
    <nav v-if="groups.length" aria-labelledby="related-title">
      <h2 id="related-title">相关内容</h2>
      <section v-for="group in groups" :key="group.kind">
        <h3>{{ kinds[group.kind].label }}</h3>
        <ul>
          <li v-for="record in group.records.slice(0, 3)" :key="record.id">
            <RouterLink :to="{ name: 'record', params: { id: record.id } }">
              {{ titleOf(record) }}<small v-if="record.kind === 'article' && !record.archivePath">草稿</small>
            </RouterLink>
          </li>
        </ul>
      </section>
    </nav>
  </div>
</template>

<style scoped>
.discovery { margin-block-start: 2rem; }
h2 { margin: 0; font-size: 1.125rem; font-weight: 600; }
section { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 1rem; border-block-end: 1px solid var(--rule); padding-block: 0.5rem; }
h3, a { line-height: 1.5; padding-block: 0.375rem; font-size: 1rem; }
h3 { font-weight: 400; color: var(--muted); }
ul { list-style: none; margin: 0; padding: 0; }
a { display: block; color: var(--accent); text-decoration: underline; overflow-wrap: anywhere; }
a:hover { color: var(--accent-hover); }
small { margin-inline-start: 0.5rem; color: var(--muted); font-size: 0.875rem; }
@media (pointer: coarse) { a { min-block-size: 44px; } }
</style>
