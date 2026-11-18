<script setup>
/** Display every source label in full on cards and reading pages.
 * @type {Readonly<{tags:string[],activeTags:string[]}>}
 */
const props = defineProps({
  tags: { type: Array, required: true },
  activeTags: { type: Array, required: true },
})
/** Delegate filtering to the list or reader without changing source metadata.
 * @type {(event:'select',tag:string)=>void}
 */
const emit = defineEmits(['select'])
</script>

<template>
  <div v-if="tags.length" class="tag-list" role="group" aria-label="主题标签">
    <button
      v-for="tag in props.tags"
      :key="tag"
      type="button"
      class="tag"
      :class="{ 'tag--active': activeTags.includes(tag) }"
      :aria-pressed="activeTags.includes(tag)"
      :aria-label="`筛选标签：${tag}`"
      :title="tag"
      @click="emit('select', tag)"
    >
      <span class="tag-prefix" aria-hidden="true">#</span><span class="tag-label">{{ tag }}</span>
    </button>
  </div>
</template>
