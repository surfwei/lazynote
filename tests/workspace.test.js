import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { parse as parseYaml } from 'yaml'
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
      existing: expect.arrayContaining(['links.md', 'README.md', '.env', '.github/workflows/pages.yml']),
    })
    await writeFile(join(root, 'links.md'), 'https://example.org/original\n')
    await store.initialize()
    expect(await text(root, 'links.md')).toBe('https://example.org/original\n')
    await writeFile(join(root, 'README.md'), '# 我的自定义说明\n')
    await store.initialize()
    expect(await text(root, 'README.md')).toBe('# 我的自定义说明\n')
    expect(await readdir(root)).toEqual(expect.arrayContaining(['.lazynote', 'links.md']))
    expect(await readdir(root)).not.toContain('articles')
  })

test('snapshot ignores pending inputs and never initializes the index or calls integrations', /** Keep reads independent of explicit workflow operations.
 * @returns {Promise<void>} Checks that pending input is private and remains unchanged.
 */ async () => {
    /** A classifier must not run during reads.
     * @type {ReturnType<typeof vi.fn>} */
    const tagger = vi.fn()
    /** A collector must not run during reads.
     * @type {ReturnType<typeof vi.fn>} */
    const collector = vi.fn()
    /** Isolated workspace with pending intake and an unindexed draft.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ tagger, collector })
    await writeFile(join(root, 'links.md'), 'https://example.com/pending\n')
    await writeFile(join(root, 'secret.md'), '# 不应自动收录\n')
    expect(await store.snapshot()).toMatchObject({ records: [], tags: [] })
    expect(await text(root, 'links.md')).toBe('https://example.com/pending\n')
    await expect(text(root, '.lazynote/state.json')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(tagger).not.toHaveBeenCalled()
    expect(collector).not.toHaveBeenCalled()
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
    expect(tagger).not.toHaveBeenCalled()
    expect((await store.snapshot()).records[0].archivePath).toBe(before.archivePath)
    expect(await text(root, 'links.md')).toBe('')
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
    await writeFile(join(root, 'notes/原稿.md'), original)
    await writeFile(join(root, '其他.md'), '# 不收录\n')
    expect(await store.tag('原稿.md')).toMatchObject({ processed: 1, failed: 0 })
    /** Current [record] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [record] = (await store.snapshot()).records
    expect(record).toMatchObject({
      kind: 'note',
      archivePath: null,
      sourceAvailable: true,
      tagStatus: 'tagged',
      url: null,
    })
    expect(record.tags).toEqual(['模型标签', '手写标签'])
    /** Portable metadata is visible outside LazyNote.
     * @type {string} */
    const written = await text(root, 'notes/原稿.md')
    expect(parseYaml(written.match(/^---\n([\s\S]*?)\n---/)[1])).toMatchObject({
      title: '原稿',
      created: '2026-11-10',
      updated: '2026-11-10',
      tags: ['模型标签', '手写标签'],
      custom: 'keep',
    })
    expect(written.slice(written.indexOf('\n---\n') + 5)).toBe(`\n# 原稿\n\nhttps://example.com/do-not-fetch\n  原样缩进\n`)
    expect(await text(root, `.lazynote/history/${record.id}/${digest(original)}.md`)).toBe(original)
    expect(await store.autoTag()).toMatchObject({ skipped: 1, failed: 0 })
    expect(await store.tag('原稿.md')).toMatchObject({ processed: 1, failed: 0 })
    expect(await text(root, 'notes/原稿.md')).toBe(written)
    expect(tagger).toHaveBeenCalledTimes(2)
    expect(collector).not.toHaveBeenCalled()
  })

