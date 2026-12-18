import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { applyTagChanges, previewTagChanges } from '../src/tag-governance.js'
import { readTaxonomy } from '../src/taxonomy.js'
import { Workspace } from '../src/workspace.js'

/** Public entry point, independent of the fixture directory.
 * @type {string} */
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
/** Execute without passing user input to a shell.
 * @type {typeof execFile.__promisify__} */
const execute = promisify(execFile)
/** Private workspace for each scenario.
 * @type {Workspace} */
let workspace
/** Two concepts, one with alternate names and a custom stable address.
 * @type {string} */
const dictionary = `# 标签说明
tags:
  - {name: JavaScript, slug: web-js, aliases: [JS], description: 语言}
  - {name: ECMAScript, slug: ecma, aliases: [ES]}
disabled: [禁用]
`
/** Duplicate references, a possible synonym, custom metadata and untouched Markdown.
 * @type {string} */
const note = '---\r\ncustom: 42 # 保留\r\ntags: [JS, JavaScript, Java-Script, ES]\r\n---\r\n\r\n正文 JS\r\n'

beforeEach(/** Seed real configuration and documents.
 * @returns {Promise<void>} Isolated working tree ready to use.
 */ async () => {
  workspace = new Workspace(await mkdtemp(join(tmpdir(), 'lazynote-governance-')))
  await workspace.initialize()
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), dictionary)
  await writeFile(join(workspace.root, 'notes/a.md'), note)
})

afterEach(/** Drop only the temporary workspace.
 * @returns {Promise<void>} Fixtures removed.
 */ async () => {
  await rm(workspace.root, { recursive: true, force: true })
})

/** Invoke one offline governance operation.
 * @param {...string} args Command and operands.
 * @returns {Promise<string>} Human-readable preview or result.
 */
async function tags(...args) {
  return (await execute(cli, ['tags', ...args], {
    cwd: workspace.root, env: { ...process.env, LAZYNOTE_ROOT: workspace.root }, encoding: 'utf8',
  })).stdout
}

test('normalize 只预览笔记的别名替换，不处理草稿，取消不创建历史或索引', /** Only the unsynchronized note is managed.
 * @returns {Promise<void>} No accidental writes while viewing evidence.
 */ async () => {
  await mkdir(join(workspace.root, 'drafts'), { recursive: true })
  await writeFile(join(workspace.root, 'drafts/b.md'), '---\ntags: [js]\n---\n另一篇')
  /** Excluded sources must not appear in the optional suggestions either.
   * @type {string} */
  const report = await tags('normalize')
  expect(report).toMatch(/确定别名/)
  expect(report).toMatch(/notes\/a.md.*JS.*→.*JavaScript.*Java-Script.*ECMAScript/)
  expect(report).not.toContain('drafts/')
  expect(report).toMatch(/近义建议.*Java-Script.*JavaScript/)
  expect(report).toMatch(/--apply [a-f0-9]{64}/)
  expect(await workspace.read('notes/a.md')).toBe(note)
  expect(await workspace.read('config/taxonomy.yml')).toBe(dictionary)
  expect(await workspace.read('.lazynote/state.json')).toBeNull()
  expect(await readdir(join(workspace.root, '.lazynote/history'))).toEqual([])
})

