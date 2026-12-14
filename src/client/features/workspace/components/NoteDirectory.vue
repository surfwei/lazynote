<script setup>
import { inject, useId } from 'vue'
import BaseIcon from '../../../components/base/BaseIcon.vue'
import { titleOf } from '../../../presentation.js'
import { displayDate, useWorkspace } from '../../../stores/workspace.js'

/** The current page supplies the ordered contents of one directory.
 * @type {{entries:import('../../../types.js').NoteEntry[],depth:number}} */
const props = defineProps({
  entries: { type: Array, required: true },
  depth: { type: Number, default: 0 },
})
/** Restore closed folders when returning from reading or the card view.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Directory links use the list's complete, path-ordered results.
 * @type {()=>void} */
const startReading = inject('startReading')
/** A per-directory prefix keeps authored filenames out of element identifiers.
 * @type {string} */
const id = useId()

/** Toggle only this folder; nested disclosure choices survive a parent collapse.
 * @param {string} path Workspace-relative directory path.
 * @returns {void}
 */
function toggle(path) {
  if (!store.closedFolders.delete(path))
    store.closedFolders.add(path)
}
</script>

<template>
  <ul class="directory" :class="{ nested: props.depth > 0 && props.depth <= 5 }">
    <li v-for="(entry, index) in props.entries" :key="entry.path">
      <template v-if="entry.children">
        <button type="button" :aria-controls="`${id}-${index}`" :aria-expanded="!store.closedFolders.has(entry.path)" @click="toggle(entry.path)">
          <BaseIcon name="next" />{{ entry.name }}
        </button>
        <NoteDirectory
          v-show="!store.closedFolders.has(entry.path)"
          :id="`${id}-${index}`"
          :entries="entry.children"
          :depth="props.depth + 1"
        />
      </template>
      <RouterLink v-else :id="`record-${entry.record.id}`" :to="{ name: 'record', params: { id: entry.record.id } }" :title="entry.path" @click.left.exact="startReading">
        <span>{{ titleOf(entry.record) }}<small v-if="entry.name.replace(/\.md$/i, '') !== entry.record.title">{{ entry.name }}</small></span>
        <time :datetime="entry.record.date">{{ displayDate(entry.record.date, store.zone) }}</time>
      </RouterLink>
    </li>
  </ul>
</template>

<style scoped>
.directory { background: var(--paper); }
.nested { margin-inline-start: 1rem; border-inline-start: 1px solid var(--rule); }
button, a { display: flex; align-items: center; gap: 8px; inline-size: 100%; min-block-size: var(--row-height); padding: calc(.5 * var(--space)) .75rem; border-block-end: 1px solid var(--rule); overflow-wrap: anywhere; text-align: start; }
button { background: var(--paper-inset); font-weight: 600; }
button[aria-expanded="true"] i { transform: rotate(90deg); }
a { justify-content: space-between; flex-wrap: wrap; color: var(--accent); }
button:hover, a:hover { background: var(--accent-wash); }
button:focus-visible, a:focus-visible { outline-offset: -2px; }
small, time { display: block; color: var(--muted); font: .875rem/1.5 var(--mono); }
</style>
