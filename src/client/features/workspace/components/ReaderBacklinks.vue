<script setup>
import { titleOf } from '../../../titles.js'
import { publication, recordRoute } from '../../../publication.js'

/** Only sources with a confirmed reference to this document, in workspace order.
 * @type {Readonly<{records:import('../../../../shared.js').NoteRecord[]}>} */
const props = defineProps({
  records: { type: Array, required: true },
})
</script>

<template>
  <nav v-if="props.records.length" class="backlinks" aria-labelledby="backlinks-title">
    <h2 id="backlinks-title">反向链接</h2>
    <ul>
      <li v-for="record in props.records" :key="record.id">
        <RouterLink :to="recordRoute(record.id)">
          <span>{{ titleOf(record) }}</span>
          <small v-if="!publication">{{ record.archivePath || record.source }}</small>
        </RouterLink>
      </li>
    </ul>
  </nav>
</template>

<style scoped>
.backlinks { margin-block-start: 2rem; padding-block-start: 1rem; border-block-start: 1px solid var(--rule); }
h2 { margin: 0 0 0.5rem; font-size: 1.125rem; font-weight: 600; }
ul { list-style: none; padding: 0; margin: 0; }
a { display: grid; gap: 0.25rem; padding-block: 0.5rem; overflow-wrap: anywhere; color: var(--accent); text-decoration: none; }
a:hover { color: var(--accent-hover); }
span { text-decoration: underline; text-underline-offset: 0.15em; }
small { color: var(--muted); font: 0.875rem/1.5 var(--mono); }
</style>
