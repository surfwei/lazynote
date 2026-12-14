<script setup>
import { nextTick, ref, shallowRef } from 'vue'
import { settingApi } from '../api/modules/setting.api.js'

/** @typedef {{kind:'categories'|'tags'|'',slug:string,title:string,description:string,index:boolean}} Topic */
/** Editable form paired with its last successful read or save.
 * @type {import('vue').Ref<object|null>} */
const form = ref(null)
/** Slugs remain editable until submission, including incomplete rows.
 * @type {import('vue').Ref<Topic[]>} */
const topics = ref([])
/** One exclusion per line, no implicit YAML conversion of names.
 * @type {import('vue').Ref<string>} */
const patterns = ref('')
/** Allow invalid rules to be replaced only by explicit choice.
 * @type {import('vue').Ref<boolean>} */
const replaceInvalid = ref(false)
/** Selected paths and warnings, never a copy of an article.
 * @type {import('vue').ShallowRef<object|null>} */
const report = shallowRef(null)
/** Mutually exclusive pending operation.
 * @type {import('vue').Ref<string>} */
const busy = ref('')
/** Do not show a saved preview as if it represented unsaved changes.
 * @type {import('vue').Ref<boolean>} */
const dirty = ref(false)
/** Form-level diagnostics and recovery action.
 * @type {import('vue').Ref<string>} */
const error = ref('')
/** Announce successful saves separately from previews.
 * @type {import('vue').Ref<boolean>} */
const saved = ref(false)
/** Keyboard destination after rejected submissions.
 * @type {import('vue').Ref<HTMLElement|null>} */
const problem = ref(null)

/** Clear outdated results when a field changes.
 * @returns {void} Keeps all editable fields.
 */
function edit() {
  dirty.value = true
  report.value = null
  saved.value = false
}

/** Put keyboard users into the newly added topic instead of past it.
 * @returns {Promise<void>} Wait for the new input to exist.
 */
async function addTopic() {
  topics.value.push({ kind: '', slug: '', title: '', description: '', index: false })
  edit()
  await nextTick()
  document.getElementById(`categories-${topics.value.length - 1}`)?.focus()
}

/** Map editable rows to slug keys without overwriting duplicates.
 * @returns {object} Complete publication form with its original revision.
 * @throws {Error} Duplicate topic slug.
 */
function submission() {
  /** Only known API fields are sent.
   * @type {object} */
  const { revision, seo, manifest } = form.value
  /** Avoid prototype lookups for user-defined slugs.
   * @type {Record<string,object>} */
  const entries = Object.create(null)
  for (/** An individual topic override.
   * @type {Topic} */ const { kind, slug, title, description, index } of topics.value) {
    /** Category and tag addresses are independent even if their slugs coincide.
     * @type {string} */
    const address = `${kind}/${slug}`
    if (Object.hasOwn(entries, address))
      throw new Error(`主题地址重复：${address}。请合并或修改后再保存。`)
    entries[address] = title ? { title, description, index } : { description, index }
  }
  /** Blank lines are not patterns. Keep surrounding spaces for the server to validate.
   * @type {string[]} */
  const exclude = patterns.value.split(/\r?\n/).filter(Boolean)
  return { revision, seo: { ...seo, topics: entries }, manifest, exclude, ...(replaceInvalid.value ? { replaceInvalid: true } : {}) }
}

/** Replace local edits only when the requested operation succeeds.
 * @param {'load'|'save'|'preview'} action Explicit user action or initial load.
 * @returns {Promise<void>} Inline errors leave the user's edits intact.
 */
