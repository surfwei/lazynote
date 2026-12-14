<script setup>
import { nextTick, onMounted, ref } from 'vue'
import { settingApi } from '../api/modules/setting.api.js'

/** @typedef {import('../../taxonomy.js').Category} Category */
/** @typedef {import('../../taxonomy.js').Taxonomy} Taxonomy */
/** Original report is read-only; retrying a rejected edit must not mutate the list.
 * @type {object} */
const props = defineProps({ info: Object, selection: Object, loading: Boolean })
/** A fresh report is fetched on success or explicit discard after a conflict.
 * @type {Function} */
const emit = defineEmits(['cancel', 'done'])
/** One form per selection, discarded on cancel.
 * @type {{mode:string,term?:Category,parent?:Category}} */
const { mode, term, parent } = props.selection
/** List references used only to build a new group on submission.
 * @type {Taxonomy} */
const taxonomy = props.info.taxonomy
/** Candidate labels have no slug until explicitly promoted.
 * @type {boolean} */
const existing = Boolean(term?.slug)
/** Only categories may have a parent or change their display name here.
 * @type {boolean} */
const category = mode === 'category'
/** Display name for a new or existing term.
 * @type {import('vue').Ref<string>} */
const name = ref(term?.name ?? '')
/** Stable address independent of the current name.
 * @type {import('vue').Ref<string>} */
const slug = ref(term?.slug ?? '')
/** One alias per line, so punctuation in technical names stays intact.
 * @type {import('vue').Ref<string>} */
const aliases = ref(term?.aliases.join('\n') ?? '')
/** Optional text accompanying the canonical term.
 * @type {import('vue').Ref<string>} */
const description = ref(term?.description ?? '')
/** A leaf can move between root and second level.
 * @type {import('vue').Ref<string>} */
const parentSlug = ref(parent?.slug ?? '')
/** Duplicate and ambiguous disabled words are rejected by the same server validator as the CLI.
 * @type {import('vue').Ref<string>} */
const disabled = ref(mode === 'rules' ? taxonomy.disabled.join('\n') : '')
/** Count distinct records, not occurrences.
 * @type {import('vue').Ref<number>} */
const threshold = ref(taxonomy.threshold)
/** Removal requires an explicit, separately labelled confirmation.
 * @type {import('vue').Ref<boolean>} */
const removing = ref(false)
/** Prevent double submissions.
 * @type {import('vue').Ref<boolean>} */
const busy = ref(false)
/** Preserve rejected fields with the service's corrective diagnostic.
 * @type {import('vue').ShallowRef<Error|null>} */
const error = ref(null)
/** Validation summary focused when a configuration conflict interrupts submission.
 * @type {import('vue').Ref<HTMLElement|null>} */
const diagnostic = ref(null)
/** Focus the active task after switching away from the list.
 * @type {import('vue').Ref<HTMLElement|null>} */
const heading = ref(null)
onMounted(/** Announce the active form.
 * @returns {void} Focus moves without an extra tab stop.
 */ () => heading.value.focus())

/** Convert editable lists without splitting a single name on commas or spaces.
 * @param {string} text Line-separated names.
 * @returns {string[]} Non-empty lines, retaining duplicates for server validation.
 */
function lines(text) {
  return text.split('\n').map(/** Trim only surrounding whitespace.
   * @param {string} line Single spelling.
   * @returns {string} Canonical field input.
   */ line => line.trim()).filter(Boolean)
}

/** Change the selected entry without copying usage fields into YAML or mutating the original tree.
 * @returns {Partial<Taxonomy>} Only the group this form owns.
 */
function changes() {
  if (mode === 'rules')
    return { threshold: threshold.value, disabled: lines(disabled.value) }
  /** Copy exactly the editable fields, preserving child entries on a parent edit.
   * @type {Category} */
  const entry = { name: name.value, slug: slug.value, aliases: lines(aliases.value) }
  if (description.value || term?.description !== undefined)
    entry.description = description.value
  if (term?.children?.length)
    entry.children = term.children
  /** Copy only the affected sibling lists, preserving authored order on edits.
   * @type {Category[]} */
  const roots = category ? [...taxonomy.categories] : [...taxonomy.tags]
  /** Access a mutable copy of a parent's children, or the root list.
   * @param {string} address Parent's stable slug or empty for a root item.
   * @returns {Category[]} Siblings in the new tree.
   */
  function siblings(address) {
    if (!address)
      return roots
    /** Only top-level categories are selectable as parents.
     * @type {number} */
    const index = roots.findIndex(/** Match by address even when a name was edited.
     * @param {Category} item Category under consideration.
     * @returns {boolean} Whether this is the selected parent.
     */ item => item.slug === address)
    roots[index] = { ...roots[index], children: [...(roots[index].children ?? [])] }
    return roots[index].children
  }
  if (existing) {
    /** Identify the original entry independently of any new name or parent.
     * @type {Category[]} */
    const source = siblings(parent?.slug ?? '')
    /** Replace in place unless removing or moving.
     * @type {number} */
    const index = source.findIndex(/** A slug is unique in its namespace.
     * @param {Category} item Original entry.
     * @returns {boolean} Whether this entry is being edited.
     */ item => item.slug === term.slug)
    if (removing.value)
      source.splice(index, 1)
    else if ((parent?.slug ?? '') === parentSlug.value)
      source[index] = entry
    else {
      source.splice(index, 1)
      siblings(parentSlug.value).push(entry)
    }
  }
  else {
    siblings(parentSlug.value).push(entry)
  }
  return category ? { categories: roots } : { tags: roots }
}

