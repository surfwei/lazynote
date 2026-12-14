<script setup>
import { publication, recordRoute } from '../../../publication.js'
import { inject, useId } from 'vue'
import BaseIcon from '../../../components/base/BaseIcon.vue'
import { displayDate, useWorkspace } from '../../../stores/workspace.js'
import { titleOf } from '../../../titles.js'
import SearchMatch from './SearchMatch.vue'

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
          <BaseIcon name="next" /><span>{{ entry.name }}</span>
        </button>
        <NoteDirectory
          v-show="!store.closedFolders.has(entry.path)"
          :id="`${id}-${index}`"
          :entries="entry.children"
          :depth="props.depth + 1"
        />
      </template>
      <RouterLink v-else :id="`record-${entry.record.id}`" :to="recordRoute(entry.record.id)" :title="entry.path" @click.left.exact="startReading">
        <BaseIcon name="article" />
        <div class="document">
          <span>{{ titleOf(entry.record) }}</span>
          <small v-if="!publication && entry.name.replace(/\.md$/i, '') !== entry.record.title">{{ entry.name }}</small>
          <SearchMatch v-if="store.query.trim()" :record="entry.record" />
        </div>
        <time v-if="entry.record.date" :datetime="entry.record.date">{{ displayDate(entry.record.date, store.zone) }}</time>
      </RouterLink>
    </li>
  </ul>
</template>

<style scoped>
.directory { background: var(--paper); font-size: .875rem; }
.nested { margin-inline-start: 1.5rem; border-inline-start: 1px solid var(--rule); }
button, a {
  display: grid;
  grid-template-columns: 1rem minmax(0, 1fr);
  align-items: center;
  gap: .25rem .75rem;
  inline-size: 100%;
  min-block-size: var(--row-height);
  padding: calc(.5 * var(--space)) 1rem;
  border-block-end: 1px solid var(--rule);
  overflow-wrap: anywhere;
  text-align: start;
}
button { background: var(--paper-inset); font-weight: 600; }
button[aria-expanded="true"] i { transform: rotate(90deg); }
a { grid-template-columns: 1rem minmax(0, 1fr) auto; }
a i { color: var(--muted); }
.document > span { color: var(--accent); font-size: 1rem; }
a:hover .document > span { text-decoration: underline; }
button:hover, a:hover { background: var(--accent-wash); }
button:focus-visible, a:focus-visible { outline-offset: -2px; }
small, time { display: block; color: var(--muted); font: .8125rem/1.5 var(--mono); }
@media (max-width: 42rem) {
  .nested { margin-inline-start: .75rem; }
  button, a { padding-inline: .75rem; column-gap: .5rem; }
  a { grid-template-columns: 1rem minmax(0, 1fr); align-items: baseline; }
  time { grid-column: 2; }
}
</style>
