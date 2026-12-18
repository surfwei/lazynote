import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import MarkdownIt from 'markdown-it'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createReferences, referenceLinks } from '../src/references.js'
import { Workspace } from '../src/workspace.js'

/** Isolated local reader without an index or network services.
 * @type {Workspace} */
let workspace
/** Directory owned by this test only.
 * @type {string} */
let root

beforeEach(/** Prepare real authored files in different directories.
 * @returns {Promise<void>} Fixture ready for a read-only snapshot.
 */ async () => {
  root = await mkdtemp(join(tmpdir(), 'lazynote-references-'))
  workspace = new Workspace(root)
  await mkdir(join(root, 'notes/基本'), { recursive: true })
  await mkdir(join(root, 'drafts'))
  await writeFile(join(root, 'drafts/甲 乙.md'), '---\ntitle: 初识\n---\n[[甲 乙]]')
  await writeFile(join(root, 'notes/基本/甲 乙.md'), '---\ntitle: 初识\n---\n正文')
})

afterEach(/** Remove the isolated fixture only.
 * @returns {Promise<void>} Cleanup completion.
 */ async () => {
  await rm(root, { recursive: true, force: true })
})

/** Render links through the same MarkdownIt integration as the local reader.
 * @param {import('../src/shared.js').NoteRecord[]} records Current workspace snapshot.
 * @param {string} source Exact workspace path to read.
 * @returns {string} Generated body before the browser's final sanitization pass.
 */
function read(records, source) {
  /** The document selected on the reading route.
   * @type {import('../src/shared.js').NoteRecord} */
  const record = records.find(/** Locate the exact path regardless of snapshot order.
   * @param {import('../src/shared.js').NoteRecord} item Available record.
   * @returns {boolean} Whether this is the requested document.
   */ item => item.source === source)
  return new MarkdownIt({ html: false, linkify: true }).use(referenceLinks).render(record.content, {
    references: createReferences(records), record,
    /** Supply the normal local reader route.
     * @param {import('../src/shared.js').NoteRecord} target Resolved record.
     * @returns {string} Local navigation URL.
     */
    href(target) { return `#/record/${target.id}` },
  })
}

test('relative Markdown and wiki aliases open the exact workspace document without changing files', /** A draft with the same name is neither a target nor a referring document.
 * @returns {Promise<void>} Verify native destinations and labels.
 */ async () => {
  /** Preserve formatting in Markdown labels and display aliases as plain text.
   * @type {string} */
  const content = '[**说明**](../notes/基本/甲%20乙.md) 和 [[初识|读 <入门>]]。'
  await writeFile(join(root, 'notes/从这里开始.md'), content)
  /** Only real snapshot identities may appear in the rendered route.
   * @type {import('../src/shared.js').NoteRecord[]} */
  const { records } = await workspace.snapshot()
  /** Identity of the independently indexed note.
   * @type {string} */
  const id = records.find(/** Choose the target rather than its referrer.
   * @param {import('../src/shared.js').NoteRecord} item Snapshot entry.
   * @returns {boolean} Whether this is the note.
   */ item => item.title === '初识').id
  expect(read(records, 'notes/从这里开始.md')).toBe(`<p><a href="#/record/${id}"><strong>说明</strong></a> 和 <a href="#/record/${id}">读 &lt;入门&gt;</a>。</p>\n`)
  expect(await readFile(join(root, 'notes/从这里开始.md'), 'utf8')).toBe(content)
  expect((await readdir(root)).sort()).toEqual(['drafts', 'notes'])
})

test('same names require a path and missing or escaping links stay inert with visible reasons', /** Ambiguous and malformed names must not redirect to a different document.
 * @returns {Promise<void>} Only explicit paths and the safe external link have destinations.
 */ async () => {
  await writeFile(join(root, 'notes/甲 乙.md'), '---\ntitle: 初识\n---\n同名笔记')
  await writeFile(join(root, 'notes/入口.md'), [
    '[[初识|按标题]] [[甲 乙|按文件名]] [[notes/基本/甲 乙|按路径]] [同级](./甲%20乙.md)',
    '[[未写|下一篇]] [不存在](./错误/甲%20乙.md) [越界](../../notes/基本/甲%20乙.md)',
    '[编码越界](%2e%2e/%2e%2e/notes/基本/甲%20乙.md) [损坏](%ff.md) [网址](https://example.org/)',
  ].join('\n'))
  /** Select both known destinations by their actual locations.
   * @type {import('../src/shared.js').NoteRecord[]} */
  const { records } = await workspace.snapshot()
  /** Reader response includes formatted labels, warnings and native anchors.
   * @type {string} */
  const html = read(records, 'notes/入口.md')
  expect(html).toContain('按标题（目标重名，请指定路径）')
  expect(html).toContain('按文件名（目标重名，请指定路径）')
  for (/** All broken destinations are visible as text without empty anchors.
   * @type {string} */ const label of ['下一篇', '不存在', '越界', '编码越界', '损坏'])
    expect(html).toContain(`${label}（未找到目标）`)
  for (/** Each explicit path must reach its own identity even though the titles collide.
   * @type {import('../src/shared.js').NoteRecord} */ const item of records) {
    if (item.title === '初识')
      expect(html).toContain(`<a href="#/record/${item.id}">${item.source.startsWith('notes/基本/') ? '按路径' : '同级'}</a>`)
  }
  expect(html).toContain('<a href="https://example.org/">网址</a>')
  expect(html.match(/<a\b/g)).toHaveLength(3)
  expect(await readdir(join(root, 'drafts'))).toEqual(['甲 乙.md'])
})

