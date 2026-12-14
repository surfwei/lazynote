<script setup>
import { nextTick, ref } from 'vue'
import { settingApi } from '../api/modules/setting.api.js'

/** Workspace statistics with editable preferences.
 * @type {import('vue').Ref<object|null>} */
const info = ref(null)
/** Keep the entered data visible on rejection.
 * @type {import('vue').Ref<string>} */
const error = ref('')
/** Inline failures can appear below the viewport on a small phone.
 * @type {import('vue').Ref<HTMLElement|null>} */
const feedback = ref(null)
/** Prevent overlapping reload and save operations.
 * @type {import('vue').Ref<boolean>} */
const busy = ref(false)
/** Last successful write.
 * @type {import('vue').Ref<boolean>} */
const saved = ref(false)
/** Bookmarkable destinations supported by Web.
 * @type {Record<string,string>} */
const destinations = { home: '工作台', notes: '笔记', blogs: '博客', links: '收藏', categories: '分类', tags: '标签', archives: '时间归档' }
/** Replace the draft only after a successful read or confirmed save.
 * @param {boolean} save Whether to submit this form instead of reloading it.
 * @returns {Promise<void>} Exposes errors inline for recovery.
 */
async function refresh(save) {
  busy.value = true
  error.value = ''
  saved.value = false
  try {
    if (save) {
      /** Do not submit fields owned by the appearance tab.
       * @type {import('../../settings.js').Settings} */
      const { language, timeZone, home, webPort, settingPort } = info.value.settings
      Object.assign(info.value, await settingApi('PUT', 'settings', {
        revision: info.value.revision, settings: { language, timeZone, home, webPort, settingPort },
      }))
      saved.value = true
    }
    else {
      info.value = await settingApi('GET', 'settings')
    }
  }
  catch (failure) {
    error.value = failure.message
  }
  finally {
    busy.value = false
    await nextTick()
    feedback.value?.scrollIntoView({ block: 'nearest' })
  }
}
refresh(false)
</script>

<template>
  <h1>常规</h1>
  <template v-if="info">
    <section class="workspace-summary">
      <h2>当前工作区</h2>
      <code>{{ info.root }}</code>
      <p>笔记 {{ info.counts.notes }}　草稿 {{ info.counts.drafts }}　博客 {{ info.counts.blogs }}　收藏 {{ info.counts.links }}</p>
    </section>
    <form @submit.prevent="refresh(true)" @input="saved = false">
      <fieldset :disabled="busy">
        <legend>阅读与日期</legend>
        <label>语言<input v-model.trim="info.settings.language" required placeholder="zh-CN"></label>
        <label>工作区时区<input v-model.trim="info.settings.timeZone" required placeholder="Asia/Shanghai"></label>
        <label>默认首页<select v-model="info.settings.home">
          <option v-for="(label, key) in destinations" :key="key" :value="key">{{ label }}</option>
        </select></label>
      </fieldset>
      <fieldset :disabled="busy">
        <legend>起始端口</legend>
        <p>端口修改在服务重启后生效。端口被占用时，自动顺延。</p>
        <label>只读网页<input v-model.number="info.settings.webPort" type="number" min="1" max="65535" required></label>
        <label>设置中心<input v-model.number="info.settings.settingPort" type="number" min="1" max="65535" required></label>
      </fieldset>
      <button type="submit" :disabled="busy">保存常规设置</button>
      <p v-if="saved" ref="feedback" role="status">已保存。刷新只读网页以应用设置。</p>
    </form>
  </template>
  <p v-else-if="busy" role="status">正在读取工作区…</p>
  <template v-if="error">
    <p ref="feedback" role="alert">{{ error }}</p>
    <button type="button" @click="refresh(false)">{{ info ? '放弃输入并重新载入' : '重试' }}</button>
  </template>
</template>

<style scoped>
.workspace-summary { padding: 1rem; background: var(--paper); border-inline-start: 3px solid var(--accent-rule); }
.workspace-summary h2 { margin-top: 0; }
.workspace-summary code { font: 0.875rem var(--mono); }
.workspace-summary p { margin-bottom: 0; }
</style>
