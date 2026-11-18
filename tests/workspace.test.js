import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { parseTodos } from '../src/workflow.js'
import { localDate, Workspace } from '../src/workspace.js'

/** Isolated fixture roots.
 * @type {string[]} */
const roots = []
afterEach(/** Remove only test-created workspaces.
 * @returns {Promise<void>} Fixture cleanup.
 */ async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    for (/** Current root value.
 * @type {string}
 */
      const root of roots.splice(0))
      await rm(root, { recursive: true, force: true })
  },
)

/** Create a real filesystem fixture with explicit service seams.
 * @param {import('../src/shared.js').Services} [services] Injected external services.
 * @returns {Promise<{root: string; store: Workspace}>} Initialized fixture.
 */
async function workspace(services = {}) {
  /** Current root value.
 * @type {string}
 */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-workflow-'))
  roots.push(root)
  /** Current store value.
 * @type {Workspace}
 */
  const store = new Workspace(root, {
    now: /** Handle the selected workflow values.
 * @returns {Date} Operation result.
 */
() => new Date('2026-11-10T08:30:00Z'),
    ...services,
  })
  await store.initialize()
  return { root, store }
}

/** Hash literal history content.
 * @param {string} text Original source.
 * @returns {string} History key.
 */
function digest(text) {
  return createHash('sha256').update(text).digest('hex')
}

/** Read a fixture-relative file.
 * @param {string} root Fixture root.
 * @param {string} path Relative source.
 * @returns {Promise<string>} Exact file bytes.
 */
async function text(root, path) {
  return readFile(join(root, path), 'utf8')
}

/** Build a complete truthful public-resource response at the collector seam.
 * @param {string} url Validated final public URL.
 * @param {Partial<import('../src/shared.js').CollectedResource>} [values] Explicit fixture metadata and independent outcomes.
 * @returns {import('../src/shared.js').CollectedResource} Full collector contract with no legacy-shape fallback.
 */
function resource(url, values = {}) {
  return {
    url,
    resourceType: 'article',
    title: '收藏标题',
    description: null,
    siteName: null,
    author: null,
    content: '公开正文。',
    metadataError: null,
    collectionError: null,
    ...values,
  }
}

test('initialize creates only new fixed inputs and preserves existing bytes', /** initialize creates only new fixed inputs and preserves existing bytes.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace()
    expect(await store.initialize()).toEqual({
      created: [],
      existing: [
        'todos.md',
        'links.md',
        'README.md',
        '.env',
      ],
    })
    await writeFile(join(root, 'todos.md'), '用户原文\n')
    expect((await store.initialize()).existing).toEqual([
      'todos.md',
      'links.md',
      'README.md',
      '.env',
    ])
    expect(await text(root, 'todos.md')).toBe('用户原文\n')
    await writeFile(join(root, 'README.md'), '# 我的自定义说明\n')
    await store.initialize()
    expect(await text(root, 'README.md')).toBe('# 我的自定义说明\n')
    expect(await readdir(root)).toEqual(expect.arrayContaining(['.lazynote', 'todos.md', 'links.md']))
    expect(await readdir(root)).not.toContain('articles')
  })

test('snapshot reads fixed inputs but never indexes, inserts markers or calls services', /** Keep reads independent of explicit content processing.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current tagger value.
 * @type {ReturnType<typeof vi.fn>}
 */
    const tagger = vi.fn()
    /** Current collector value.
 * @type {ReturnType<typeof vi.fn>}
 */
    const collector = vi.fn()
    /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace({ tagger, collector })
    /** New tasks, including duplicate prose and a checked task not yet archived.
     * @type {string} */
    const todos = '# 待办\n\n## 待安排\n- [ ] 同名任务 #工作\n- [ ] 同名任务 #工作\n- [x] 尚未处理 #个人\n'
    await writeFile(join(root, 'todos.md'), todos)
    await writeFile(join(root, 'links.md'), 'https://example.com/a\n')
    await writeFile(join(root, 'secret.md'), '# 不应自动读取\n')
    /** Current before value.
 * @type {any}
 */
    const before = await readdir(join(root, '.lazynote'))
    await expect(text(root, '.lazynote/state.json')).rejects.toMatchObject({ code: 'ENOENT' })
    /** Current snapshot value.
 * @type {import('../src/shared.js').WorkspaceSnapshot}
 */
    const snapshot = await store.snapshot()
    expect(snapshot.records).toMatchObject([
      { kind: 'task', title: '同名任务', done: false, tags: ['工作'], archivePath: null },
      { kind: 'task', title: '同名任务', done: false, tags: ['工作'], archivePath: null },
      { kind: 'task', title: '尚未处理', done: true, tags: ['个人'], completedAt: null, completionKnown: false, archivePath: null },
    ])
    expect(snapshot.records).toHaveLength(3)
    expect(snapshot.records[0].id).not.toBe(snapshot.records[1].id)
    expect((await store.snapshot()).records[0].id).toBe(snapshot.records[0].id)
    expect(snapshot.sources.map(/** Handle the selected workflow values.
 * @param {import('../src/shared.js').SourceDocument} source Selected source value.
 * @returns {string} Operation result.
 */
      source => source.path,
    )).toEqual(['todos.md', 'links.md'])
    expect(await text(root, 'todos.md')).toBe(todos)
    expect(await readdir(join(root, '.lazynote'))).toEqual(before)
    await expect(text(root, '.lazynote/state.json')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(tagger).not.toHaveBeenCalled()
    expect(collector).not.toHaveBeenCalled()
  })

test.each([
  '## 2026-02-30\n- [ ] 无效日期\n',
  '## 待安排\n- [ ] A\n## 待安排\n- [ ] B\n',
  '- [ ] 没有分组\n',
  '## 待安排\n普通正文\n',
  '## 待安排\n- [ ] A\n<!-- lazynote:11111111-1111-4111-8111-111111111111 -->\n- [ ] B\n<!-- lazynote:11111111-1111-4111-8111-111111111111 -->\n',
])('todo aborts all writes for invalid grouped input: %s', /** Handle the selected workflow values.
 * @param {string} original Selected original value.
 * @returns {Promise<void>} Operation result.
 */
  async (original) => {
  /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace()
    await writeFile(join(root, 'todos.md'), original)
    /** Current report value.
 * @type {import('../src/shared.js').OperationReport}
 */
    const report = await store.todo()
    expect(report.failed).toBeGreaterThan(0)
    expect(report.errors[0].title).toMatch(/^todos\.md:\d+$/)
    expect(await text(root, 'todos.md')).toBe(original)
    expect(await readdir(join(root, '.lazynote/history'))).toEqual([])
  })

test('todo keeps stable IDs across groups while GET also projects new tasks without indexing them', /** Preserve persisted identity without hiding current source-only tasks.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace()
    await writeFile(join(root, 'todos.md'), '# 待办\n\n## 待安排\n- [ ] 交材料\n  保留补充说明\n')
    expect(await store.todo()).toMatchObject({ processed: 1, failed: 0 })
    /** Current [before] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [before] = (await store.snapshot()).records
    /** Current marked value.
 * @type {string}
 */
    const marked = await text(root, 'todos.md')
    /** Reading a newly added task must not persist it or reassign tracked identities.
     * @type {string} */
    const index = await text(root, '.lazynote/state.json')
    await writeFile(join(root, 'todos.md'), `${marked.replace('## 待安排', '## 2026-11-15')}\n- [ ] 未收录新任务\n`)
    /** Current snapshot value.
 * @type {import('../src/shared.js').WorkspaceSnapshot}
 */
    const snapshot = await store.snapshot()
    expect(snapshot.records).toHaveLength(2)
    expect(snapshot.records[1]).toMatchObject({ title: '未收录新任务', done: false, due: '2026-11-15', archivePath: null })
    expect(await text(root, '.lazynote/state.json')).toBe(index)
    expect(snapshot.records[0]).toMatchObject({
      id: before.id,
      due: '2026-11-15',
      done: false,
      date: '2026-11-10',
    })
    expect(await text(root, 'todos.md')).toContain('- [ ] 未收录新任务\n')
    await store.todo()
    expect((await store.snapshot()).records).toHaveLength(2)
    expect((await store.snapshot()).records.some(/** Handle the selected workflow values.
 * @param {import('../src/shared.js').NoteRecord} record Selected record value.
 * @returns {boolean} Operation result.
 */
      record => record.id === before.id,
    )).toBe(true)
  })

test('todo replaces explicit tags on readonly source refresh and persists only on todo', /** Keep live categories authoritative without turning reads into writes.
 * @returns {Promise<void>} Checks edits, removals, identity and index persistence.
 */ async () => {
  /** A forbidden model call would violate the local-only task workflow.
   * @type {ReturnType<typeof vi.fn>} */
    const tagger = vi.fn()
    /** Isolated task workspace.
   * @type {{root:string;store:Workspace}} */
    const { root, store } = await workspace({ tagger })
    await writeFile(join(root, 'todos.md'), '## 待安排\n- [ ] 菜大王上架 #工作 #菜大王 #工作\n  说明 #不是标签\n')
    expect(await store.todo()).toMatchObject({ processed: 1, failed: 0 })
    /** Stable identity and display material before editing categories.
   * @type {import('../src/shared.js').NoteRecord[]} */
    const [before] = (await store.snapshot()).records
    expect(before).toMatchObject({
      title: '菜大王上架',
      content: '- [ ] 菜大王上架\n  说明 #不是标签\n',
      tags: ['工作', '菜大王'],
    })
    /** Last explicitly persisted index bytes.
   * @type {string} */
    const state = await text(root, '.lazynote/state.json')
    /** Authored source including its generated stable identity.
   * @type {string} */
    const marked = await text(root, 'todos.md')
    await writeFile(join(root, 'todos.md'), marked.replace('#工作 #菜大王 #工作', '#个人'))
    expect((await store.snapshot()).records[0]).toMatchObject({
      id: before.id,
      tags: ['个人'],
    })
    expect(await text(root, '.lazynote/state.json')).toBe(state)
    await store.todo()
    expect(await text(root, '.lazynote/state.json')).not.toBe(state)
    await writeFile(join(root, 'todos.md'), (await text(root, 'todos.md')).replace(' #个人', ''))
    expect((await store.snapshot()).records[0].tags).toEqual([])
    await store.todo()
    expect((await store.snapshot()).records[0].tags).toEqual([])
    expect(tagger).not.toHaveBeenCalled()
  })