async function run(action) {
  busy.value = action
  error.value = ''
  report.value = null
  saved.value = false
  try {
    if (action === 'preview') {
      report.value = await settingApi('POST', 'publish/preview', { revision: form.value.revision })
      return
    }
    form.value = action === 'save' ? await settingApi('PUT', 'publish', submission()) : await settingApi('GET', 'publish')
    patterns.value = form.value.exclude?.join('\n') ?? ''
    replaceInvalid.value = false
    topics.value = Object.entries(form.value.seo.topics).map(/** Load persisted topics for editing.
     * @param {[string,object]} pair Address and SEO fields.
     * @returns {Topic} Editable row, requiring a new grant for ambiguous old addresses.
     */ ([address, entry]) => {
      /** An unresolved legacy address has no namespace.
       * @type {number} */
      const slash = address.indexOf('/')
      return { title: '', ...entry, kind: slash < 0 ? '' : address.slice(0, slash), slug: address.slice(slash + 1), index: slash >= 0 && entry.index }
    })
    dirty.value = false
    saved.value = action === 'save'
  }
  catch (failure) {
    error.value = failure.message
    await nextTick()
    problem.value?.focus()
  }
  finally {
    busy.value = ''
  }
}
run('load')
</script>

<template>
  <h1>发布与 SEO</h1>
  <form v-if="form" method="post" @submit.prevent="run('save')" @input="edit">
    <p>保存只更新本地配置。导出前请核对公开范围，尤其是新增笔记。</p>
    <fieldset :disabled="!!busy">
      <legend>公开范围</legend>
      <p id="exclude-help">每行一个相对目录或文件模式，如 <code>日记/</code>、<code>**/*-私密.md</code>。留空时，所有未标记私有的笔记都可能公开。</p>
      <label for="exclude">独立笔记排除列表</label>
      <textarea id="exclude" v-model="patterns" name="exclude" rows="3" aria-describedby="exclude-help" spellcheck="false" autocapitalize="none" autocorrect="off" />
      <template v-if="form.exclude === null">
        <p role="alert">config/publish.yml 缺失或无效，当前不公开任何笔记。可在编辑器中修复后重新载入，或确认重设。</p>
        <label class="check"><input v-model="replaceInvalid" type="checkbox" name="replaceInvalid" required>确认用上方列表重建排除规则（必选）</label>
        <button type="button" @click="run('load')">放弃输入并重新载入</button>
      </template>
      <label v-else-if="form.exclude.length && !patterns.trim()" class="check">
        <input type="checkbox" name="confirmClear" required>确认清空排除列表，允许未标记私有的笔记公开（必选）
      </label>
      <p id="manifest-help">每行一个归档路径，如 <code>blogs/2026/06/读书.md</code> 或 <code>links/2026/06/资源.md</code>。未列出的博客和收藏不公开。</p>
      <label for="manifest">博客与收藏许可列表</label>
      <textarea id="manifest" v-model="form.manifest" name="manifest" rows="4" aria-describedby="manifest-help" spellcheck="false" autocapitalize="none" autocorrect="off" />
      <p>草稿和标记 <code>private: true</code> 的内容始终不公开。收藏仅公开标题、标签与原网址。</p>
    </fieldset>
    <fieldset :disabled="!!busy">
      <legend>站点信息</legend>
      <label for="site-title">站点标题（必填）</label>
      <input id="site-title" v-model.trim="form.seo.title" name="title" required>
      <label for="site-url">站点网址{{ form.seo.index ? '（必填）' : '' }}</label>
      <p id="url-help">填写含部署路径的完整网址，如 https://example.org/blog/。允许索引时必填。</p>
      <input id="site-url" v-model.trim="form.seo.url" name="url" type="url" autocomplete="url" :required="form.seo.index" aria-describedby="url-help" spellcheck="false" autocapitalize="none" autocorrect="off">
      <label for="site-description">站点描述</label>
      <textarea id="site-description" v-model="form.seo.description" name="description" rows="2" />
      <label class="check"><input v-model="form.seo.index" type="checkbox" name="index">允许搜索引擎索引公开站点</label>
    </fieldset>
    <fieldset :disabled="!!busy">
      <legend>主题页</legend>
      <p id="topic-help">使用词典中的稳定地址（slug），不要填别名。主分类与主题标签分别授权。旧地址无法唯一匹配时不生效，请选择类型并重新确认索引许可。主题索引还需站点许可，不会改变内容的公开范围。</p>
      <fieldset v-for="(topic, i) in topics" :key="i" class="topic">
        <legend>主题 {{ i + 1 }}</legend>
        <fieldset>
          <legend>主题类型（必选）</legend>
          <label class="check" :for="`categories-${i}`"><input :id="`categories-${i}`" v-model="topic.kind" type="radio" :name="`kind-${i}`" value="categories" required aria-describedby="topic-help">主分类</label>
          <label class="check" :for="`tags-${i}`"><input :id="`tags-${i}`" v-model="topic.kind" type="radio" :name="`kind-${i}`" value="tags" required aria-describedby="topic-help">主题标签</label>
        </fieldset>
        <label :for="`slug-${i}`">主题地址（必填）</label>
        <input :id="`slug-${i}`" v-model.trim="topic.slug" :name="`slug-${i}`" aria-describedby="topic-help" required spellcheck="false" autocapitalize="none" autocorrect="off">
        <label :for="`title-${i}`">主题标题（选填）</label>
        <input :id="`title-${i}`" v-model.trim="topic.title" :name="`title-${i}`">
        <label :for="`description-${i}`">主题说明</label>
        <textarea :id="`description-${i}`" v-model="topic.description" :name="`description-${i}`" rows="2" />
        <label class="check"><input v-model="topic.index" type="checkbox" :name="`index-${i}`">允许索引此主题页</label>
        <button type="button" @click="topics.splice(i, 1); edit()">移除主题 {{ i + 1 }} 的设置</button>
      </fieldset>
      <button type="button" @click="addTopic">添加主题设置</button>
    </fieldset>
    <div class="actions">
      <button type="submit" :disabled="!!busy">{{ busy === 'save' ? '正在保存…' : '保存发布设置' }}</button>
      <button type="button" :disabled="!!busy || dirty" @click="run('preview')">{{ busy === 'preview' ? '正在预览…' : '预览公开范围' }}</button>
    </div>
    <p v-if="dirty">有未保存的修改，请先保存再预览。</p>
    <p v-if="saved" role="status">已保存，尚未导出。请预览公开范围。</p>
  </form>
  <p v-if="busy === 'load'" role="status">正在读取发布设置…</p>
  <template v-if="error">
    <p ref="problem" role="alert" tabindex="-1">{{ error }}</p>
    <button type="button" :disabled="!!busy" @click="run('load')">{{ form ? '放弃输入并重新载入' : '重试' }}</button>
  </template>
  <section v-if="report" aria-labelledby="preview-title">
    <h2 id="preview-title">公开范围预览</h2>
    <p role="status">笔记 {{ report.notes }}　博客 {{ report.articles }}　收藏 {{ report.bookmarks }}</p>
    <p v-for="warning in report.warnings" :key="warning">{{ warning }}</p>
    <ul v-if="report.selected.length">
      <li v-for="entry in report.selected" :key="entry"><code>{{ entry }}</code></li>
    </ul>
    <p v-else>没有可公开的内容。请检查排除规则和归档路径。</p>
    <p>这里只列出当前文件和网址。要核对新增、变更和撤下的内容，请在终端运行 <code>lazynote publish &lt;checkout&gt; --preview</code> 与独立检出比较。</p>
  </section>
</template>

<style scoped>
code, #exclude, #manifest { font-family: var(--mono); }
label:not(.check) { margin-bottom: .25rem; }
input, textarea { font-size: 1rem; }
input:user-invalid { border-color: var(--danger); }
.check { display: flex; align-items: center; min-height: 3rem; margin-block: .25rem; }
.topic { border-inline-start: 2px solid var(--rule); padding-inline-start: 1rem; margin-block: 1rem; }
.topic legend { font-size: 1rem; }
.actions { display: flex; flex-wrap: wrap; gap: .5rem; }
button { min-height: 3rem; }
section { margin-top: 2rem; }
li { margin-block: .5rem; }
</style>
