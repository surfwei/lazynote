<script setup>
import { computed, nextTick, reactive, ref } from 'vue'
import { settingApi } from '../api/modules/setting.api.js'

/** @typedef {import('../../models.js').ModelProfile} Profile */
/** @typedef {{busy:boolean,error:string,message:string}} Feedback */
/** Each form retains its own revision, inputs and errors across failures.
 * @type {import('vue').Ref<{revision:string,profiles:import('../../models.js').ModelProfiles}|null>} */
const definitions = ref(null)
/** The selected position stays stable while the model ID is edited.
 * @type {import('vue').Ref<number>} */
const defaultIndex = ref(-1)
/** Never send a test to an endpoint different from the one displayed.
 * @type {import('vue').Ref<boolean>} */
const edited = ref(false)
/** Independently versioned Markdown preference.
 * @type {import('vue').Ref<{revision:string,prompt:string,defaultPrompt:string}|null>} */
const preference = ref(null)
/** Explicit sample data is never stored in settings or read from a document.
 * @type {{id:string,title:string,content:string}} */
const sample = reactive({ id: '', title: '', content: '' })
/** Keep the actual destination visible even if multiple profiles share a display name.
 * @type {import('vue').ComputedRef<Profile|undefined>} */
const target = computed(/** Resolve the explicit test selection.
 * @returns {Profile|undefined} Matching profile.
 */ () => definitions.value?.profiles.models.find(/** Compare stable saved identities.
    * @param {Profile} item One saved model.
    * @returns {boolean} Whether this is the current destination.
    */ item => item.id === sample.id))
/** Profile read and save feedback.
 * @type {Feedback} */
const models = reactive({ busy: false, error: '', message: '' })
/** Preference read and save feedback.
 * @type {Feedback} */
const prompt = reactive({ busy: false, error: '', message: '' })
/** Only one explicit provider operation can be in flight.
 * @type {Feedback} */
const probe = reactive({ busy: false, error: '', message: '' })

/** Replace only the submitted form after a successful response.
 * @param {boolean} save Submit the draft instead of reading it.
 * @returns {Promise<void>} Keeps the draft on error, including file conflicts.
 */
async function profiles(save) {
  models.busy = true
  models.error = models.message = ''
  probe.error = probe.message = ''
  try {
    if (save) {
      /** Construct a single default reference, omitted for an empty list.
       * @type {Profile[]} */
      const rows = definitions.value.profiles.models
      definitions.value = await settingApi('PUT', 'models', {
        revision: definitions.value.revision, profiles: { models: rows, default: rows[defaultIndex.value]?.id },
      })
      models.message = '已保存模型配置，未调用模型。'
    }
    else {
      definitions.value = await settingApi('GET', 'models')
    }
    sample.id = definitions.value.profiles.default ?? ''
    defaultIndex.value = definitions.value.profiles.models.findIndex(/** Identify the actual saved default, not the first row.
     * @param {Profile} item Saved definition.
     * @returns {boolean} Default profile match.
     */ item => item.id === sample.id)
    edited.value = false
  }
  catch (failure) {
    models.error = failure.message
  }
  finally {
    models.busy = false
  }
}

/** A changed definition must be saved before running any remote action.
 * @returns {void} Clear stale success and probe results.
 */
function markEdited() {
  edited.value = true
  models.message = probe.message = probe.error = ''
}

/** Add a definition without assuming that an existing key belongs to a new service.
 * @returns {Promise<void>} Focus the new entry, including on narrow screens.
 */
async function add() {
  /** Position of the new row.
   * @type {number} */
  const index = definitions.value.profiles.models.push({ name: '', id: '', model: '', baseURL: '', apiKeyEnv: '' }) - 1
  if (!index)
    defaultIndex.value = 0
  markEdited()
  await nextTick()
  document.getElementById(`name-${index}`)?.focus()
}

/** Remove a draft row without silently selecting a different service.
 * @param {number} index Profile to remove.
 * @returns {void} Require a fresh choice if the default was removed.
 */
function remove(index) {
  definitions.value.profiles.models.splice(index, 1)
  if (defaultIndex.value === index)
    defaultIndex.value = -1
  else if (defaultIndex.value > index)
    defaultIndex.value--
  markEdited()
}

/** Load or save only the shared Markdown preference.
 * @param {boolean} save Whether to persist the current draft.
 * @returns {Promise<void>} Inline result; no completion call.
 */