test.each([
  '访问 https://example.com/#片段',
  '正文 #中间 仍是正文',
  '代码 `内容 #代码`',
  '转义 \\#字面量',
  '无标签任务',
  '非法 #标签/路径',
])('todo preserves literal hashes: %s', /** Literal hashes outside the suffix grammar remain task prose.
 * @param {string} title Authored task text.
 * @returns {Promise<void>} Checks literal display and absence of categories.
 */ async (title) => {
  /** Isolated task workspace.
   * @type {{root:string;store:Workspace}} */
    const { root, store } = await workspace()
    await writeFile(join(root, 'todos.md'), `## 待安排\n- [ ] ${title}\n`)
    expect(await store.todo()).toMatchObject({ processed: 1, failed: 0 })
    expect((await store.snapshot()).records[0]).toMatchObject({ title, tags: [] })
  })

test('todo rejects tag-only tasks with a line diagnostic before any write', /** Reject missing action text before indexing any task.
 * @returns {Promise<void>} Checks exact source and history preservation.
 */ async () => {
  /** Isolated task workspace.
   * @type {{root:string;store:Workspace}} */
    const { root, store } = await workspace()
    /** A valid sibling must not be written when a later task is invalid.
   * @type {string} */
    const original = '## 待安排\n- [ ] 正常 #工作\n- [ ] #工作 #个人\n'
    await writeFile(join(root, 'todos.md'), original)
    /** All-or-nothing validation outcome.
   * @type {import('../src/shared.js').OperationReport} */
    const report = await store.todo()
    expect(report.failed).toBe(1)
    expect(report.errors[0]).toMatchObject({ title: 'todos.md:3' })
    expect(await text(root, 'todos.md')).toBe(original)
    expect((await store.snapshot()).records).toEqual([])
    expect(await readdir(join(root, '.lazynote/history'))).toEqual([])
  })

test('daily task archives freeze individual tags and preserve authored suffixes', /** Keep each completed task's categories independent in a shared daily file.
 * @returns {Promise<void>} Checks frozen per-task categories and original archived text.
 */ async () => {
  /** Isolated task workspace with a fixed completion date.
   * @type {{root:string;store:Workspace}} */
    const { root, store } = await workspace()
    await writeFile(join(root, 'todos.md'), '## 2027-01-01\n- [x] 第一条 #工作 #项目.v2+C-1\n- [x] 第二条 #个人\n')
    expect(await store.todo()).toMatchObject({ processed: 2, failed: 0 })
    await writeFile(join(root, 'todos.md'), '## 待安排\n- [x] 第三条 #旅行\n')
    expect(await store.todo()).toMatchObject({ processed: 1, failed: 0 })
    /** Public completed history after adding a later sibling.
   * @type {import('../src/shared.js').NoteRecord[]} */
    const records = (await store.snapshot()).records
    expect(records.find(record => record.title === '第一条')).toMatchObject({
      tags: ['工作', '项目.v2+C-1'],
      content: '- [x] 第一条\n',
      due: '2027-01-01',
      archivePath: 'dones/2026/11/10.md',
    })
    expect(records.find(record => record.title === '第二条')?.tags).toEqual(['个人'])
    expect(records.find(record => record.title === '第三条')?.tags).toEqual(['旅行'])
    /** Shared daily archive with original task suffixes and individual projections.
   * @type {string} */
    const archive = await text(root, 'dones/2026/11/10.md')
    expect(archive).toContain('- [x] 第一条 #工作 #项目.v2+C-1')
    expect(archive).toContain('"tags":["工作","项目.v2+C-1"]')
    expect(archive).toContain('"tags":["个人"]')
    expect(archive).toContain('"tags":["旅行"]')
    expect(parseYaml(archive.split('---')[1]).tags).toEqual(['工作', '项目.v2+C-1', '个人', '旅行'])
  })

test('todo parses suffixes without changing CRLF source spans or notes', /** Preserve exact authored bytes independently from label-free display.
 * @returns {Promise<void>} Checks boundaries, line endings, tag order and case.
 */ async () => {
  /** Isolated task workspace.
   * @type {{root:string;store:Workspace}} */
    const { root, store } = await workspace()
    /** CRLF source with a tab-delimited suffix and literal hashes elsewhere.
   * @type {string} */
    const original = '## 待安排\r\n- [ ] 正文 #中间 继续\t#Work #work #Work #项目_2.v+C-1  \r\n  说明 #说明\r\n'
    /** Parsed task spans still reference the exact source.
   * @type {ReturnType<typeof parseTodos>} */
    const parsed = parseTodos(original)
    expect(parsed.errors).toEqual([])
    expect(parsed.items).toHaveLength(1)
    /** Original task span including its supplementary note.
   * @type {(typeof parsed.items)[number][]} */
    const [item] = parsed.items
    expect(item.line).toBe(2)
    expect(original.slice(item.start, item.end)).toBe(item.raw)
    expect(item.raw).toBe(original.slice(original.indexOf('- [ ]')))
    await writeFile(join(root, 'todos.md'), original)
    expect(await store.todo()).toMatchObject({ processed: 1, failed: 0 })
    expect((await store.snapshot()).records[0]).toMatchObject({
      title: '正文 #中间 继续',
      content: '- [ ] 正文 #中间 继续\r\n  说明 #说明\r\n',
      tags: ['Work', 'work', '项目_2.v+C-1'],
    })
    expect(await text(root, 'todos.md')).toContain(item.raw)
  })

test('completed tasks archive by observation date, not deadline; only success disappears from source', /** completed tasks archive by observation date, not deadline; only success disappears from source.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current clock value.
 * @type {Date}
 */
    let clock = new Date('2026-11-10T08:30:00Z')
    /** Current tagger value.
 * @type {ReturnType<typeof vi.fn>}
 */
    const tagger = vi.fn()
    /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace({
      now: /** Handle the selected workflow values.
 * @returns {Date} Operation result.
 */
() => clock,
      tagger,
    })
    await writeFile(join(root, 'todos.md'), '## 2027-01-01\n- [ ] 先观察未完成\n')
    await store.todo()
    /** Current [pending] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [pending] = (await store.snapshot()).records
    clock = new Date('2026-11-11T08:30:00Z')
    await writeFile(join(root, 'todos.md'), (await text(root, 'todos.md')).replace('- [ ]', '- [x]'))
    expect((await store.snapshot()).records[0]).toMatchObject({ done: true, completedAt: null, completionKnown: false })
    expect(await store.todo()).toMatchObject({ processed: 1, failed: 0 })
    /** Current [done] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [done] = (await store.snapshot()).records
    expect(done).toMatchObject({
      id: pending.id,
      done: true,
      due: '2027-01-01',
      date: '2026-11-10',
      completedAt: '2026-11-11T08:30:00.000Z',
      completionKnown: true,
      sourceAvailable: false,
      archivePath: 'dones/2026/11/11.md',
    })
    expect(await text(root, 'todos.md')).not.toContain('先观察未完成')
    expect(await text(root, done.archivePath)).toContain('先观察未完成')
    expect(await text(root, done.archivePath)).toContain('"createdAt":"2026-11-10T08:30:00.000Z"')
    expect(await text(root, done.archivePath)).toContain('"due":"2027-01-01"')
    expect(await text(root, done.archivePath)).toContain('"completedAt":"2026-11-11T08:30:00.000Z"')
    expect(await text(root, done.archivePath)).toContain('"completionKnown":true')
    expect(tagger).not.toHaveBeenCalled()
  })

test('first observation already completed is explicitly unknown and destination conflicts retain task', /** first observation already completed is explicitly unknown and destination conflicts retain task.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace()
    await mkdir(join(root, 'dones/2026/11'), { recursive: true })
    await writeFile(join(root, 'dones/2026/11/10.md'), '手工文件，不能覆盖')
    await writeFile(join(root, 'todos.md'), '## 待安排\n- [x] 首次已完成\n')
    expect(await store.todo()).toMatchObject({ failed: 1 })
    expect(await text(root, 'todos.md')).toContain('首次已完成')
    expect(await text(root, 'dones/2026/11/10.md')).toBe('手工文件，不能覆盖')
    /** Current [record] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [record] = (await store.snapshot()).records
    expect(record.completionKnown).toBe(false)
    expect(record.completedAt).toBe('2026-11-10T08:30:00.000Z')
  })

test('daily completions retain previously frozen siblings across later task archives', /** daily completions retain previously frozen siblings across later task archives.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace()
    await writeFile(join(root, 'todos.md'), '## 待安排\n- [x] 第一条\n- [x] 第二条\n')
    expect(await store.todo()).toMatchObject({ processed: 2, failed: 0 })
    /** Current first archive value.
 * @type {string}
 */
    const firstArchive = await text(root, 'dones/2026/11/10.md')
    expect(firstArchive).toContain('第一条')
    expect(firstArchive).toContain('第二条')
    await writeFile(join(root, 'todos.md'), '## 待安排\n- [x] 第三条\n')
    expect(await store.todo()).toMatchObject({ processed: 1, failed: 0 })
    /** Current archive value.
 * @type {string}
 */
    const archive = await text(root, 'dones/2026/11/10.md')
    expect(archive).toContain('第一条')
    expect(archive).toContain('第二条')
    expect(archive).toContain('第三条')
    expect((await store.snapshot()).records).toHaveLength(3)
  })

test('link rejects failed metadata without publishing a bookmark or removing its source line', /** A truthful partial collector result is not a successful bookmark.
 * @returns {Promise<void>} Failed metadata leaves the pending URL and no archive.
 */ async () => {
    /** Isolated public processing boundary with a failed required metadata stage.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({
      collector: /** Return available article text without claiming metadata success.
       * @param {string} url Public source URL.
       * @returns {Promise<import('../src/shared.js').CollectedResource>} Truthful partial result.
       */ async url => resource(url, { metadataError: '网站元信息暂不可用' }),
      tagger: /** A successful classifier cannot rescue failed metadata.
       * @returns {Promise<string[]>} Deterministic topics.
       */ async () => ['技术'],
    })
    /** Exact pending source bytes must survive.
     * @type {string} */
    const original = '\nhttps://example.org/metadata-failure\n\n'
    await writeFile(join(root, 'links.md'), original)

    expect(await store.link()).toMatchObject({ processed: 0, failed: 1 })
    expect(await text(root, 'links.md')).toBe(original)
    expect((await store.snapshot()).records).toEqual([])
    expect(await readdir(root)).not.toContain('links')
  })

