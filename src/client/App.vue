<script setup>
import BaseIcon from './components/base/BaseIcon.vue'
import { homeRoute, isPublic } from './public-mode.js'
import { useWorkspace } from './stores/workspace.js'
/** Share file refresh and error feedback across the fixed layout and reader.
 * @type {ReturnType<typeof useWorkspace>}
 */
const store = useWorkspace()
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <RouterLink class="brand" :to="{ name: homeRoute }" aria-label="懒记首页">懒记<span>.</span></RouterLink>
      <div class="header-actions">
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
