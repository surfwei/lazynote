<script setup>
import { topicRoute } from '../../../publication.js'
import { useWorkspace } from '../../../stores/workspace.js'

/** Keep the original label visible. A stable focus target distinguishes identical tags on different records.
 * @type {{tags:string[],recordId?:string}} */
const props = defineProps({ tags: { type: Array, required: true }, recordId: String })
/** Show matching list conditions without making topic navigation a filter toggle.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
</script>

<template>
  <div v-if="tags.length" class="tag-list" role="group" aria-label="主题标签">
    <RouterLink
      v-for="tag in props.tags"
      :id="recordId ? `topic-${recordId}-${encodeURIComponent(tag)}` : undefined"
      :key="tag"
      class="tag"
      :class="{ 'tag--active': $route.meta.category && store.selectedTags.includes(tag) }"
      :to="topicRoute(tag)"
      :aria-label="`查看主题：${tag}`"
      :title="`查看主题：${tag}`"
    >
      <span class="tag-prefix" aria-hidden="true">#</span><span class="tag-label">{{ tag }}</span>
    </RouterLink>
  </div>
</template>

<style scoped>
.tag[aria-current] { color: var(--accent); border-color: var(--accent-rule); background: var(--accent-wash); }
</style>