test('确认 normalize 只更换确定别名，保留原文历史、手工字段、近义词和检索身份', /** Include a link before its move to a dated directory.
 * @returns {Promise<void>} Canonical source and index terms without touching public addresses.
 */ async () => {
  /** Capture real bookmark metadata without contacting a public site.
   * @type {Workspace} */
  const intake = new Workspace(workspace.root, {
    collector: /** Return a collected article with a term in its prose.
     * @param {string} url Pending address.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Article fixture.
     */ async url => ({
      url, resourceType: 'article', title: '语言', description: null, content: '正文 ES',
      author: null, siteName: null, metadataError: null, collectionError: null,
    }),
  })
  await writeFile(join(workspace.root, 'links.md'), 'https://example.org/js\n')
  expect(await intake.link()).toMatchObject({ processed: 1 })
  /** A manually edited bookmark has a current alias even when the index is stale.
   * @type {import('../src/shared.js').NoteRecord} */
  const archive = (await workspace.snapshot()).records.find(/** Pick the saved link.
   * @param {import('../src/shared.js').NoteRecord} record Current entry.
   * @returns {boolean} Whether this is a bookmark.
   */ record => record.kind === 'link')
  /** Outer tags are authoritative; article body and markers are not metadata.
   * @type {string} */
  const original = (await workspace.read(archive.archivePath)).replace(/^tags:.*\n(?:  - .*\n)*/m, '').replace(/^---\n/, '---\ntags: [JS]\n')
  await writeFile(join(workspace.root, archive.archivePath), original)
  /** The CLI can apply precisely the confirmed revisions.
   * @type {string} */
  const revision = (await tags('normalize')).match(/--apply ([a-f0-9]{64})/)[1]
  expect(await tags('normalize', '--apply', revision)).toMatch(/已应用.*2 个文件/)
  /** Body line endings and custom YAML comments survive.
   * @type {string} */
  const updated = await workspace.read('notes/a.md')
  expect(updated).toContain('custom: 42 # 保留')
  expect(updated.endsWith('---\r\n\r\n正文 JS\r\n')).toBe(true)
  expect(updated).not.toMatch(/\bJS\b.*JavaScript/)
  expect(await workspace.read('config/taxonomy.yml')).toBe(dictionary)
  /** The durable search index must not depend on a later sync.
   * @type {import('../src/shared.js').State} */
  const state = await workspace.state()
  expect(state.records[archive.id].tags).toEqual(['JavaScript'])
  expect(state.records[archive.id].archivePath).toBe(archive.archivePath)
  expect(state.records[archive.id].collectedContent).toBe('正文 ES')
  expect((await workspace.read(archive.archivePath)).split('\n---\n').slice(1)).toEqual(original.split('\n---\n').slice(1))
  /** Retain the full input revision, not just its visible body.
   * @type {import('../src/shared.js').StoredRecord} */
  const local = Object.values(state.records).find(/** Locate the note without depending on UUID assignment.
   * @param {import('../src/shared.js').StoredRecord} record Persisted entry.
   * @returns {boolean} Whether this is the local note.
   */ record => record.kind === 'note')
  expect(local.tags).toEqual(['JavaScript', 'Java-Script', 'ECMAScript'])
  expect(await history(local.id)).toContain(note)
  expect(await history(archive.id)).toContain(original)
  expect(await tags('normalize')).toMatch(/0 个文件/)
})

test('rename 预览并更新规范名称与原有别名，保留地址、词典历史及不相关的手工标签', /** Only one concept is in scope.
 * @returns {Promise<void>} Public URL and prior spellings still resolve to the same concept.
 */ async () => {
  await writeFile(join(workspace.root, 'notes/b.md'), '---\ntags: [JavaScript]\n---\n正文')
  /** A confirmed rename can be repeated from the terminal without sending full documents back.
   * @type {string} */
  const report = await tags('rename', 'JavaScript', '脚本语言')
  expect(report).toMatch(/JavaScript.*→.*脚本语言.*web-js/)
  expect(report).toMatch(/notes\/a.md.*→.*脚本语言.*Java-Script.*ES/)
  expect(await workspace.read('config/taxonomy.yml')).toBe(dictionary)
  expect(await workspace.read('notes/a.md')).toBe(note)
  expect(await tags('rename', 'JavaScript', '脚本语言', '--apply', report.match(/--apply ([a-f0-9]{64})/)[1])).toMatch(/已应用.*2 个文件/)
  expect((await readTaxonomy(workspace)).tags[0]).toEqual({ name: '脚本语言', slug: 'web-js', aliases: ['JS', 'JavaScript'], description: '语言' })
  expect(await workspace.read('config/taxonomy.yml')).toContain('# 标签说明')
  expect(await history('taxonomy')).toContain(dictionary)
  expect(await workspace.read('notes/b.md')).toContain('脚本语言')
  expect(await workspace.read('notes/a.md')).toMatch(/脚本语言[\s\S]*Java-Script[\s\S]*ES/)
  expect(await tags()).toMatch(/脚本语言.*2 条/)
  expect((await workspace.snapshot()).tags).toEqual(expect.arrayContaining(['脚本语言', 'Java-Script', 'ECMAScript']))
})

