<script setup>
import { computed, onBeforeUnmount, onMounted, provide, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { topicArchive, topicPage } from '../../../topics.js'
import BaseIcon from '../../components/base/BaseIcon.vue'
import { kinds } from '../../presentation.js'
import { homeRoute } from '../../public-mode.js'
import { useReading } from '../../stores/reading.js'
import { useWorkspace } from '../../stores/workspace.js'
import RecordCard from './components/RecordCard.vue'
import TopicLinks from './components/TopicLinks.vue'
import WorkspacePagination from './components/WorkspacePagination.vue'

/** Vue Router decodes tag names, including reserved characters, exactly once.
 * @type {Readonly<{tag:string}>} */
const props = defineProps({ tag: { type: String, required: true } })
/** Use the unfiltered collection, not the last active content type.
 * @type {ReturnType<typeof useWorkspace>} */
const store = useWorkspace()
/** Page numbers travel with topic history, independently of list pagination.
 * @type {ReturnType<typeof useRoute>} */
const route = useRoute()
/** Keep back navigation inside the reader even for a direct visit.
 * @type {ReturnType<typeof useRouter>} */
const router = useRouter()
/** Focus destination for pagination and switching topics.
 * @type {import('vue').TemplateRef<HTMLHeadingElement>} */
const heading = useTemplateRef('heading')
/** Do not recalculate topic frequencies when just the page changes.
 * @type {import('vue').ComputedRef<ReturnType<typeof topicArchive>>} */
const archive = computed(collectTopic)
/** Keep the topic's group order across page boundaries.
 * @type {ReturnType<typeof useReading>} */
const reading = useReading()
provide('startReading', /** Flatten the complete archive only when opening a record.
 * @returns {void}
 */ () => reading.start(archive.value.groups.flatMap(group => group.records.map(record => record.id))))
/** Only one page of cards mounts, regardless of the number of kinds.
 * @type {import('vue').ComputedRef<ReturnType<typeof topicPage>>} */
const results = computed(visiblePage)

/** Aggregate the selected topic over all records, including drafts.
 * @returns {ReturnType<typeof topicArchive>} Full archive and related topics.
 */
function collectTopic() {
  return topicArchive(store.records, props.tag)
}
/** Resolve direct URLs and clamp a page after refreshing a shorter collection.
 * @returns {ReturnType<typeof topicPage>} The available page of groups.
 */
function visiblePage() {
  return topicPage(archive.value.groups, Number(route.query.page))
}
/** Replace only topic pagination so returning to its source takes one step.
 * @param {number} page One-based page requested by the shared pagination controls.
 * @returns {void}
 */
function changePage(page) {
  void router.replace({ name: 'topic', params: { tag: props.tag }, query: page === 1 ? {} : { page } })
}
/** Restore the actual source, or offer home for a fresh browser tab.
 * @returns {void}
 */
function goBack() {
  if (router.options.history.state.back)
    router.back()
  else
    void router.replace({ name: homeRoute })
}
/** Keep browser and keyboard context aligned after navigation, not on background refreshes.
 * @returns {void}
 */
function announcePage() {
  document.title = `${props.tag} · 主题 · 懒记`
  heading.value?.focus({ preventScroll: true })
}
/** Load direct visits through the same read-only request used by the list.
 * @returns {void}
 */
function mount() {
  announcePage()
  void store.refresh()
}
watch(() => route.fullPath, announcePage, { flush: 'post' })
onMounted(mount)
onBeforeUnmount(store.cancel)
</script>

<template>
  <div class="topic-page">
    <button type="button" class="text-button back" @click="goBack">
      <BaseIcon name="previous" />{{ router.options.history.state.back ? '返回上页' : '返回首页' }}
    </button>
    <header class="collection-heading">
      <div class="collection-intro">
        <h1 ref="heading" tabindex="-1">主题：{{ tag }}</h1>
        <span v-if="store.snapshot" role="status">{{ results.total }} 条 · 每页 24 条</span>
      </div>
      <WorkspacePagination
        v-if="results.pageCount > 1"
        class="workspace-pagination--top"
        :page="results.page"
        :page-count="results.pageCount"
        @change="changePage"
      />
    </header>
    <div v-if="store.error" class="notice notice-error" role="alert">
      <span>{{ store.snapshot ? '刷新失败，保留上次内容。' : '读取失败。' }}{{ store.error }}</span>
      <button class="text-button" @click="store.retry">重试</button>
    </div>
    <div v-else-if="store.loading && (!store.snapshot || store.elapsed >= 3)" class="notice" role="status">
      <span>正在读取本地文件…</span>
      <template v-if="store.elapsed >= 8">
        <button class="text-button" @click="store.cancel">取消读取</button>
        <button class="text-button" @click="store.retry">重试</button>
      </template>
    </div>
    <section v-else-if="!store.snapshot" class="results-empty">
      <h2>读取已取消</h2>
      <button class="button" @click="store.refresh">重新读取</button>
    </section>
    <template v-if="store.snapshot">
      <TopicLinks heading="相近主题" :tags="archive.related.slice(0, 6)" />
      <section v-if="!results.total" class="results-empty">
        <h2>这个主题下还没有记录</h2>
        <RouterLink class="text-button" :to="{ name: homeRoute }">返回首页</RouterLink>
      </section>
      <section v-for="group in results.groups" :key="group.kind" class="topic-section" :aria-busy="store.loading">
        <h2>{{ kinds[group.kind].label }}</h2>
        <div class="card-browser card-grid">
          <RecordCard v-for="record in group.records" :key="record.id" :record="record">
            <template #tags>
              <div class="record-tags tag-list">
                <RouterLink
                  v-for="name in record.tags"
                  :key="name"
                  class="tag"
                  :class="{ 'tag--active': name === tag }"
                  :to="{ name: 'topic', params: { tag: name } }"
                  :aria-label="`查看主题：${name}`"
                >
                  <span class="tag-prefix" aria-hidden="true">#</span><span class="tag-label">{{ name }}</span>
                </RouterLink>
              </div>
            </template>
          </RecordCard>
        </div>
      </section>
      <WorkspacePagination
        v-if="results.pageCount > 1"
        :page="results.page"
        :page-count="results.pageCount"
        @change="changePage"
      />
    </template>
  </div>
</template>

<style scoped>
.topic-page { max-inline-size: 76rem; margin: 1rem auto 3rem; padding-inline: var(--gutter); overflow-wrap: anywhere; }
.back { display: inline-flex; align-items: center; gap: 0.25rem; min-block-size: 44px; margin-block-end: 0.5rem; }
.topic-section h2 { margin-block: 1.25rem 0.625rem; font-size: 1.125rem; font-weight: 600; }
.tag { color: var(--accent); text-decoration: underline; }
.tag[aria-current='page'] { border-color: var(--accent-rule); text-decoration: none; }
</style>
