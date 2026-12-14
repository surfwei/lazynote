<script setup>
import { ref } from 'vue'
import { useTimeout } from 'vue-hooks-plus'

/** A fresh component per attempt resets both thresholds without replacing the form.
 * @type {Readonly<{path:string}>} */
const props = defineProps({ path: { type: String, required: true } })
defineEmits(['cancel', 'retry'])
/** Distinguish simultaneous reads within the same panel.
 * @type {string} */
const label = {
  settings: '工作区设置', models: '模型配置', 'models/prompt': '分类偏好', taxonomy: '分类与词典',
  health: '工作区检查', history: '修订历史', publish: '发布与 SEO',
}[props.path]
/** Do not flash progress for ordinary local reads.
 * @type {import('vue').Ref<boolean>} */
const slow = ref(false)
/** Show recovery actions only after a prolonged delay.
 * @type {import('vue').Ref<boolean>} */
const stalled = ref(false)
useTimeout(/** Reveal indeterminate progress.
 * @returns {void}
 */ () => { slow.value = true }, 3000)
useTimeout(/** Offer a fresh attempt without restarting the panel.
 * @returns {void}
 */ () => { stalled.value = true }, 8000)
</script>

<template>
  <div v-if="slow" class="read-status">
    <label>正在读取{{ label }}…<progress /></label>
    <template v-if="stalled">
      <button type="button" :aria-label="`取消读取${label}`" @click="$emit('cancel')">取消读取</button>
      <button type="button" :aria-label="`重试读取${label}`" @click="$emit('retry')">重试</button>
    </template>
  </div>
</template>

<style scoped>
.read-status { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; padding: .5rem; background: var(--paper); border-inline-start: .25rem solid var(--accent-rule); }
label { margin: 0; flex: 1 1 12rem; }
progress { display: block; width: 100%; accent-color: var(--primary); }
</style>