test('link mixed batches publish only complete bookmarks and preserve failed source lines', /** Sequential processing isolates failed required stages from successful siblings.
 * @returns {Promise<void>} Successful URLs archive while invalid and metadata-failed lines remain pending.
 */
  async () => {
    /** Assigned before external services are invoked.
     * @type {string} */
    let root
    /** Workspace using the counted external fixtures.
     * @type {Workspace} */
    let store
    /** Current events value.
 * @type {string[]}
 */
    const events = []
    /** Current collector value.
 * @type {import('vite-plus/test').Mock<import('../src/shared.js').Collector>}
 */
    const collector = vi.fn(/** Handle the selected workflow values.
 * @param {any} url Selected url value.
 * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete public resource response.
 */
      async (url) => {
        events.push(`fetch:${url}`)
        expect(await text(root, 'links.md')).toContain(url)
        if (url.endsWith('/bad'))
          return resource(url, { metadataError: '网站元信息暂不可用' })
        return resource(url, { title: '收藏标题', content: `实际正文 ${url}` })
      },
    )
    /** Current tagger value.
 * @type {import('vite-plus/test').Mock<import('../src/shared.js').Tagger>}
 */
    const tagger = vi.fn(/** Handle the selected workflow values.
 * @param {any} input Selected input value.
 * @returns {Promise<string[]>} Operation result.
 */
      async ({ content }) => {
        events.push(`tag:${content}`)
        return ['技术']
      },
    )
    ;({ root, store } = await workspace({ collector, tagger }))
    await writeFile(join(root, 'links.md'), 'https://example.com/one\nnot a URL\nhttps://example.com/bad\nhttps://example.com/two\n')
    expect(await store.link()).toMatchObject({ processed: 2, failed: 2 })
    expect(events).toEqual([
      'fetch:https://example.com/one',
      'tag:实际正文 https://example.com/one',
      'fetch:https://example.com/bad',
      'fetch:https://example.com/two',
      'tag:实际正文 https://example.com/two',
    ])
    expect(await text(root, 'links.md')).toBe('not a URL\nhttps://example.com/bad\n')
    /** Current records value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const records = (await store.snapshot()).records
    expect(records).toHaveLength(2)
    for (/** Current record value.
 * @type {import('../src/shared.js').NoteRecord}
 */
      const record of records) {
      expect(record.archivePath).toMatch(/^links\/2026\/11\/收藏标题-[a-f0-9-]{36}\.md$/)
      expect(record.date).toBe('2026-11-10')
      expect(await text(root, record.archivePath)).toContain(record.collectedContent)
      expect(await text(root, record.archivePath)).toContain(record.url)
      expect(record.tags).toEqual(['技术'])
    }
  })

test('duplicate normalized successful URL only retries cleanup without fetch or AI', /** duplicate normalized successful URL only retries cleanup without fetch or AI.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current collector value.
 * @type {import('vite-plus/test').Mock<import('../src/shared.js').Collector>}
 */
    const collector = vi.fn(/** Handle the selected workflow values.
 * @param {any} url Selected url value.
 * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete public resource response.
 */
      async url => resource(url, { title: '固定标题', content: '真实正文' }),
    )
    /** Current tagger value.
 * @type {import('vite-plus/test').Mock<() => Promise<string[]>>}
 */
    const tagger = vi.fn(/** Handle the selected workflow values.
 * @returns {Promise<string[]>} Operation result.
 */
      async () => ['知识'],
    )
    /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace({ collector, tagger })
    await writeFile(join(root, 'links.md'), 'https://EXAMPLE.com\nhttps://example.com/\n')
    expect(await store.link()).toMatchObject({ processed: 1, skipped: 1, failed: 0 })
    /** Current [before] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [before] = (await store.snapshot()).records
    await writeFile(join(root, 'links.md'), 'https://example.com/\n')
    expect(await store.link()).toMatchObject({ processed: 0, skipped: 1, failed: 0 })
    expect(collector).toHaveBeenCalledTimes(1)
    expect(tagger).toHaveBeenCalledTimes(1)
    expect((await store.snapshot()).records[0].archivePath).toBe(before.archivePath)
    expect(await text(root, 'links.md')).toBe('')
  })

test('link rejects a failed tagger and keeps the URL pending', /** Classification is required before publishing a new bookmark.
 * @returns {Promise<void>} Model failure remains a failed operation rather than an archived warning.
 */
  async () => {
  /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace({
      collector: /** Handle the selected workflow values.
 * @param {string} url Selected url value.
 * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete public resource response.
 */
async url => resource(url, { title: '正文', content: '已抓取但未成功分类' }),
      tagger: /** Handle the selected workflow values.
 * @returns {Promise<never>} Operation result.
 */
async () => { throw new Error('模型失败') },
    })
    await writeFile(join(root, 'links.md'), 'https://example.com/\n')
    expect(await store.link()).toMatchObject({
      processed: 0,
      failed: 1,
      errors: [
        expect.objectContaining({
          message: expect.stringContaining('模型失败'),
        }),
      ],
    })
    expect(await text(root, 'links.md')).toBe('https://example.com/\n')
    expect((await store.snapshot()).records).toEqual([])
  })

test('link collection never removes concurrent source edits', /** link collection never removes concurrent source edits.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace({
      collector: /** Handle the selected workflow values.
 * @param {string} url Selected url value.
 * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete public resource response.
 */
async (url) => {
  await writeFile(join(root, 'links.md'), 'https://example.com/\nhttps://example.com/new\n')
  return resource(url, { title: '旧请求', content: '正文' })
},
      tagger: /** Handle the selected workflow values.
 * @returns {Promise<string[]>} Operation result.
 */
async () => ['知识'],
    })
    await writeFile(join(root, 'links.md'), 'https://example.com/\n')
    expect(await store.link()).toMatchObject({ failed: 1 })
    expect(await text(root, 'links.md')).toBe('https://example.com/\nhttps://example.com/new\n')
    expect((await store.snapshot()).records).toEqual([])
  })

test('tag writes portable frontmatter while preserving authored prose and custom metadata', /** Verify the user-visible Markdown result and independent processing stages.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current tagger value.
 * @type {import('vite-plus/test').Mock<() => Promise<string[]>>}
 */
    const tagger = vi.fn(/** Handle the selected workflow values.
 * @returns {Promise<string[]>} Operation result.
 */
      async () => ['模型标签'],
    )
    /** Current collector value.
 * @type {ReturnType<typeof vi.fn>}
 */
    const collector = vi.fn()
    /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace({ tagger, collector })
    /** Current original value.
 * @type {'---\ntags: [手写标签]\ncustom: keep\n---\n\n# 原稿\n\nhttps://example.com/do-not-fetch\n  原样缩进\n'}
 */
    const original = '---\ntags: [手写标签]\ncustom: keep\n---\n\n# 原稿\n\nhttps://example.com/do-not-fetch\n  原样缩进\n'
    await writeFile(join(root, '原稿.md'), original)
    await writeFile(join(root, '其他.md'), '# 不收录\n')
    expect(await store.tag('原稿.md')).toMatchObject({ processed: 1, failed: 0 })
    /** Current [record] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [record] = (await store.snapshot()).records
    expect(record).toMatchObject({
      kind: 'article',
      archivePath: null,
      sourceAvailable: true,
      tagStatus: 'tagged',
      url: null,
    })
    expect(record.tags).toEqual(['模型标签', '手写标签'])
    /** Portable metadata is visible outside LazyNote.
     * @type {string} */
    const written = await text(root, '原稿.md')
    expect(parseYaml(written.match(/^---\n([\s\S]*?)\n---/)[1])).toMatchObject({
      title: '原稿',
      created: '2026-11-10',
      updated: '2026-11-10',
      tags: ['模型标签', '手写标签'],
      custom: 'keep',
    })
    expect(written.slice(written.indexOf('\n---\n') + 5)).toBe(`\n# 原稿\n\nhttps://example.com/do-not-fetch\n  原样缩进\n\n<!-- lazynote:${record.id} -->`)
    expect(await text(root, `.lazynote/history/${record.id}/${digest(original)}.md`)).toBe(original)
    expect(await readdir(root)).not.toContain('blogs')
    expect(await store.tag('原稿.md')).toMatchObject({ skipped: 1, failed: 0 })
    expect(await text(root, '原稿.md')).toBe(written)
    expect(tagger).toHaveBeenCalledTimes(1)
    expect(collector).not.toHaveBeenCalled()
  })

test('tag rejects fixed sources, non-root drafts, traversal, symlinks and duplicate identities', /** tag rejects fixed sources, non-root drafts, traversal, symlinks and duplicate identities.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace({
      tagger: /** Handle the selected workflow values.
 * @returns {Promise<string[]>} Operation result.
 */
async () => ['知识'],
    })
    await mkdir(join(root, 'nested'))
    await writeFile(join(root, 'nested/draft.md'), '# 不支持的来源')
    await symlink(join(root, 'todos.md'), join(root, 'alias.md'))
    for (/** Current path value.
 * @type {string}
 */
      const path of [
        'todos.md',
        'links.md',
        '.lazynote/state.md',
        '../outside.md',
        'nested/draft.md',
        'alias.md',
        'not.txt',
      ])
      await expect(store.tag(path)).rejects.toThrow()
    /** Current id value.
 * @type {'11111111-1111-4111-8111-111111111111'}
 */
    const id = '11111111-1111-4111-8111-111111111111'
    await writeFile(join(root, 'a.md'), `# A\n<!-- lazynote:${id} -->`)
    await store.tag('a.md')
    await writeFile(join(root, 'b.md'), `# B\n<!-- lazynote:${id} -->`)
    await expect(store.tag('b.md')).rejects.toThrow('标识')
  })

