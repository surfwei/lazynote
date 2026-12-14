<script setup>
import { useWorkspace } from '../../../stores/workspace.js'

/** Direct visits need immediate feedback; background refreshes keep the current results visible.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
</script>

<template>
  <div v-if="store.error" class="notice notice-error" role="alert">
    <span>{{ store.snapshot ? '刷新失败，保留上次内容。' : '读取失败。' }}{{ store.error }}</span>
    <button type="button" class="text-button" @click="store.retry">重试</button>
  </div>
  <div role="status">
    <div v-if="store.loading && (!store.snapshot || store.elapsed >= 3)" class="notice">
      <span>正在读取本地文件…</span>
      <template v-if="store.elapsed >= 8">
        <button type="button" class="text-button" @click="store.cancel">取消读取</button>
        <button type="button" class="text-button" @click="store.retry">重试</button>
      </template>
    </div>
  </div>
  <section v-if="!store.snapshot && !store.loading && !store.error" class="results-empty">
    <h2>读取已取消</h2>
    <button type="button" class="button" @click="store.refresh">重新读取</button>
  </section>
</template>
