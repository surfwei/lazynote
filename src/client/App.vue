<script setup>
import { onMounted, useTemplateRef, watchEffect } from 'vue'
import { useRoute } from 'vue-router'
import { publication } from './publication.js'
import { applyAppearance } from './appearance.js'
import BaseIcon from './components/base/BaseIcon.vue'
import LibraryNav from './features/workspace/components/LibraryNav.vue'
import WorkspaceSearch from './features/workspace/components/WorkspaceSearch.vue'
import { useLocalView } from './stores/local-view.js'
import { useWorkspace } from './stores/workspace.js'

/** Share one request and error state between the shell and its routes.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Browser-only controls never write to the workspace settings file.
 * @type {ReturnType<typeof useLocalView>} */
const view = useLocalView()
/** Global search remains available in reading mode.
 * @type {import('vue').TemplateRef<InstanceType<typeof WorkspaceSearch>>} */
const search = useTemplateRef('search')
/** Mobile navigation does not change the saved desktop rail width.
 * @type {import('vue').TemplateRef<HTMLDialogElement>} */
const menu = useTemplateRef('menu')
/** The same presentation settings are available from either navigation layout.
 * @type {import('vue').TemplateRef<HTMLDialogElement>} */
const appearance = useTemplateRef('appearance')

/** Apply local display controls through the existing Carbon tokens.
 * @returns {void}
 */
function updateAppearance() {
  applyAppearance({ theme: view.theme, density: view.density, fontSize: view.fontSize, lineWidth: view.readingWidth })
}
/** Return focus to the menu trigger rather than to a hidden navigation item.
 * @returns {void}
 */
function openAppearance() {
  menu.value?.close()
  appearance.value.showModal()
}
watchEffect(updateAppearance)
/** A direct public search URL opens the same search dialog as the header.
 * @type {ReturnType<typeof useRoute>} */
const route = useRoute()
onMounted(/** The dialog needs a mounted focus target.
 * @returns {void}
 */ () => {
  if (route.name === 'search')
    search.value.open()
})
</script>

<template>
  <div class="app-shell" :class="{ focused: view.focus && $route.name === 'record' }">
    <header class="app-header">
      <template v-if="$route.name !== 'record'">
        <button class="icon-button desktop-nav" :aria-expanded="!view.collapsed" :aria-label="view.collapsed ? '展开导航' : '收起导航'" :title="view.collapsed ? '展开导航' : '收起导航'" @click="view.collapsed = !view.collapsed">
          <BaseIcon :name="view.collapsed ? 'expand' : 'collapse'" />
        </button>
        <button class="icon-button mobile-nav" aria-label="打开导航" aria-haspopup="dialog" @click="menu.showModal()"><BaseIcon name="menu" /></button>
      </template>
      <RouterLink class="brand" :to="{ name: publication ? 'blogs' : 'home' }" :aria-label="`${publication?.title ?? '懒记'}首页`">{{ publication?.title ?? '懒记' }}<span>.</span></RouterLink>
      <div class="header-actions">
        <button type="button" class="search-trigger" aria-label="全局搜索" aria-haspopup="dialog" aria-keyshortcuts="Meta+k Control+k" @click="search.open()">
          <BaseIcon name="search" />全局搜索<kbd aria-hidden="true">⌘ K</kbd>
        </button>
        <button v-if="!publication" class="icon-button" :disabled="store.loading" :aria-label="store.loading ? '正在刷新文件' : '刷新文件'" title="刷新文件" @click="store.refresh">
          <BaseIcon name="refresh" :class="{ spinning: store.loading }" />
        </button>
      </div>
    </header>
    <div class="shell-body">
      <LibraryNav v-if="$route.name !== 'record'" class="desktop-nav" :collapsed="view.collapsed" @appearance="openAppearance" />
      <main id="workspace" data-scroll-root class="main-workspace" tabindex="0" aria-label="笔记内容">
        <RouterView />
      </main>
    </div>
    <WorkspaceSearch ref="search" />
    <dialog v-if="$route.name !== 'record'" ref="menu" class="nav-drawer" aria-label="导航" closedby="any">
      <header>{{ publication?.title ?? '懒记' }}<button class="icon-button" aria-label="关闭导航" autofocus @click="menu.close()"><BaseIcon name="close" /></button></header>
      <LibraryNav @navigate="menu.close()" @appearance="openAppearance" />
    </dialog>
    <dialog ref="appearance" class="appearance" aria-labelledby="appearance-title" closedby="any">
      <header><h2 id="appearance-title">外观偏好</h2><button class="icon-button" aria-label="关闭偏好" @click="appearance.close()"><BaseIcon name="close" /></button></header>
      <label>主题<select v-model="view.theme"><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></label>
      <label>列表密度<select v-model="view.density"><option value="comfortable">舒适</option><option value="compact">紧凑</option></select></label>
      <p>{{ publication ? '只在本次浏览中生效。' : '只在当前浏览器中对这个工作区生效。' }}</p>
      <button class="done" @click="appearance.close()">完成</button>
    </dialog>
    <div v-if="store.toast" class="toast" role="alert">
      <span>{{ store.toast }}</span>
      <button class="icon-button" aria-label="关闭错误提示" @click="store.toast = ''"><BaseIcon name="close" /></button>
    </div>
  </div>
