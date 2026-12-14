import { createPinia, setActivePinia } from 'pinia'
import { expect, test } from 'vitest'
import { useWorkspace } from '../src/client/stores/workspace.js'

/** Build a workspace record with explicit bookmark or article differences.
 * @param {string} id Stable fixture identity.
 * @param {Partial<import('../src/shared.js').NoteRecord>} values Scenario-specific source fields.
 * @returns {import('../src/shared.js').NoteRecord} Complete readonly record.
 */
function record(id, values) {
  return {
    id,
    kind: 'link',
    title: '示例记录',
    content: '',
    source: values.kind === 'article' ? `${id}.md` : 'links.md',
    revision: id,
    sourceAvailable: true,
    createdAt: '2026-11-10T08:00:00Z',
    updatedAt: '2026-11-10T08:00:00Z',
    date: '2026-11-10',
    tags: ['工作'],
    tagStatus: 'tagged',
    tagError: null,
    archiveStatus: 'pending',
    archiveError: null,
    archivePath: null,
    url: null,
    collectedTitle: null,
    collectedContent: null,
    collectionStatus: 'none',
    collectionError: null,
    ...values,
  }
}

/** Start each scenario with independent category-local memory and public snapshot data.
 * @returns {ReturnType<typeof useWorkspace>} User-facing workspace state.
 */
function workspace() {
  setActivePinia(createPinia())
  /** Independent Pinia state for this scenario.
   * @type {ReturnType<typeof useWorkspace>}
   */
  const store = useWorkspace()
  store.snapshot = {
    records: [],
    tags: [],
    timeZone: 'Asia/Shanghai',
    modelConfigured: false,
  }
  return store
}

/** Read stable identities from public results.
 * @param {import('../src/shared.js').NoteRecord} item Public result record.
 * @returns {string} Stable fixture identity.
 */
function recordId(item) {
  return item.id
}

test('tag choices stay category-local while category switches and reader selection preserve filters', /** Follow list, reader and category transitions through shared store state.
 * @returns {void}
 */ () => {
  /** State shared by the routed list and reader.
   * @type {ReturnType<typeof useWorkspace>}
   */
  const store = workspace()
  store.snapshot.records = [
    record('tool', { tags: ['工具', '开发'] }),
    record('reference', { tags: ['开发'] }),
    record('guide', { kind: 'article', tags: ['工具', '笔记'] }),
    record('journal', { kind: 'article', tags: ['笔记'] }),
  ]
  store.applyTag('工具')
  store.selectedId = 'tool'
  expect(store.selected?.id).toBe('tool')
  store.selectedId = ''
  expect(store.filtered.map(recordId)).toEqual(['tool'])
  store.nav = 'article'
  expect(store.selectedTags).toEqual([])
  store.applyTag('笔记')
  expect(store.filtered.map(recordId)).toEqual(['guide', 'journal'])
  store.nav = 'link'
  expect(store.selectedTags).toEqual(['工具'])
  expect(store.filtered.map(recordId)).toEqual(['tool'])
  store.nav = 'article'
  expect(store.selectedTags).toEqual(['笔记'])
})

