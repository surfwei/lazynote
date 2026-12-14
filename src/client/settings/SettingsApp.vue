<script setup>
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { tabs } from './tabs.js'

/** The active destination stays visible on the collapsed switcher.
 * @type {import('vue-router').RouteLocationNormalizedLoaded} */
const route = useRoute()
/** The desktop sidebar remains visible regardless of this narrow-screen preference.
 * @type {import('vue').Ref<boolean>} */
const expanded = ref(false)
/** Move keyboard focus past the collapsed menu after navigation.
 * @type {import('vue').Ref<HTMLElement|null>} */
const panel = ref(null)
watch(route, /** Wait until the new panel is mounted.
 * @returns {void} Closes the compact navigation and focuses the panel.
 */ () => {
  expanded.value = false
  panel.value?.focus({ preventScroll: true })
  window.scrollTo(0, 0)
}, { flush: 'post' })
</script>

<template>
  <header class="setting-bar"><strong>懒记</strong> <span>设置中心</span></header>
  <div class="setting-shell">
    <button type="button" class="setting-switcher" :aria-expanded="expanded" aria-controls="setting-nav" @click="expanded = !expanded">
      设置分组 · {{ route.name }} <span>{{ expanded ? '收起' : '展开' }}</span>
    </button>
    <nav id="setting-nav" :class="{ expanded }" aria-label="设置分组">
      <RouterLink v-for="tab in tabs" :key="tab.path" :to="tab.path">{{ tab.name }}</RouterLink>
    </nav>
    <main ref="panel" tabindex="-1"><RouterView /></main>
  </div>
</template>