</template>

<style scoped>
.focused { --header-height: 0px; }
.focused .app-header { visibility: hidden; }
.shell-body { display: flex; min-block-size: 0; }
.shell-body > main { min-inline-size: 0; flex: 1; }
.app-header { padding-inline: 0; justify-content: start; }
.app-header .icon-button { inline-size: 3.5rem; block-size: 100%; font-size: 1.125rem; }
.brand { padding-inline: 1rem; min-inline-size: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.icon-button + .brand { border-inline-start: 1px solid #393939; }
.header-actions { margin-inline-start: auto; block-size: 100%; gap: 0; }
.search-trigger { display: inline-flex; align-items: center; gap: .625rem; block-size: 100%; padding-inline: 1rem; font-size: .9375rem; border-inline: 1px solid #393939; }
.search-trigger:hover { background: #393939; }
.search-trigger kbd { margin-inline-start: 1rem; font: .875rem var(--mono); color: #c6c6c6; }
.mobile-nav { display: none; }
dialog { background: var(--paper); color: var(--ink); box-shadow: var(--overlay-shadow); overscroll-behavior: contain; }
dialog::backdrop { background: rgb(0 0 0 / 40%); }
dialog header { display: flex; justify-content: space-between; align-items: center; padding-inline-start: 1rem; min-block-size: 3rem; font-size: 1.125rem; font-weight: 600; }
.nav-drawer { margin: 0; block-size: 100dvh; max-block-size: none; inline-size: min(18rem, 90vw); }
.nav-drawer .library-nav { inline-size: 100%; block-size: calc(100% - 3rem); border: none; }
.nav-drawer header { border-bottom: 1px solid var(--rule); }
.appearance { margin: auto; inline-size: min(24rem, 94vw); }
.appearance label, .appearance p { display: block; margin: 1rem; font-size: .875rem; color: var(--muted); }
.appearance select { display: block; margin-top: .375rem; inline-size: 100%; padding: .75rem; background: var(--canvas); color: var(--ink); border-bottom: 1px solid var(--muted); }
.done { inline-size: 100%; background: var(--primary); color: var(--on-primary); padding: .875rem 1rem; text-align: start; }
.done:hover { background: var(--primary-hover); }
@media (width < 54rem) {
  .app-shell .desktop-nav { display: none; }
  .mobile-nav { display: inline-flex; }
}
@media (width < 30rem) {
  .search-trigger kbd { display: none; }
  .search-trigger { padding-inline: .625rem; }
  .app-header .icon-button { inline-size: 3rem; }
}
</style>
