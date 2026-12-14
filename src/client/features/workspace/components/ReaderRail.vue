<script setup>
import { onMounted, useTemplateRef, watch } from 'vue'
import BaseIcon from '../../../components/base/BaseIcon.vue'

/** Keep one navigation tree, presented as either an inline rail or a modal drawer.
 * @type {Readonly<{label:string,drawer:boolean,current:string|HTMLElement|null}>} */
const props = defineProps({
  label: { type: String, required: true },
  drawer: Boolean,
  current: { type: [String, HTMLElement], default: null },
})
/** The parent owns which columns are visible.
 * @type {(event:'dismiss')=>void} */
const emit = defineEmits(['dismiss'])
/** Only the drawer needs platform modality and focus restoration.
 * @type {import('vue').TemplateRef<HTMLElement|HTMLDialogElement>} */
const surface = useTemplateRef('surface')
/** Do not scroll the article when selecting a result or tracking its current heading.
 * @type {import('vue').TemplateRef<HTMLElement>} */
const pane = useTemplateRef('pane')

/** Scroll the side panel only, and only when its current entry moved out of view.
 * @returns {void}
 */
function reveal() {
  /** Vue Router and the outline both expose the current item semantically.
   * @type {HTMLElement|null} */
  const item = pane.value.querySelector('[aria-current]')
  if (!item)
    return
  /** Visible range within this panel, excluding its fixed header.
   * @type {DOMRect} */
  const bounds = pane.value.getBoundingClientRect()
  /** Items can have wrapped labels of different heights.
   * @type {DOMRect} */
  const box = item.getBoundingClientRect()
  if (box.top < bounds.top || box.bottom > bounds.bottom)
    pane.value.scrollTop += box.top - bounds.top - Math.max(0, (bounds.height - box.height) / 2)
}

/** Close natively before moving keyboard focus back into the article.
 * @returns {void}
 */
function dismiss() {
  if (surface.value instanceof HTMLDialogElement)
    surface.value.close()
  emit('dismiss')
}
onMounted(/** Native Escape and tab containment are scoped to the drawer, not the desktop aside.
 * @returns {void}
 */ () => {
  if (surface.value instanceof HTMLDialogElement)
    surface.value.showModal()
  reveal()
})
watch(() => props.current, reveal, { flush: 'post' })
</script>

<template>
  <component
    :is="drawer ? 'dialog' : 'aside'" ref="surface" class="rail" :aria-label="label"
    @click.self="drawer && dismiss()" @cancel="emit('dismiss')"
  >
    <div class="rail-content">
      <header>
        <h2>{{ label }}</h2>
        <slot name="count" />
        <button type="button" class="icon-button" :aria-label="`收起${label}`" @click="dismiss">
          <BaseIcon name="close" />
        </button>
      </header>
      <nav ref="pane" :aria-label="label">
        <slot :dismiss="dismiss" />
      </nav>
    </div>
  </component>
</template>

<style scoped>
.rail { min-inline-size: 0; background: var(--canvas); color: var(--ink); font-size: .875rem; }
aside { position: sticky; inset-block-start: var(--toolbar-height); block-size: calc(100dvh - var(--header-height) - var(--toolbar-height)); align-self: start; }
.results { inline-size: clamp(15rem, 20vw, 20rem); border-inline-end: 1px solid var(--rule); }
.outline { inline-size: clamp(13rem, 17vw, 17rem); background: var(--paper); }
.rail-content { display: grid; grid-template-rows: auto minmax(0, 1fr); block-size: 100%; }
header { display: flex; align-items: center; gap: .75rem; min-block-size: 3.5rem; padding-inline: 1rem .375rem; }
h2 { font-weight: 600; }
.icon-button { margin-inline-start: auto; color: var(--muted); }
nav { overflow-y: auto; overscroll-behavior: contain; padding-block-end: 1.5rem; }
dialog.rail { position: fixed; inset: 0; margin: 0; inline-size: min(22rem, 90vw); max-inline-size: none; block-size: 100dvh; max-block-size: none; padding: 0; overflow: visible; border: 0; }
dialog.outline { margin-inline-start: auto; }
dialog::backdrop { background: rgb(0 0 0 / 48%); }
</style>