/** Persist the edited group only; never update Markdown from this form.
 * @returns {Promise<void>} Reload on success and keep input on failure.
 */
async function save() {
  busy.value = true
  error.value = null
  try {
    await settingApi('PUT', 'taxonomy', { revision: props.info.revision, taxonomy: changes() })
    emit('done', '分类词典已保存。文稿未修改。')
  }
  catch (failure) {
    error.value = failure
    await nextTick()
    diagnostic.value?.focus()
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <form aria-labelledby="edit-heading" @submit.prevent="save">
    <h2 id="edit-heading" ref="heading" tabindex="-1">
      <template v-if="mode === 'rules'">禁用词与转正门槛</template>
      <template v-else>{{ existing ? '编辑' : term ? '转正' : '新增' }}{{ category ? '主分类' : '标签' }} {{ term?.name }}</template>
    </h2>
    <fieldset v-if="mode === 'rules'" :disabled="busy || loading">
      <legend>候选标签</legend>
      <label for="promotion-count">转正门槛（不同记录数）
        <input id="promotion-count" v-model.number="threshold" type="number" name="threshold" min="1" step="1" required>
      </label>
      <p>下次统一整理时按新门槛转正，正式标签不会自动降级。</p>
      <label for="disabled-words">禁用词（每行一个）
        <textarea id="disabled-words" v-model="disabled" name="disabled" rows="6" />
      </label>
      <p>禁用词不能与正式标签或别名重复。禁用不会从文稿中删除原词。</p>
    </fieldset>
    <fieldset v-else-if="!removing" :disabled="busy || loading">
      <legend>名称与地址</legend>
      <label v-if="category && !term?.children?.length" for="parent-category">所属分类
        <select id="parent-category" v-model="parentSlug" name="parent">
          <option value="">一级分类</option>
          <template v-for="root in taxonomy.categories" :key="root.slug">
            <option v-if="root !== term" :value="root.slug">{{ root.name }} 下的二级分类</option>
          </template>
        </select>
      </label>
      <label for="canonical-name">规范名称
        <input id="canonical-name" v-model.trim="name" name="name" :readonly="!category && !!term" required>
      </label>
      <p v-if="category && existing">改名不改文稿。可将旧名称加入别名，保留原来的引用。</p>
      <p v-else-if="!category && term">如需改名，请返回列表选择“改名”，先预览受影响的文稿。</p>
      <label for="term-slug">稳定地址（slug）
        <input id="term-slug" v-model.trim="slug" name="slug" :readonly="existing" required spellcheck="false" aria-describedby="slug-hint">
      </label>
      <p id="slug-hint">以字母或数字开头，可含中文、连字符和下划线。改名不改变地址。</p>
      <label for="term-aliases">别名（选填，每行一个）
        <textarea id="term-aliases" v-model="aliases" name="aliases" rows="3" />
      </label>
      <label for="term-description">说明（选填）
        <textarea id="term-description" v-model="description" name="description" rows="2" />
      </label>
    </fieldset>
    <p v-else>将从词典移除“{{ term.name }}”及其别名。不会修改文稿，已有引用将不再归入这个规范名称。</p>
    <p v-if="error" ref="diagnostic" tabindex="-1" role="alert">{{ error.message }}</p>
    <div class="actions">
      <button type="submit" :disabled="busy || loading">{{ busy ? '正在保存…' : removing ? '确认移除' : '保存设置' }}</button>
      <button type="button" :disabled="busy || loading" @click="emit('cancel')">取消</button>
      <button v-if="existing && !term.children?.length" type="button" :disabled="busy || loading" @click="removing = !removing; error = null">
        {{ removing ? '返回编辑' : '从词典移除' }}
      </button>
      <button v-if="error?.status === 409" type="button" :disabled="loading" @click="emit('done')">放弃输入并重新载入</button>
    </div>
  </form>
</template>

<style scoped>
.actions { display: flex; flex-wrap: wrap; gap: .5rem; }
input, textarea, select { font-size: 1rem; }
input:read-only { color: var(--muted); }
@media (pointer: coarse) { button { min-height: 3rem; } }
</style>
