<script setup>
import { provide, useTemplateRef } from 'vue'
import BaseIcon from './components/base/BaseIcon.vue'
import WorkspaceSearch from './features/workspace/components/WorkspaceSearch.vue'
import { homeRoute, isPublic } from './public-mode.js'
import { useWorkspace } from './stores/workspace.js'
/** Share file refresh and error feedback across the fixed layout and reader.
 * @type {ReturnType<typeof useWorkspace>}
 */
const store = useWorkspace()
/** Share the one dialog with the home page without putting private queries in the URL.
 * @type {import('vue').TemplateRef<InstanceType<typeof WorkspaceSearch>>} */
const search = useTemplateRef('search')

/** Open the workspace-wide search, optionally starting with a home page query.
 * @param {string} [query] Initial search text.
 * @returns {void}
 */
function openSearch(query = '') {
  search.value?.open(query)
}
if (!isPublic)
  provide('openSearch', openSearch)
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <RouterLink class="brand" :to="{ name: homeRoute }" aria-label="懒记首页">懒记<span>.</span></RouterLink>
      <div class="header-actions">
        <button
          v-if="!isPublic"
          type="button"
          class="search-trigger"
          aria-label="全局搜索"
          aria-haspopup="dialog"
          aria-keyshortcuts="Meta+k Control+k"
          @click="openSearch()"
        >
          <BaseIcon name="search" />
          全局搜索
          <kbd aria-hidden="true">⌘ K</kbd>
        </button>
        <span class="readonly-label">只读</span>
        <button
          class="icon-button"
          :disabled="store.loading"
          :aria-label="isPublic ? '刷新公开内容' : (store.loading ? '正在刷新文件' : '刷新文件')"
          @click="store.refresh"
        >
          <BaseIcon name="refresh" :class="{ spinning: store.loading }" />
        </button>
      </div>
    </header>
    <WorkspaceSearch v-if="!isPublic" ref="search" />
    <main id="workspace" data-scroll-root class="main-workspace" tabindex="0" aria-label="笔记内容">
      <RouterView />
    </main>
    <div
      v-if="store.toast"
      class="toast"
      role="alert"
      aria-live="assertive"
    >
      <span>{{ store.toast }}</span>
      <button class="icon-button" aria-label="关闭错误提示" @click="store.toast = ''">
        <BaseIcon name="close" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.search-trigger { display: inline-flex; align-items: center; gap: 8px; min-block-size: 44px; padding-inline: 8px; font-size: 1rem; }
.search-trigger:hover { background: #393939; }
.search-trigger kbd { font-size: .875rem; color: #c6c6c6; }
@media (width < 480px) {
  .search-trigger kbd { display: none; }
  .header-actions { gap: 8px; }
}
@media (width < 22rem) {
  .readonly-label { display: none; }
}
</style>
