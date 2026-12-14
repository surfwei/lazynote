<script setup>
import XEUtils from 'xe-utils'
import { computed, nextTick, ref, shallowRef } from 'vue'
import { settingApi } from '../api/modules/setting.api.js'
import { historyTimestamp } from '../locale.js'

/** @typedef {import('../../health.js').Health} Health */
/** @typedef {import('../../health.js').Issue} Issue */
/** @typedef {import('../../setting-health.js').Revision} Revision */
/** The last complete report stays visible if a refresh fails.
 * @type {import('vue').ShallowRef<Health|null>} */
const report = shallowRef(null)
/** Group evidence without copying or fetching the documents themselves.
 * @type {import('vue').ComputedRef<Record<string,Issue[]>>} */
const groups = computed(/** Grouped findings for disclosure.
 * @returns {Record<string,Issue[]>} Empty if no problems.
 */ () => XEUtils.groupBy(report.value?.issues ?? [], 'kind'))
/** Read-only review, invalidated on any new check or failed confirmation.
 * @type {import('vue').ShallowRef<import('../../health.js').Preview|null>} */
const preview = shallowRef(null)
/** Only one check or repair may be pending at a time.
 * @type {import('vue').Ref<string>} */
const status = ref('')
/** Management operation failure with a recovery action.
 * @type {import('vue').Ref<string>} */
const error = ref('')
/** Prevent accidental duplicate confirmation and overlap with history requests.
 * @type {import('vue').Ref<boolean>} */
const busy = ref(false)
/** Focus the inline review before confirmation or return to its opener.
 * @type {import('vue').Ref<HTMLElement|null>} */
const review = ref(null)
/** Keyboard return target after cancelling the preview.
 * @type {import('vue').Ref<HTMLButtonElement|null>} */
const opener = ref(null)
/** History contents are never requested until the user selects a version.
 * @type {import('vue').ShallowRef<Revision[]|null>} */
const entries = shallowRef(null)
/** Keep at most one version's plaintext in memory.
 * @type {import('vue').ShallowRef<{entry:Revision,content:string}|null>} */
const selected = shallowRef(null)
/** Filter by current path, revision digest or original identity.
 * @type {import('vue').Ref<string>} */
const query = ref('')
/** History-specific errors do not erase the diagnostics report.
 * @type {import('vue').Ref<string>} */
const historyError = ref('')
/** Accessible progress for a list or individual revision.
 * @type {import('vue').Ref<boolean>} */
const loadingHistory = ref(false)
/** Limit rendered controls for large histories.
 * @type {import('vue').Ref<number>} */
const limit = ref(24)
/** Search immutable versions locally, without submitting private terms.
 * @type {import('vue').ComputedRef<Revision[]>} */
const matches = computed(/** Filter the current list without touching history files.
 * @returns {Revision[]} Most recent first.
 */ () => {
  /** Normalize the query once.
   * @type {string} */
  const term = query.value.trim().toLowerCase()
  return term ? entries.value.filter(/** Include removed records without a current path.
   * @param {Revision} item History metadata.
   * @returns {boolean} Any field matches.
   */ item => item.path.toLowerCase().includes(term) || item.id.includes(term) || item.digest.includes(term)) : entries.value
})

/** Discard the revision locally; no server operation is necessary.
 * @returns {Promise<void>} Focus restored to a visible control.
 */
async function cancel() {
  preview.value = null
  await nextTick()
  opener.value?.focus()
}

/** Keep inspection, review and explicit confirmation as distinct actions.
 * @param {'check'|'preview'|'repair'} action Requested operation.
 * @returns {Promise<void>} Inline feedback and fresh diagnostics after a repair.
 */
async function inspect(action) {
  busy.value = true
  status.value = { check: '正在检查…', preview: '正在核对索引…', repair: '正在修复索引并重新检查…' }[action]
  error.value = ''
  try {
    if (action === 'preview') {
      preview.value = await settingApi('POST', 'health/preview', {})
      status.value = ''
      await nextTick()
      review.value?.focus()
      return
    }
    if (action === 'repair') {
      report.value = await settingApi('POST', 'health/repair', { revision: preview.value.revision })
      entries.value = null
      selected.value = null
      query.value = ''
      historyError.value = ''
      status.value = '索引已修复并重新检查。原文未改动。'
    }
    else {
      report.value = await settingApi('GET', 'health')
      status.value = ''
    }
    preview.value = null
  }
  catch (failure) {
    preview.value = null
    status.value = ''
    error.value = failure.message
  }
  finally {
    busy.value = false
  }
}

/** Request only metadata, or one digest-checked version on explicit selection.
 * @param {Revision} [entry] Selected revision, otherwise reload the list.
 * @returns {Promise<void>} Plain text or inline recovery guidance.
 */
