<script setup>
/** Preserve the actual hierarchy even when two headings have the same label.
 * @type {Readonly<{sections:import('../reader-outline.js').Section[],active:HTMLElement|null}>} */
const props = defineProps({
  sections: { type: Array, required: true },
  active: { type: HTMLElement, default: null },
})
/** The root reader, not a nested list, owns article scrolling and focus.
 * @type {(event:'select',element:HTMLElement)=>void} */
const emit = defineEmits(['select'])
</script>

<template>
  <ol>
    <li v-for="(section, index) in props.sections" :key="index">
      <button
        type="button"
        :aria-current="section.element === active ? 'location' : undefined"
        @click="emit('select', section.element)"
      >
        {{ section.label }}
      </button>
      <ReaderOutline
        v-if="section.children.length" :sections="section.children" :active="active"
        @select="emit('select', $event)"
      />
    </li>
  </ol>
</template>

<style scoped>
ol { margin-inline-start: 1rem; }
li > ol { margin-inline-start: .75rem; }
button { display: block; inline-size: 100%; padding: .5rem 1rem .5rem .75rem; text-align: start; overflow-wrap: anywhere; border-inline-start: 2px solid var(--rule); color: var(--muted); line-height: 1.5; }
button:hover { background: var(--canvas); color: var(--ink); }
button[aria-current] { border-inline-start-color: var(--accent-rule); color: var(--accent); font-weight: 600; }
button:focus-visible { outline-offset: -2px; }
@media (pointer: coarse) { button { min-block-size: 44px; } }
</style>
