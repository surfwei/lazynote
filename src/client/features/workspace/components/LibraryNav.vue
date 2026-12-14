<script setup>
import BaseIcon from '../../../components/base/BaseIcon.vue'
import { categoryRoutes, kinds } from '../../../presentation.js'
import { publication } from '../../../publication.js'

/** Desktop and mobile share labels, ordering and real link destinations.
 * @type {{label:string,items:[string,string,import('../../../types.js').IconName][]}[]} */
const sections = [
  ...publication ? [] : [{ label: '', items: [['home', '首页', 'home'], ['recent', '最近阅读', 'recent']] }],
  { label: '内容库', items: [
    [categoryRoutes.note, kinds.note.label, 'note'],
    [categoryRoutes.article, kinds.article.label, 'article'],
    [categoryRoutes.link, kinds.link.label, 'link'],
  ] },
  { label: '探索', items: [['categories', '分类', 'categories'], ['tags', '标签', 'tags'], ['archives', '时间归档', 'calendar']] },
]
/** Keep accessible labels when only glyphs are visible.
 * @type {{collapsed:boolean}} */
const props = defineProps({ collapsed: Boolean })
/** The shell owns dialogs and their focus return targets.
 * @type {(event:'navigate'|'appearance')=>void} */
const emit = defineEmits(['navigate', 'appearance'])
</script>

<template>
  <nav class="library-nav" :class="{ collapsed: props.collapsed }" aria-label="知识库导航">
    <div v-for="section in sections" :key="section.label" class="nav-group">
      <h2 v-if="section.label && !collapsed">{{ section.label }}</h2>
      <RouterLink v-for="[name, label, icon] in section.items" :key="name" :to="{ name }" :title="collapsed ? label : undefined" :aria-label="label" @click.left.exact="emit('navigate')">
        <BaseIcon :name="icon" /><span v-if="!collapsed">{{ label }}</span>
      </RouterLink>
    </div>
    <button type="button" aria-haspopup="dialog" aria-label="外观偏好" :title="collapsed ? '外观偏好' : undefined" @click="emit('appearance')">
      <BaseIcon name="settings" /><span v-if="!collapsed">外观偏好</span>
    </button>
  </nav>
</template>

<style scoped>
.library-nav { display: flex; flex-direction: column; inline-size: clamp(12rem, 15vw, 15rem); block-size: 100%; overflow: auto; overscroll-behavior: contain; border-inline-end: 1px solid var(--rule); background: var(--paper); }
.nav-group { padding-block: var(--space); }
.nav-group + .nav-group { border-block-start: 1px solid var(--paper-inset); }
h2 { margin: 0 1.25rem .375rem; color: var(--muted); font-size: .875rem; font-weight: 600; }
a, button { display: flex; align-items: center; gap: .875rem; padding-inline: 1rem; min-block-size: var(--row-height); border-inline-start: 4px solid transparent; color: var(--ink); font-size: .9375rem; }
button { flex-shrink: 0; margin-block-start: auto; border-block-start: 1px solid var(--paper-inset); min-block-size: 3rem; }
.library-nav :deep(.base-icon) { font-size: 1.125rem; }
:is(button, a):hover { background: var(--canvas); }
:is(button, a):focus-visible { outline-offset: -2px; }
a[aria-current] { color: var(--accent); background: var(--accent-wash); border-inline-start-color: var(--accent-rule); font-weight: 600; }
.collapsed { inline-size: 3.5rem; }
.collapsed :is(a, button) { justify-content: center; padding-inline: 0 4px; }
</style>
