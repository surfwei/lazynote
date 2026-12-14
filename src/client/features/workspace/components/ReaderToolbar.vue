<script setup>
import { computed, useId, useTemplateRef } from 'vue'
import BaseIcon from '../../../components/base/BaseIcon.vue'
import { safeUrl } from '../../../presentation.js'
import { publication, recordRoute } from '../../../publication.js'
import { useLocalView } from '../../../stores/local-view.js'
import { useReading } from '../../../stores/reading.js'
import { useWorkspace } from '../../../stores/workspace.js'
import ReaderCopy from './ReaderCopy.vue'

/** The page owns history, scroll targets and column visibility.
 * @type {Readonly<{readerLink:()=>string,backLabel:string,listOpen:boolean,outlineOpen:boolean,hasOutline:boolean}>} */
const props = defineProps({
  readerLink: { type: Function, required: true },
  backLabel: { type: String, required: true },
  listOpen: Boolean,
  outlineOpen: Boolean,
  hasOutline: Boolean,
})
/** Commands that affect the page outside the toolbar.
 * @type {(event:'back'|'list'|'outline'|'source'|'top')=>void} */
const emit = defineEmits(['back', 'list', 'outline', 'source', 'top'])
/** Navigation follows the captured result set, never the current page of cards.
 * @type {ReturnType<typeof useReading>} */
const reading = useReading()
/** Link controls only appear for a permitted original URL.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Appearance preferences apply immediately without changing the source record.
 * @type {ReturnType<typeof useLocalView>} */
const view = useLocalView()
/** Keep the disclosure attached to this page, including when replacing a record.
 * @type {string} */
const moreId = useId()
/** Native popover handles Escape, outside clicks and keyboard return.
 * @type {import('vue').TemplateRef<HTMLElement>} */
const more = useTemplateRef('more')
/** Never use an untrusted file value directly for the outbound link.
 * @type {import('vue').ComputedRef<string>} */
const original = computed(() => store.selected?.kind === 'link' ? safeUrl(store.selected.url || '') : '')

/** Return focus to the requested part of the article after closing the panel.
 * @param {'top'|'source'} destination In-page reading control.
 * @returns {void}
 */
function navigate(destination) {
  more.value.hidePopover()
  emit(destination)
}
</script>

<template>
  <header class="reader-toolbar">
    <button type="button" class="tool" :aria-label="backLabel" :title="backLabel" @click="emit('back')">
      <BaseIcon name="back" /><span>{{ backLabel }}</span>
    </button>
    <template v-if="reading.order.length">
      <button
        type="button" class="tool" aria-label="当前列表" :title="listOpen ? '收起当前列表' : '展开当前列表'"
        :aria-expanded="listOpen" @click="emit('list')"
      >
        <BaseIcon name="list" /><span>当前列表</span>
      </button>
      <nav v-if="reading.cursor" aria-label="连续阅读">
        <RouterLink v-if="reading.cursor.previous" replace rel="prev" class="tool" aria-label="上一篇" title="上一篇" :to="recordRoute(reading.cursor.previous)">
          <BaseIcon name="previous" />
        </RouterLink>
        <button v-else disabled type="button" class="tool" aria-label="已是首篇" title="已是首篇"><BaseIcon name="previous" /></button>
        <span class="count">{{ reading.cursor.index }} / {{ reading.cursor.total }}</span>
        <RouterLink v-if="reading.cursor.next" replace rel="next" class="tool" aria-label="下一篇" title="下一篇" :to="recordRoute(reading.cursor.next)">
          <BaseIcon name="next" />
        </RouterLink>
        <button v-else disabled type="button" class="tool" aria-label="已是末篇" title="已是末篇"><BaseIcon name="next" /></button>
      </nav>
    </template>
    <div class="actions">
      <button
        v-if="hasOutline" type="button" class="tool" aria-label="文章目录" :title="outlineOpen ? '收起文章目录' : '展开文章目录'"
        :aria-expanded="outlineOpen" @click="emit('outline')"
      >
        <BaseIcon name="toc" /><span>目录</span>
      </button>
      <button
        v-if="store.selected || view.focus" type="button" class="tool" :aria-pressed="view.focus"
        :aria-label="view.focus ? '退出专注模式' : '专注模式'" :title="view.focus ? '退出专注模式 (Esc)' : '专注模式'"
        @click="view.focus = !view.focus"
      >
        <BaseIcon name="focus" /><span>{{ view.focus ? '退出专注' : '专注' }}</span>
      </button>
      <a v-if="original" class="tool original-link" :href="original" aria-label="阅读原文" :title="original" target="_blank" rel="noopener noreferrer">
        <span>阅读原文</span><BaseIcon name="arrow" />
      </a>
      <template v-if="store.selected">
        <button type="button" class="tool" :popovertarget="moreId" aria-label="更多阅读操作" title="更多阅读操作">
          <BaseIcon name="more" />
        </button>
        <div :id="moreId" :key="store.selected.id" ref="more" popover="auto" class="more" role="group" aria-label="更多阅读操作">
          <ReaderCopy :label="publication ? '复制文章链接' : '复制本地链接'" :text="props.readerLink" />
          <ReaderCopy v-if="original" label="复制原网址" :text="() => original" />
          <button type="button" @click="navigate('top')">从头阅读</button>
          <button v-if="!publication" type="button" @click="navigate('source')">{{ store.selected.kind === 'link' ? '来源与维护信息' : '来源信息' }}</button>
          <fieldset>
            <legend>阅读设置</legend>
            <label>
              正文字号 <span>{{ view.fontSize }} px</span>
              <input v-model.number="view.fontSize" type="range" min="14" max="28" :aria-valuetext="`${view.fontSize} 像素`">
            </label>
            <label>
              正文宽度 <span>{{ view.readingWidth }} px</span>
              <input v-model.number="view.readingWidth" type="range" min="560" max="1120" step="20" :aria-valuetext="`${view.readingWidth} 像素`">
            </label>
          </fieldset>
        </div>
      </template>
    </div>
  </header>
