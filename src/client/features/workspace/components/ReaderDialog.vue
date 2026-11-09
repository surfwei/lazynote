<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import BaseIcon from '../../../components/base/BaseIcon.vue'
import { kinds, renderMarkdown, safeUrl, titleOf } from '../../../presentation.js'
import { displayDate, useWorkspace } from '../../../stores/workspace.js'
/** Read the latest snapshot while retaining stable selection across refreshes.
 * @type {ReturnType<typeof useWorkspace>}
 */
const store = useWorkspace()
/** Native modal provides focus trapping and Escape behavior without a custom keyboard implementation.
 * @type {import('vue').Ref<HTMLDialogElement|null>}
 */
const dialog = ref(null)
/** Background scrolling belongs to the layout, not this business view.
 * @type {HTMLElement|null}
 */
let root = null
/** Preserve any preexisting scroll policy exactly when the reader closes.
 * @type {string}
 */
let overflow = ''
/** Preserve the card position even if a refresh updates content under the modal.
 * @type {number}
 */
let position = 0
/** Restore keyboard focus to the originating card when it is still available.
 * @type {HTMLElement|null}
 */
let origin = null
/** Open in the top layer and lock the one background scroll root.
 * @returns {void}
 */
function open() {
  root = document.querySelector('[data-scroll-root]')
  origin = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null
  if (root) {
    overflow = root.style.overflow
    position = root.scrollTop
    root.style.overflow = 'hidden'
  }
  dialog.value?.showModal()
}
/** Close reading without resetting any filter or changing a source file.
 * @returns {void}
 */
function close() {
  store.selectedId = ''
}
/** Release the modal lock and restore the original card context on every exit path.
 * @returns {void}
 */
function unlock() {
  dialog.value?.close()
  if (root) {
    root.style.overflow = overflow
    root.scrollTop = position
  }
  if (origin?.isConnected)
    origin.focus({ preventScroll: true })
  else root?.focus({ preventScroll: true })
}
onMounted(open)
onBeforeUnmount(unlock)
</script>

<template>
  <dialog ref="dialog" class="reader z-[1200]" aria-labelledby="reader-title" @close="close">
    <header class="reader-toolbar">
      <span>{{ kinds[store.selected.kind].label }} · 只读</span>
      <div class="reader-actions">
        <button
          class="icon-button"
          :disabled="store.loading"
          aria-label="刷新当前阅读内容"
          @click="store.refresh"
        >
          <BaseIcon name="refresh" :class="{ spinning: store.loading }" />
        </button><button autofocus class="icon-button" aria-label="关闭阅读，返回卡片" @click="close">
          <BaseIcon name="close" />
        </button>
      </div>
    </header>
    <section class="reader-body scroll-section" aria-label="原文阅读区" tabindex="0">
      <div v-if="store.error" class="notice notice-error" role="alert">
        <span>刷新失败，保留上次内容。{{ store.error }}</span><button class="text-button" @click="store.retry">
          重试
        </button>
      </div>
      <h1 id="reader-title">
        {{ titleOf(store.selected) }}
      </h1>
      <div class="reader-meta">
        <time :datetime="store.selected.date">{{
          displayDate(store.selected.date, store.zone)
        }}</time><span v-if="store.selected.due">截止 {{ displayDate(store.selected.due, store.zone) }}</span><span v-if="store.selected.kind === 'task'"><BaseIcon :name="store.selected.done ? 'check' : 'circle'" />{{
          store.selected.done ? "已完成" : "未完成"
        }}</span>
        <span v-if="store.selected.tagStatus === 'tagged'">已打标签</span>
        <span v-if="store.selected.archiveStatus === 'archived'">已归档</span>
      </div>
      <div v-if="store.selected.tags.length" class="reader-tags">
        <button
          v-for="tag in store.selected.tags"
          :key="tag"
          class="tag"
          @click="store.applyTag(tag)"
        >
          #{{ tag }}
        </button>
      </div>
      <p v-if="!store.selected.sourceAvailable" class="notice">
        源文件不可用，显示保留的原文。
      </p>
      <p v-if="store.selected.tagStatus === 'pending'" class="reader-hint">
        待打标签 · <code>lazynote tag</code>
      </p>
      <div v-if="store.selected.tagStatus === 'error'" class="notice notice-error">
        <span>打标签未完成：{{ store.selected.tagError || "请检查模型配置或正文获取情况" }} ·
          <code>lazynote tag</code> 重试</span>
      </div>
      <p v-if="store.selected.archiveStatus === 'pending'" class="reader-hint">
        待归档 · <code>lazynote archive</code>
      </p>
      <div v-if="store.selected.archiveStatus === 'error'" class="notice notice-error">
        <span>归档失败：{{ store.selected.archiveError || "请检查归档路径" }} ·
          <code>lazynote archive</code> 重试</span>
      </div>
      <div
        v-if="store.selected.content.trim()"
        class="markdown"
        v-html="renderMarkdown(store.selected.content)"
      />
      <p v-else class="reader-hint">
        原文为空。
      </p>
      <section v-if="store.selected.url" class="collected-section">
        <a
          class="original-link"
          :href="safeUrl(store.selected.url) || undefined"
          target="_blank"
          rel="noopener noreferrer"
        >{{ store.selected.url }}<BaseIcon name="arrow" /></a>
        <p v-if="store.selected.collectionStatus === 'error'" class="notice notice-error">
          正文获取失败：{{ store.selected.collectionError || "请稍后重试" }} · <code>lazynote tag</code> 重试。链接和备注已保留。
        </p>
        <p v-else-if="!store.selected.collectedContent" class="reader-hint">
          {{
            store.selected.collectionStatus === "saved"
              ? "没有可显示的留存正文。"
              : "正文尚未获取 · lazynote tag"
          }}
        </p>
        <template v-if="store.selected.collectedContent">
          <h2>{{ store.selected.collectedTitle || "留存正文" }}</h2>
          <div class="markdown" v-html="renderMarkdown(store.selected.collectedContent)" />
        </template>
      </section>
      <footer class="source-footer">
        <dl>
          <div>
            <dt>来源</dt>
            <dd>
              <code>{{ store.selected.source }}</code>
            </dd>
          </div>
          <div>
            <dt>{{ store.selected.archivePath ? "上次归档" : "归档" }}</dt>
            <dd>{{ store.selected.archivePath || "尚未归档" }}</dd>
          </div>
          <div>
            <dt>收录</dt>
            <dd>{{ displayDate(store.selected.createdAt, store.zone) }}</dd>
          </div>
          <div>
            <dt>修改</dt>
            <dd>{{ displayDate(store.selected.updatedAt, store.zone) }}</dd>
          </div>
        </dl>
      </footer>
    </section>
    <div v-if="store.toast" class="toast z-[1400]" role="alert" aria-live="assertive">
      <span>{{ store.toast }}</span><button class="icon-button" aria-label="关闭错误提示" @click="store.toast = ''">
        <BaseIcon name="close" />
      </button>
    </div>
    <div
      v-if="store.loading && store.elapsed >= 3"
      class="notice reader-request-status"
      role="status"
    >
      <span>正在读取最新文件…</span><template v-if="store.elapsed >= 8">
        <button class="text-button" @click="store.cancel">
          取消读取
        </button><button class="text-button" @click="store.retry">
          重试
        </button>
      </template>
    </div>
  </dialog>
</template>
