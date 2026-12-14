import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Workspace } from '../src/workspace.js'

/** Actual CLI entry point.
 * @type {string} */
const executable = fileURLToPath(new URL('../src/cli.js', import.meta.url))
/** Invoke the installed command with no shell.
 * @type {typeof execFile.__promisify__} */
const execute = promisify(execFile)
/** Temporary content root.
 * @type {string} */
let root
/** Configured terms include a second-level category, synonyms and a disabled word.
 * @type {string} */
const dictionary = `categories:
  - name: 技术
    slug: technology
    children:
      - {name: 网络, slug: networking, aliases: [计算机网络]}
tags:
  - {name: JavaScript, slug: javascript, aliases: [JS]}
disabled: [通用]
threshold: 5
`

beforeEach(/** Initialize isolated editable files only.
 * @returns {Promise<void>} Ready for an offline command.
 */ async () => {
  root = await mkdtemp(join(tmpdir(), 'lazynote-terms-'))
  await new Workspace(root).initialize()
  await writeFile(join(root, 'config/taxonomy.yml'), dictionary)
})

afterEach(/** Remove only the test workspace.
 * @returns {Promise<void>} Fixture removed.
 */ async () => {
  await rm(root, { recursive: true, force: true })
})

/** Read through the same offline CLI as the author.
 * @returns {Promise<{stdout:string,stderr:string}>} Terminal output.
 */
function taxonomy() {
  return execute(executable, ['taxonomy'], { cwd: root, env: { ...process.env, LAZYNOTE_ROOT: root }, encoding: 'utf8' })
}

test('taxonomy 显示分类层级、稳定地址、别名、禁用词与转正门槛，不改配置', /** Show enough context to identify each editable term.
 * @returns {Promise<void>} Actual output matches the edited workspace.
 */ async () => {
  /** Human-readable listing.
   * @type {string} */
  const { stdout } = await taxonomy()
  expect(stdout).toMatch(/技术.*technology.*\n\s+网络.*networking.*计算机网络/)
  expect(stdout).toMatch(/JavaScript.*javascript.*JS/)
  expect(stdout).toContain('通用')
  expect(stdout).toMatch(/转正.*5/)
  expect(await readFile(join(root, 'config/taxonomy.yml'), 'utf8')).toBe(dictionary)
})

test.each([
  [dictionary.replace('aliases: [计算机网络]', 'children: [{name: 协议, slug: protocol}]'), '两级'],
  [dictionary.replace('slug: networking', 'slug: technology'), 'slug'],
  [dictionary.replace('disabled:', '  - {name: JSON, slug: json, aliases: [js]}\ndisabled:'), '别名'],
  [dictionary.replace('aliases: [计算机网络]', 'aliases: [技术]'), '技术'],
  [dictionary.replace('通用', 'JS'), '禁用'],
  [dictionary.replace('threshold: 5', 'threshold: 1.5'), 'threshold'],
])('taxonomy 拒绝不可安全识别的词典 %#', /** Ambiguity must never silently merge concepts.
 * @param {string} config Edited YAML.
 * @param {string} issue Expected actionable diagnostic.
 * @returns {Promise<void>} Refusal names the file and problem.
 */ async (config, issue) => {
  await writeFile(join(root, 'config/taxonomy.yml'), config)
  await expect(taxonomy()).rejects.toMatchObject({
    code: 1, stderr: expect.stringMatching(new RegExp(`config/taxonomy\\.yml.*${issue}`)),
  })
})

test('笔记与草稿按当前词典合并别名，保留锁定范围与所有手工词，不改 Markdown', /** Changing an alias must invalidate a previously indexed but unedited source.
 * @returns {Promise<void>} Live and synchronized material reflect only the current file and dictionary.
 */ async () => {
  /** Read and persist through the actual workspace.
   * @type {Workspace} */
  const store = new Workspace(root)
  /** More manual terms than a model response can contain.
   * @type {string} */
  const note = '---\ncategory: 计算机网络\ntags: [js, JavaScript, HTTP, 抓包, 路由, DNS, 缓存]\ncategory_locked: true\ncustom: 保留\n---\n\n正文\n'
  await writeFile(join(root, 'notes/a.md'), note)
  await writeFile(join(root, 'drafts/b.md'), '---\ncategory: 网络\ntags: [JS]\ntags_locked: true\n---\n博客\n')
  expect(await store.syncDocuments()).toMatchObject({ processed: 2, failed: 0 })
  expect((await store.snapshot()).records).toEqual(expect.arrayContaining([
    expect.objectContaining({
      category: '网络', tags: ['JavaScript', 'HTTP', '抓包', '路由', 'DNS', '缓存'], content: note,
      categoryLocked: true, tagsLocked: false, taxonomyLocked: false,
    }),
    expect.objectContaining({
      category: '网络', tags: ['JavaScript'], categoryLocked: false, tagsLocked: true, taxonomyLocked: false,
    }),
  ]))
  await writeFile(join(root, 'config/taxonomy.yml'), dictionary.replace('JavaScript', 'ECMAScript'))
  expect((await store.snapshot()).tags).toContain('ECMAScript')
  await store.syncDocuments()
  expect(Object.values((await store.state()).records)).toContainEqual(expect.objectContaining({
    source: 'drafts/b.md', category: '网络', tags: ['ECMAScript'],
  }))
  expect(await readFile(join(root, 'notes/a.md'), 'utf8')).toBe(note)
})

