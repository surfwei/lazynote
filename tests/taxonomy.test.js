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
/** Configured terms include canonical addresses, synonyms and a disabled word.
 * @type {string} */
const dictionary = `tags:
  - {name: 网络, slug: networking, aliases: [计算机网络]}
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

test('taxonomy 显示稳定地址、别名、禁用词与转正门槛，不改配置', /** Show enough context to identify each editable term.
 * @returns {Promise<void>} Actual output matches the edited workspace.
 */ async () => {
  /** Human-readable listing.
   * @type {string} */
  const { stdout } = await taxonomy()
  expect(stdout).toMatch(/网络.*networking.*计算机网络/)
  expect(stdout).toMatch(/JavaScript.*javascript.*JS/)
  expect(stdout).toContain('通用')
  expect(stdout).toMatch(/转正.*5/)
  expect(await readFile(join(root, 'config/taxonomy.yml'), 'utf8')).toBe(dictionary)
})

test.each([
  [dictionary.replace('aliases: [计算机网络]', 'children: [{name: 协议, slug: protocol}]'), 'children'],
  [dictionary.replace('slug: networking', 'slug: javascript'), 'slug'],
  [dictionary.replace('disabled:', '  - {name: JSON, slug: json, aliases: [js]}\ndisabled:'), '别名'],
  [dictionary.replace('aliases: [计算机网络]', 'aliases: [JavaScript]'), 'JavaScript'],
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

test('笔记按当前词典合并别名，保留锁定范围与所有手工词，不改 Markdown', /** Changing an alias must invalidate a previously indexed but unedited source.
 * @returns {Promise<void>} Live and synchronized material reflect only the current file and dictionary.
 */ async () => {
  /** Read and persist through the actual workspace.
   * @type {Workspace} */
  const store = new Workspace(root)
  /** More manual terms than a model response can contain.
   * @type {string} */
  const note = '---\ntags: [js, JavaScript, HTTP, 抓包, 路由, DNS, 缓存]\ncustom: 保留\n---\n\n正文\n'
  await writeFile(join(root, 'notes/a.md'), note)
  await writeFile(join(root, 'notes/b.md'), '---\ntags: [JS]\ntags_locked: true\n---\n笔记\n')
  expect(await store.syncDocuments()).toMatchObject({ processed: 2, failed: 0 })
  expect((await store.snapshot()).records).toEqual(expect.arrayContaining([
    expect.objectContaining({
      tags: ['JavaScript', 'HTTP', '抓包', '路由', 'DNS', '缓存'], content: note, tagsLocked: false,
    }),
    expect.objectContaining({
      tags: ['JavaScript'], tagsLocked: true,
    }),
  ]))
  await writeFile(join(root, 'config/taxonomy.yml'), dictionary.replace('JavaScript', 'ECMAScript'))
  expect((await store.snapshot()).tags).toContain('ECMAScript')
  await store.syncDocuments()
  expect(Object.values((await store.state()).records)).toContainEqual(expect.objectContaining({
    source: 'notes/b.md', tags: ['ECMAScript'],
  }))
  expect(await readFile(join(root, 'notes/a.md'), 'utf8')).toBe(note)
})

test('归档笔记删除标签后刷新，不从索引恢复已删除的主题', /** Dated notes use the exact same editable file as their searchable source.
 * @returns {Promise<void>} The dated path and stable identity survive manual removal.
 */ async () => {
  /** No classifier needed for archiving and local index refresh.
   * @type {Workspace} */
  const store = new Workspace(root)
  await writeFile(join(root, 'notes/作者.md'), '---\ncreated: 2025-01-02\ntags: [JS, 协议]\ntags_locked: true\ncustom: 保留\n---\n正文\n')
  expect(await store.archive()).toMatchObject({ failed: 0, processed: 1 })
  /** An archived note is still a note, not an independent copy.
   * @type {import('../src/shared.js').NoteRecord} */
  const [note] = (await store.snapshot()).records
  expect(note).toMatchObject({ source: 'notes/2025/01/作者.md', archivePath: null, tags: ['JavaScript', '协议'], tagsLocked: true })
  /** Removing topics is an intentional user edit even when tags are locked against AI.
   * @type {string} */
  const edited = (await store.read(note.source)).replace(/^tags:.*\n(?:  - .*\n)*/m, '')
  await writeFile(join(root, note.source), edited)
  /** Index refresh cannot restore topics from an earlier revision.
   * @type {Partial<import('../src/shared.js').NoteRecord>} */
  const expected = { id: note.id, source: note.source, archivePath: null, tags: [], tagsLocked: true }
  expect((await store.snapshot()).records[0]).toMatchObject(expected)
  await store.syncDocuments()
  expect((await store.state()).records[note.id]).toMatchObject(expected)
  expect(await store.read(note.source)).toBe(edited)
})

test('收藏可手工删掉模型标签、清空主题而不重抓或改写正文', /** The same terms apply to bookmarks as to notes.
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
     * @returns {Promise<import('../src/shared.js').Classification>} Initial generated topics.
     */ async () => ({ tags: ['原有', '协议'] }),
  })
  await writeFile(join(root, 'links.md'), 'https://example.org/network\n')
  expect(await intake.link()).toMatchObject({ processed: 1 })
  expect(await intake.archive()).toMatchObject({ processed: 1 })
  /** Apply the initial model result separately from collection.
   * @type {import('../src/shared.js').NoteRecord} */
  const [saved] = (await intake.snapshot()).records
  expect(await intake.tag(saved.archivePath)).toMatchObject({ processed: 1 })
  /** No classifier or collector is installed for the remainder of the scenario.
   * @type {Workspace} */
  const store = new Workspace(root)
  /** User owns the generated bookmark header.
   * @type {import('../src/shared.js').NoteRecord} */
  const [link] = (await store.snapshot()).records
  /** Apply local corrections without changing the article or identity.
   * @type {string} */
  const correction = (await store.read(link.archivePath)).replace(/^tags:.*\n(?:  - .*\n)*/m,
    'tags: [JS, 协议]\ntags_locked: true\ncustom: 手工 # 保留\n')
  await writeFile(join(root, link.archivePath), correction)
  expect((await store.snapshot()).records[0]).toMatchObject({
    id: link.id, tags: ['JavaScript', '协议'], tagsLocked: true,
  })
  expect(await store.archive()).toMatchObject({ processed: 1, failed: 0 })
  expect(await store.read(link.archivePath)).toBe(correction)
  /** Explicitly clear all terms and keep the author's lock.
   * @type {string} */
  const cleared = correction.replace('tags: [JS, 协议]', 'tags: []')
  await writeFile(join(root, link.archivePath), cleared)
  expect(await store.archive()).toMatchObject({ processed: 1, failed: 0 })
  expect((await store.state()).records[link.id]).toMatchObject({
    tags: [], tagsLocked: true, collectedContent: '数据包',
  })
  expect(await store.read(link.archivePath)).toBe(cleared)
})