async function preferences(save) {
  prompt.busy = true
  prompt.message = prompt.error = ''
  probe.message = probe.error = ''
  try {
    if (save) {
      /** No sample or provider selection is included in this write.
       * @type {{revision:string,prompt:string}} */
      const { revision, prompt: text } = preference.value
      Object.assign(preference.value, await settingApi('PUT', 'models/prompt', { revision, prompt: text }))
      prompt.message = '已保存分类偏好。下次打标签时生效。'
    }
    else {
      preference.value = await settingApi('GET', 'models/prompt')
    }
  }
  catch (failure) {
    prompt.error = failure.message
  }
  finally {
    prompt.busy = false
  }
}

/** Reset is local until the author explicitly saves it.
 * @returns {void} Populate the preference editor, not the file.
 */
function restore() {
  preference.value.prompt = preference.value.defaultPrompt
  prompt.message = '已恢复默认偏好，保存后生效。'
  probe.message = probe.error = ''
}

/** Send either the fixed connection probe or the explicit sample, never both.
 * @param {boolean} preview Include the sample and the visible preference draft.
 * @returns {Promise<void>} Only display validated classifications and safe errors.
 */
async function run(preview) {
  probe.busy = true
  probe.error = ''
  probe.message = preview ? '正在预览分类…' : '正在测试连接…'
  try {
    /** Pin the provider to the visible configuration revision.
     * @type {{id:string,revision:string}} */
    const selection = { id: sample.id, revision: definitions.value.revision }
    if (preview) {
      /** Never render raw completions or HTML.
       * @type {import('../../shared.js').Classification} */
      const result = await settingApi('POST', 'models/preview', {
        ...selection, title: sample.title, content: sample.content, prompt: preference.value.prompt,
      })
      probe.message = `主分类：${result.category ?? '暂未分类'}　主题标签：${result.tags.join('、')}`
    }
    else {
      await settingApi('POST', 'models/test', selection)
      probe.message = '连接成功。未发送样例或文稿。'
    }
  }
  catch (failure) {
    probe.message = ''
    probe.error = failure.message
  }
  finally {
    probe.busy = false
  }
}

profiles(false)
preferences(false)
</script>