test('归档博客以最外层文件头为准，删掉字段后刷新不从原稿副本恢复', /** Generated wrappers can still contain older metadata in the exact archived prose.
 * @returns {Promise<void>} Archived bytes and stable path survive a manual removal.
 */ async () => {
  /** Explicit offline blog and refresh.
   * @type {Workspace} */
  const store = new Workspace(root)
  await writeFile(join(root, '作者.md'), '---\ncategory: 计算机网络\ntags: [JS, 协议]\ncategory_locked: true\ncustom: 保留\n---\n正文\n')
  expect(await store.blog('作者.md')).toMatchObject({ failed: 0, processed: 1 })
  /** Initial archive still uses the author's alternate spelling.
   * @type {import('../src/shared.js').NoteRecord} */
  const [article] = (await store.snapshot()).records
  expect(article).toMatchObject({ category: '网络', tags: ['JavaScript', '协议'], categoryLocked: true })
  /** Remove category and tags only from the current header, leaving the prose unchanged.
   * @type {string} */
  const edited = (await store.read(article.archivePath))
    .replace(/^category: .*\n/m, '')
    .replace(/^tags:.*\n(?:  - .*\n)*/m, '')
    .replace('category_locked: true', 'taxonomy_locked: true # 作者锁定')
  await writeFile(join(root, article.archivePath), edited)
  /** Empty values are intentional, not a request to merge the old index.
   * @type {Partial<import('../src/shared.js').NoteRecord>} */
  const expected = {
    id: article.id, archivePath: article.archivePath, category: null, tags: [],
    taxonomyLocked: true, categoryLocked: true, tagsLocked: true,
  }
  expect((await store.snapshot()).records[0]).toMatchObject(expected)
  expect(await store.archive()).toMatchObject({ processed: 1, failed: 0 })
  expect((await store.state()).records[article.id]).toMatchObject(expected)
  expect(await store.archive()).toMatchObject({ skipped: 1, failed: 0 })
  expect(await store.read(article.archivePath)).toBe(edited)
})

test('收藏可手工改分类、删掉模型标签、清空主题而不重抓或改写正文', /** The same terms apply to bookmarks as to drafts, notes and blogs.
 * @returns {Promise<void>} Live view and persisted bookmark follow even an empty list.
 */ async () => {
  /** Only initial intake has an external service fixture.
   * @type {Workspace} */
  const intake = new Workspace(root, {
    collector: /** Supply one readable article instead of collecting over the network.
     * @param {string} url Requested public address.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete resource.
     */ async url => ({
      url, resourceType: 'article', title: '网络协议', description: null, content: '数据包',
      author: null, siteName: null, metadataError: null, collectionError: null,
    }),
    tagger: /** Provide the previously generated terms to be removed.
     * @returns {Promise<string[]>} Initial generated topics.
     */ async () => ['原有', '协议'],
  })
  expect(await intake.add('https://example.org/network', { now: true })).toMatchObject({ processed: 1 })
  /** No classifier or collector is installed for the remainder of the scenario.
   * @type {Workspace} */
  const store = new Workspace(root)
  /** User owns the generated bookmark header.
   * @type {import('../src/shared.js').NoteRecord} */
  const [link] = (await store.snapshot()).records
  /** Apply local corrections without changing the article or identity.
   * @type {string} */
  const correction = (await store.read(link.archivePath)).replace(/^tags:.*\n(?:  - .*\n)*/m,
    'tags: [JS, 协议]\ncategory: 计算机网络\ntags_locked: true\ncustom: 手工 # 保留\n')
  await writeFile(join(root, link.archivePath), correction)
  expect((await store.snapshot()).records[0]).toMatchObject({
    id: link.id, category: '网络', tags: ['JavaScript', '协议'], tagsLocked: true, categoryLocked: false,
  })
  expect(await store.archive()).toMatchObject({ processed: 1, failed: 0 })
  expect(await store.read(link.archivePath)).toBe(correction)
  /** Explicitly clear all terms and keep the author's independent lock.
   * @type {string} */
  const cleared = correction.replace('tags: [JS, 协议]', 'tags: []').replace('category: 计算机网络', 'category: null')
  await writeFile(join(root, link.archivePath), cleared)
  expect(await store.archive()).toMatchObject({ processed: 1, failed: 0 })
  expect((await store.state()).records[link.id]).toMatchObject({
    tags: [], category: null, tagsLocked: true, categoryLocked: false, collectedContent: '数据包',
  })
  expect(await store.archive()).toMatchObject({ skipped: 1, failed: 0 })
  expect(await store.read(link.archivePath)).toBe(cleared)
})
