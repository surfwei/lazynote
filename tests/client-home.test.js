import { expect, test, vi } from 'vitest'
import { readingHistory, recentActivity } from '../src/client/stores/home.js'

test('home distinguishes recent changes from first collection, including drafts and edits to old bookmarks', /** List order and edit time need not agree with the original archive order.
 * @returns {void}
 */ () => {
  /** One older bookmark was edited after a new one arrived.
   * @type {Partial<import('../src/shared.js').NoteRecord>[]}
   */
  const records = [
    { id: 'new', kind: 'link', archivedAt: '2026-03-05T10:00:00.000Z', updatedAt: '2026-03-05T10:00:00.000Z' },
    { id: 'note', kind: 'note', updatedAt: '2026-03-06T12:00:00.000Z' },
    { id: 'draft', kind: 'article', archivePath: null, updatedAt: '2026-03-06T12:01:00.000Z' },
    { id: 'old', kind: 'link', date: '2026-01-01', updatedAt: '2026-03-07T10:00:00.000Z' },
  ]
  /** Both groups must be available even before the first read.
   * @type {ReturnType<typeof recentActivity>} */
  const { modified, bookmarks } = recentActivity(records)
  expect(modified.map(record => record.id)).toEqual(['old', 'draft', 'note', 'new'])
  expect(bookmarks.map(record => record.id)).toEqual(['new', 'old'])
  expect(records.map(record => record.id)).toEqual(['new', 'note', 'draft', 'old'])
})

test('home resumes only live records read in this workspace, once each, using today’s titles', /** Multiple workspaces can share a browser origin and stable record IDs.
 * @returns {void}
 */ () => {
  /** Browser storage shared across tabs, not separate for each workspace.
   * @type {Map<string,string>} */
  const storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
    removeItem: storage.delete.bind(storage),
  })
  try {
    /** Reopening the page should use the latest title, not the text at the time of reading.
     * @type {Partial<import('../src/shared.js').NoteRecord>[]} */
    const records = [{ id: 'draft', title: '改名后' }, { id: 'link', title: '收藏' }]
    /** Reading across tabs and multiple document routes.
     * @type {ReturnType<typeof readingHistory>} */
    const first = readingHistory('first')
    first.remember('draft', '2026-03-01')
    readingHistory('first').remember('link', '2026-03-02')
    first.remember('deleted', '2026-03-03')
    first.remember('draft', '2026-03-04')
    readingHistory('second').remember('link', '2026-03-05')
    readingHistory(null).remember('draft', '2026-03-06')
    expect(readingHistory(null).recent(records)).toEqual([])
    expect(readingHistory('first').recent(records)).toEqual([
      { record: records[0], day: '2026-03-04' },
      { record: records[1], day: '2026-03-02' },
    ])
    first.clear()
    expect(readingHistory('first').recent(records)).toEqual([])
    expect(readingHistory('second').recent(records)).toEqual([{ record: records[1], day: '2026-03-05' }])
  }
  finally {
    vi.unstubAllGlobals()
  }
})

test('older or corrupt browser data cannot turn into broken or duplicate reading links', /** Other versions sharing this browser may have used incompatible values.
 * @returns {void}
 */ () => {
  /** Keep the valid day, but reject a non-string date and duplicate identities.
   * @type {string} */
  let value = JSON.stringify([
    { id: 'draft', day: ['2026-03-03'] },
    { id: 'note', day: '2026-03-02' },
    { id: 'note', day: '2026-03-01' },
  ])
  vi.stubGlobal('localStorage', {
    /** Simulate reading data from an earlier browser session.
     * @returns {string} Saved bytes.
     */
    getItem() { return value },
  })
  try {
    /** Both records are present, but only one has a compatible visit.
     * @type {Partial<import('../src/shared.js').NoteRecord>[]} */
    const records = [{ id: 'draft' }, { id: 'note' }]
    expect(readingHistory('first').recent(records)).toEqual([{ record: records[1], day: '2026-03-02' }])
    value = '{'
    expect(readingHistory('first').recent(records)).toEqual([])
  }
  finally {
    vi.unstubAllGlobals()
  }
})
