import { createPinia } from 'pinia'
import { expect, test } from 'vitest'
import { useWorkspace } from '../src/client/stores/workspace.js'

/** Create isolated local list state from the fields a reader can filter on.
 * @param {Partial<import('../src/shared.js').NoteRecord>[]} records User documents.
 * @returns {ReturnType<typeof useWorkspace>} Routed list and reading state.
 */
function library(records) {
  /** Fresh Pinia keeps navigation local to the scenario.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = useWorkspace(createPinia())
  store.snapshot = { records, tags: [], timeZone: 'Asia/Shanghai', modelConfigured: false }
  return store
}

/** Read identities from the complete order or the current page.
 * @param {import('../src/shared.js').NoteRecord} record Matching document.
 * @returns {string} Stable identity.
 */
function recordId(record) {
  return record.id
}

/** Follow visible links in directory order, without counting folder headings as results.
 * @param {import('../src/client/types.js').NoteEntry[]} entries Current directory.
 * @returns {string[]} Record identities.
 */
function leaves(entries) {
  return entries.flatMap(/** Descend until a record is reached.
   * @param {import('../src/client/types.js').NoteEntry} entry Folder or document.
   * @returns {string[]} Linked identities.
   */ entry => entry.record ? [entry.record.id] : leaves(entry.children))
}

test('nested notes paginate by document in reading order and retain the selected view on return', /** Browse repeated filenames in two directories plus a root note.
 * @returns {void}
 */ () => {
  /** Newest first in the snapshot, unlike the natural path order.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = library([
    { id: 'root', kind: 'note', source: 'notes/root.md', tags: [] },
    { id: 'other', kind: 'note', source: 'notes/b/01.md', tags: [] },
    ...Array.from({ length: 24 }, /** A single nested directory fills the first page exactly.
     * @param {unknown} _ Unused slot.
     * @param {number} index Reverse document position.
     * @returns {Partial<import('../src/shared.js').NoteRecord>} Indexed note.
     */ (_, index) => ({ id: String(24 - index), kind: 'note', source: `notes/a/sub/${String(24 - index).padStart(2, '0')}.md`, tags: ['工作'] })),
    { id: 'draft', kind: 'article', source: 'drafts/01.md', tags: [] },
  ])
  store.nav = 'note'
  expect(store.noteView).toBe('tree')
  expect(store.noteTree[0]).toMatchObject({ name: 'a', children: [{ name: 'sub' }] })
  expect(leaves(store.noteTree)).toHaveLength(24)
  expect(leaves(store.noteTree).slice(-2)).toEqual(['23', '24'])
  expect(store.filtered.slice(23).map(recordId)).toEqual(['24', 'other', 'root'])
  store.page = 2
  expect(leaves(store.noteTree)).toEqual(['other', 'root'])
  store.noteView = 'cards'
  store.selectedId = 'other'
  expect(store.selected.source).toBe('notes/b/01.md')
  store.selectedId = ''
  store.nav = 'article'
  store.nav = 'note'
  expect(store.noteView).toBe('cards')
  expect(store.pagedRecords.map(recordId)).toEqual(['other', 'root'])
  store.toggleTag('工作')
  expect(store.page).toBe(1)
  expect(store.pageCount).toBe(1)
})

test('categories and tags span notes, drafts, blogs and bookmarks without inheriting type-specific filters', /** Compose topic intersections and recover an empty selection.
 * @returns {void}
 */ () => {
  /** Same topic pair on three types, plus a second domain and an uncategorized draft.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = library([
    { id: 'draft', kind: 'article', date: '2026-12-13', category: null, tags: ['Vue'] },
    { id: 'link', kind: 'link', date: '2026-11-09', archivePath: 'links/ref.md', category: '开发', tags: ['Vue', '模板', '模板'] },
    { id: 'note', kind: 'note', date: '2026-12-01', category: '开发', tags: ['Vue', '模板'] },
    { id: 'blog', kind: 'article', date: '2026-12-10', archivePath: 'blogs/app.md', category: '开发', tags: ['Vue', '模板'] },
    { id: 'design', kind: 'note', date: '2026-12-11', category: '设计', tags: ['Vue', '界面'] },
  ])
  store.resourceFilter = 'video'
  store.nav = 'article'
  store.blogFilter = 'draft'
  store.nav = 'categories'
  store.category = '开发'
  store.toggleTag('Vue')
  expect(store.tagOptions).toEqual([{ name: '模板', count: 3 }])
  store.toggleTag('模板')
  expect(store.filtered.map(recordId)).toEqual(['blog', 'note', 'link'])
  store.kindFilter = 'link'
  expect(store.filtered.map(recordId)).toEqual(['link'])
  store.category = '设计'
  expect(store.filtered).toEqual([])
  expect(store.selectedTags).toEqual(['Vue', '模板'])
  store.clearFilters()
  store.category = null
  expect(store.filtered.map(recordId)).toEqual(['draft'])
  store.nav = 'tags'
  store.toggleTag('Vue')
  expect(store.tagOptions).toEqual([{ name: '模板', count: 3 }, { name: '界面', count: 1 }])
  store.nav = 'categories'
  expect(store.filtered.map(recordId)).toEqual(['draft'])
  store.nav = 'article'
  expect(store.filtered.map(recordId)).toEqual(['draft'])
})

test('time archive combines note dates and local archival instants by year and month, excluding drafts', /** Check a workspace midnight crossing and a page reset after refining the year.
 * @returns {void}
 */ () => {
  /** A first-seen blog date is not the archival instant.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = library([
    { id: 'blog', kind: 'article', date: '2026-09-11', archivedAt: '2026-12-31T16:05:00Z', archivePath: 'blogs/app.md', tags: ['Vue'] },
    { id: 'draft', kind: 'article', date: '2027-01-01', tags: ['Vue'] },
    { id: 'link', kind: 'link', date: '2026-12-31', archivePath: 'links/ref.md', tags: ['Vue'] },
    ...Array.from({ length: 24 }, /** Notes have no archivePath, but do have a local calendar date.
     * @param {unknown} _ Unused slot.
     * @param {number} index Stable identity.
     * @returns {Partial<import('../src/shared.js').NoteRecord>} Note with a later modification date.
     */ (_, index) => ({ id: String(index), kind: 'note', source: `notes/${index}.md`, date: '2027-02-01', updatedAt: '2028-03-01', tags: ['Vue', '记录'] })),
  ])
  store.nav = 'archives'
  expect(store.archivePeriods).toEqual(['2027', '2027-02', '2027-01', '2026', '2026-12'])
  store.period = '2027'
  expect(store.tagOptions).toEqual([{ name: 'Vue', count: 25 }, { name: '记录', count: 24 }])
  store.page = 2
  expect(store.pagedRecords.map(recordId)).toEqual(['blog'])
  store.period = '2027-01'
  expect(store.page).toBe(1)
  expect(store.filtered.map(recordId)).toEqual(['blog'])
  store.period = '2026-12'
  expect(store.filtered.map(recordId)).toEqual(['link'])
  store.clearFilters()
  expect(store.filtered).toHaveLength(26)
  store.nav = 'note'
  store.dateStart = '2027-02-01'
  store.dateEnd = '2027-02-01'
  expect(store.filtered).toHaveLength(24)
})
