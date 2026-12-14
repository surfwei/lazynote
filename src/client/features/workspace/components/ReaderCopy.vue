<script setup>
import { onBeforeUnmount, ref } from 'vue'
import { copyText } from '../../../clipboard.js'

/** Read long code blocks only on activation; the original text never contains button labels.
 * @type {Readonly<{label:string,text:()=>string}>} */
const props = defineProps({
  label: { type: String, required: true },
  text: { type: Function, required: true },
})
/** Feedback stays next to its control, including a visible retry instruction on denial.
 * @type {import('vue').Ref<string>} */
const message = ref('')
/** A newer click supersedes the previous result and its timeout.
 * @type {number} */
let attempt = 0
/** The confirmation expires without ever disabling a focused button.
 * @type {number|undefined} */
let timer

/** Clear the live region before a repeat operation, or when the content disappears.
 * @returns {void}
 */
function reset() {
  ++attempt
  window.clearTimeout(timer)
  message.value = ''
}

/** Copy on demand within a real user gesture.
 * @returns {Promise<void>} Completion of the browser clipboard request.
 */
async function copy() {
  reset()
  /** Ignore stale permission responses after another click or navigation.
   * @type {number} */
  const current = attempt
  /** Shared feedback for the visible label and assistive technologies.
   * @type {string} */
  const outcome = await copyText(props.text())
  if (current === attempt) {
    message.value = outcome
    timer = window.setTimeout(reset, 4000)
  }
}
onBeforeUnmount(reset)
</script>

<template>
  <span class="reader-copy">
    <button type="button" class="text-button" @click="copy">{{ label }}</button>
    <span role="status">{{ message }}</span>
  </span>
</template>

<style scoped>
.reader-copy { display: inline-flex; align-items: center; flex-wrap: wrap; column-gap: 0.5rem; color: var(--muted); font-size: 14px; line-height: 1.5; }
.reader-copy button { min-block-size: 32px; }
.reader-copy [role='status'] { font-size: 14px; overflow-wrap: anywhere; }
</style>
