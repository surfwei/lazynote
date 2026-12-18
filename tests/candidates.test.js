import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { promoteTags } from '../src/candidates.js'
import { readTaxonomy } from '../src/taxonomy.js'
import { Workspace } from '../src/workspace.js'

/** Public command entry point.
 * @type {string} */
const executable = fileURLToPath(new URL('../src/cli.js', import.meta.url))
/** Invoke the CLI without a shell.
 * @type {typeof execFile.__promisify__} */
const execute = promisify(execFile)
/** Local authoring workspace for this test only.
 * @type {Workspace} */
let workspace
/** A dictionary with an explicit synonym and a blocked spelling.
 * @type {string} */
const dictionary = `# 维护说明
tags:
  - {name: JavaScript, slug: js, aliases: [JS]}
disabled: [无效词]
`

beforeEach(/** Create fresh local sources and editable settings.
 * @returns {Promise<void>} Ready for offline analysis.
 */ async () => {
  workspace = new Workspace(await mkdtemp(join(tmpdir(), 'lazynote-candidates-')))
  await workspace.initialize()
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), dictionary)
})

afterEach(/** Remove the isolated workspace.
 * @returns {Promise<void>} Fixtures removed.
 */ async () => {
  await rm(workspace.root, { recursive: true, force: true })
})

/** Inspect tags through the CLI with the isolated workspace selected.
 * @param {...string} args Optional subcommand.
 * @returns {Promise<string>} Terminal output for the author.
 */
async function tags(...args) {
  return (await execute(executable, ['tags', ...args], {
    cwd: workspace.root, env: { ...process.env, LAZYNOTE_ROOT: workspace.root }, encoding: 'utf8',
  })).stdout
}

test('tags 按记录统计规范词与候选，别名和重复拼写不增加引用，pending 只读', /** Include local changes that have not been synchronized.
 * @returns {Promise<void>} Distinct live references with no writes, even at the threshold.
 */ async () => {
  await writeFile(join(workspace.root, 'notes/a.md'), '---\ntags: [JS, JavaScript, 缓存, Redis, redis]\n---\n甲')
  await writeFile(join(workspace.root, 'notes/b.md'), '---\ntags: [js, 缓存, 无效词]\n---\n乙')
  await writeFile(join(workspace.root, 'notes/c.md'), '---\ntags: [缓存]\n---\n丙')
  /** Formal names show aliases rather than counting them separately.
   * @type {string} */
  const all = await tags()
  expect(all).toMatch(/JavaScript.*2 条.*JS/)
  expect(all).toMatch(/Redis.*1 条/)
  /** Even eligible candidates remain pending until sync.
   * @type {string} */
  const pending = await tags('pending')
  expect(pending).toMatch(/缓存.*3 条/)
  expect(pending).not.toMatch(/JavaScript|无效词/)
  expect(await workspace.read('config/taxonomy.yml')).toBe(dictionary)
  expect(await workspace.read('.lazynote/state.json')).toBeNull()
})

test('tags check 定位低质量词、禁用词与闲置词，别名冲突时指明词典位置', /** Keep all manual topics available for review, including unsuitable model output.
 * @returns {Promise<void>} Actionable evidence without changing the source or merging conflicts.
 */ async () => {
  /** The valid technology topic should not be diagnosed as punctuation.
   * @type {string} */
  const note = '---\ntags: [教程, 个人记录, 无效词, "C++", "2026-02-03", "https://example.org", "bad\\u001b[0m"]\n---\n甲'
  await writeFile(join(workspace.root, 'notes/a.md'), note)
  /** One diagnostic per concept, naming the affected files.
   * @type {string} */
  const report = await tags('check')
  expect(report).toMatch(/教程.*低质量.*notes\/a.md/)
  expect(report).toMatch(/个人记录.*低质量/)
  expect(report).toMatch(/无效词.*禁用/)
  expect(report).toMatch(/JavaScript.*未使用/)
  expect(report).toMatch(/2026-02-03.*日期/)
  expect(report).toMatch(/https:.*网址/)
  expect(report).not.toContain('C++')
  expect(report).not.toContain('\x1B')
  expect(await workspace.read('notes/a.md')).toBe(note)
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), dictionary.replace('disabled:', '  - {name: JSON, slug: json, aliases: [js]}\ndisabled:'))
  await expect(tags('check')).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/config\/taxonomy.yml.*别名冲突.*js/) })
})

