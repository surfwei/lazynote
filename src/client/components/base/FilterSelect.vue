<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import BaseIcon from './BaseIcon.vue'
/** Options are presentation-only values from the existing category filters.
 * @type {{modelValue:string,label:string,options:{value:string,label:string}[]}}
 */
const props = defineProps({
  modelValue: { type: String, default: '' },
  label: { type: String, required: true },
  options: { type: Array, required: true },
})
/** Selection updates only the existing in-memory filter.
 * @type {(event:'update:modelValue',value:string)=>void}
 */
const emit = defineEmits(['update:modelValue'])
/** Unique listbox association per filter instance.
 * @type {string} */
const id = useId()
/** Opening control and top-layer panel.
 * @type {import('vue').Ref<HTMLButtonElement|null>} */
const trigger = ref(null)
/** Top-layer listbox with native outside-click dismissal.
 * @type {import('vue').Ref<HTMLElement|null>} */
const panel = ref(null)
/** Reflect native popover state in the trigger.
 * @type {import('vue').Ref<boolean>} */
const opened = ref(false)
/** Selected label remains derived from the current category options.
 * @type {import('vue').ComputedRef<string>} */
const selected = computed(/** Read the selected option label.
 * @returns {string} Current label or the filter name.
 */ () => props.options.find(/** Match the retained filter value.
 * @param {{value:string,label:string}} option Available option.
 * @returns {boolean} Whether selected.
 */ option => option.value === props.modelValue)?.label || props.label)
/** Close without changing the current filter.
 * @param {boolean} [restore] Return keyboard focus to the trigger.
 * @returns {void} */
function close(restore = false) {
  panel.value?.hidePopover()
  if (restore)
    trigger.value?.focus()
}
/** Keep anchored panels from remaining behind after scrolling or resizing.
 * @param {Event} event Viewport or scroll event.
 * @returns {void} */
function dismiss(event) {
  if (event.target instanceof Node && panel.value?.contains(event.target))
    return
  close()
}
/** Focus one option, wrapping arrow navigation at list boundaries.
 * @param {number} index Requested option index.
 * @returns {void} */
function focusOption(index) {
  /** Rendered options in navigation order.
   * @type {NodeListOf<HTMLButtonElement>|undefined} */
  const options = panel.value?.querySelectorAll('button')
  if (options?.length)
    options[(index + options.length) % options.length].focus()
}
/** Position the popover within the viewport and focus the retained selection.
 * @returns {Promise<void>} Resolves once the option receives focus.
 */
async function open() {
  if (!panel.value || !trigger.value)
    return
  /** Anchor bounds in viewport coordinates.
   * @type {DOMRect} */
  const rect = trigger.value.getBoundingClientRect()
  /** Panel width bounded by the viewport.
   * @type {number} */
  const width = Math.min(Math.max(rect.width, 200), window.innerWidth - 16)
  /** Available space beneath the trigger.
   * @type {number} */
  const below = window.innerHeight - rect.bottom - 14
  /** Available space above the trigger.
   * @type {number} */
  const above = rect.top - 14
  /** Scrollable panel height.
   * @type {number} */
  const height = Math.min(300, Math.max(below, above))
  Object.assign(panel.value.style, {
    width: `${width}px`,
    left: `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`,
    top: `${below >= Math.min(300, panel.value.scrollHeight || 300) || below >= above ? rect.bottom + 6 : Math.max(8, rect.top - height - 6)}px`,
    maxHeight: `${height}px`,
  })
  panel.value.showPopover()
  await nextTick()
  focusOption(Math.max(0, props.options.findIndex(/** Locate the retained selection.
   * @param {{value:string,label:string}} option Available option.
   * @returns {boolean} Whether selected.
   */ option => option.value === props.modelValue)))
}
/** Toggle from the filter trigger without submitting any form.
 * @returns {void} */
function toggle() {
  if (panel.value?.matches(':popover-open'))
    close()
  else
    void open()
}
/** Commit a selected option, close, and restore focus.
 * @param {string} value Option value.
 * @returns {void} */
function choose(value) {
  emit('update:modelValue', value)
  close(true)
}
/** Preserve familiar listbox arrow, boundary, escape and tab navigation.
 * @param {KeyboardEvent} event Panel keyboard event.
 * @returns {void} */
function onKeydown(event) {
  /** Focused option position.
   * @type {number} */
  const index = Array.from(panel.value?.querySelectorAll('button') || []).indexOf(/** @type {HTMLButtonElement} */ (document.activeElement))
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault()
    focusOption(event.key === 'Home' ? 0 : event.key === 'End' ? props.options.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1))
  }
  else if (event.key === 'Escape') {
    event.preventDefault()
    close(true)
  }
  else if (event.key === 'Tab') {
    close(true)
  }
}
/** Synchronize native dismissal with accessible expanded state.
 * @param {Event} event Native toggle event.
 * @returns {void} */
function onToggle(event) {
  opened.value = (/** @type {ToggleEvent} */ (event)).newState === 'open'
}
/** Install viewport dismissal only while this filter is mounted.
 * @returns {void} */
function mount() {
  window.addEventListener('resize', dismiss)
  window.addEventListener('scroll', dismiss, true)
}
/** Remove listeners when switching away from the filter surface.
 * @returns {void} */
function dispose() {
  window.removeEventListener('resize', dismiss)
  window.removeEventListener('scroll', dismiss, true)
}
onMounted(mount)
onBeforeUnmount(dispose)
</script>

<template>
  <div class="source-filter">
    <button ref="trigger" class="filter-select-trigger" type="button" role="combobox" :aria-label="label" :aria-expanded="opened" aria-haspopup="listbox" :aria-controls="id" @click="toggle" @keydown.down.prevent="open" @keydown.up.prevent="open">
      <span>{{ selected }}</span><BaseIcon name="next" class="filter-select-chevron" />
    </button>
    <div :id="id" ref="panel" class="filter-select-panel" popover="auto" role="listbox" :aria-label="label" @toggle="onToggle" @keydown="onKeydown">
      <button v-for="option in options" :key="option.value" type="button" role="option" :aria-selected="option.value === modelValue" tabindex="-1" @click="choose(option.value)">
        <span>{{ option.label }}</span><span aria-hidden="true">{{ option.value === modelValue ? '✓' : '' }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.filter-select-trigger { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; min-height: var(--row-height); border-bottom: 1px solid var(--muted); padding: 0 8px; background: var(--paper); font-size: .875rem; text-align: left; }
.filter-select-trigger > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.filter-select-trigger[aria-expanded="true"] { border-color: var(--accent-rule); }
.filter-select-chevron { color: var(--muted); transform: rotate(90deg); }
.filter-select-trigger[aria-expanded="true"] .filter-select-chevron { transform: rotate(-90deg); color: var(--accent); }
.filter-select-panel { position: fixed; inset: auto; margin: 0; overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--rule); background: var(--paper); color: var(--ink); font: inherit; box-shadow: var(--overlay-shadow); }
.filter-select-panel button { display: flex; justify-content: space-between; align-items: center; gap: 12px; width: 100%; min-height: var(--row-height); padding: .375rem .75rem; text-align: left; font-size: .875rem; }
.filter-select-panel button > span:first-child { min-width: 0; overflow-wrap: anywhere; }
.filter-select-panel button:hover { background: var(--paper-inset); }
.filter-select-panel button[aria-selected="true"] { color: var(--accent-hover); background: var(--accent-wash); }
.filter-select-panel button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
</style>