test('tag failure preserves successful old tags and archive bytes; concurrent edits reject stale results', /** tag failure preserves successful old tags and archive bytes; concurrent edits reject stale results.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current fail value.
 * @type {boolean}
 */
    let fail = false
    /** Current tagger value.
 * @type {import('vite-plus/test').Mock<() => Promise<string[]>>}
 */
    const tagger = vi.fn(/** Handle the selected workflow values.
 * @returns {Promise<string[]>} Operation result.
 */
      async () => {
        if (fail)
          throw new Error('离线')
        return ['旧标签']
      },
    )
    /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace({ tagger })
    await writeFile(join(root, '原稿.md'), '# 旧正文\n')
    await store.tag('原稿.md')
    await store.blog('原稿.md')
    /** Current [before] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [before] = (await store.snapshot()).records
    /** Current archive value.
 * @type {string}
 */
    const archive = await text(root, before.archivePath)
    await writeFile(join(root, before.archivePath), archive.replace('# 旧正文', '# 新正文'))
    fail = true
    expect(await store.tag(before.archivePath)).toMatchObject({ failed: 1 })
    expect((await store.snapshot()).records[0].tags).toEqual(['旧标签'])
    expect(await text(root, before.archivePath)).toBe(archive.replace('# 旧正文', '# 新正文'))
    /** Current conflicting value.
 * @type {Workspace}
 */
    const conflicting = new Workspace(root, {
      tagger: /** Handle the selected workflow values.
 * @returns {Promise<string[]>} Operation result.
 */
async () => {
  await writeFile(join(root, before.archivePath), (await text(root, before.archivePath)).replace('# 新正文', '# 并发新正文'))
  return ['过时结果']
},
    })
    expect(await conflicting.tag(before.archivePath)).toMatchObject({ failed: 1 })
    expect((await store.snapshot()).records[0].tags).toEqual(['旧标签'])
    expect(await text(root, before.archivePath)).toContain('# 并发新正文')
  })

test('blog archives untagged originals without AI and preserves relative attachments and code examples', /** blog archives untagged originals without AI and preserves relative attachments and code examples.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current tagger value.
 * @type {ReturnType<typeof vi.fn>}
 */
    const tagger = vi.fn()
    /** Current collector value.
 * @type {ReturnType<typeof vi.fn>}
 */
    const collector = vi.fn()
    /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace({ tagger, collector })
    /** Current original value.
 * @type {'# 文章\n\n![图片](assets/pic.png)\n[附件][doc]\n\n[doc]: files/doc.pdf\n\n`![示例](assets/code.png)`\n\n```md\n![示例](assets/fenced.png)\n```\n'}
 */
    const original = '# 文章\n\n![图片](assets/pic.png)\n[附件][doc]\n\n[doc]: files/doc.pdf\n\n`![示例](assets/code.png)`\n\n```md\n![示例](assets/fenced.png)\n```\n'
    await writeFile(join(root, '文章.md'), original)
    expect(await store.blog('文章.md')).toMatchObject({ processed: 1, failed: 0 })
    /** Current [record] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [record] = (await store.snapshot()).records
    expect(record).toMatchObject({
      archivePath: 'blogs/2026/11/文章.md',
      date: '2026-11-10',
      tags: [],
      sourceAvailable: true,
    })
    expect(await readdir(root)).not.toContain('文章.md')
    /** Current archive value.
 * @type {string}
 */
    const archive = await text(root, record.archivePath)
    expect(archive).toContain('![图片](../../../assets/pic.png)')
    expect(archive).toContain('[doc]: ../../../files/doc.pdf')
    expect(archive).toContain('`![示例](assets/code.png)`')
    expect(archive).toContain('![示例](assets/fenced.png)')
    expect(await text(root, `.lazynote/history/${record.id}/${digest(original)}.md`)).toBe(original)
    expect(tagger).not.toHaveBeenCalled()
    expect(collector).not.toHaveBeenCalled()
  })

test('blog refuses unsafe attachments and filename conflicts without removing originals', /** blog refuses unsafe attachments and filename conflicts without removing originals.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace()
    await writeFile(join(root, '危险.md'), '![图片](../outside.png)\n')
    expect(await store.blog('危险.md')).toMatchObject({ failed: 1 })
    expect(await text(root, '危险.md')).toBe('![图片](../outside.png)\n')
    await mkdir(join(root, 'blogs/2026/11'), { recursive: true })
    await writeFile(join(root, 'blogs/2026/11/冲突.md'), '用户已有文件')
    await writeFile(join(root, '冲突.md'), '# 原始文件\n')
    expect(await store.blog('冲突.md')).toMatchObject({ failed: 1 })
    expect(await text(root, '冲突.md')).toBe('# 原始文件\n')
    expect(await text(root, 'blogs/2026/11/冲突.md')).toBe('用户已有文件')
  })

test('archive only refreshes owned existing articles, preserves path/date and never duplicates generated wrappers', /** archive only refreshes owned existing articles, preserves path/date and never duplicates generated wrappers.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current tagger value.
 * @type {import('vite-plus/test').Mock<() => Promise<string[]>>}
 */
    const tagger = vi.fn(/** Handle the selected workflow values.
 * @returns {Promise<string[]>} Operation result.
 */
      async () => ['新标签'],
    )
    /** Current collector value.
 * @type {ReturnType<typeof vi.fn>}
 */
    const collector = vi.fn()
    /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace({ tagger, collector })
    await writeFile(join(root, '文章.md'), '---\ncustom: original\n---\n\n# 正文\n')
    await store.blog('文章.md')
    /** Current [before] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [before] = (await store.snapshot()).records
    /** Current old value.
 * @type {string}
 */
    const old = await text(root, before.archivePath)
    await writeFile(join(root, before.archivePath), old.replace('# 正文', '# 本地修订'))
    expect((await store.snapshot()).records[0]).toMatchObject({ content: '---\ncustom: original\n---\n\n# 本地修订\n', sourceAvailable: true })
    await writeFile(join(root, 'todos.md'), '## 待安排\n- [x] 不消费\n')
    await writeFile(join(root, 'links.md'), 'https://example.com/no-fetch\n')
    await writeFile(join(root, '新草稿.md'), '# 不收录\n')
    expect(await store.archive()).toMatchObject({ processed: 1, failed: 0 })
    /** Current [refreshed] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [refreshed] = (await store.snapshot()).records
    expect(refreshed.archivePath).toBe(before.archivePath)
    expect(refreshed.date).toBe(before.date)
    expect(refreshed.content).toBe('---\ncustom: original\n---\n\n# 本地修订\n')
    expect(await store.tag(before.archivePath)).toMatchObject({ processed: 1, failed: 0 })
    expect(parseYaml((await text(root, before.archivePath)).match(/^---\n([\s\S]*?)\n---/)[1]).tags).toContain('新标签')
    expect(await store.archive()).toMatchObject({ processed: 1, failed: 0 })
    /** Current final value.
 * @type {string}
 */
    const final = await text(root, before.archivePath)
    expect(final.match(/lazynote_generated:/g)).toHaveLength(1)
    expect(final).toContain('custom: original')
    expect(final).toContain('新标签')
    expect(await store.archive()).toMatchObject({ processed: 0, skipped: 1, failed: 0 })
    expect(await text(root, 'todos.md')).toContain('- [x] 不消费')
    expect(await text(root, 'links.md')).toContain('no-fetch')
    expect(collector).not.toHaveBeenCalled()
  })

test('stale abandoned locks recover; live mutation locks reject concurrent commands', /** stale abandoned locks recover; live mutation locks reject concurrent commands.
 * @returns {Promise<void>} Operation result.
 */
  async () => {
  /** Current { root, store } value.
 * @type {{ root: string; store: Workspace; }}
 */
    const { root, store } = await workspace()
    await mkdir(join(root, '.lazynote/write.lock'))
    /** Current stale value.
 * @type {Date}
 */
    const stale = new Date(Date.now() - 60_000)
    await utimes(join(root, '.lazynote/write.lock'), stale, stale)
    expect(await store.todo()).toMatchObject({ failed: 0 })
    await store.lock('write', /** Handle the selected workflow values.
 * @returns {Promise<void>} Operation result.
 */
      async () => {
        await expect(store.todo()).rejects.toMatchObject({ status: 423 })
        expect((await store.snapshot()).sources).toHaveLength(2)
      })
  })

test('calendar conversion uses explicit workspace timezone around midnight', /** calendar conversion uses explicit workspace timezone around midnight.
 * @returns {void} Operation result.
 */
  () => {
    expect(localDate(new Date('2026-11-10T23:30:00Z'), 'Asia/Shanghai')).toBe('2026-11-11')
    expect(localDate('2026-11-10T23:30:00Z', 'America/Los_Angeles')).toBe('2026-11-10')
  })

test('edited tagged drafts remain visible and readonly GET never persists their refreshed material', /** Keep an owned draft visible after a direct editor revision.
 * @returns {Promise<void>} Checks source and index remain byte-identical after GET.
 */
  async () => {
  /** Isolated authored draft workspace.
   * @type {{root: string; store: Workspace}} */
    const { root, store } = await workspace({
      tagger: /** Classify authored prose without external collection.
   * @returns {Promise<string[]>} Retained successful tags.
   */ async () => ['知识'],
    })
    await writeFile(join(root, '草稿.md'), '# 原稿\n')
    await store.tag('草稿.md')
    /** Last persisted index bytes.
     * @type {string} */
    const index = await text(root, '.lazynote/state.json')
    await writeFile(join(root, '草稿.md'), (await text(root, '草稿.md')).replace('# 原稿', '# 编辑后的正文'))
    expect((await store.snapshot()).records[0]).toMatchObject({
      content: expect.stringContaining('# 编辑后的正文\n'),
      archivePath: null,
      tagStatus: 'pending',
      tags: ['知识'],
    })
    expect(await text(root, '.lazynote/state.json')).toBe(index)
  })

