<script setup>
import { onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { pendingReads } from '../api/modules/setting.api.js'
import SettingReadStatus from './SettingReadStatus.vue'
import { tabs } from './tabs.js'

/** Desktop always shows navigation; on narrow screens leave space for the active form.
 * @type {import('vue').Ref<boolean>} */
const expanded = ref(false)
/** Keep focus out of the hidden navigation after selecting another form.
 * @type {import('vue').TemplateRef<HTMLElement>} */
const content = useTemplateRef('content')
/** A confirmed navigation also covers keyboard history traversal.
 * @type {import('vue-router').RouteLocationNormalizedLoaded} */
const route = useRoute()
/** Release the outgoing panel's reads before the next panel can request the same endpoint.
 * @returns {void}
 */
function cancelReads() {
  for (/** One independent form or report.
   * @type {import('../api/modules/setting.api.js').SettingRead} */ const read of pendingReads.values())
    read.cancel()
}
watch(() => route.path, cancelReads, { flush: 'sync' })
onBeforeUnmount(cancelReads)
watch(/** Observe actual page changes, not clicks that open another tab.
 * @returns {string} Active settings path.
 */ () => route.path, /** Reveal the start of the new form.
 * @returns {void}
 */ () => {
  expanded.value = false
  content.value?.focus()
}, { flush: 'post' })
</script>

<template>
  <header class="setting-bar">
    <strong>懒记</strong> <span>设置中心</span>
    <button type="button" aria-controls="setting-nav" :aria-expanded="expanded" @click="expanded = !expanded">
      {{ expanded ? '收起分组' : '设置分组' }}
    </button>
  </header>
  <div class="setting-shell">
    <nav id="setting-nav" aria-label="设置分组" :class="{ expanded }">
      <RouterLink v-for="tab in tabs" :key="tab.path" :to="tab.path">{{ tab.name }}</RouterLink>
    </nav>
    <main ref="content" tabindex="-1">
      <div class="pending-reads">
        <SettingReadStatus v-for="[path, read] in pendingReads" :key="read.key" :path="path" @cancel="read.cancel" @retry="read.retry" />
      </div>
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
.pending-reads { position: sticky; top: 0; z-index: 800; }
</style>