test('category pages survive reader and category switches, reset on filters and clamp on refresh', /** Exercise retained context and shrinking results through public state.
 * @returns {void}
 */ () => {
  /** Independent category result sets with more than two pages each.
   * @type {ReturnType<typeof useWorkspace>}
   */
    const store = workspace()
    store.snapshot.records = []
    for (/** Stable identity shared across independent categories.
   * @type {number}
   */ let index = 0; index < 50; index++) {
      for (/** Each category has enough records to retain a different page.
     * @type {import('../src/client/types.js').Navigation}
     */ const kind of ['link', 'article']) {
        store.snapshot.records.push(record(`${kind}-${index}`, {
          kind,
          title: index < 25
            ? '匹配'
            : '其他',
          content: '',
          tags: index < 25
            ? ['工作']
            : ['生活'],
        }))
      }
    }
    store.page = 3
    expect(store.pagedRecords.map(recordId)).toEqual(['link-48', 'link-49'])
    store.selectedId = 'link-49'
    expect(store.selected.id).toBe('link-49')
    store.selectedId = ''
    expect(store.page).toBe(3)
    store.nav = 'article'
    expect(store.page).toBe(1)
    store.page = 2
    store.nav = 'link'
    expect(store.page).toBe(3)
    store.query = '匹配'
    expect(store.page).toBe(1)
    expect(store.pageCount).toBe(2)
    store.page = 2
    store.applyTag('工作')
    expect(store.page).toBe(1)
    store.clearFilters()
    store.page = 2
    store.nav = 'article'
    expect(store.page).toBe(2)
    store.blogFilter = 'draft'
    expect(store.page).toBe(1)
    store.nav = 'link'
    expect(store.page).toBe(2)
    store.resourceFilter = 'unknown'
    expect(store.page).toBe(1)
    store.page = 2
    store.tagView.query = '工作'
    expect(store.page).toBe(2)
    store.toggleTag('工作')
    expect(store.page).toBe(1)
    store.page = 2
    store.toggleTag('生活')
    expect(store.page).toBe(1)
    expect(store.filtered).toEqual([])
    store.toggleTag('生活')
    store.page = 2
    store.selectedId = 'link-1'
    store.selectedId = ''
    expect(store.selectedTags).toEqual(['工作'])
    expect(store.page).toBe(2)
    store.nav = 'article'
    expect(store.tagView.query).toBe('')
    store.nav = 'link'
    expect(store.tagView.query).toBe('工作')
    expect(store.selectedTags).toEqual(['工作'])
    store.clearTags()
    expect(store.page).toBe(1)
    store.page = 3
    store.snapshot.records = [
      record('remaining', { kind: 'link' }),
    ]
    expect(store.pageCount).toBe(1)
    expect(store.page).toBe(1)
    expect(store.pagedRecords.map(recordId)).toEqual(['remaining'])
    store.query = '没有此内容'
    expect(store.pagedRecords).toEqual([])
    expect(store.page).toBe(1)
  })

test('bookmark topics require every selected tag while preserving other filters and single-topic shortcuts', /** Exercise live AND filtering and recovery through the public workspace actions.
 * @returns {void}
 */ () => {
  /** Independent bookmark collection with overlapping topics.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = workspace()
  store.snapshot.records = [
    record('vue-performance', { kind: 'link', title: '组件性能', tags: ['Vue', '性能优化'], resourceType: 'article' }),
    record('vue-types', { kind: 'link', title: '组件类型', tags: ['Vue', 'TypeScript'], resourceType: 'article' }),
    record('react-performance', { kind: 'link', title: '组件性能', tags: ['React', '性能优化'], resourceType: 'tool' }),
  ]
  store.nav = 'link'
  store.query = '组件'
  store.resourceFilter = 'article'
  store.toggleTag('Vue')
  expect(store.filtered.map(recordId)).toEqual(['vue-performance', 'vue-types'])
  store.toggleTag('性能优化')
  expect(store.filtered.map(recordId)).toEqual(['vue-performance'])
  store.toggleTag('React')
  expect(store.filtered.map(recordId)).toEqual([])
  store.toggleTag('React')
  expect(store.filtered.map(recordId)).toEqual(['vue-performance'])
  store.clearTags()
  expect(store.filtered.map(recordId)).toEqual(['vue-performance', 'vue-types'])
  expect(store.query).toBe('组件')
  expect(store.resourceFilter).toBe('article')
  store.toggleTag('Vue')
  store.toggleTag('性能优化')
  store.applyTag('TypeScript')
  expect(store.selectedTags).toEqual(['TypeScript'])
  expect(store.filtered.map(recordId)).toEqual(['vue-types'])
})

test('drawer previews all matching pages without committing tag, resource, keyword or pagination changes', /** Apply, reset and cancel operate on a single section-local transaction.
 * @returns {void}
 */ () => {
  /** One intersecting topic occurs only beyond the first page.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = workspace()
  store.snapshot.records = Array.from({ length: 26 }, /** Include one non-article and one candidate unique to page two.
   * @param {unknown} _ Unused slot.
   * @param {number} index Stable identity.
   * @returns {import('../src/shared.js').NoteRecord} Matching bookmark.
   */ (_, index) => record(String(index), {
    resourceType: index === 25 ? 'tool' : 'article',
    tags: ['Vue', index === 24 ? 'TypeScript' : '常规'],
  }))
  store.snapshot.records.push(record('other', { title: '不匹配', tags: ['Vue', 'TypeScript'], resourceType: 'article' }))
  store.query = '示例'
  store.applyTag('Vue')
  store.page = 2
  store.beginFilters()
  store.filterDraft.resource = 'article'
  store.tagView.query = 'ScR'
  expect(store.previewCount).toBe(25)
  expect(store.tagOptions).toEqual([{ name: 'TypeScript', count: 1 }])
  store.filterDraft.tags.push('TypeScript')
  expect(store.previewCount).toBe(1)
  expect(store.selectedTags).toEqual(['Vue'])
  expect(store.resourceFilter).toBe('')
  expect(store.pagedRecords.map(recordId)).toEqual(['24', '25'])
  store.cancelFilters()
  expect(store.tagView.query).toBe('')
  expect(store.page).toBe(2)
  store.beginFilters()
  store.applyFilters()
  expect(store.page).toBe(2)
  store.beginFilters()
  store.filterDraft.resource = 'article'
  store.filterDraft.tags.push('TypeScript')
  store.applyFilters()
  expect(store.page).toBe(1)
  expect(store.filtered.map(recordId)).toEqual(['24'])
  store.beginFilters()
  store.resetFilters()
  expect(store.previewCount).toBe(26)
  expect(store.filtered.map(recordId)).toEqual(['24'])
  store.applyFilters()
  expect(store.query).toBe('示例')
  expect(store.filtered).toHaveLength(26)
})

