<script setup>
import { tabs } from './tabs.js'
</script>

<template>
  <header class="setting-bar"><strong>懒记</strong> <span>设置中心</span></header>
  <div class="setting-shell">
    <nav aria-label="设置分组">
      <RouterLink v-for="tab in tabs" :key="tab.path" :to="tab.path">{{ tab.name }}</RouterLink>
    </nav>
    <main><RouterView /></main>
  </div>
</template>
