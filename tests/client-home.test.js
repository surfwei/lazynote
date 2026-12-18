import { expect, test, vi } from 'vitest'
import { readingHistory, recentActivity } from '../src/client/stores/home.js'

test('recent additions use first-seen dates, not editing or archival dates', /** A late edit and subsequent move must not displace newer additions or break snapshot ties.
 * @returns {void}
 */ () => {
  /** An archived note and bookmark have much newer activity than their first appearances.
   * @type {Partial<import('../src/shared.js').NoteRecord>[]} */
  const records = [
    { id: 'new', kind: 'note', createdAt: '2026-03-06T12:00:00.000Z' },
    { id: 'saved', kind: 'link', archivePath: 'links/saved.md', createdAt: '2026-03-06T12:00:00.000Z' },
    { id: 'moved', kind: 'note', source: 'notes/2026/03/moved.md', createdAt: '2026-03-05T12:00:00.000Z', archivedAt: '2026-03-08T12:00:00.000Z' },
    { id: 'old', kind: 'link', createdAt: '2026-01-01T10:00:00.000Z', updatedAt: '2026-03-07T10:00:00.000Z' },
  ]
  expect(recentActivity(records).map(/** Capture both the order and the event date shown to the reader.
   * @param {import('../src/client/stores/home.js').RecentRead} row Visible addition.
   * @returns {string[]} Identity and first-seen instant.
   */ row => [row.record.id, row.day])).toEqual([
    ['new', '2026-03-06T12:00:00.000Z'],
    ['saved', '2026-03-06T12:00:00.000Z'],
    ['moved', '2026-03-05T12:00:00.000Z'],
    ['old', '2026-01-01T10:00:00.000Z'],
  ])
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
    const records = [{ id: 'document', title: '改名后' }, { id: 'link', title: '收藏' }]
    /** Reading across tabs and multiple document routes.
     * @type {ReturnType<typeof readingHistory>} */
    const first = readingHistory('first')
    first.remember('document', '2026-03-01')
    readingHistory('first').remember('link', '2026-03-02')
    first.remember('deleted', '2026-03-03')
    first.remember('document', '2026-03-04')
    readingHistory('second').remember('link', '2026-03-05')
    readingHistory(null).remember('document', '2026-03-06')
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

test('recent history keeps earlier reads beyond the home preview and evicts the least recent visit', /** Reopening an older record should protect it when the browser history reaches capacity.
 * @returns {void}
 */ () => {
  /** Separate snapshot objects from the persisted IDs, exercising the restored reading order.
   * @type {Partial<import('../src/shared.js').NoteRecord>[]} */
  const records = []
  /** Use one simulated storage area for the local workspace.
   * @type {Map<string,string>} */
  const storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  })
  try {
    /** A full page read during one day; dates cannot break ordering ties.
     * @type {ReturnType<typeof readingHistory>} */
    const history = readingHistory('library')
    for (/** Fill the entire history.
     * @type {number} */ let index = 0; index < 24; index++) {
      records.push({ id: String(index) })
      history.remember(String(index), '2026-03-01')
    }
    history.remember('0', '2026-03-02')
    records.push({ id: 'new' })
    history.remember('new', '2026-03-02')
    /** Independent page visits restore the whole history, not just the home preview.
     * @type {import('../src/client/stores/home.js').RecentRead[]} */
    const recent = readingHistory('library').recent(records)
    expect(recent.slice(0, 2)).toMatchObject([{ record: { id: 'new' } }, { record: { id: '0' } }])
    expect(recent.at(-1).record.id).toBe('2')
    expect(recent).toHaveLength(24)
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
    { id: 'document', day: ['2026-03-03'] },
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
    const records = [{ id: 'document' }, { id: 'note' }]
    expect(readingHistory('first').recent(records)).toEqual([{ record: records[1], day: '2026-03-02' }])
    value = '{'
    expect(readingHistory('first').recent(records)).toEqual([])
  }
  finally {
    vi.unstubAllGlobals()
  }
})