test('tag refreshes an owned collection locally without recrawling or changing its category', /** Retag a local collected article without republishing or replacing its original URL.
 * @returns {Promise<void>} Checks idempotence, local text classification and explicit tag projection.
 */
  async () => {
    /** Counted collector must run only for the initial link intake.
     * @type {import('vite-plus/test').Mock<import('../src/shared.js').Collector>} */
    const collector = vi.fn(/** Supply a deterministic external readable article.
     * @param {string} url Requested public address.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} External contract fixture.
     */ async url => resource(url, { title: '收藏文章', content: '公开正文。' }),
    )
    /** Classify each current local article body.
     * @type {import('vite-plus/test').Mock<import('../src/shared.js').Tagger>} */
    const tagger = vi.fn(/** Distinguish a real text revision from repeated intake.
     * @param {import('../src/shared.js').TagInput} input Local classification input.
     * @returns {Promise<string[]>} Tags specific to the source revision.
     */ async input => input.content.includes('本地补充')
        ? ['本地记录']
        : ['阅读'],
    )
    /** Real filesystem fixture with isolated external services.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ collector, tagger })
    await writeFile(join(root, 'links.md'), 'https://example.org/article\n')
    await store.link()
    /** Stable archive identity and public source URL.
     * @type {import('../src/shared.js').NoteRecord} */
    const [link] = (await store.snapshot()).records
    await store.tag(link.archivePath)
    expect(tagger).toHaveBeenCalledTimes(1)
    /** User-edited prose must survive metadata updates.
     * @type {string} */
    const edited = (await text(root, link.archivePath)).replace('公开正文。', '公开正文。本地补充。')
    await writeFile(join(root, link.archivePath), edited)
    expect((await store.snapshot()).records[0].tagStatus).toBe('pending')
    expect(await store.tag(link.archivePath)).toMatchObject({ processed: 1, failed: 0 })
    expect(parseYaml((await text(root, link.archivePath)).match(/^---\n([\s\S]*?)\n---/)[1]).tags).toContain('本地记录')
    expect((await store.snapshot()).records[0]).toMatchObject({
      id: link.id,
      kind: 'link',
      url: 'https://example.org/article',
      archivePath: link.archivePath,
      tags: ['本地记录'],
      collectedContent: '公开正文。本地补充。',
    })
    await store.archive()
    expect(await text(root, link.archivePath)).toContain('本地记录')
    expect(collector).toHaveBeenCalledTimes(1)
    expect(tagger).toHaveBeenCalledTimes(2)
  })

test('tag retains existing publication metadata, YAML comments and CRLF prose', /** Metadata writes must not discard portable author-owned fields.
 * @returns {Promise<void>} Verifies source bytes and metadata survive tagging and archival.
 */
  async () => {
    /** Isolated project with deterministic classification.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({
      tagger: /** Return external classification.
       * @returns {Promise<string[]>} Topic tags.
       */ async () => ['开发'],
    })
    /** Existing article fields are independent of LazyNote's first intake date.
     * @type {string} */
    const original = '---\r\n# 作者说明\r\ntitle: 自定义标题\r\ncreated: 2025-01-02\r\nupdated: 2025-01-03\r\nsummary: 手写摘要\r\ncover: /assets/my-cover.jpg\r\ncustom: {nested: keep}\r\n---\r\n\r\n# 正文\r\n  保留缩进。\r\n'
    await writeFile(join(root, '自定义.md'), original)
    expect(await store.tag('自定义.md')).toMatchObject({ processed: 1, failed: 0 })
    /** Read the same portable file a text editor sees.
     * @type {string} */
    const written = await text(root, '自定义.md')
    expect(parseYaml(written.match(/^---\r\n([\s\S]*?)\r\n---/)[1])).toMatchObject({
      title: '自定义标题',
      created: '2025-01-02',
      updated: '2026-11-10',
      summary: '手写摘要',
      cover: '/assets/my-cover.jpg',
      custom: { nested: 'keep' },
      tags: ['开发'],
    })
    expect(written).toContain('# 作者说明\r\n')
    expect(written.slice(written.indexOf('\r\n---\r\n') + 7)).toContain('\r\n# 正文\r\n  保留缩进。\r\n')
    await store.blog('自定义.md')
    /** Archive must not replace portable metadata with its internal filename title.
     * @type {import('../src/shared.js').NoteRecord} */
    const [record] = (await store.snapshot()).records
    expect(parseYaml((await text(root, record.archivePath)).match(/^---\n([\s\S]*?)\n---/)[1])).toMatchObject({
      title: '自定义标题',
      created: '2025-01-02',
      summary: '手写摘要',
      cover: '/assets/my-cover.jpg',
    })
  })

test.each(/** Every resource kind follows the same durable bookmark contract.
 * @type {import('../src/shared.js').ResourceType[]} */
  ([
    'article',
    'course',
    'tool',
    'video',
    'unknown',
  ]
  ))('link saves a fully classified %s and only articles require downloaded text', /** Unknown resource type alone does not make an otherwise complete bookmark fail.
 * @param {import('../src/shared.js').ResourceType} resourceType Public resource category.
 * @returns {Promise<void>} Checks portable metadata, required stages and successful cleanup.
 */ async (resourceType) => {
  /** Complete resource collector at the public service boundary.
   * @type {import('../src/shared.js').Collector}
   * @param {string} url Checked public URL.
   * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete category-specific response.
   */
    const collector = async url => resource(url, {
      resourceType,
      title: '公开资源',
      description: '关于开发工具和学习材料的公开介绍。',
      siteName: '资源网站',
      author: '公开作者',
      content: resourceType === 'article'
        ? '完整公开文章正文。'
        : null,
    })
    /** Isolated bookmark workspace.
   * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({
      collector,
      tagger: /** Supply successful topics for every resource kind.
       * @returns {Promise<string[]>} Deterministic topic tags.
       */ async () => ['技术'],
    })
    await writeFile(join(root, 'links.md'), 'https://example.org/resource\n')
    expect(await store.link()).toMatchObject({ processed: 1, failed: 0 })
    /** All required stages are complete before the bookmark becomes visible.
   * @type {import('../src/shared.js').NoteRecord} */
    const [record] = (await store.snapshot()).records
    expect(record).toMatchObject({
      resourceType,
      metadataStatus: 'saved',
      collectedTitle: '公开资源',
      description: '关于开发工具和学习材料的公开介绍。',
      siteName: '资源网站',
      author: '公开作者',
      resolvedUrl: 'https://example.org/resource',
      collectionStatus: resourceType === 'article'
        ? 'saved'
        : 'none',
      collectedContent: resourceType === 'article'
        ? '完整公开文章正文。'
        : null,
      tagStatus: 'tagged',
    })
    /** Generated archive is the user-visible persistence boundary.
   * @type {string} */
    const raw = await text(root, record.archivePath)
    expect(parseYaml(raw.match(/^---\n([\s\S]*?)\n---/)[1])).toMatchObject({
      resource_type: resourceType,
      metadata_status: 'saved',
      collection_status: resourceType === 'article'
        ? 'saved'
        : 'none',
      tag_status: 'tagged',
      url: 'https://example.org/resource',
    })
    expect(store.archiveBody(/** @type {import('../src/shared.js').StoredRecord} */ ({
      ...record,
      hash: '',
      taggedHash: null,
      archived: null,
    }), raw)).toBe(resourceType === 'article'
      ? '完整公开文章正文。'
      : '')
    expect(await text(root, 'links.md')).toBe('')
  })

test('link retries a failed new URL on the next ordinary run without cached partial records or duplicates', /** Failed intake is not stored retry state.
 * @returns {Promise<void>} A fresh attempt can publish once and clean the original source.
 */ async () => {
    /** First attempt has no reliable public metadata; the second describes a course.
     * @type {import('vite-plus/test').Mock<import('../src/shared.js').Collector>} */
    const collector = vi.fn(/** Return an explicit unavailable metadata result.
     * @param {string} url Checked public URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Truthful partial resource.
     */ async url => resource(url, {
        resourceType: 'unknown',
        title: null,
        description: null,
        content: null,
        metadataError: '网站返回 HTTP 503',
      }),
    )
    /** Only descriptive public metadata is eligible for classification.
     * @type {import('vite-plus/test').Mock<import('../src/shared.js').Tagger>} */
    const tagger = vi.fn(/** Classify the successful course metadata.
     * @returns {Promise<string[]>} Deterministic topics.
     */ async () => ['课程'],
    )
    /** Real isolated sources and index.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ collector, tagger })
    /** Failure must not add an indexed or cached partial bookmark.
     * @type {import('../src/shared.js').State} */
    const index = await store.state()
    await writeFile(join(root, 'links.md'), 'https://example.org/course\n')
    expect(await store.link()).toMatchObject({ processed: 0, failed: 1 })
    expect(await store.state()).toEqual(index)
    expect(tagger).not.toHaveBeenCalled()
    collector.mockImplementation(/** A new ordinary run must request fresh public metadata.
     * @param {string} url Checked public URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete course metadata.
     */ async url => resource(url, {
        resourceType: 'course',
        title: '学习目录',
        description: '学习操作系统原理的公开课程目录。',
        content: null,
      }),
    )
    expect(await store.link()).toMatchObject({ processed: 1, failed: 0 })
    expect(await text(root, 'links.md')).toBe('')
    expect((await store.snapshot()).records).toMatchObject([
      {
        resourceType: 'course',
        collectedTitle: '学习目录',
        metadataStatus: 'saved',
        collectionStatus: 'none',
        tagStatus: 'tagged',
      },
    ])
    await writeFile(join(root, 'links.md'), 'https://example.org/course\n')
    expect(await store.link()).toMatchObject({ processed: 0, skipped: 1, failed: 0 })
    expect((await store.snapshot()).records).toHaveLength(1)
    expect(await readdir(join(root, 'links/2026/11'))).toHaveLength(1)
    expect(collector).toHaveBeenCalledTimes(2)
    expect(tagger).toHaveBeenCalledTimes(1)
  })

test.each([
  { content: null, collectionError: '正文提取失败' },
  { content: '', collectionError: null },
  { content: '不应当作全文保存的预览。', collectionError: '文章全文不可获取' },
])('link rejects an incomplete required article body: %j', /** Metadata and tags cannot replace required article retention.
 * @param {{content:string|null,collectionError:string|null}} outcome Truthful body outcome.
 * @returns {Promise<void>} No article is published until its body succeeds.
 */ async (outcome) => {
    /** Isolated intake with independently successful metadata and classifier.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({
      collector: /** Keep the collector partial-response contract intact.
       * @param {string} url Checked article URL.
       * @returns {Promise<import('../src/shared.js').CollectedResource>} Explicit body outcome.
       */ async url => resource(url, { description: '介绍数据库事务隔离的文章。', ...outcome }),
      tagger: /** An available model does not make an incomplete article successful.
       * @returns {Promise<string[]>} Deterministic topics.
       */ async () => ['数据库'],
    })
    await writeFile(join(root, 'links.md'), 'https://example.org/article\n')
    expect(await store.link()).toMatchObject({ processed: 0, failed: 1 })
    expect(await text(root, 'links.md')).toBe('https://example.org/article\n')
    expect((await store.snapshot()).records).toEqual([])
  })