test('merge 仅合并指定的两个规范词，把所有别名直接指向目标并按记录去重', /** Keep target address, description and aliases.
 * @returns {Promise<void>} No alias chains or guessed merges.
 */ async () => {
  await writeFile(join(workspace.root, 'notes/b.md'), '---\ntags: [ECMAScript, ES, JS]\n---\n笔记')
  expect(await tags('merge', 'ECMAScript', 'JavaScript', '--apply')).toMatch(/已应用.*2 个文件/)
  expect((await readTaxonomy(workspace)).tags).toEqual([
    { name: 'JavaScript', slug: 'web-js', aliases: ['JS', 'ECMAScript', 'ES'], description: '语言' },
  ])
  expect((await workspace.snapshot()).tags).toEqual(expect.arrayContaining(['JavaScript', 'Java-Script']))
  expect(await tags()).toMatch(/JavaScript.*2 条/)
  expect(await tags('pending')).toMatch(/Java-Script.*1 条/)
  expect(await workspace.read('notes/b.md')).not.toMatch(/ECMAScript|\bES\b|\bJS\b/)
  expect(await history('taxonomy')).toContain(dictionary)
})

test('预览后的手工修订、范围扩大和词典更名均拒绝旧确认，保留双方内容', /** Confirmation through the same public workspace seam used by settings.
 * @returns {Promise<void>} Stale confirmation never writes the dictionary, sources or index.
 */ async () => {
  /** Bind the confirmation to this action and its complete original scope.
   * @type {import('../src/tag-governance.js').TagRequest} */
  const request = { action: 'rename', from: 'JavaScript', to: '脚本语言' }
  /** Public result must not expose the note body.
   * @type {import('../src/tag-governance.js').TagPreview} */
  const preview = await previewTagChanges(workspace, request)
  expect(JSON.stringify(preview)).not.toContain('正文 JS')
  await expect(applyTagChanges(workspace, { ...request, to: '其他' }, preview.revision)).rejects.toMatchObject({ status: 409 })
  await writeFile(join(workspace.root, 'notes/a.md'), `${note}新内容`)
  await expect(applyTagChanges(workspace, request, preview.revision)).rejects.toMatchObject({ status: 409 })
  expect(await workspace.read('notes/a.md')).toBe(`${note}新内容`)
  await writeFile(join(workspace.root, 'notes/a.md'), note)
  await writeFile(join(workspace.root, 'notes/new.md'), '---\ntags: [JS]\n---\n新增')
  await expect(tags('rename', 'JavaScript', '脚本语言', '--apply', preview.revision)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('重新预览') })
  expect(await workspace.read('notes/new.md')).toContain('[JS]')
  expect(await workspace.read('config/taxonomy.yml')).toBe(dictionary)
  /** A conflicting dictionary rename invalidates the source term itself.
   * @type {import('../src/tag-governance.js').TagPreview} */
  const latest = await previewTagChanges(workspace, request)
  /** New authored name belonging to the same public slug.
   * @type {string} */
  const edited = dictionary.replace('JavaScript', '编辑器里的新名称').replace('[JS]', '[JS, JavaScript]')
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), edited)
  await expect(applyTagChanges(workspace, request, latest.revision)).rejects.toMatchObject({ status: 409 })
  expect(await workspace.read('config/taxonomy.yml')).toBe(edited)
  expect(await workspace.read('notes/a.md')).toBe(note)
  expect(await workspace.read('.lazynote/state.json')).toBeNull()
  expect(await readdir(join(workspace.root, '.lazynote/history'))).toEqual([])
})

