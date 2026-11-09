import { defineStore } from 'pinia'
import { ref } from 'vue'
/**
 * Share recoverable API error notifications without coupling transport to a business view.
 * @type {ReturnType<typeof defineStore>}
 */
const useErrors = defineStore('errors', createErrors)
/**
 * Create the application-wide error notification surface.
 * @returns {{toast:import('vue').Ref<string>,report:(failure:Error)=>void}} Shared feedback.
 */
function createErrors() {
  /**
   * Retain the latest normalized API error until the user dismisses it.
   * @type {import('vue').Ref<string>}
   */
  const toast = ref('')
  /**
   * Announce a genuine API failure once, without treating cancellation as failure.
   * @param {Error} failure Normalized service failure.
   * @returns {void} No return value.
   */
  function report(failure) {
    toast.value = failure.message
    console.error('[LazyNote]', failure)
  }
  return { toast, report }
}
export { useErrors }