test('link retry preserves a saved bookmark and index when retagging fails after refresh', /** A later failed required stage cannot cancel an existing successful collection.
 * @returns {Promise<void>} Stored-only retry leaves the previous file, index and pending intake untouched.
 */ async () => {
    /** A complete initial article can be explicitly refreshed without classification.
     * @type {import('vite-plus/test').Mock<import('../src/shared.js').Collector>} */
    const collector = vi.fn(/** Supply a fully collected article.
     * @param {string} url Checked public URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete article.
     */ async url => resource(url),
    )
    /** Initial classification succeeds before a later model failure.
     * @type {import('vite-plus/test').Mock<import('../src/shared.js').Tagger>} */
    const tagger = vi.fn(/** Supply initial successful topics.
     * @returns {Promise<string[]>} Deterministic topics.
     */ async () => ['原标签'],
    )
    /** Real archive and stored retry boundary.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ collector, tagger })
    await writeFile(join(root, 'links.md'), 'https://example.org/article\n')
    await store.link()
    /** First successful identity must survive both refresh and failed retry.
     * @type {import('../src/shared.js').NoteRecord} */
    const [original] = (await store.snapshot()).records
    collector.mockImplementation(/** Refresh changes only the stored article body.
     * @param {string} url Saved article URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Updated complete article.
     */ async url => resource(url, { content: '刷新后的完整正文。' }),
    )
    expect(await store.refreshLink(original.archivePath)).toMatchObject({ processed: 1, failed: 0 })
    /** The refreshed collection remains visible even while tags need updating.
     * @type {import('../src/shared.js').NoteRecord} */
    const [before] = (await store.snapshot()).records
    expect(before).toMatchObject({ id: original.id, collectionStatus: 'saved', tagStatus: 'pending' })
    /** Existing owned file cannot be downgraded by a failed retry.
     * @type {string} */
    const raw = await text(root, before.archivePath)
    /** Exact durable index before retry.
     * @type {string} */
    const index = await text(root, '.lazynote/state.json')
    await writeFile(join(root, 'links.md'), 'https://example.org/unrelated\n')
    tagger.mockRejectedValue(new Error('模型暂不可用'))

    expect(await store.link({ retry: true })).toMatchObject({ processed: 0, failed: 1 })
    expect(await text(root, before.archivePath)).toBe(raw)
    expect(await text(root, '.lazynote/state.json')).toBe(index)
    expect((await store.snapshot()).records).toEqual([before])
    expect(await text(root, 'links.md')).toBe('https://example.org/unrelated\n')
  })

