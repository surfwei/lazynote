import { parseHTML } from 'linkedom'
import { createPinia } from 'pinia'
import { expect, test, vi } from 'vitest'
import { copyText } from '../src/client/clipboard.js'
import { readerOutline } from '../src/client/features/workspace/reader-outline.js'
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

test('returning from a topic recovers the original result order even after opening the same record there', /** Model replace navigation followed by a second reader visit.
 * @returns {void}
 */ () => {
  /** Shared application state for both reader visits.
   * @type {ReturnType<typeof createPinia>} */
  const app = createPinia()
  /** Selection comes from the route independently of the frozen result order.
   * @type {ReturnType<typeof useWorkspace>} */
  const store = useWorkspace(app)
  /** Both lists include the same document, with different neighbors.
   * @type {ReturnType<typeof useReading>} */
  const reading = useReading(app)
  reading.start(['one', 'two', 'three'])
  store.selectedId = 'one'
  reading.visit(1)
  store.selectedId = 'two'
  reading.visit(1)
  reading.start([])
  reading.start(['two', 'four'])
  reading.visit(3)
  expect(reading.cursor.next).toBe('four')
  reading.start([])
  reading.visit(1)
  expect(reading.cursor).toMatchObject({ previous: 'one', next: 'three' })
  reading.start([])
  reading.visit(3)
  expect(reading.cursor.next).toBe('four')
})

test('the reader hides only a matching initial heading and indexes repeated, nested headings without touching links or code', /** Exercise the display DOM independently of the source.
 * @returns {void}
 */ () => {
  /** A rendered heading with inline emphasis, a fenced example and two identical section labels.
   * @type {HTMLElement} */
  const root = parseHTML('<html><body><h1>书<em>名</em></h1><pre><code># 示例</code></pre><h2>重复</h2><h4>小节</h4><h2>重复</h2></body></html>').document.body
  /** Initial headings are compared as rendered text, not Markdown source strings.
   * @type {ReturnType<typeof readerOutline>} */
  const outline = readerOutline(root, '书名')
  expect(root.firstElementChild.hidden).toBe(true)
  expect(outline.sections.map(section => section.label)).toEqual(['重复', '重复'])
  expect(outline.sections[0].children[0].label).toBe('小节')
  expect(outline.headings[2]).toBe(root.lastElementChild)
  expect(readerOutline(root, '另一个标题').sections[0].label).toBe('书名')
  expect(root.firstElementChild.hidden).toBe(false)
  root.innerHTML = '<h1><a href="https://example.org">书名</a></h1>'
  expect(readerOutline(root, '书名').sections[0].label).toBe('书名')
  root.innerHTML = '<p>书名</p><h2>书名</h2>'
  expect(readerOutline(root, '书名').sections[0].label).toBe('书名')
  root.innerHTML = '<h1>书名</h1><p>短文。</p>'
  expect(readerOutline(root, '书名').sections).toEqual([])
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
    readingPosition('first', 'record').save(680, 1600)
    expect(readingPosition('first', 'record').progress()).toBe(43)
    readingPosition('first', 'other').save(122)
    readingPosition('second', 'record').save(401)
    readingPosition(null, 'record').save(508)
    expect(readingPosition(null, 'record').read()).toBe(0)
    expect(readingPosition('first', 'record').read()).toBe(680)
    readingPosition('first', 'record').save(0)
    expect(readingPosition('first', 'record').read()).toBe(0)
    expect(readingPosition('first', 'record').progress()).toBeNull()
    expect(readingPosition('second', 'record').progress()).toBeNull()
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
