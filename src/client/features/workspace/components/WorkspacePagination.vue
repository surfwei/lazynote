<script setup>
/** Pagination is presentation-only; the workspace owns category-local state.
 * @type {Readonly<{page:number,pageCount:number}>}
 */
const props = defineProps({
  page: { type: Number, required: true },
  pageCount: { type: Number, required: true },
})
/** Request a valid destination without changing content or browser history.
 * @type {(event:'change',page:number)=>void}
 */
const emit = defineEmits(['change'])
</script>

<template>
  <nav class="workspace-pagination" aria-label="列表分页">
    <slot />
    <button :disabled="props.page === 1" aria-label="第一页" @click="emit('change', 1)">
      首页
    </button>
    <button :disabled="props.page === 1" @click="emit('change', props.page - 1)">
      上一页
    </button>
    <span role="status" aria-live="polite">第 {{ props.page }} / {{ props.pageCount }} 页</span>
    <button :disabled="props.page === props.pageCount" @click="emit('change', props.page + 1)">
      下一页
    </button>
    <button :disabled="props.page === props.pageCount" aria-label="最后一页" @click="emit('change', props.pageCount)">
      末页
    </button>
  </nav>
</template>
