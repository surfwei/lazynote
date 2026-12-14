import { expect, test, vi } from 'vitest'
import { searchRecords, searchSnippet } from '../src/client/search.js'
import { useSearchHistory } from '../src/client/stores/search-history.js'

test('global search finds literal text in notes, untagged drafts, published blogs and collected articles', /** Search a complete snapshot independent of list filters and pagination.
 * @returns {void}
 */ () => {
  /** The same query occurs in different fields, twice in one record, and not in diagnostics.
   * @type {Partial<import('../src/shared.js').NoteRecord>[]}
   */
  const records = [
    { kind: 'note', title: 'C++ 入门', category: 'C++', tags: [] },
    { kind: 'article', archivePath: null, content: '正在编写 C++ 示例', tags: [] },
    { kind: 'article', archivePath: 'blogs/2026/01/index.md', tags: ['C++'] },
    { kind: 'link', collectedContent: 'C++ 文档', tags: [] },
    { kind: 'link', description: 'CC', tagError: 'C++ 错误', tags: [] },
  ]
  expect(searchRecords(records, ' c++ ').map(hit => hit.record)).toEqual(records.slice(0, 4))
  expect(searchRecords(records, '不存在')).toEqual([])
  expect(searchRecords(records, '  ')).toEqual([])
})

test('snippets retain literal source text and exact match boundaries even after case-expanding Unicode', /** Markup must remain text, not preformatted highlight HTML.
 * @returns {void}
 */ () => {
  /** A long prefix and suffix must not bury or displace the actual hit.
   * @type {string} */
  const content = `${'前'.repeat(200)}İ<img onerror="x">TeSt</img>${'后'.repeat(200)}`
  /** The matching text can be inserted in a mark element as a text node.
   * @type {import('../src/client/search.js').SearchMatch} */
  const [hit] = searchRecords([{ content }], 'test')
  expect(searchSnippet(hit)).toEqual({
    before: expect.stringMatching(/^…前+İ<img onerror="x">$/),
    match: 'TeSt',
    after: expect.stringMatching(/^<\/img>后+…$/),
  })
})

test('search history survives reopening only in the same identified workspace and can be cleared independently', /** Simulate several workspaces served from the same origin.
 * @returns {void}
 */ () => {
  /** One browser storage boundary shared by all independent views.
   * @type {Map<string,string>} */
  const storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
    removeItem: storage.delete.bind(storage),
  })
  try {
    /** Searches from the first workspace should not appear on the next one.
     * @type {ReturnType<typeof useSearchHistory>} */
    const first = useSearchHistory('first')
    first.remember('文稿')
    first.remember('目录')
    first.remember(' 文稿 ')
    useSearchHistory('second').remember('工作')
    useSearchHistory(null).remember('未知来源')
    expect(useSearchHistory(null).recent.value).toEqual([])
    expect(useSearchHistory('first').recent.value).toEqual(['文稿', '目录'])
    /** Simulate a second tab clearing queries while the workspace is still open in the first.
     * @type {string} */
    const [key] = storage.keys()
    useSearchHistory('first').clear()
    first.sync({ key })
    expect(first.recent.value).toEqual([])
    expect(useSearchHistory('first').recent.value).toEqual([])
    expect(useSearchHistory('second').recent.value).toEqual(['工作'])
  }
  finally {
    vi.unstubAllGlobals()
  }
})
