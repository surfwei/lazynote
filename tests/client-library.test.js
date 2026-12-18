import { createPinia } from 'pinia'
import { expect, test } from 'vitest'
import { useLocalView } from '../src/client/stores/local-view.js'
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
    { id: 'bookmark', kind: 'link', archivePath: 'links/01.md', tags: [] },
  ])
  store.nav = 'note'
  expect(store.listView).toBe('tree')
  expect(store.noteTree[0]).toMatchObject({ name: 'a', children: [{ name: 'sub' }] })
  expect(leaves(store.noteTree)).toHaveLength(24)
  expect(leaves(store.noteTree).slice(-2)).toEqual(['23', '24'])
  expect(store.filtered.slice(23).map(recordId)).toEqual(['24', 'other', 'root'])
  store.page = 2
  expect(leaves(store.noteTree)).toEqual(['other', 'root'])
  store.listView = 'cards'
  store.selectedId = 'other'
  expect(store.selected.source).toBe('notes/b/01.md')
  store.selectedId = ''
  store.nav = 'link'
  store.listView = 'table'
  store.nav = 'note'
  expect(store.listView).toBe('cards')
  store.listView = 'table'
  expect(store.page).toBe(2)
  expect(store.pagedRecords.map(recordId)).toEqual(['other', 'root'])
  store.toggleTag('工作')
  expect(store.page).toBe(1)
  expect(store.pageCount).toBe(1)
})

test('notes leave tree order for title sorting and restore contiguous paths on return', /** Exercise one shared presentation per section and reader order across view changes.
 * @returns {void}
 */ () => {
  /** Paths, first-seen dates, updated dates and titles deliberately disagree.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = library([
    { id: 'a', kind: 'note', source: 'notes/a/z.md', title: '记录 12', createdAt: '2026-01-01', updatedAt: '2026-04-03', tags: [] },
    { id: 'b', kind: 'note', source: 'notes/b/b.md', title: '记录 2', createdAt: '2026-03-01', updatedAt: '2026-04-02', tags: [] },
    { id: 'c', kind: 'note', source: 'notes/a/a.md', title: '记录 1', createdAt: '2026-02-01', updatedAt: '2026-04-01', tags: [] },
  ])
  /** Read the per-section display choices written by the list.
   * @type {ReturnType<typeof useLocalView>} */
  const local = useLocalView()
  store.nav = 'note'
  expect(leaves(store.noteTree)).toEqual(['c', 'a', 'b'])
  store.sort = 'title-asc'
  expect(store.listView).toBe('cards')
  expect(store.filtered.map(recordId)).toEqual(['c', 'b', 'a'])
  store.listView = 'table'
  store.sort = 'title-desc'
  expect(store.pagedRecords.map(recordId)).toEqual(['a', 'b', 'c'])
  store.sort = 'newest'
  expect(store.filtered.map(recordId)).toEqual(['b', 'c', 'a'])
  store.sort = 'oldest'
  expect(store.filtered.map(recordId)).toEqual(['a', 'c', 'b'])
  store.sort = 'updated'
  expect(store.filtered.map(recordId)).toEqual(['a', 'b', 'c'])
  store.nav = 'link'
  store.sort = 'oldest'
  store.nav = 'note'
  expect(store.sort).toBe('updated')
  expect(store.listView).toBe('table')
  store.listView = 'tree'
  expect(store.sort).toBe('path')
  expect(leaves(store.noteTree)).toEqual(['c', 'a', 'b'])
  expect(local.sorts).toMatchObject({ note: 'path', link: 'oldest' })
  expect(local.views.note).toBe('tree')
  expect(store.records.map(recordId)).toEqual(['a', 'b', 'c'])
})

test('mixed lists intersect kind, period and local day without leaking across navigation', /** A browser history move abandons an open drawer.
 * @returns {void}
 */ () => {
  /** One bookmark in January; the older note is outside the selected month.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = library([
    { id: 'note', kind: 'note', date: '2027-01-01', tags: ['工作'] },
    { id: 'link', kind: 'link', date: '2027-01-01', archivePath: 'links/new.md', tags: ['工作'] },
    { id: 'old', kind: 'note', date: '2026-12-31', tags: [] },
  ])
  store.nav = 'archives'
  store.beginFilters()
  store.filterDraft.period = '2027-01'
  expect(store.previewCount).toBe(2)
  store.filterDraft.kind = 'link'
  expect(store.previewCount).toBe(1)
  store.filterDraft.start = '2027-01-02'
  expect(store.previewCount).toBe(0)
  expect(store.filtered).toHaveLength(3)
  store.filterDraft.start = '2027-01-01'
  store.applyFilters()
  expect(store.filtered.map(recordId)).toEqual(['link'])
  store.beginFilters()
  store.resetFilters()
  store.nav = 'tags'
  expect(store.filterDraft).toBeNull()
  store.nav = 'archives'
  expect(store.filtered.map(recordId)).toEqual(['link'])
})

test('tags span notes and bookmarks without inheriting resource filters', /** Compose topic intersections and recover an empty selection.
 * @returns {void}
 */ () => {
  /** Same topic pair on three types, plus a second domain and an uncategorized draft.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = library([
    { id: 'link', kind: 'link', date: '2026-11-09', archivePath: 'links/ref.md', tags: ['Vue', '模板', '模板'] },
    { id: 'note', kind: 'note', date: '2026-12-01', tags: ['Vue', '模板'] },
    { id: 'design', kind: 'note', date: '2026-12-11', tags: ['Vue', '界面'] },
  ])
  store.nav = 'link'
  store.resourceFilter = 'video'
  store.nav = 'tags'
  store.toggleTag('Vue')
  expect(store.tagOptions).toEqual([{ name: '模板', count: 2 }, { name: '界面', count: 1 }])
  store.toggleTag('模板')
  expect(store.filtered.map(recordId)).toEqual(['note', 'link'])
  store.kindFilter = 'link'
  expect(store.filtered.map(recordId)).toEqual(['link'])
  store.toggleTag('界面')
  expect(store.filtered).toEqual([])
  store.clearFilters()
  expect(store.filtered).toHaveLength(3)
  store.nav = 'link'
  expect(store.filtered).toEqual([])
})

test('time archive uses note and collection dates instead of when files moved', /** Check a page reset after refining the year.
 * @returns {void}
 */ () => {
  /** Collection in December and archive in January.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = library([
    { id: 'jan', kind: 'note', date: '2027-01-01', tags: ['Vue'] },
    { id: 'link', kind: 'link', date: '2026-12-31', archivedAt: '2027-01-02T00:00:00Z', archivePath: 'links/2026/12/ref.md', tags: ['Vue'] },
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
  expect(store.pagedRecords.map(recordId)).toEqual(['jan'])
  store.period = '2027-01'
  expect(store.page).toBe(1)
  expect(store.filtered.map(recordId)).toEqual(['jan'])
  store.period = '2026-12'
  expect(store.filtered.map(recordId)).toEqual(['link'])
  store.clearFilters()
  expect(store.filtered).toHaveLength(26)
  store.nav = 'note'
  store.dateStart = '2027-02-01'
  store.dateEnd = '2027-02-01'
  expect(store.filtered).toHaveLength(24)
})
