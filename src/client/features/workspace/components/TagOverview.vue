<script setup>
import { useId } from 'vue'
import { useWorkspace } from '../../../stores/workspace.js'

/** Category-local selection and overview state never mutate content files.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Associate the disclosure trigger with only this mounted overview.
 * @type {string} */
const id = useId()
</script>

<template>
  <section class="topic-overview" aria-label="标签筛选">
    <div class="topic-heading">
      <button type="button" class="topic-toggle" :aria-expanded="store.tagView.expanded" :aria-controls="id" @click="store.tagView.expanded = !store.tagView.expanded">
        标签<span aria-hidden="true">{{ store.tagView.expanded ? '⌃' : '⌄' }}</span>
      </button>
      <span v-if="store.selectedTags.length" class="topic-hint">已选 {{ store.selectedTags.length }} 个 · 全部满足</span>
      <button v-if="store.selectedTags.length" type="button" class="text-button" @click="store.clearTags">清空标签筛选</button>
    </div>
    <div v-if="store.selectedTags.length" class="tag-list selected-topics" role="group" aria-label="已选标签">
      <button v-for="tag in store.selectedTags" :key="tag" type="button" class="tag tag--active" :aria-label="`移除标签：${tag}`" @click="store.toggleTag(tag)">
        <span class="tag-prefix" aria-hidden="true">#</span><span class="tag-label">{{ tag }}</span><span aria-hidden="true">×</span>
      </button>
    </div>
    <div :id="id" v-show="store.tagView.expanded" class="topic-panel">
      <div class="topic-search">
        <label class="search-field"><span class="sr-only">搜索标签名</span><input v-model="store.tagView.query" type="search" placeholder="搜索标签名…"></label>
        <button v-if="store.tagView.query" type="button" class="text-button" @click="store.tagView.query = ''">清空标签搜索</button>
      </div>
      <p class="topic-hint">数量为当前{{ store.nav === 'link' ? '收藏' : '博客（含草稿）' }}总量，不随其他筛选变化；按数量排序。</p>
      <fieldset v-if="store.tagOptions.length" class="topic-options">
        <legend>选择标签（全部满足）</legend>
        <div class="topic-choices">
          <label v-for="option in store.tagOptions" :key="option.name" class="topic-choice" :class="{ 'topic-choice--selected': store.selectedTags.includes(option.name) }">
            <input type="checkbox" :checked="store.selectedTags.includes(option.name)" @change="store.toggleTag(option.name)">
            <span class="topic-name">{{ option.name }}</span><span class="topic-count">{{ option.count }} 条</span>
          </label>
        </div>
      </fieldset>
      <p v-else class="topic-hint" role="status">{{ store.tagView.query.trim() ? '没有匹配标签，可清空标签搜索。' : '当前分类暂无标签。' }}</p>
    </div>
  </section>
</template>

<style scoped>
.topic-overview { min-width: 0; margin-top: 14px; }
.topic-heading, .topic-search { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
.topic-toggle { display: inline-flex; align-items: center; gap: 12px; min-height: 44px; padding: 0 10px; border: 1px solid var(--rule); border-radius: 8px; font-size: 14px; }
.topic-toggle[aria-expanded="true"] { border-color: #94ad91; background: #f4f6f3; }
.topic-hint { color: var(--muted); font-size: 14px; overflow-wrap: anywhere; }
.selected-topics { margin-top: 8px; }
.selected-topics .tag { min-height: 44px; }
.topic-panel { min-width: 0; margin-top: 10px; padding: 14px; border: 1px solid var(--rule); border-radius: 10px; }
.topic-search .search-field { flex-basis: 160px; }
.topic-panel > .topic-hint { margin: 12px 0; }
.topic-options { min-width: 0; margin: 0; padding: 0; border: 0; }
.topic-options legend { margin-bottom: 10px; font-size: 14px; }
.topic-choices { display: flex; flex-wrap: wrap; gap: 8px; }
.topic-choice { display: inline-flex; align-items: center; gap: 8px; min-width: 0; max-width: 100%; min-height: 44px; padding: 8px 10px; border: 1px solid #e6ebe6; border-radius: 8px; background: #f4f6f3; font-size: 14px; cursor: pointer; }
.topic-choice--selected { border-color: #94ad91; background: #e5eee2; color: #294b33; }
.topic-choice:has(input:focus-visible) { outline: 2px solid #596a5c; outline-offset: 3px; }
.topic-choice input { flex: none; width: 1.1em; height: 1.1em; margin: 0; accent-color: #294b33; }
.topic-name { min-width: 0; overflow-wrap: anywhere; }
.topic-count { flex: none; color: var(--muted); font-variant-numeric: tabular-nums; }
</style>