test('默认门槛 2→3→2：归档不增计、收藏参与统计，转正后不降级或改变公开权限', /** Count notes and links together without double-counting a move.
 * @returns {Promise<void>} One durable promotion visible through the shared dictionary and CLI.
 */ async () => {
  /** A private note keeps exactly its original metadata.
   * @type {string} */
  const note = '---\ncreated: 2025-01-02\nprivate: true\ntags: [缓存, 缓存, JS, 无效词]\n---\n原文'
  await writeFile(join(workspace.root, 'notes/a.md'), note)
  await writeFile(join(workspace.root, 'notes/b.md'), '---\ntags: [缓存, JavaScript, 无效词]\n---\n乙')
  await writeFile(join(workspace.root, 'config/publish.yml'), 'exclude: [notes/]\n')
  await workspace.syncDocuments()
  expect(await promoteTags(workspace)).toMatchObject({ processed: 0 })
  expect(await workspace.archive()).toMatchObject({ processed: 2 })
  expect(await promoteTags(workspace)).toMatchObject({ processed: 0 })
  expect(await tags('pending')).toMatch(/缓存.*2 条/)
  expect(await workspace.read('config/taxonomy.yml')).toBe(dictionary)
  /** A third reference from a saved resource counts regardless of publication status.
   * @type {Workspace} */
  const intake = new Workspace(workspace.root, {
    collector: /** Supply public metadata without network access.
     * @param {string} url Requested address.
     * @returns {Promise<import('../src/shared.js').CollectedResource>} Metadata-only resource.
     */ async url => ({
      url, resourceType: 'tool', title: '缓存工具', description: '缓存分析', content: null,
      author: null, siteName: null, metadataError: null, collectionError: null,
    }),
    tagger: /** A candidate repeated in a single record must only count once.
     * @returns {Promise<import('../src/shared.js').Classification>} Shared topic.
     */ async () => ({ tags: ['缓存'] }),
  })
  await writeFile(join(workspace.root, 'links.md'), 'https://example.org/cache\n')
  expect(await intake.link()).toMatchObject({ processed: 1 })
  /** Stable source path of the collected resource.
   * @type {import('../src/shared.js').NoteRecord} */
  const link = (await intake.snapshot()).records.find(/** Ignore the two notes.
   * @param {import('../src/shared.js').NoteRecord} record Live record.
   * @returns {boolean} Whether this is the link.
   */ record => record.kind === 'link')
  expect(await intake.tag(link.archivePath)).toMatchObject({ processed: 1 })
  expect(await promoteTags(workspace)).toMatchObject({ processed: 1, promoted: ['缓存'] })
  expect(await tags()).toMatch(/正式.*缓存.*3 条/)
  expect(await tags('pending')).not.toContain('缓存')
  expect((await readTaxonomy(workspace)).tags).toMatchObject([
    { name: 'JavaScript', slug: 'js', aliases: ['JS'] },
    { name: '缓存', slug: '缓存' },
  ])
  /** A second pass does not append again or rewrite unrelated YAML comments.
   * @type {string} */
  const promoted = await workspace.read('config/taxonomy.yml')
  expect(promoted).toContain('# 维护说明')
  expect(await workspace.read('notes/2025/01/a.md')).toContain('private: true')
  expect(await workspace.read('config/publish.yml')).toBe('exclude: [notes/]\n')
  await writeFile(join(workspace.root, 'notes/2025/01/a.md'), note.replace('缓存, 缓存, ', ''))
  expect(await promoteTags(workspace)).toMatchObject({ processed: 0 })
  expect(await tags()).toMatch(/正式.*缓存.*2 条/)
  expect(await workspace.read('config/taxonomy.yml')).toBe(promoted)
})

test('调低门槛后技术名独立转正，避开已占用地址，坏标签不影响其余词条', /** Display names are not URL segments and collisions are not aliases.
 * @returns {Promise<void>} Stable distinct paths even on a subsequent pass.
 */ async () => {
  /** Existing public address must remain unchanged.
   * @type {string} */
  const current = 'tags: [{name: C, slug: c}]\nthreshold: 2\n'
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), current)
  await writeFile(join(workspace.root, 'notes/code.md'), '---\ntags: ["C++", "C#", ".NET", "bad\\nname"]\n---\n正文')
  expect(await promoteTags(workspace)).toMatchObject({ processed: 0 })
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), current.replace('threshold: 2', 'threshold: 1'))
  expect(await promoteTags(workspace)).toMatchObject({ processed: 3, promoted: expect.arrayContaining(['C++', 'C#', '.NET']) })
  /** Reading validates the slug namespace independently of promotion.
   * @type {import('../src/taxonomy.js').Taxonomy} */
  const promoted = await readTaxonomy(workspace)
  expect(promoted.tags).toContainEqual({ name: 'C', slug: 'c', aliases: [] })
  expect(promoted.tags).toContainEqual({ name: '.NET', slug: 'net', aliases: [] })
  expect(await promoteTags(workspace)).toMatchObject({ processed: 0 })
  expect(await readTaxonomy(workspace)).toEqual(promoted)
})

test('词典省略 tags 时转正仍遵守写锁，首次写入保留禁用词', /** Hand-authored configuration does not require an empty list for every group.
 * @returns {Promise<void>} A busy workspace refuses changes; after release the existing rules survive.
 */ async () => {
  /** A valid settings file with no tags yet.
   * @type {string} */
  const minimal = 'disabled: [无效词]\nthreshold: 1\n'
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), minimal)
  await writeFile(join(workspace.root, 'notes/notes.md'), '---\ntags: [类型推导]\n---\n正文')
  await workspace.lock('write', /** Another writer cannot race the current editor.
   * @returns {Promise<void>} Dictionary remains untouched while busy.
   */ async () => {
    await expect(promoteTags(workspace)).rejects.toThrow('工作区正在处理其他操作')
    expect(await workspace.read('config/taxonomy.yml')).toBe(minimal)
  })
  await promoteTags(workspace)
  expect(await readTaxonomy(workspace)).toMatchObject({
    disabled: ['无效词'],
    tags: [{ name: '类型推导' }],
  })
})