test('tag rejects the links inbox, non-root drafts, traversal, symlinks and duplicate identities', /** Verify selection cannot read the inbox or unsafe paths.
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
    await writeFile(join(root, 'real.md'), '# 原稿')
    await symlink(join(root, 'real.md'), join(root, 'notes/alias.md'))
    for (/** Current path value.
 * @type {string}
 */
      const path of [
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
    await writeFile(join(root, 'notes/a.md'), `# A\n<!-- lazynote:${id} -->`)
    await store.tag('a.md')
    await writeFile(join(root, 'notes/b.md'), `# B\n<!-- lazynote:${id} -->`)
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
    await writeFile(join(root, 'notes/原稿.md'), '# 旧正文\n')
    await store.tag('原稿.md')
    await store.archive()
    /** Current [before] value.
 * @type {import('../src/shared.js').NoteRecord[]}
 */
    const [before] = (await store.snapshot()).records
    /** Current archive value.
 * @type {string}
 */
    const archive = await text(root, before.source)
    await writeFile(join(root, before.source), archive.replace('# 旧正文', '# 新正文'))
    fail = true
    expect(await store.tag(before.source)).toMatchObject({ failed: 1 })
    expect((await store.snapshot()).records[0].tags).toEqual(['旧标签'])
    expect(await text(root, before.source)).toBe(archive.replace('# 旧正文', '# 新正文'))
    /** Current conflicting value.
 * @type {Workspace}
 */
    const conflicting = new Workspace(root, {
      tagger: /** Handle the selected workflow values.
 * @returns {Promise<string[]>} Operation result.
 */
async () => {
  await writeFile(join(root, before.source), (await text(root, before.source)).replace('# 新正文', '# 并发新正文'))
  return ['过时结果']
},
    })
    expect(await conflicting.tag(before.source)).toMatchObject({ failed: 1 })
    expect((await store.snapshot()).records[0].tags).toEqual(['旧标签'])
    expect(await text(root, before.source)).toContain('# 并发新正文')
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
    expect(await store.archive()).toMatchObject({ failed: 0 })
    await store.lock('write', /** Verify a live writer excludes other writers but not readers.
     * @returns {Promise<void>} Completes the lock and read assertions.
     */ async () => {
        await expect(store.archive()).rejects.toMatchObject({ status: 423 })
        expect((await store.snapshot()).records).toEqual([])
      })
  })

test('editing the configured time zone affects new archive dates, never existing paths', /** Two calendars straddle New Year at the same instant.
 * @returns {Promise<void>} Verifies dates through a real archive and a read-only refresh.
 */ async () => {
    /** Keep time fixed while changing the calendar in the workspace file.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({
      now: /** Return a UTC instant close to midnight.
       * @returns {Date} Same instant for both archives.
       */ () => new Date('2026-12-31T23:30:00Z'),
    })
    await writeFile(join(root, 'config/settings.yml'), 'timeZone: Asia/Shanghai\n')
    await writeFile(join(root, 'notes/东.md'), '新年')
    await store.archive()
    await writeFile(join(root, 'config/settings.yml'), 'timeZone: America/Los_Angeles\n')
    await writeFile(join(root, 'notes/西.md'), '年末')
    await store.archive()
    expect(await store.snapshot()).toMatchObject({
      timeZone: 'America/Los_Angeles',
      records: expect.arrayContaining([
        expect.objectContaining({ source: 'notes/2027/01/东.md', date: '2027-01-01' }),
        expect.objectContaining({ source: 'notes/2026/12/西.md', date: '2026-12-31' }),
      ]),
    })
  })