test('backlinks follow current paths and count real prose sources once, not code or metadata', /** Read successive real snapshots after edits outside the reader.
 * @returns {Promise<void>} A rename invalidates old links and removing a reference removes its backlink.
 */ async () => {
  await writeFile(join(root, 'notes/示例.md'), [
    '---', 'summary: "[[初识]]"', '---', '',
    '`[[初识]] [代码](基本/甲%20乙.md)`', '',
    '    [[甲 乙]]', '',
    '```mermaid', '[[初识]]', '```', '',
    '\\[[初识]] ![图](基本/甲%20乙.md)',
  ].join('\n'))
  await writeFile(join(root, 'notes/来源.md'), '[[甲 乙]] [第二处][1]\n\n[1]: ../notes/基本/甲%20乙.md')
  await writeFile(join(root, 'notes/另一篇.md'), '[[初识|按标题引用]]')
  await workspace.syncDocuments()
  /** Query a newly loaded reader, as on manual refresh.
   * @returns {Promise<string[]>} All distinct visible sources of the target.
   */
  async function incoming() {
    /** New snapshot after local edits.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const { records } = await workspace.snapshot()
    /** The title stays the same when the author renames the file.
     * @type {import('../src/shared.js').NoteRecord} */
    const note = records.find(/** Select by the retained title, not the filename.
     * @param {import('../src/shared.js').NoteRecord} item Current document.
     * @returns {boolean} Whether this is the renamed document.
     */ item => item.title === '初识')
    return createReferences(records).backlinks(note).map(/** Read only the source labels shown to the reader.
     * @param {import('../src/shared.js').NoteRecord} item Referring document.
     * @returns {string} Currently visible path.
     */ item => item.source).sort()
  }
  expect(await incoming()).toEqual(['notes/另一篇.md', 'notes/来源.md'])
  expect(read((await workspace.snapshot()).records, 'notes/示例.md')).not.toContain('<a ')
  await rename(join(root, 'notes/基本/甲 乙.md'), join(root, 'notes/基本/新名字.md'))
  expect(await incoming()).toEqual(['notes/另一篇.md'])
  await writeFile(join(root, 'notes/另一篇.md'), '移除引用。')
  expect(await incoming()).toEqual([])
})

test('wiki names are literal and a full source path wins over an extensionless shorthand', /** Distinguish technology names and files with repeated suffixes.
 * @returns {Promise<void>} Neither a fragment guess nor an implicit extension changes the destination.
 */ async () => {
  await writeFile(join(root, 'notes/C.md'), 'C 语言')
  await writeFile(join(root, 'notes/C#.md'), 'C# 语言')
  await writeFile(join(root, 'notes/C#.md.md'), '另一个文件')
  await writeFile(join(root, 'notes/入口.md'), '[[C#|按名称]] [按相对路径](C%23.md) [[notes/C#.md|按完整路径]]')
  /** A direct link to the actual filename must not accidentally select its sibling.
   * @type {import('../src/shared.js').NoteRecord[]} */
  const { records } = await workspace.snapshot()
  /** Precise local target despite overlapping shorthand spellings.
   * @type {import('../src/shared.js').NoteRecord} */
  const note = records.find(/** Identify the explicit full path.
   * @param {import('../src/shared.js').NoteRecord} item Visible document.
   * @returns {boolean} Exact target.
   */ item => item.source === 'notes/C#.md')
  /** Clickable aliases from different syntaxes must agree with the inverse relation.
   * @type {string} */
  const html = read(records, 'notes/入口.md')
  for (/** Authored label.
   * @type {string} */ const label of ['按名称', '按相对路径', '按完整路径'])
    expect(html).toContain(`<a href="#/record/${note.id}">${label}</a>`)
  expect(createReferences(records).backlinks(note)).toMatchObject([{ source: 'notes/入口.md' }])
})

test('monthly moves keep inbound and outbound file references, including cycles and authored aliases', /** Move both ends while a third note stays in its own directory.
 * @returns {Promise<void>} Local Markdown still resolves from each new path and examples remain literal.
 */ async () => {
  await workspace.initialize()
  await writeFile(join(root, 'notes/a.md'), '---\ncreated: 2022-06-01\n---\n[B](b.md#anchor) [[./基本/甲 乙|入门]]')
  await writeFile(join(root, 'notes/b.md'), '---\ncreated: 2023-03-10\n---\n[[notes/a|A]] [A](a.md)')
  await writeFile(join(root, 'notes/基本/入口.md'), '[A](../a.md) [[../b|B]] \u0060[A](../a.md)\u0060')
  expect(await workspace.archive()).toMatchObject({ processed: 2, failed: 0 })
  /** Read from a fresh process, not the pre-move graph.
   * @type {import('../src/shared.js').NoteRecord[]} */
  const { records } = await new Workspace(root).snapshot()
  expect(await workspace.read('notes/2022/06/a.md')).toContain('notes/2023/03/b.md#anchor')
  expect(await workspace.read('notes/2023/03/b.md')).toContain('[[notes/2022/06/a.md|A]]')
  expect(await workspace.read('notes/基本/入口.md')).toContain('\u0060[A](../a.md)\u0060')
  for (/** Each prose reference resolves, including the unchanged nested destination.
   * @type {string} */ const source of ['notes/2022/06/a.md', 'notes/2023/03/b.md', 'notes/基本/入口.md'])
    expect(read(records, source).match(/<a href=/g)).toHaveLength(2)
})
