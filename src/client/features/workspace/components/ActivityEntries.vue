<script setup>
import BaseIcon from '../../../components/base/BaseIcon.vue'
import { kinds } from '../../../presentation.js'
import { useReading } from '../../../stores/reading.js'
import { displayDate, useWorkspace } from '../../../stores/workspace.js'
import { titleOf } from '../../../titles.js'

/** Overview tiles and the history list show the same record using different event dates.
 * @type {Readonly<{section:'reading'|'added'|'recent',rows:import('../../../stores/home.js').RecentRead[]}>} */
const props = defineProps({
  section: { type: String, required: true },
  rows: { type: Array, required: true },
})
/** Format both first-seen timestamps and local reading days in the workspace zone.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** A visit follows only the group from which it was opened.
 * @type {ReturnType<typeof useReading>} */
const reading = useReading()

/** Freeze display order before opening a record changes its position in recent history.
 * @returns {void}
 */
function startReading() {
  reading.start(props.rows.map(/** Retain identities, not titles or bodies.
   * @param {import('../../../stores/home.js').RecentRead} row Displayed activity.
   * @returns {string} Reading destination.
   */ row => row.record.id))
}
</script>

<template>
  <ol :class="section">
    <li v-for="{ record, day, progress } in rows" :key="record.id">
      <RouterLink
        :id="`home-${section}-${record.id}`"
        data-home-entry
        :to="{ name: 'record', params: { id: record.id } }"
        @click.left.exact="startReading"
      >
        <span class="kind">
          <BaseIcon :name="record.kind" />
          {{ record.kind === 'article' && !record.archivePath ? '博客草稿' : kinds[record.kind].label }}
        </span>
        <span class="title">{{ titleOf(record) }}</span>
        <time :datetime="day">{{ displayDate(day, store.zone) }}</time>
        <span v-if="progress != null" class="progress">
          <progress :value="progress" max="100" aria-hidden="true" />
          <span><span class="sr-only">阅读进度 </span>{{ progress }}%</span>
        </span>
      </RouterLink>
    </li>
  </ol>
</template>

<style scoped>
ol { container-type: inline-size; }
li { background: var(--paper); min-inline-size: 0; }
li + li { border-block-start: 1px solid var(--rule); }
a {
  display: grid;
  grid-template-columns: 5.75rem minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.5rem 1rem;
  min-block-size: calc(2.5rem + var(--space));
  padding: calc(.625 * var(--space)) 1rem;
  overflow-wrap: anywhere;
}
a:is(:hover, :focus-visible) { background: var(--accent-wash); outline-offset: -2px; }
a:is(:hover, :focus-visible) .title { color: var(--accent); text-decoration: underline; }
.kind, time, .progress { color: var(--muted); font-size: .875rem; }
.kind, .progress { display: flex; align-items: center; gap: .5rem; }
time, .progress { justify-self: end; font-family: var(--mono); }
.progress { grid-column: 3; grid-row: 1; inline-size: 9rem; }
progress { flex: 1; min-inline-size: 0; block-size: 4px; appearance: none; background: var(--paper-inset); }
progress::-webkit-progress-bar { background: var(--paper-inset); }
progress::-webkit-progress-value { background: var(--accent-rule); }
progress::-moz-progress-bar { background: var(--accent-rule); }
.recent a { grid-template-columns: 5.75rem minmax(0, 1fr) 9rem auto; }
.recent time { grid-column: 4; }
.reading { display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); gap: var(--space); }
.reading li { border: none; }
.reading a {
  height: 100%;
  padding: var(--space) 1rem;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-rows: auto 1fr auto;
  align-items: start;
  gap: .75rem;
  border-block-start: 2px solid var(--accent-rule);
}
.reading .title { grid-column: 1 / -1; font-size: 1.125rem; font-weight: 600; }
.reading time { grid-column: 2; grid-row: 1; }
.reading .progress { grid-column: 1 / -1; grid-row: 3; inline-size: 100%; }
@container (inline-size < 42rem) {
  .recent a, .added a { grid-template-columns: minmax(0, 1fr) auto; }
  .recent time, .added time { grid-column: 2; grid-row: 1; }
  .title, .progress { grid-column: 1 / -1; grid-row: auto; }
  .progress { inline-size: 100%; }
}
@container workbench (inline-size < 51rem) {
  .reading { grid-template-columns: minmax(0, 1fr); }
  .reading a { gap: .5rem; }
}
</style>