</template>

<style scoped>
.reader-toolbar, nav, .actions, .tool { display: flex; align-items: center; }
.reader-toolbar { position: sticky; inset-block-start: 0; z-index: 10; block-size: var(--toolbar-height); padding-inline: .75rem; background: var(--paper); border-block-end: 1px solid var(--rule); font-size: .875rem; }
nav { margin-inline-start: 1rem; }
.count { font-variant-numeric: tabular-nums; color: var(--muted); }
.actions { margin-inline-start: auto; }
.tool { min-block-size: 44px; min-inline-size: 44px; padding-inline: .75rem; justify-content: center; gap: .5rem; white-space: nowrap; }
.tool:disabled { cursor: not-allowed; }
.tool:hover:not(:disabled), .tool:has(+ :popover-open) { background: var(--paper-inset); }
.tool[aria-expanded='true'], .tool[aria-pressed='true'] { color: var(--accent); box-shadow: inset 0 -2px var(--accent-rule); }
.tool:focus-visible, .more :deep(button:focus-visible) { outline-offset: -2px; }
.tool .base-icon { font-size: 1.125rem; }
.original-link { color: var(--accent); }
.more { position: fixed; inset: calc(var(--header-height) + var(--toolbar-height)) .75rem auto auto; margin: 0; inline-size: min(19rem, 100vw - 1.5rem); max-block-size: calc(100dvh - var(--header-height) - var(--toolbar-height) - .75rem); overflow: auto; overscroll-behavior: contain; color: var(--ink); background: var(--paper); box-shadow: var(--overlay-shadow); border: 1px solid var(--rule); }
.more :deep(.reader-copy) { display: block; }
.more :deep([role='status']:not(:empty)) { display: block; padding: 0 1rem .625rem; }
.more :deep(button) { display: block; inline-size: 100%; min-block-size: 44px; padding: .5rem 1rem; text-align: start; color: var(--ink); text-decoration: none; }
.more :deep(button:hover) { background: var(--paper-inset); }
fieldset { margin-block-start: .375rem; padding: 1rem; border-block-start: 1px solid var(--rule); }
legend { float: inline-start; inline-size: 100%; margin-block-end: .875rem; font-weight: 600; }
label { display: grid; grid-template-columns: 1fr auto; clear: both; }
label + label { margin-block-start: .75rem; }
label span { color: var(--muted); font-family: var(--mono); }
input { grid-column: 1 / -1; inline-size: 100%; min-block-size: 32px; cursor: pointer; }
@media (width < 52rem) {
  .reader-toolbar { padding-inline: .25rem; }
  nav { margin: 0; }
  .tool { padding-inline: .5rem; }
  .tool span { display: none; }
}
@media (width < 30rem) { .count { display: none; } }
@media (width < 23rem) { .tool { min-inline-size: calc((100vw - .5rem) / 8); padding-inline: 0; } }
</style>