test('blog publication status previews use the proposed range and preserve empty intersections', /** Drafts have no archive day.
 * @returns {void}
 */ () => {
  /** Overlapping tags with separate lifecycle states.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = workspace()
  store.snapshot.records = [
    record('draft', { kind: 'article', tags: ['草稿'] }),
    record('blog', { kind: 'article', archivePath: 'blogs/blog.md', tags: ['归档'] }),
  ]
  store.nav = 'article'
  store.beginFilters()
  store.filterDraft.blog = 'draft'
  expect(store.tagOptions).toEqual([{ name: '草稿', count: 1 }])
  store.filterDraft.start = '2026-11-10'
  expect(store.previewCount).toBe(0)
  store.applyFilters()
  expect(store.filtered).toEqual([])
  store.blogFilter = 'archived'
  expect(store.filtered.map(recordId)).toEqual(['blog'])
})

test('bookmark ordering uses retained display titles and first-seen dates rather than archive time', /** Compare the reader sequence to the selected display order.
 * @returns {void}
 */ () => {
  /** Archived dates intentionally reverse first-seen chronology.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = workspace()
  store.snapshot.records = [
    record('a', { title: 'A', collectedTitle: 'B', createdAt: '2026-02-01', archivedAt: '2026-02-02' }),
    record('b', { title: 'B', collectedTitle: 'A', createdAt: '2026-01-01', archivedAt: '2026-03-01' }),
  ]
  expect(store.filtered.map(recordId)).toEqual(['a', 'b'])
  store.sort = 'oldest'
  expect(store.filtered.map(recordId)).toEqual(['b', 'a'])
  store.sort = 'title-desc'
  expect(store.filtered.map(recordId)).toEqual(['a', 'b'])
  store.sort = 'title-asc'
  expect(store.filtered.map(recordId)).toEqual(['b', 'a'])
})

test('topic candidates show prospective AND counts, exclude selected tags and respect all blog filters', /** Follow continued filtering without mixing discovery search with article retrieval.
 * @returns {void}
 */ () => {
  /** Archived and draft blogs have overlapping topics, unlike bookmark-only labels.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = workspace()
  store.snapshot.records = [
    record('archived', { kind: 'article', title: '性能专题', tags: ['Vue', 'Vue', '性能优化'], archivePath: 'blogs/2026/11/a.md' }),
    record('draft', { kind: 'article', tags: ['Vue', 'TypeScript'] }),
    record('rare', { kind: 'article', title: '其他文章', tags: ['React'], archivePath: 'blogs/2026/11/b.md' }),
    record('bookmark', { kind: 'link', tags: ['Vue', '收藏专用'] }),
  ]
  store.nav = 'article'
  expect(store.tagOptions).toEqual([
    { name: 'Vue', count: 2 },
    { name: '性能优化', count: 1 },
    { name: 'React', count: 1 },
    { name: 'TypeScript', count: 1 },
  ])
  store.toggleTag('Vue')
  expect(store.tagOptions).toEqual([{ name: '性能优化', count: 1 }, { name: 'TypeScript', count: 1 }])
  store.tagView.query = 'sCr'
  expect(store.tagOptions).toEqual([{ name: 'TypeScript', count: 1 }])
  expect(store.filtered.map(recordId)).toEqual(['archived', 'draft'])
  expect(store.tagCandidateCount).toBe(2)
  store.toggleTag('TypeScript')
  expect(store.filtered.map(recordId)).toEqual(['draft'])
  expect(store.tagCandidateCount).toBe(0)
  store.blogFilter = 'archived'
  expect(store.filtered).toEqual([])
  expect(store.tagOptions).toEqual([])
  expect(store.selectedTags).toEqual(['Vue', 'TypeScript'])
  store.clearTags()
  store.tagView.query = ''
  expect(store.tagOptions).toEqual([
    { name: '性能优化', count: 1 },
    { name: 'React', count: 1 },
    { name: 'Vue', count: 1 },
  ])
  store.query = '性能'
  expect(store.tagOptions).toEqual([{ name: '性能优化', count: 1 }, { name: 'Vue', count: 1 }])
  store.dateStart = '2099-01-01'
  expect(store.tagOptions).toEqual([])
  store.dateStart = '2026-11-10'
  store.dateEnd = '2026-11-10'
  expect(store.tagOptions).toEqual([{ name: '性能优化', count: 1 }, { name: 'Vue', count: 1 }])
  store.nav = 'link'
  expect(store.tagOptions).toEqual([{ name: '收藏专用', count: 1 }, { name: 'Vue', count: 1 }])
})

test('bookmark candidates count every matching page under keyword, date and resource constraints', /** Guard against paged counts and nonmatching resource leakage.
 * @returns {void}
 */ () => {
  /** More than one page of eligible articles plus excluded bookmarks.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = workspace()
  store.snapshot.records = Array.from({ length: 26 }, /** Build archived articles around an inclusive calendar boundary.
   * @param {unknown} _ Unused array slot.
   * @param {number} index Stable fixture identity.
   * @returns {import('../src/shared.js').NoteRecord} Archived bookmark.
   */ (_, index) => record(`article-${index}`, {
    kind: 'link',
    title: '组件专题',
    resourceType: 'article',
    archivePath: `links/2026/11/${index}.md`,
    date: index === 25 ? '2026-11-09' : '2026-11-10',
    tags: ['Vue', '性能优化', index === 24 ? '最后一页' : '常规'],
  }))
  store.snapshot.records.push(
    record('tool', { kind: 'link', title: '组件工具', resourceType: 'tool', archivePath: 'links/tool.md', tags: ['Vue', '工具专用'] }),
    record('other', { kind: 'link', title: '无关文章', resourceType: 'article', archivePath: 'links/other.md', tags: ['Vue', '其他专用'] }),
  )
  store.nav = 'link'
  store.query = '组件'
  store.dateStart = '2026-11-10'
  store.dateEnd = '2026-11-10'
  store.resourceFilter = 'article'
  store.page = 2
  store.toggleTag('Vue')
  expect(store.page).toBe(1)
  expect(store.tagOptions).toEqual([
    { name: '性能优化', count: 25 },
    { name: '常规', count: 24 },
    { name: '最后一页', count: 1 },
  ])
  store.page = 2
  store.tagView.query = '最后'
  expect(store.tagOptions).toEqual([{ name: '最后一页', count: 1 }])
  expect(store.page).toBe(2)
  store.toggleTag('最后一页')
  expect(store.page).toBe(1)
  expect(store.filtered.map(recordId)).toEqual(['article-24'])
  expect(store.tagOptions).toEqual([])
  expect(store.tagCandidateCount).toBe(1)
  store.tagView.query = ''
  expect(store.tagOptions).toEqual([{ name: '性能优化', count: 1 }])
})
