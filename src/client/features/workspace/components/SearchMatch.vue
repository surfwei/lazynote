<script setup>
import { computed } from 'vue'
import { searchRecords, searchSnippet } from '../../../search.js'
import { useWorkspace } from '../../../stores/workspace.js'

/** Only the visible page needs an excerpt, not the complete search corpus.
 * @type {{record:import('../../../../shared.js').NoteRecord}} */
const props = defineProps({ record: { type: Object, required: true } })
/** The list query is independent of global search and topic navigation.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Render plain text, never source Markdown or an HTML replacement.
 * @type {import('vue').ComputedRef<ReturnType<typeof searchSnippet>|undefined>} */
const snippet = computed(visibleMatch)

/** Show the literal match with the same text boundaries as global results.
 * @returns {ReturnType<typeof searchSnippet>|undefined} Hit on the current result.
 */
function visibleMatch() {
  /** Original case and Unicode offsets from the shared matcher.
   * @type {import('../../../search.js').SearchMatch|undefined} */
  const [hit] = searchRecords([props.record], store.query)
  return hit && searchSnippet(hit, 32)
}
</script>

<template>
  <span v-if="snippet" class="match">{{ snippet.before }}<mark>{{ snippet.match }}</mark>{{ snippet.after }}</span>
</template>

<style scoped>
.match { display: block; margin-block-start: .375rem; font-size: .875rem; font-weight: 400; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; }
mark { background: #fddc69; color: #161616; }
</style>