test('calendar conversion uses explicit workspace timezone around midnight', /** calendar conversion uses explicit workspace timezone around midnight.
 * @returns {void} Operation result.
 */
  () => {
    expect(localDate(new Date('2026-11-10T23:30:00Z'), 'Asia/Shanghai')).toBe('2026-11-11')
    expect(localDate('2026-11-10T23:30:00Z', 'America/Los_Angeles')).toBe('2026-11-10')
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
    expect(await text(root, (await store.snapshot()).records[0].archivePath)).toContain('本地记录')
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
    await writeFile(join(root, 'notes/自定义.md'), original)
    expect(await store.tag('自定义.md')).toMatchObject({ processed: 1, failed: 0 })
    /** Read the same portable file a text editor sees.
     * @type {string} */
    const written = await text(root, 'notes/自定义.md')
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
    await store.archive()
    /** Archive must not replace portable metadata with its internal filename title.
     * @type {import('../src/shared.js').NoteRecord} */
    const [record] = (await store.snapshot()).records
    expect(record.source).toBe('notes/2025/01/自定义.md')
    expect(parseYaml((await text(root, record.source)).match(/^---\r?\n([\s\S]*?)\r?\n---/)[1])).toMatchObject({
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
  ))('link saves an untagged %s and only articles require downloaded text', /** Unknown resource type alone does not make an otherwise complete bookmark fail.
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
      tagStatus: 'pending',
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
      tag_status: 'pending',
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
    expect(tagger).not.toHaveBeenCalled()
    expect(await text(root, 'links.md')).toBe('')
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
    }, expect.objectContaining({ tagsLocked: false }))
    await store.archive()
    await store.link()
    /** New monthly location.
     * @type {string} */
    const savedPath = (await store.snapshot()).records[0].archivePath
    expect((await store.snapshot()).records).toMatchObject([
      {
        kind: 'link',
        url: 'https://example.org/hub',
        resourceType: 'video',
        collectedContent: null,
        collectionStatus: 'none',
      },
    ])
    expect(await text(root, savedPath)).toContain('resource_type: video')
    expect(await text(root, savedPath)).toContain('作者自己的观后笔记。')
    expect(collector).toHaveBeenCalledTimes(1)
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
    await rm(join(root, 'links'), { recursive: true })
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
    expect(await readdir(join(root, 'links'))).toHaveLength(1)
    expect(await text(root, 'links.md')).toBe('')
  })

test('failed fetches are still saved once; collisions and a later month do not alter collection dates', /** A timeout, incomplete body and already occupied path must not destroy bookmarks.
 * @returns {Promise<void>} Both URLs remain visible without further network activity.
 */ async () => {
    /** Only the first URL times out.
     * @type {import('vitest').Mock} */
    const collector = vi.fn(/** Distinguish unreachable and incomplete resources.
     * @param {string} url Requested source.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Partial article.
     */ async (url) => {
      if (url.endsWith('/1'))
        throw new Error('offline')
      return resource(url, { title: 'example.org', content: null, collectionError: 'incomplete' })
    })
    /** Isolated intake.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ collector })
    await writeFile(join(root, 'links.md'), 'https://example.org/1\nhttps://example.org/2\nnot-a-url\n')
    expect(await store.link()).toMatchObject({ processed: 2, failed: 1 })
    expect(await text(root, 'links.md')).toBe('not-a-url\n')
    expect((await readdir(join(root, 'links'))).sort()).toEqual(['example.org-2.md', 'example.org.md'])
    await mkdir(join(root, 'links/2026/11'), { recursive: true })
    await writeFile(join(root, 'links/2026/11/example.org.md'), 'existing')
    /** Later month; the archive command never fetches.
     * @type {Workspace} */
    const later = new Workspace(root, { collector, now: /** Later date.
     * @returns {Date} Next month.
     */ () => new Date('2026-12-10T00:00:00Z') })
    expect(await later.archive()).toMatchObject({ processed: 2, failed: 0 })
    await later.link()
    expect(collector).toHaveBeenCalledTimes(2)
    expect(await text(root, 'links/2026/11/example.org.md')).toBe('existing')
    expect((await later.snapshot()).records).toEqual(expect.arrayContaining([
      expect.objectContaining({ metadataStatus: 'error', archivePath: expect.stringMatching(/^links\/2026\/11\//) }),
      expect.objectContaining({ collectionStatus: 'error', collectionError: 'incomplete' }),
    ]))
  })

test('automatic tags use only changed prose, not headers, drafts or sources denied to AI', /** Publishing and classifier permissions are independent.
 * @returns {Promise<void>} No prohibited input reaches the provider.
 */ async () => {
    /** Record only actual provider calls.
     * @type {import('vitest').Mock} */
    const tagger = vi.fn(/** Supply a valid response.
     * @returns {Promise<string[]>} Topics.
     */ async () => ['样例'])
    /** Isolated files.
     * @type {{root:string,store:Workspace}} */
    const { root, store } = await workspace({ tagger })
    await mkdir(join(root, 'drafts'))
    await writeFile(join(root, 'drafts/a.md'), 'ignored')
    await writeFile(join(root, 'notes/off.md'), '---\nai: false\n---\noff')
    await writeFile(join(root, 'notes/on.md'), '---\nprivate: true\n---\nfirst')
    expect(await store.autoTag()).toMatchObject({ processed: 1, failed: 0 })
    await store.tag('notes/off.md')
    await expect(store.tag('drafts/a.md')).rejects.toThrow()
    /** Tagged content with an unrelated metadata edit.
     * @type {string} */
    const edited = (await text(root, 'notes/on.md')).replace('private: true', 'private: false')
    await writeFile(join(root, 'notes/on.md'), edited)
    await store.autoTag()
    expect(tagger).toHaveBeenCalledTimes(1)
    await writeFile(join(root, 'notes/on.md'), edited.replace('first', 'second'))
    await store.autoTag()
    expect(tagger).toHaveBeenCalledTimes(2)
    expect(tagger).toHaveBeenLastCalledWith(expect.objectContaining({ content: 'second' }), expect.anything())
    expect(await text(root, 'drafts/a.md')).toBe('ignored')
  })