test('只在显式 merge 后才合并两个相似候选并分配不冲突的地址', /** Candidate suggestions are not automatic promotions.
 * @returns {Promise<void>} Pending names stay independent until manually confirmed.
 */ async () => {
  await writeFile(join(workspace.root, 'notes/b.md'), '---\ntags: [Web.JS, Web-JS]\n---\n正文')
  expect(await tags('normalize')).toMatch(/近义建议.*(?:Web\.JS.*Web-JS|Web-JS.*Web\.JS)/)
  expect(await tags('pending')).toMatch(/Web\.JS/)
  expect(await tags('merge', 'Web.JS', 'Web-JS', '--apply')).toMatch(/已应用.*1 个文件/)
  expect((await readTaxonomy(workspace)).tags).toContainEqual({ name: 'Web-JS', slug: 'web-js-2', aliases: ['Web.JS'] })
  expect(await tags('pending')).not.toMatch(/Web\.JS|Web-JS/)
  expect(await workspace.read('notes/a.md')).toBe(note)
})

test('歧义、循环和禁用词无法成为治理目标，设置与命令给出安全诊断', /** Reject candidate collisions and indirect alias chains before a write.
 * @returns {Promise<void>} Original files and history remain intact.
 */ async () => {
  await expect(tags('rename', 'JavaScript', 'Java-Script', '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('已存在') })
  await expect(tags('rename', 'ECMAScript', 'js', '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('别名冲突') })
  await expect(tags('merge', 'JavaScript', 'JS', '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('别名') })
  await expect(tags('rename', 'JavaScript', '禁用', '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('禁用词') })
  expect(await workspace.read('config/taxonomy.yml')).toBe(dictionary)
  /** Direct edits need to be rejected even before a requested rename is examined.
   * @type {string} */
  const cyclic = dictionary.replace('[JS]', '[ECMAScript]').replace('[ES]', '[JavaScript]')
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), cyclic)
  await expect(previewTagChanges(workspace, { action: 'normalize' })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/taxonomy.yml.*别名冲突/) })
  expect(await workspace.read('config/taxonomy.yml')).toBe(cyclic)
  expect(await workspace.read('notes/a.md')).toBe(note)
  expect(await readdir(join(workspace.root, '.lazynote/history'))).toEqual([])
})

test('同一身份被两篇文稿占用时拒绝不完整的合并范围', /** The normal reader can omit a conflicted path, but a write preview cannot.
 * @returns {Promise<void>} No unrelated source or dictionary edit takes effect.
 */ async () => {
  /** Two local paths claiming the same explicit identity.
   * @type {string} */
  const duplicate = '---\ntags: [JS]\n---\n正文\n<!-- lazynote:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee -->'
  await writeFile(join(workspace.root, 'notes/b.md'), duplicate)
  await writeFile(join(workspace.root, 'notes/c.md'), duplicate)
  await expect(tags('merge', 'JavaScript', 'ECMAScript', '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/标识|冲突/) })
  expect(await workspace.read('notes/a.md')).toBe(note)
  expect(await workspace.read('config/taxonomy.yml')).toBe(dictionary)
})

/** Read the immutable revisions stored for an identity.
 * @param {string} id Record or taxonomy history key.
 * @returns {Promise<string[]>} Full revision text.
 */
async function history(id) {
  /** One directory per identity.
   * @type {string} */
  const directory = `.lazynote/history/${id}`
  return Promise.all((await readdir(join(workspace.root, directory))).map(/** Load a retained revision by its actual name.
   * @param {string} name Content-addressed filename.
   * @returns {Promise<string>} Exact old source.
   */ name => workspace.read(`${directory}/${name}`)))
}
