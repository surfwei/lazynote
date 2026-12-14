<script setup>
import { topicRoute } from '../../../publication.js'
import { computed } from 'vue'
import { frequentTopics } from '../../../../topics.js'
import { useWorkspace } from '../../../stores/workspace.js'

/** An explicit list shows this record's or a neighboring topic's labels; otherwise show frequent topics.
 * @type {Readonly<{heading:string,tags?:string[]}>} */
const props = defineProps({
  heading: { type: String, required: true },
  tags: { type: Array, default: undefined },
})
/** Frequency never changes when the reader filters one list or turns its page.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Only workspace-wide frequencies include a count.
 * @type {import('vue').ComputedRef<{name:string,count?:number}[]>} */
const topics = computed(visibleTopics)

/** Keep authored labels intact and limit only the automatically selected shortcuts.
 * @returns {{name:string,count?:number}[]} Topic destinations, not filter buttons.
 */
function visibleTopics() {
  return props.tags ? props.tags.map(name => ({ name })) : frequentTopics(store.records).slice(0, 6)
}
</script>

<template>
  <nav v-if="topics.length" aria-labelledby="topics-heading">
    <h2 id="topics-heading">{{ heading }}</h2>
    <ul>
      <li v-for="topic in topics" :key="topic.name">
        <RouterLink :id="`topic-${encodeURIComponent(topic.name)}`" :to="topicRoute(topic.name)">
          <span>{{ topic.name }}</span>
          <small v-if="topic.count">{{ topic.count }}<span class="sr-only"> 条</span></small>
        </RouterLink>
      </li>
    </ul>
  </nav>
</template>

<style scoped>
nav, ul, a { display: flex; align-items: center; }
nav, ul { flex-wrap: wrap; gap: 0 1rem; }
nav { margin-block-end: 1rem; border-block: 1px solid var(--rule); padding-block: 0.375rem; font-size: 0.875rem; }
h2 { margin: 0; font-size: inherit; font-weight: 600; }
ul { margin: 0; padding: 0; list-style: none; }
ul, li { min-inline-size: 0; }
a { min-block-size: 2rem; min-inline-size: 24px; gap: 0.375rem; color: var(--accent); overflow-wrap: anywhere; text-decoration: none; }
a:hover { color: var(--accent-hover); }
a > span { text-decoration: underline; }
small { color: var(--muted); font: 14px var(--mono); }
@media (pointer: coarse) { a { min-block-size: 44px; } }
</style>
