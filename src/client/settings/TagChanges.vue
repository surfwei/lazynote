<script setup>
import { nextTick, onMounted, ref, shallowRef } from 'vue'
import { settingApi } from '../api/modules/setting.api.js'

/** The source comes from the selected report row, never a user-supplied file path.
 * @type {object} */
const props = defineProps({ selection: Object, usage: Array, loading: Boolean })
/** Cancellation has no server side effect.
 * @type {Function} */
const emit = defineEmits(['cancel', 'done'])
/** A separate component instance owns one immutable source and operation.
 * @type {{mode:'normalize'|'rename'|'merge',term?:import('../../candidates.js').TagUsage}} */
const { mode, term } = props.selection
/** Display the same operation in the form and confirmation step.
 * @type {Record<string,string>} */
const labels = { rename: '标签改名', merge: '合并标签', normalize: '别名归一' }
/** Preserve the requested destination across rejected previews and conflicts.
 * @type {import('vue').Ref<string>} */
const to = ref('')
/** Keep the preview read-only; the server recomputes these changes on confirmation.
 * @type {import('vue').ShallowRef<import('../../tag-governance.js').TagPreview|null>} */
const preview = shallowRef(null)
/** Error and progress feedback are local to this task.
 * @type {import('vue').Ref<string>} */
const error = ref('')
/** No cancellation once committing starts.
 * @type {import('vue').Ref<boolean>} */
const busy = ref(false)
/** Move focus to the visible step after a transition.
 * @type {import('vue').Ref<HTMLElement|null>} */
const heading = ref(null)

/** Preview exclusively on form submission; apply only by a separate explicit button.
 * @param {boolean} apply Whether a preview has been confirmed.
 * @returns {Promise<void>} Show evidence, surface a recoverable error or reload the report.
 */
async function run(apply) {
  if (busy.value || props.loading || apply !== Boolean(preview.value))
    return
  busy.value = true
  error.value = ''
  /** Only send the operation, never trusting the displayed list of file changes.
   * @type {import('../../tag-governance.js').TagRequest} */
  const request = mode === 'normalize' ? { action: mode } : { action: mode, from: term.name, to: to.value }
  try {
    if (apply) {
      /** Use the committed result, not the preview, for the success message.
       * @type {import('../../tag-governance.js').TagPreview} */
      const result = await settingApi('POST', 'taxonomy/apply', { ...request, revision: preview.value.revision })
      emit('done', `${labels[mode]}已应用${result.dictionary ? `：${result.dictionary.from} → ${result.dictionary.to}` : ''}。已修改 ${result.changes.length} 份文稿，旧版本已保留。`)
    }
    else {
      preview.value = await settingApi('POST', 'taxonomy/preview', request)
      await nextTick()
      heading.value?.focus()
    }
  }
  catch (failure) {
    preview.value = null
    error.value = failure.message
    await nextTick()
    heading.value?.focus()
  }
  finally {
    busy.value = false
  }
}

onMounted(/** The list's normalization button already requests a read-only preview.
 * @returns {void} No writes until a second explicit action.
 */ () => {
  heading.value.focus()
  if (mode === 'normalize')
    run(false)
})
</script>

<template>
  <h2 id="changes-heading" ref="heading" tabindex="-1">{{ labels[mode] }}{{ preview ? '预览' : '' }} {{ term?.name }}</h2>
  <p v-if="error" role="alert">{{ error }}</p>
  <form v-if="!preview" aria-labelledby="changes-heading" @submit.prevent="run(false)">
    <fieldset v-if="mode !== 'normalize'" :disabled="busy || loading">
      <legend>目标标签</legend>
      <template v-if="mode === 'merge'">
        <label for="merge-target">合并到
          <select id="merge-target" v-model="to" name="to" required>
            <option value="" disabled>选择已有标签</option>
            <template v-for="target in usage" :key="target.name">
              <option v-if="target.name !== term.name && target.status !== 'disabled'" :value="target.name">
                {{ target.name }} · {{ target.status === 'pending' ? '候选' : '正式' }} · {{ target.count }} 条引用
              </option>
            </template>
          </select>
        </label>
        <p>保留目标标签的地址，原标签及其别名归入目标词。</p>
      </template>
      <template v-else>
        <label for="new-name">新名称
          <input id="new-name" v-model.trim="to" name="to" required>
        </label>
        <p>将更新词典和引用此标签的文稿。若目标名称已经存在，请返回列表选择合并。</p>
      </template>
    </fieldset>
    <div class="actions">
      <button type="submit" :disabled="busy || loading">{{ busy ? '正在预览…' : error ? '重新预览' : '预览变更' }}</button>
      <button type="button" :disabled="busy || loading" @click="emit('cancel')">取消</button>
    </div>
  </form>
  <section v-else>
    <p>仅预览，尚未写入。应用前将重新核对词典及文稿修订。</p>
    <div v-if="preview.dictionary" class="dictionary">
      <strong>词典：{{ preview.dictionary.from }} → {{ preview.dictionary.to }}</strong>
      <p>地址：<code>{{ preview.dictionary.slug }}</code>　别名：{{ preview.dictionary.aliases.join('、') || '无' }}</p>
    </div>
    <h3>影响文稿 · {{ preview.changes.length }} 份</h3>
    <ul v-if="preview.changes.length" role="list">
      <li v-for="change in preview.changes" :key="change.path">
        <code>{{ change.path }}</code>
        <p>原标签：{{ change.before.join('、') }}</p>
        <strong>改为：{{ change.after.join('、') }}</strong>
      </li>
    </ul>
    <p v-else>无需修改文稿。</p>
    <template v-if="preview.suggestions.length">
      <h3>近义建议（不会应用）</h3>
      <ul>
        <li v-for="(pair, index) in preview.suggestions" :key="index">{{ pair.from }} → {{ pair.to }}</li>
      </ul>
    </template>
    <div class="actions">
      <button v-if="preview.changes.length || preview.dictionary" type="button" class="primary" :disabled="busy || loading" @click="run(true)">
        {{ busy ? '正在应用…' : '确认应用' }}
      </button>
      <button type="button" :disabled="busy || loading" @click="emit('cancel')">取消</button>
      <button v-if="term" type="button" :disabled="busy || loading" @click="preview = null; heading.focus()">返回修改</button>
    </div>
  </section>
</template>

<style scoped>
.actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: 1.5rem; }
input, select { font-size: 1rem; }
.dictionary, ul[role=list] li { padding: 1rem; background: var(--paper); }
.dictionary { border-inline-start: .25rem solid var(--accent-rule); }
.dictionary p { margin-bottom: 0; }
ul[role=list] { list-style: none; padding: 0; }
ul[role=list] li { border-bottom: 1px solid var(--rule); }
li p { margin-block: .5rem; }
code { font: .875rem var(--mono); }
@media (pointer: coarse) { button { min-height: 3rem; } }
</style>