test('resolved URL aliases deduplicate against saved bookmarks without repeating model requests', /** Redirect identity is independent of the original normalized input identity.
 * @returns {Promise<void>} Checks one durable archive and independent stage reuse.
 */ async () => {
  /** Both input URLs resolve to the same checked public resource.
   * @type {import('vite-plus/test').Mock<import('../src/shared.js').Collector>} */
    const collector = vi.fn(/** Return a validated redirect identity.
   * @returns {Promise<import('../src/shared.js').CollectedResource>} Same canonical resource.
   */ async () => resource('https://example.org/canonical'),
    )
    /** Count successful model requests.
   * @type {import('vite-plus/test').Mock<import('../src/shared.js').Tagger>} */
    const tagger = vi.fn(/** Supply deterministic topics.
   * @returns {Promise<string[]>} Fixture tags.
   */ async () => ['知识'],
    )
    /** Isolated URL identity fixture.
   * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ collector, tagger })
    await writeFile(join(root, 'links.md'), 'https://example.org/first\nhttps://example.org/canonical\nhttps://example.org/second\n')
    expect(await store.link()).toMatchObject({ processed: 1, skipped: 2, failed: 0 })
    expect((await store.snapshot()).records).toHaveLength(1)
    expect(collector).toHaveBeenCalledTimes(2)
    expect(tagger).toHaveBeenCalledTimes(1)
    expect(await text(root, 'links.md')).toBe('')
  })

test('link retry never replaces local notes when an existing bookmark is changed to an article', /** Locally authored material takes precedence over later successful extraction.
 * @returns {Promise<void>} A rejected body upgrade leaves the existing file and index unchanged.
 */ async () => {
    /** Initial metadata-only bookmark satisfies every required stage.
     * @type {import('vite-plus/test').Mock<import('../src/shared.js').Collector>} */
    const collector = vi.fn(/** Supply a fully described course entry.
     * @param {string} url Checked public URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete metadata-only resource.
     */ async url => resource(url, { resourceType: 'course', description: '介绍可靠存储的课程。', content: null }),
    )
    /** Successful initial classifier.
     * @type {import('../src/shared.js').Tagger} */
    const tagger /** Return deterministic metadata topics.
     * @returns {Promise<string[]>} Fixture tags.
     */ = async () => ['存储']
    /** Isolated owned archive.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ collector, tagger })
    await writeFile(join(root, 'links.md'), 'https://example.org/edited\n')
    await store.link()
    /** Existing durable bookmark.
     * @type {import('../src/shared.js').NoteRecord} */
    const [record] = (await store.snapshot()).records
    /** Local article override and authored notes cannot be replaced by downloaded text.
     * @type {string} */
    const edited = (await text(root, record.archivePath))
      .replace('resource_type: course', 'resource_type: article')
      .replace('<!-- lazynote:body -->\n', '<!-- lazynote:body -->\n我写下的本地笔记。')
    await writeFile(join(root, record.archivePath), edited)
    /** Captured durable index before the failed upgrade.
     * @type {string} */
    const index = await text(root, '.lazynote/state.json')
    collector.mockImplementation(/** Extraction must not claim the user's edited body.
     * @param {string} url Checked public URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Newly readable article.
     */ async url => resource(url, { content: '不得覆盖本地笔记的下载正文。' }),
    )
    expect(await store.link({ retry: true })).toMatchObject({
      processed: 0,
      failed: 1,
      errors: [
        expect.objectContaining({
          message: expect.stringContaining('本地正文已修改'),
        }),
      ],
    })
    expect(await text(root, record.archivePath)).toBe(edited)
    expect(await text(root, '.lazynote/state.json')).toBe(index)
  })

test('manual resource type, title and description are readonly snapshot inputs and survive local tag/archive', /** Metadata-only overrides must never turn local notes into downloaded article text.
 * @returns {Promise<void>} Checks user metadata authority across readonly GET and explicit commands.
 */ async () => {
  /** Only initial intake may call the collector.
   * @type {import('vite-plus/test').Mock<import('../src/shared.js').Collector>} */
    const collector = vi.fn(/** Supply a metadata-only course hub.
   * @param {string} url Checked URL.
   * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete metadata-only resource.
   */ async url => resource(url, {
        resourceType: 'course',
        title: '原始目录',
        description: '课程学习导航。',
        content: null,
      }),
    )
    /** Inspect actual descriptive classifier input.
   * @type {import('vite-plus/test').Mock<import('../src/shared.js').Tagger>} */
    const tagger = vi.fn(/** Classify meaningful metadata, not the archive URL.
   * @returns {Promise<string[]>} Fixture tags.
   */ async () => ['学习'],
    )
    /** Isolated editable owned bookmark.
   * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ collector, tagger })
    await writeFile(join(root, 'links.md'), 'https://example.org/hub\n')
    await store.link()
    /** Initially generated bookmark identity.
   * @type {import('../src/shared.js').NoteRecord} */
    const [record] = (await store.snapshot()).records
    /** Authored resource metadata and local notes.
   * @type {string} */
    const edited = (await text(root, record.archivePath)).replace('resource_type: course', 'resource_type: video').replace('title: 原始目录', 'title: 我的公开视频').replace('description: 课程学习导航。', 'description: 讲解图形渲染的公开视频。').replace('<!-- lazynote:body -->\n', '<!-- lazynote:body -->\n作者自己的观后笔记。')
    await writeFile(join(root, record.archivePath), edited)
    /** Snapshot cannot persist manual metadata reconciliation.
   * @type {string} */
    const index = await text(root, '.lazynote/state.json')
    expect((await store.snapshot()).records).toMatchObject([
      {
        resourceType: 'video',
        collectedTitle: '我的公开视频',
        description: '讲解图形渲染的公开视频。',
        collectedContent: null,
        collectionStatus: 'none',
        content: '作者自己的观后笔记。',
        tagStatus: 'pending',
      },
    ])
    expect(await text(root, record.archivePath)).toBe(edited)
    expect(await text(root, '.lazynote/state.json')).toBe(index)
    expect(await store.tag(record.archivePath)).toMatchObject({ failed: 0 })
    expect(tagger).toHaveBeenLastCalledWith({
      title: '我的公开视频',
      content: expect.stringContaining('讲解图形渲染的公开视频。'),
    })
    await store.archive()
    await store.link({ retry: true })
    expect((await store.snapshot()).records).toMatchObject([
      {
        kind: 'link',
        url: 'https://example.org/hub',
        resourceType: 'video',
        collectedContent: null,
        collectionStatus: 'none',
      },
    ])
    expect(await text(root, record.archivePath)).toContain('resource_type: video')
    expect(await text(root, record.archivePath)).toContain('作者自己的观后笔记。')
    expect(collector).toHaveBeenCalledTimes(1)
  })

test('manual article override is applied before collector extraction during explicit retry', /** A user can opt a misclassified hub into complete article collection.
 * @returns {Promise<void>} Checks override options and durable body lifecycle cutover.
 */ async () => {
  /** First metadata classifies the page as a tool.
   * @type {import('vite-plus/test').Mock<import('../src/shared.js').Collector>} */
    const collector = vi.fn(/** Return initial metadata-only classification.
   * @param {string} url Checked URL.
   * @returns {Promise<import('../src/shared.js').CollectedResource>} Tool metadata.
   */ async url => resource(url, { resourceType: 'tool', description: '介绍编译器设计的资源。', content: null }),
    )
    /** Explicit injected classifier.
   * @type {import('../src/shared.js').Tagger}
   * @returns {Promise<string[]>} Deterministic topic tags.
   */
    const tagger = async () => ['编译器']
    /** Isolated metadata-first archive.
   * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ collector, tagger })
    await writeFile(join(root, 'links.md'), 'https://example.org/compiler\n')
    await store.link()
    /** User-owned resource metadata.
   * @type {import('../src/shared.js').NoteRecord} */
    const [record] = (await store.snapshot()).records
    await writeFile(join(root, record.archivePath), (await text(root, record.archivePath)).replace('resource_type: tool', 'resource_type: article'))
    collector.mockImplementation(/** Honor the caller's explicit extraction category.
   * @param {string} url Checked URL.
   * @returns {Promise<import('../src/shared.js').CollectedResource>} Full overridden article.
   */ async url => resource(url, { content: '编译器设计的完整文章正文。' }),
    )
    expect(await store.link({ retry: true })).toMatchObject({ processed: 1, failed: 0 })
    expect(collector).toHaveBeenLastCalledWith('https://example.org/compiler', { resourceType: 'article', metadataOnly: false })
    expect((await store.snapshot()).records).toMatchObject([
      { resourceType: 'article', collectionStatus: 'saved', collectedContent: '编译器设计的完整文章正文。' },
    ])
  })

test('blocked archive directory keeps intake pending and a fresh run archives only once', /** Real filesystem failure must not publish a staged bookmark.
 * @returns {Promise<void>} Checks unchanged index, retained input and successful ordinary rerun.
 */ async () => {
  /** Count complete public resource requests.
   * @type {import('vite-plus/test').Mock<import('../src/shared.js').Collector>} */
    const collector = vi.fn(/** Supply a complete article contract.
   * @param {string} url Checked URL.
   * @returns {Promise<import('../src/shared.js').CollectedResource>} Article fixture.
   */ async url => resource(url),
    )
    /** Count successful model requests.
   * @type {import('vite-plus/test').Mock<import('../src/shared.js').Tagger>} */
    const tagger = vi.fn(/** Supply deterministic topic tags.
   * @returns {Promise<string[]>} Successful tags.
   */ async () => ['知识'],
    )
    /** Real filesystem with a pre-existing non-directory at the archive root.
   * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ collector, tagger })
    /** No durable or cached new item exists before publication.
     * @type {import('../src/shared.js').State} */
    const index = await store.state()
    await writeFile(join(root, 'links'), '已有文件，不可覆盖')
    await writeFile(join(root, 'links.md'), 'https://example.org/recover\n')
    expect(await store.link()).toMatchObject({ processed: 0, failed: 1 })
    expect(await text(root, 'links.md')).toBe('https://example.org/recover\n')
    expect(await store.state()).toEqual(index)
    expect((await store.snapshot()).records).toEqual([])
    expect(await text(root, 'links')).toBe('已有文件，不可覆盖')
    await rm(join(root, 'links'))
    expect(await store.link()).toMatchObject({ processed: 1, failed: 0 })
    expect((await store.snapshot()).records).toHaveLength(1)
    expect(await readdir(join(root, 'links/2026/11'))).toHaveLength(1)
    expect(await text(root, 'links.md')).toBe('')
  })

test('interrupted retry publication preserves an existing archive until a successful body upgrade', /** Existing successful bookmarks cannot be replaced by a partially committed retry.
 * @returns {Promise<void>} Checks exact old bytes and index, then a complete upgrade of the same identity.
 */ async () => {
    /** Initial tool needs no downloaded article body.
     * @type {import('vite-plus/test').Mock<import('../src/shared.js').Collector>} */
    const collector = vi.fn(/** Create a complete metadata-only tool bookmark.
     * @param {string} url Checked URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Successful tool metadata.
     */ async url => resource(url, { resourceType: 'tool', description: '公开介绍可靠消息传输的资源。', content: null }),
    )
    /** Initial model success is reusable during a body-only upgrade.
     * @type {import('../src/shared.js').Tagger} */
    const tagger /** Supply deterministic resource topics.
     * @returns {Promise<string[]>} Fixture tags.
     */ = async () => ['消息队列']
    /** Real generated file and index.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ collector, tagger })
    await writeFile(join(root, 'links.md'), 'https://example.org/durable\n')
    await store.link()
    /** First successful bookmark owns its path throughout the upgrade.
     * @type {import('../src/shared.js').NoteRecord} */
    const [original] = (await store.snapshot()).records
    /** Manual type correction requests article retention on stored retry.
     * @type {string} */
    const raw = (await text(root, original.archivePath)).replace('resource_type: tool', 'resource_type: article')
    await writeFile(join(root, original.archivePath), raw)
    /** Failed persistence cannot publish candidate stage values in the index.
     * @type {string} */
    const index = await text(root, '.lazynote/state.json')
    collector.mockImplementation(/** Complete only the newly required article stage.
     * @param {string} url Checked URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete article body.
     */ async url => resource(url, { content: '消息传输的完整公开文章正文。' }),
    )
    vi.spyOn(store, 'writeStandalone').mockRejectedValueOnce(new Error('暂时无法替换归档'))
    expect(await store.link({ retry: true })).toMatchObject({ processed: 0, failed: 1 })
    expect(await text(root, original.archivePath)).toBe(raw)
    expect(await text(root, '.lazynote/state.json')).toBe(index)
    expect(await store.link({ retry: true })).toMatchObject({ processed: 1, failed: 0 })
    expect((await store.snapshot()).records).toMatchObject([
      {
        id: original.id,
        archivePath: original.archivePath,
        collectionStatus: 'saved',
        collectedContent: '消息传输的完整公开文章正文。',
        tags: ['消息队列'],
        tagStatus: 'tagged',
        archiveStatus: 'archived',
      },
    ])
    expect(await readdir(join(root, 'links/2026/11'))).toHaveLength(1)
  })

test('refreshLink upgrades only the selected article body and preserves authored bytes, identity and full history without AI', /** Exercise explicit body replacement through the public workspace boundary.
 * @returns {Promise<void>} Persists a reversible Markdown upgrade.
 */ async () => {
    /** Collector response changes only after the initial archive.
     * @type {ReturnType<typeof vi.fn>} */
    const collector = vi.fn().mockImplementation(/** Return deterministic public content.
     * @param {string} url Selected source URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Public fixture.
     */ async url => resource(url, { content: '原始纯文本。' }),
    )
    /** A classifier must never run during explicit refetch.
     * @type {ReturnType<typeof vi.fn>} */
    const tagger = vi.fn().mockResolvedValue(['原标签'])
    /** Private initialized workspace.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ collector, tagger })
    await writeFile(join(root, 'links.md'), 'https://example.org/article\nhttps://example.org/untouched\n')
    await store.link()
    /** Selected durable owner.
     * @type {import('../src/shared.js').NoteRecord} */
    const original = (await store.snapshot()).records.find(/** Select by public identity.
     * @param {import('../src/shared.js').NoteRecord} record Candidate bookmark.
     * @returns {boolean} Whether this is the selected URL.
     */ record => record.url === 'https://example.org/article',
    )
    /** Exact owned path, never regenerated by refresh.
     * @type {string} */
    const path = original.archivePath
    /** A second archive cannot change as a side effect.
     * @type {import('../src/shared.js').NoteRecord} */
    const untouched = (await store.snapshot()).records.find(/** Select the other bookmark.
     * @param {import('../src/shared.js').NoteRecord} record Candidate bookmark.
     * @returns {boolean} Whether it is unselected.
     */ record => record.id !== original.id,
    )
    /** Frozen bytes of the unselected archive.
     * @type {string} */
    const untouchedRaw = await text(root, untouched.archivePath)
    /** Full local revision includes custom metadata, body edits and a trailer.
     * @type {string} */
    const before = `${(await text(root, path))
      .replace('title: 收藏标题', 'title: 用户标题')
      .replace('description: null', 'description: 用户描述')
      .replace('---\n\n<!-- lazynote:body -->', 'custom_key: 用户自定义\n# 保留注释\n---\n\n## 正文前的自有说明\n也应保留。\n\n<!-- lazynote:body -->')
      .replace('原始纯文本。', '本地编辑也必须完整进入历史。')}\n## 我的附记\n不要删除。\n`
    await writeFile(join(root, path), before)
    await writeFile(join(root, 'links.md'), 'https://example.org/pending\n')
    await chmod(join(root, 'links.md'), 0o400)
    collector.mockClear()
    tagger.mockClear()
    collector.mockImplementation(/** Supply structured Markdown without model transformation.
     * @param {string} url Requested saved URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} New article body.
     */ async url => resource(url, { content: '## 章节\n\n- 第一项\n\n```js\nconst answer = 42\n```', title: '不得覆盖标题' }),
    )
    expect(await store.refreshLink(path)).toMatchObject({ processed: 1, skipped: 0, failed: 0 })
    expect(collector).toHaveBeenCalledExactlyOnceWith('https://example.org/article', { resourceType: 'article' })
    expect(tagger).not.toHaveBeenCalled()
    /** Actual saved body and metadata.
     * @type {string} */
    const after = await text(root, path)
    expect(after).toContain('## 章节\n\n- 第一项\n\n```js\nconst answer = 42\n```')
    expect(after).toContain('title: 用户标题')
    expect(after).toContain('description: 用户描述')
    expect(after).toContain('custom_key: 用户自定义')
    expect(after).toContain('## 正文前的自有说明\n也应保留。\n\n<!-- lazynote:body -->')
    expect(after).toContain('# 保留注释')
    expect(after.endsWith('\n## 我的附记\n不要删除。\n')).toBe(true)
    expect(await text(root, `.lazynote/history/${original.id}/${digest(before)}.md`)).toBe(before)
    expect(await text(root, untouched.archivePath)).toBe(untouchedRaw)
    expect(await text(root, 'links.md')).toBe('https://example.org/pending\n')
    /** Public ownership and stage status remain truthful after changing classification input.
     * @type {import('../src/shared.js').NoteRecord} */
    const refreshed = (await store.snapshot()).records.find(/** Find the same durable identity.
     * @param {import('../src/shared.js').NoteRecord} record Candidate bookmark.
     * @returns {boolean} Whether it is the original owner.
     */ record => record.id === original.id,
    )
    expect(refreshed).toMatchObject({
      id: original.id,
      archivePath: path,
      date: original.date,
      createdAt: original.createdAt,
      archivedAt: original.archivedAt,
      tags: original.tags,
      tagStatus: 'pending',
      collectionStatus: 'saved',
      title: '用户标题',
    })
    /** A repeated identical fetch must leave file and index byte-for-byte unchanged.
     * @type {string} */
    const state = await text(root, '.lazynote/state.json')
    expect(await store.refreshLink(path)).toMatchObject({ processed: 0, skipped: 1, failed: 0 })
    expect(await text(root, path)).toBe(after)
    expect(await text(root, '.lazynote/state.json')).toBe(state)
  })

test.each([
  { content: null, collectionError: '需要登录才能阅读' },
  { content: '', collectionError: null },
  { content: '不应保存的付费预览', collectionError: '付费内容不可获取' },
  { resourceType: 'course', content: '教程目录', collectionError: null },
  { failure: true },
])('refreshLink leaves successful file and index untouched when collection fails: %j', /** Failed upgrades never downgrade a saved article.
 * @param {{content?:string|null,collectionError?:string|null,resourceType?:import('../src/shared.js').ResourceType,failure?:boolean}} outcome Network result.
 * @returns {Promise<void>} Checks persisted success and exact byte preservation.
 */ async (outcome) => {
    /** Initial service creates a fully classified durable article.
     * @type {ReturnType<typeof vi.fn>} */
    const collector = vi.fn().mockImplementation(/** Return a saved article fixture.
     * @param {string} url Saved public URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Initial article.
     */ async url => resource(url),
    )
    /** Private workspace.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({
      collector,
      tagger: /** Initial intake requires successful classification before refresh can be tested.
       * @returns {Promise<string[]>} Deterministic topics.
       */ async () => ['技术'],
    })
    await writeFile(join(root, 'links.md'), 'https://example.org/article\n')
    await store.link()
    /** Stable archive owner.
     * @type {import('../src/shared.js').NoteRecord} */
    const [record] = (await store.snapshot()).records
    /** Successful bytes and index captured before an explicit failed refetch.
     * @type {string} */
    const before = await text(root, record.archivePath)
    /** Existing successful stages must not be rewritten as errors.
     * @type {string} */
    const index = await text(root, '.lazynote/state.json')
    collector.mockImplementation(/** Simulate unavailable public article extraction.
     * @param {string} url Selected URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Explicit partial result.
     */ async (url) => {
        if (outcome.failure)
          throw new Error('网络中断')
        return resource(url, outcome)
      },
    )
    expect(await store.refreshLink(record.archivePath)).toMatchObject({ processed: 0, failed: 1 })
    expect(await text(root, record.archivePath)).toBe(before)
    expect(await text(root, '.lazynote/state.json')).toBe(index)
    expect((await store.snapshot()).records[0].collectionStatus).toBe('saved')
  })

