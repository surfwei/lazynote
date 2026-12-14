<script setup>
import { ref, useTemplateRef, watch } from 'vue'
import { useRoute } from 'vue-router'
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
    <main ref="content" tabindex="-1"><RouterView /></main>
  </div>
</template>
