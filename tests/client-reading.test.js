import { createPinia } from 'pinia'
import { expect, test, vi } from 'vitest'
import { copyText } from '../src/client/clipboard.js'
import { readingPosition, useReading } from '../src/client/stores/reading.js'
import { useWorkspace } from '../src/client/stores/workspace.js'

test('continuous reading follows the original filtered order across pages without moving the list', /** The refreshed list has a new first result and a new sort order.
 * @returns {void}
 */ () => {
  /** Independent local application with two pages of directory results.
   * @type {ReturnType<typeof createPinia>} */
  const app = createPinia()
  /** Shared list and reader data.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = useWorkspace(app)
  /** Navigation may start directly rather than from a result.
   * @type {ReturnType<typeof useReading>} */
  const reading = useReading(app)
  store.nav = 'note'
  store.snapshot = {
    records: Array.from({ length: 26 }, /** Exclude a file between page one and page two.
     * @param {unknown} _ Empty slot.
     * @param {number} index Reverse file order.
     * @returns {Partial<import('../src/shared.js').NoteRecord>} Note with a sortable path.
     */ (_, index) => ({ id: String(26 - index), kind: 'note', source: `notes/${String(26 - index).padStart(2, '0')}.md`, tags: index === 1 ? [] : ['阅读'] })),
    tags: [], timeZone: 'Asia/Shanghai', modelConfigured: false,
  }
  store.applyTag('阅读')
  store.page = 2
  store.selectedId = '26'
  expect(reading.cursor).toBeNull()
  reading.start(store.filtered.map(record => record.id))
  expect(reading.cursor).toEqual({ previous: '24', next: null, index: 25, total: 25 })
  store.snapshot.records[0].source = 'notes/00.md'
  store.snapshot.records[1].tags = ['阅读']
  store.selectedId = '24'
  expect(reading.cursor).toEqual({ previous: '23', next: '26', index: 24, total: 25 })
  store.selectedId = '1'
  expect(reading.cursor.previous).toBeNull()
  store.selectedId = '25'
  expect(reading.cursor).toBeNull()
  expect(store.page).toBe(2)
  expect(store.selectedTags).toEqual(['阅读'])
})

test('resuming a record is private to the identified workspace, and returning to the top resets only that record', /** Reopen readers on a reused local service port.
 * @returns {void}
 */ () => {
  /** A browser origin shared by separate workspace visits.
   * @type {Map<string,string>} */
  const storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
    removeItem: storage.delete.bind(storage),
  })
  try {
    readingPosition('first', 'record').save(680)
    readingPosition('first', 'other').save(122)
    readingPosition('second', 'record').save(401)
    readingPosition(null, 'record').save(508)
    expect(readingPosition(null, 'record').read()).toBe(0)
    expect(readingPosition('first', 'record').read()).toBe(680)
    readingPosition('first', 'record').save(0)
    expect(readingPosition('first', 'record').read()).toBe(0)
    expect(readingPosition('first', 'other').read()).toBe(122)
    expect(readingPosition('second', 'record').read()).toBe(401)
  }
  finally {
    vi.unstubAllGlobals()
  }
})

test('copy preserves code whitespace and reports denial instead of a false success', /** Browser clipboard permission can change between attempts.
 * @returns {Promise<void>} Completes after both attempted writes.
 */ async () => {
  /** Content retained by the operating system after the last successful write.
   * @type {string} */
  let pasted = ''
  vi.stubGlobal('navigator', {
    clipboard: {
      /** Allow one write, then simulate a browser permission denial.
       * @param {string} text Clipboard request.
       * @returns {Promise<void>} Successful write.
       * @throws {DOMException} Permission denied.
       */
      async writeText(text) {
        if (pasted)
          throw new DOMException('denied', 'NotAllowedError')
        pasted = text
      },
    },
  })
  try {
    expect(await copyText('  return x < y\n')).toBe('已复制')
    expect(pasted).toBe('  return x < y\n')
    expect(await copyText('https://example.org/')).toContain('复制失败')
    expect(pasted).toBe('  return x < y\n')
  }
  finally {
    vi.unstubAllGlobals()
  }
})