async function loadHistory(entry) {
  if (entry && selected.value?.entry === entry) {
    selected.value = null
    return
  }
  historyError.value = ''
  loadingHistory.value = true
  selected.value = null
  try {
    if (entry) {
      /** Never submit an arbitrary filesystem path.
       * @type {{content:string}} */
      const { content } = await settingApi('POST', 'history/read', { id: entry.id, digest: entry.digest })
      selected.value = { entry, content }
    }
    else {
      entries.value = (await settingApi('GET', 'history')).entries
      limit.value = 24
    }
  }
  catch (failure) {
    historyError.value = failure.message
  }
  finally {
    loadingHistory.value = false
  }
}
inspect('check')
</script>

<template>
  <h1>健康与历史</h1>
  <section aria-label="工作区检查">
    <h2>工作区检查</h2>
    <p v-if="report">已检查 {{ report.checked }} 条记录，{{ report.issues.length ? `发现 ${report.issues.length} 个问题` : '未发现问题' }}。检查不会修改文件或调用模型。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p role="status">{{ status }}</p>
    <div v-if="!preview" class="actions">
      <button type="button" :disabled="busy" @click="inspect('check')">{{ error ? '重新检查' : '刷新检查' }}</button>
      <button ref="opener" type="button" class="primary" :disabled="busy || loadingHistory" @click="inspect('preview')">预览索引修复</button>
    </div>
    <section v-else class="review" aria-label="索引修复预览">
      <h2 ref="review" tabindex="-1">索引修复预览 · {{ preview.changes.length }} 条</h2>
      <template v-if="preview.changes.length">
        <p>仅更新本地索引。替换或移除的原有内容保留在历史中，不改写文稿、归档、附件或词典。</p>
        <ul>
          <li v-for="change in preview.changes" :key="change.path"><code>{{ change.path }}</code> · {{ change.detail }}</li>
        </ul>
      </template>
      <p v-else>索引与现有文件一致，无需修复。</p>
      <div class="actions">
        <button type="button" :disabled="busy" @click="cancel">{{ preview.changes.length ? '取消' : '关闭' }}</button>
        <button v-if="preview.changes.length" type="button" class="primary" :disabled="busy || loadingHistory" @click="inspect('repair')">确认修复索引</button>
      </div>
    </section>
    <div v-if="report?.issues.length" class="findings">
      <details v-for="(items, kind) in groups" :key="kind">
        <summary>{{ kind }} · {{ items.length }}</summary>
        <ul>
          <li v-for="(issue, index) in items" :key="index"><code>{{ issue.path }}</code> · {{ issue.detail }}</li>
        </ul>
      </details>
    </div>
  </section>
  <section aria-label="修订历史">
    <h2>修订历史</h2>
    <p>按保存时间查看早期版本。已移除文稿以记录标识显示。</p>
    <button type="button" :disabled="busy || loadingHistory" @click="loadHistory()">{{ entries ? '刷新历史' : '查看历史' }}</button>
    <p v-if="historyError" role="alert">{{ historyError }}</p>
    <p v-if="loadingHistory" role="status">正在读取历史…</p>
    <template v-if="entries?.length">
      <label>按路径、标识或版本查找<input v-model="query" type="search" @input="limit = 24; selected = null"></label>
      <p v-if="!matches.length">没有匹配的版本，请调整搜索词。</p>
      <div v-for="entry in matches.slice(0, limit)" :key="entry.id + entry.digest" class="revision">
        <button type="button" :aria-expanded="selected?.entry === entry" :disabled="busy || loadingHistory" @click="loadHistory(entry)">
          <code>{{ entry.path }}</code>
          <span><time :datetime="entry.modified">{{ historyTimestamp(entry.modified) }}</time> · {{ entry.digest.slice(0, 10) }}</span>
        </button>
        <pre v-if="selected?.entry === entry">{{ selected.content }}</pre>
      </div>
      <button v-if="matches.length > limit" type="button" @click="limit += 24">查看更多版本</button>
    </template>
    <p v-else-if="entries">暂无历史。替换文稿或修复已有索引后，可在这里查看保留的版本。</p>
  </section>
</template>

<style scoped>
section + section { margin-top: 2.5rem; }
h2 { margin: 0; }
.actions { display: flex; flex-wrap: wrap; gap: .5rem; }
.review { padding: 1rem; background: var(--paper); border-inline-start: 3px solid var(--accent-rule); }
.findings { margin-top: 1rem; }
details, .revision { background: var(--paper); border-bottom: 1px solid var(--rule); }
summary, .revision button { padding: .875rem 1rem; cursor: pointer; }
summary::marker { color: var(--accent); }
summary:hover, .revision button:hover { background: var(--paper-inset); }
ul { margin: 0 0 1rem; padding-inline-start: 1.75rem; }
li { padding: .25rem .75rem .25rem 0; font-size: .9375rem; }
code, pre { font: .875rem/1.6 var(--mono); }
.revision button { display: flex; gap: .25rem 1rem; flex-wrap: wrap; justify-content: space-between; width: 100%; background: transparent; text-align: start; }
.revision button[aria-expanded=true] { background: var(--accent-wash); }
.revision span { color: var(--muted); }
pre { margin: 0; padding: 1rem; white-space: pre-wrap; }
</style>
