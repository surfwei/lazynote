<script setup>
import { onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { savedSettings, settingApi } from '../api/modules/setting.api.js'
import { applyAppearance } from '../appearance.js'

/** Only the appearance fields belong to this tab.
 * @type {import('vue').Ref<import('../appearance.js').Appearance|null>} */
const draft = ref(null)
/** Native validity keeps incomplete number inputs out of the preview.
 * @type {import('vue').TemplateRef<HTMLFormElement>} */
const form = useTemplateRef('form')
/** Exact revision read before editing.
 * @type {string} */
let revision
/** Prevent overlapping submissions and reads.
 * @type {import('vue').Ref<boolean>} */
const busy = ref(false)
/** Success remains visible until the next edit.
 * @type {import('vue').Ref<boolean>} */
const saved = ref(false)
/** Keep both stale and invalid values available for review on rejection.
 * @type {import('vue').Ref<string>} */
const error = ref('')

/** Refresh the draft only after a confirmed read or write.
 * @param {boolean} save Submit the draft instead of reading from disk.
 * @returns {Promise<void>} Show recoverable failures in the form.
 */
async function refresh(save) {
  busy.value = true
  error.value = ''
  saved.value = false
  try {
    /** Server-authoritative version, including after a save.
     * @type {{revision:string}} */
    const result = save
      ? await settingApi('PUT', 'settings', { revision, settings: draft.value })
      : await settingApi('GET', 'settings')
    revision = result.revision
    draft.value = { ...savedSettings.value }
    saved.value = save
  }
  catch (failure) {
    error.value = failure.message
  }
  finally {
    busy.value = false
  }
}

watch(draft, /** Preview changes without persisting them or routing away.
 * @returns {void}
 */ () => {
  if (form.value?.matches(':valid'))
    applyAppearance(draft.value)
}, { deep: true })
onBeforeUnmount(/** Never leave an unsaved theme on another settings tab.
 * @returns {void}
 */ () => {
  if (savedSettings.value)
    applyAppearance(savedSettings.value)
})
refresh(false)
</script>

<template>
  <h1>外观</h1>
  <form v-if="draft" ref="form" @submit.prevent="refresh(true)" @input="saved = false">
    <fieldset :disabled="busy">
      <legend>阅读网页与设置中心</legend>
      <label>主题<select v-model="draft.theme">
        <option value="system">跟随系统</option>
        <option value="light">浅色</option>
        <option value="dark">深色</option>
      </select></label>
      <label>布局密度<select v-model="draft.density">
        <option value="comfortable">舒适</option>
        <option value="compact">紧凑</option>
      </select></label>
    </fieldset>
    <fieldset :disabled="busy">
      <legend>阅读正文</legend>
      <label>字号（12–32 px）<input v-model.number="draft.fontSize" type="number" inputmode="numeric" required min="12" max="32"></label>
      <label>最大行宽（320–1600 px）<input v-model.number="draft.lineWidth" type="number" inputmode="numeric" required min="320" max="1600"></label>
    </fieldset>
    <section aria-label="正文预览">
      <h2>正文预览</h2>
      <p>在懒记里，笔记、博客和收藏可以用同一个标签串起来。打开主题页，就能沿着线索找到相关的 Markdown 文稿。</p>
    </section>
    <button type="submit" :disabled="busy">保存外观</button>
    <p v-if="saved" role="status">已保存。刷新只读网页以应用设置。</p>
  </form>
  <p v-if="busy" role="status">{{ draft ? '正在更新外观…' : '正在读取外观…' }}</p>
  <template v-if="error">
    <p role="alert">{{ error }}</p>
    <button type="button" @click="refresh(false)">{{ draft ? '放弃输入并重新载入' : '重试' }}</button>
  </template>
</template>

<style scoped>
fieldset { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 0 var(--space); margin-top: var(--space); padding-block: 0; }
section { margin-block: var(--space) calc(1.5 * var(--space)); padding: var(--space); background: var(--paper); border-inline-start: 3px solid var(--accent-rule); }
h2 { margin: 0 0 .5rem; color: var(--muted); font-size: .875rem; }
section p { max-inline-size: var(--reading-width); margin: 0; color: var(--ink); font-size: var(--reading-size); line-height: 1.75; }
</style>