test('refreshLink refuses an authored edit made while its one request is in flight', /** Concurrent edits must survive without stale publication.
 * @returns {Promise<void>} Checks both current file and index remain intact.
 */ async () => {
    /** Controllable external collector.
     * @type {ReturnType<typeof vi.fn>} */
    const collector = vi.fn().mockImplementation(/** Initial complete article.
     * @param {string} url Article URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Old content.
     */ async url => resource(url),
    )
    /** Private initialized workspace.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({
      collector,
      tagger: /** Create a successful bookmark before testing concurrent refresh edits.
       * @returns {Promise<string[]>} Deterministic topics.
       */ async () => ['技术'],
    })
    await writeFile(join(root, 'links.md'), 'https://example.org/article\n')
    await store.link()
    /** Owned saved article.
     * @type {import('../src/shared.js').NoteRecord} */
    const [record] = (await store.snapshot()).records
    /** Concurrent local edit must never be silently overwritten.
     * @type {string} */
    const edited = (await text(root, record.archivePath)).replace('公开正文。', '用户刚保存的新编辑。')
    /** Baseline index before network work.
     * @type {string} */
    const index = await text(root, '.lazynote/state.json')
    collector.mockImplementation(/** Edit the target during the unlocked network phase.
     * @param {string} url Selected article URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Stale fetch result.
     */ async (url) => {
        await writeFile(join(root, record.archivePath), edited)
        return resource(url, { content: '## 不得覆盖新编辑' })
      },
    )
    expect(await store.refreshLink(record.archivePath)).toMatchObject({
      processed: 0,
      failed: 1,
      errors: [
        expect.objectContaining({
          message: expect.stringContaining('发生变化'),
        }),
      ],
    })
    expect(await text(root, record.archivePath)).toBe(edited)
    expect(await text(root, '.lazynote/state.json')).toBe(index)
  })

test('refreshLink rejects drafts, tasks, other resource kinds, unowned paths and symbolic links before fetching', /** Only an existing owned single-article bookmark can be selected.
 * @returns {Promise<void>} Verifies ownership/path restrictions and readonly entry files.
 */ async () => {
    /** Existing resource categories remain explicit and are never coerced into articles.
     * @type {ReturnType<typeof vi.fn>} */
    const collector = vi.fn().mockImplementation(/** Populate deterministic resource kinds.
     * @param {string} url Public resource URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Category fixture.
     */ async url => resource(url, {
        resourceType: /** @type {import('../src/shared.js').ResourceType} */ (new URL(url).pathname.slice(1)),
      }),
    )
    /** Private fixture.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({
      collector,
      tagger: /** All owned resource kinds are valid completed bookmarks.
       * @returns {Promise<string[]>} Deterministic topics.
       */ async () => ['技术'],
    })
    await writeFile(join(root, 'links.md'), 'https://example.org/article\nhttps://example.org/course\nhttps://example.org/tool\nhttps://example.org/video\nhttps://example.org/unknown\n')
    await store.link()
    await writeFile(join(root, 'todos.md'), '## 待安排\n- [x] 已完成任务\n')
    await store.todo()
    await writeFile(join(root, 'draft.md'), '# 只是草稿\n')
    await writeFile(join(root, 'links.md'), 'https://example.org/pending\n')
    /** All visible durable records, including excluded kinds.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const records = (await store.snapshot()).records
    /** Valid article used to construct unsafe ownership fixtures.
     * @type {import('../src/shared.js').NoteRecord} */
    const article = records.find(/** Select the article bookmark.
     * @param {import('../src/shared.js').NoteRecord} record Candidate.
     * @returns {boolean} Whether this is the article.
     */ record => record.kind === 'link' && record.resourceType === 'article',
    )
    /** Original valid article bytes.
     * @type {string} */
    const raw = await text(root, article.archivePath)
    await symlink(join(root, article.archivePath), join(root, 'shortcut.md'))
    await writeFile(join(root, 'unowned.md'), raw)
    collector.mockClear()
    for (/** Every invalid public selection must fail before the collector boundary.
     * @type {string} */
      const file of [
        'draft.md',
        'links.md',
        'todos.md',
        'shortcut.md',
        'unowned.md',
        '../outside.md',
        join(root, article.archivePath),
        ...records.filter(/** Include every nonarticle archive.
         * @param {import('../src/shared.js').NoteRecord} record Candidate.
         * @returns {boolean} Whether its kind is excluded.
         */ record => record.id !== article.id,
        ).map(/** Extract owned archive paths.
         * @param {import('../src/shared.js').NoteRecord} record Excluded owner.
         * @returns {string} Non-null archive path.
         */ record => record.archivePath,
        ),
      ]) {
      expect(await store.refreshLink(file)).toMatchObject({ processed: 0, failed: 1 })
    }
    await writeFile(join(root, article.archivePath), raw.replace(article.id, '00000000-0000-0000-0000-000000000000'))
    expect(await store.refreshLink(article.archivePath)).toMatchObject({ failed: 1 })
    await rm(join(root, article.archivePath))
    await symlink(join(root, 'unowned.md'), join(root, article.archivePath))
    expect(await store.refreshLink(article.archivePath)).toMatchObject({ failed: 1 })
    expect(collector).not.toHaveBeenCalled()
    expect(await text(root, 'links.md')).toBe('https://example.org/pending\n')
  })

test('refreshLink refuses a concurrent indexed operation after collecting outside the write lock', /** Revalidation protects newer index results as well as authored file bytes.
 * @returns {Promise<void>} Keeps a separate successful explicit tag operation intact.
 */ async () => {
    /** Initial resource collector.
     * @type {ReturnType<typeof vi.fn>} */
    const collector = vi.fn().mockImplementation(/** Seed a saved public article.
     * @param {string} url Selected source URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Initial resource.
     */ async url => resource(url),
    )
    /** Private fixture.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({
      collector,
      tagger: /** Create a successful bookmark before the independent concurrent retag.
       * @returns {Promise<string[]>} Initial topics.
       */ async () => ['技术'],
    })
    await writeFile(join(root, 'links.md'), 'https://example.org/article\n')
    await store.link()
    /** Explicitly selected owner.
     * @type {import('../src/shared.js').NoteRecord} */
    const [record] = (await store.snapshot()).records
    await writeFile(join(root, record.archivePath), (await text(root, record.archivePath)).replace('公开正文。', '并发命令需要重新分类的正文。'))
    /** Newer completed operation's exact archive bytes.
     * @type {string} */
    let newerFile = ''
    /** Newer completed operation's exact index bytes.
     * @type {string} */
    let newerIndex = ''
    collector.mockImplementation(/** Run a separate public write operation during external work.
     * @param {string} url Selected article URL.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Now-stale fetched article.
     */ async (url) => {
        /** Explicit concurrent tag command uses a deterministic injected classifier, never a real model.
         * @type {Workspace} */
        const concurrent = new Workspace(root, {
          tagger: /** Supply classification only for the independent explicit tag operation.
           * @returns {Promise<string[]>} Concurrent topic labels.
           */ async () => ['并发标签'],
        })
        expect(await concurrent.tag(record.archivePath)).toMatchObject({ processed: 1, failed: 0 })
        newerFile = await text(root, record.archivePath)
        newerIndex = await text(root, '.lazynote/state.json')
        return resource(url, { content: '## 新正文不得覆盖并发结果' })
      },
    )
    expect(await store.refreshLink(record.archivePath)).toMatchObject({
      failed: 1,
      errors: [
        expect.objectContaining({
          message: expect.stringContaining('索引发生变化'),
        }),
      ],
    })
    expect(await text(root, record.archivePath)).toBe(newerFile)
    expect(await text(root, '.lazynote/state.json')).toBe(newerIndex)
  })