<template>
  <h1>模型和偏好</h1>
  <form method="post" aria-labelledby="model-heading" @input="markEdited" @submit.prevent="profiles(true)">
    <h2 id="model-heading">模型配置</h2>
    <template v-if="definitions">
      <p id="key-help">在工作区的 <code>.env</code> 文件中填写密钥。这里只填变量名，如 <code>OPENAI_API_KEY</code>，不要粘贴密钥。</p>
      <p v-if="!definitions.profiles.models.length">列表为空时，命令仍可使用 .env 中的单模型配置。添加并保存模型后即可测试连接。</p>
      <fieldset v-for="(item, index) in definitions.profiles.models" :key="index" :disabled="models.busy || probe.busy">
        <legend>模型 {{ index + 1 }}</legend>
        <div class="fields">
          <label :for="`name-${index}`">显示名称
            <input :id="`name-${index}`" v-model.trim="item.name" :name="`name-${index}`" required>
          </label>
          <label :for="`id-${index}`">唯一标识
            <input :id="`id-${index}`" v-model.trim="item.id" :name="`id-${index}`" autocorrect="off" autocapitalize="none" spellcheck="false" required>
          </label>
          <label :for="`model-${index}`">服务商模型名
            <input :id="`model-${index}`" v-model.trim="item.model" :name="`model-${index}`" autocorrect="off" autocapitalize="none" spellcheck="false" required>
          </label>
          <label :for="`key-${index}`">密钥变量名
            <input :id="`key-${index}`" v-model.trim="item.apiKeyEnv" :name="`key-${index}`" aria-describedby="key-help" pattern="[A-Za-z_][A-Za-z0-9_]*" autocorrect="off" autocapitalize="none" spellcheck="false" required>
          </label>
        </div>
        <label :for="`address-${index}`">OpenAI 兼容接口地址（不含密钥或查询参数）
          <input :id="`address-${index}`" v-model.trim="item.baseURL" :name="`address-${index}`" type="url" placeholder="https://api.openai.com/v1" autocorrect="off" autocapitalize="none" spellcheck="false" required>
        </label>
        <div class="actions">
          <label class="choice" :for="`default-${index}`">
            <input :id="`default-${index}`" v-model="defaultIndex" name="default" type="radio" :value="index" required>默认模型
          </label>
          <button type="button" :aria-label="`移除模型 ${index + 1}`" @click="remove(index)">移除</button>
        </div>
      </fieldset>
      <div class="actions">
        <button type="button" :disabled="models.busy || probe.busy" @click="add">添加模型</button>
        <button v-if="definitions.profiles.models.length || edited" type="submit" :disabled="models.busy || probe.busy">保存模型配置</button>
      </div>
    </template>
    <p v-if="models.busy || models.message" role="status">{{ models.busy ? '正在处理模型配置…' : models.message }}</p>
    <template v-if="models.error">
      <p role="alert">{{ models.error }}</p>
      <button type="button" :disabled="probe.busy" @click="profiles(false)">{{ definitions ? '放弃模型修改并重新载入' : '重试' }}</button>
    </template>
  </form>

  <form method="post" aria-labelledby="prompt-heading" @submit.prevent="preferences(true)">
    <h2 id="prompt-heading">分类偏好</h2>
    <template v-if="preference">
      <p id="prompt-help">可调整主题和命名偏好，不改变发送范围或分类校验。最多 4000 个字符。</p>
      <label for="preference">偏好内容</label>
      <textarea id="preference" v-model="preference.prompt" name="preference" rows="4" maxlength="4000" aria-describedby="prompt-help" :disabled="prompt.busy || probe.busy" @input="prompt.message = probe.message = probe.error = ''" />
      <div class="actions">
        <button type="button" :disabled="prompt.busy || probe.busy" @click="restore">恢复默认</button>
        <button type="submit" :disabled="prompt.busy || probe.busy">保存分类偏好</button>
      </div>
    </template>
    <p v-if="prompt.busy || prompt.message" role="status">{{ prompt.busy ? '正在处理分类偏好…' : prompt.message }}</p>
    <template v-if="prompt.error">
      <p role="alert">{{ prompt.error }}</p>
      <button type="button" :disabled="probe.busy" @click="preferences(false)">{{ preference ? '放弃偏好修改并重新载入' : '重试' }}</button>
    </template>
  </form>

  <section v-if="definitions?.profiles.models.length">
    <h2>连接测试与样例预览</h2>
    <p v-if="edited">请先保存模型配置，确认服务地址后再测试或预览。</p>
    <fieldset v-else :disabled="models.busy || prompt.busy || probe.busy" @input="probe.error = probe.message = ''">
      <legend>选择已保存的模型</legend>
      <label for="target">测试模型（不改变默认项）</label>
      <select id="target" v-model="sample.id" name="target">
        <option v-for="item in definitions.profiles.models" :key="item.id" :value="item.id">{{ item.name }} · {{ item.id }}</option>
      </select>
      <p><code>{{ target?.model }} · {{ target?.baseURL }}</code></p>
      <p>测试连接只发送固定问候。测试和预览都可能产生服务费用。</p>
      <template v-if="preference">
        <p id="sample-help">预览会发送下方样例、当前偏好（包括未保存的修改）和匹配的主分类名称，不读取文稿。</p>
        <label for="title">样例标题（选填）</label>
        <input id="title" v-model="sample.title" name="title" maxlength="1000">
        <label for="content">样例正文</label>
        <textarea id="content" v-model="sample.content" name="content" rows="4" maxlength="23000" aria-describedby="sample-help" />
      </template>
      <div class="actions">
        <button type="button" @click="run(false)">测试连接</button>
        <button v-if="preference" type="button" @click="run(true)">预览分类</button>
      </div>
      <p v-if="probe.message" role="status">{{ probe.message }}</p>
      <template v-if="probe.error">
        <p role="alert">{{ probe.error }}</p>
        <button type="button" @click="profiles(false)">重新载入模型</button>
      </template>
    </fieldset>
  </section>
</template>

<style scoped>
form + form, section { margin-block-start: 2.5rem; border-block-start: 1px solid var(--rule); padding-block-start: 1rem; }
fieldset { margin-block-start: 1.25rem; }
.fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr)); column-gap: 1rem; }
.fields label { min-width: 0; }
.actions { display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; margin-block-start: 1rem; }
.choice { display: inline-flex; align-items: center; min-height: 3rem; margin: 0 auto 0 0; }
code { font-family: var(--mono); }
input, select, textarea { font-size: 1rem; }
input:user-invalid { border-block-end-color: var(--danger); box-shadow: inset 0 -2px var(--danger); }
button { min-height: 3rem; }
textarea { resize: vertical; }
</style>
