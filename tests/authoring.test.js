import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Workspace } from '../src/workspace.js'

/** Fresh workspace per example, never the user's project.
 * @type {string} */
let root
/** Direct CLI execution exercises argument validation and nonzero results.
 * @type {typeof execFile.__promisify__} */
const execute = promisify(execFile)

/** Run authoring without any usable provider or real credentials.
 * @param {...string} args Public command and arguments.
 * @returns {Promise<{stdout:string,stderr:string}>} Process output on success.
 */
function run(...args) {
  return execute(fileURLToPath(new URL('../src/cli.js', import.meta.url)), args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, LAZYNOTE_ROOT: root, OPENAI_API_KEY: '', OPENAI_MODEL: '', OPENAI_BASE_URL: 'invalid' },
  })
}

beforeEach(/** Create only isolated fixture content.
 * @returns {Promise<void>} Empty workspace ready for editing.
 */ async () => {
    root = await mkdtemp(join(tmpdir(), 'lazynote-authoring-'))
    await new Workspace(root).initialize()
  })
afterEach(/** Release temporary files.
 * @returns {Promise<void>} Cleanup completion.
 */ async () => {
    await rm(root, { recursive: true, force: true })
  })

test('blog moves a uniquely named nested draft without a model and keeps its reading identity', /** Preserve an already seen draft through an editor rename.
 * @returns {Promise<void>} Only the archived article remains.
 */ async () => {
    /** Shared local reader and index writer.
     * @type {Workspace} */
    const store = new Workspace(root)
    await writeFile(join(root, 'drafts/开头.md'), '# 正文\n')
    await store.syncDocuments()
    /** Reading address before the editor move.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const [draft] = (await store.snapshot()).records
    await mkdir(join(root, 'drafts/私有路径'))
    await rename(join(root, 'drafts/开头.md'), join(root, 'drafts/私有路径/定稿.md'))
    await writeFile(join(root, '定稿.md'), '未指定的旧文件')
    await run('blog', '定稿')
    await expect(readFile(join(root, 'drafts/私有路径/定稿.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(root, '定稿.md'), 'utf8')).toBe('未指定的旧文件')
    /** An archived record replaces the draft rather than increasing its tag count.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const { records } = await store.snapshot()
    expect(records).toMatchObject([{ id: draft.id, archivePath: expect.stringMatching(/^blogs\/\d{4}\/\d{2}\/定稿\.md$/), content: '# 正文\n' }])
    expect(await readFile(join(root, records[0].archivePath), 'utf8')).not.toContain('私有路径')
  })

test('blog copies a note without its identity and rebases cover and inline assets but not code', /** A marked note must remain independently editable.
 * @returns {Promise<void>} Both reading routes resolve after a second sync.
 */ async () => {
    /** Nested note with a Markdown and HTML reference plus a literal example.
     * @type {string} */
    const original = '---\ntitle: 笔记标题\ncover: ../../assets/cover.png # 注释\ncategory: 技术\ntags: [阅读]\n---\n![本地](./pic.png)\n<a href="../../assets/data.pdf?raw=1#part">附件</a>\n`![示例](./pic.png)`\n<!-- lazynote:11111111-1111-4111-8111-111111111111 -->'
    /** Source directory contains characters requiring Markdown URL escaping.
     * @type {string} */
    const path = 'notes/组 1/随笔.md'
    await mkdir(join(root, 'notes/组 1'))
    await writeFile(join(root, path), original)
    /** Index the note before explicitly copying it.
     * @type {Workspace} */
    const store = new Workspace(root)
    await store.syncDocuments()
    await run('blog', '随笔.md')
    expect(await readFile(join(root, path), 'utf8')).toBe(original)
    await writeFile(join(root, path), original.replace('本地', '修改后'))
    await store.syncDocuments()
    /** Both sources must be visible independently.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const { records } = await store.snapshot()
    expect(records).toContainEqual(expect.objectContaining({ kind: 'note', id: '11111111-1111-4111-8111-111111111111', content: expect.stringContaining('修改后') }))
    /** Archived copy must preserve portable metadata and not follow subsequent note edits.
     * @type {import('../src/shared.js').NoteRecord} */
    const copy = records.find(/** Locate the blog.
     * @param {import('../src/shared.js').NoteRecord} record Visible entry.
     * @returns {boolean} Whether this is the archive.
     */ record => record.archivePath)
    expect(copy).toMatchObject({ kind: 'article', title: '笔记标题', category: '技术', tags: ['阅读'] })
    expect(copy.id).not.toBe('11111111-1111-4111-8111-111111111111')
    expect(copy.content).toContain('cover: ../../../assets/cover.png # 注释')
    expect(copy.content).toContain('![本地](../../../notes/%E7%BB%84%201/pic.png)')
    expect(copy.content).toContain('href="../../../assets/data.pdf?raw=1#part"')
    expect(copy.content).toContain('`![示例](./pic.png)`')
  })

test('blog --tag classifies a draft once and commits the tagged revision under its original identity', /** Only the selected draft reaches the classifier.
 * @returns {Promise<void>} No second draft, stale tag status or duplicate classification.
 */ async () => {
    /** Captured service inputs are observable at the external model boundary.
     * @type {string[]} */
    const sent = []
    /** No real provider or URL access.
     * @type {Workspace} */
    const store = new Workspace(root, {
      tagger: /** Capture explicit input and return deterministic topics.
       * @param {import('../src/shared.js').TagInput} input Selected prose.
       * @returns {Promise<string[]>} New topic.
       */ async input => {
          sent.push(input.content)
          return ['模型标签']
        },
    })
    await writeFile(join(root, 'drafts/草稿.md'), '---\ntags: [人工]\ncustom: 保留\n---\n正文与 ![图](../assets/a.png)\n')
    /** Live route before any persisted indexing.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const [draft] = (await store.snapshot()).records
    expect(await store.blog('drafts/草稿', { tag: true })).toMatchObject({ processed: 1, failed: 0 })
    expect(sent).toEqual([expect.stringContaining('正文与')])
    /** One tagged record with updated relative references.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const { records } = await store.snapshot()
    expect(records).toMatchObject([{ id: draft.id, kind: 'article', tags: expect.arrayContaining(['模型标签', '人工']), tagStatus: 'tagged', content: expect.stringContaining('../../../assets/a.png') }])
    expect(await readFile(join(root, records[0].archivePath), 'utf8')).toContain('custom: 保留')
    expect(await store.tag(basename(records[0].archivePath))).toMatchObject({ failed: 0 })
    expect(sent).toHaveLength(1)
  })

test('blog --tag reports a missing model and keeps the exact source instead of silently archiving', /** Invoke the actual command without a model.
 * @returns {Promise<void>} No marker, partial metadata, or archive appeared.
 */ async () => {
    await writeFile(join(root, 'drafts/原文.md'), '# 未完成\n')
    await expect(run('blog', '原文', '--tag')).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/模型|OPENAI/) })
    expect(await readFile(join(root, 'drafts/原文.md'), 'utf8')).toBe('# 未完成\n')
    expect((await new Workspace(root).snapshot()).records).toMatchObject([{ archivePath: null }])
  })

test('link --refresh accepts a stem but only resolves owned article bookmarks', /** A note and a draft cannot shadow a bookmark.
 * @returns {Promise<void>} Reject at selection without invoking a network adapter.
 */ async () => {
    await writeFile(join(root, 'drafts/同名.md'), '草稿')
    await writeFile(join(root, 'notes/同名.md'), '笔记')
    await expect(run('link', '--refresh', '同名')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('未找到') })
  })

test('ambiguous basenames list eligible paths and a qualified selection tags only the chosen note', /** A duplicate must never select one file by traversal order.
 * @returns {Promise<void>} A disambiguated note keeps its kind and identity.
 */ async () => {
    await writeFile(join(root, 'drafts/同名.md'), '草稿')
    await writeFile(join(root, 'notes/同名.md'), '笔记')
    await expect(run('blog', '同名')).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/drafts\/同名\.md[\s\S]*notes\/同名\.md/) })
    await expect(run('tag', '同名.md')).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/drafts\/同名\.md[\s\S]*notes\/同名\.md/) })
    /** Only an explicit, safe note path may proceed.
     * @type {Workspace} */
    const store = new Workspace(root, {
      tagger: /** External provider fixture.
       * @returns {Promise<string[]>} A topic for the selected note.
       */ async () => ['读书'],
    })
    expect(await store.tag('./notes/同名')).toMatchObject({ processed: 1 })
    expect((await store.snapshot()).records).toContainEqual(expect.objectContaining({ kind: 'note', source: 'notes/同名.md', tags: ['读书'] }))
    expect(await readFile(join(root, 'drafts/同名.md'), 'utf8')).toBe('草稿')
    await run('blog', 'drafts/同名.md')
    expect(await readFile(join(root, 'notes/同名.md'), 'utf8')).toContain('读书')
  })

test('blog refuses hidden, escaped, symlinked sources and symlinked attachments', /** Never archive private storage through a file or an attachment.
 * @returns {Promise<void>} All original files remain.
 */ async () => {
    /** Local authoring surface without providers.
     * @type {Workspace} */
    const store = new Workspace(root)
    await writeFile(join(root, 'drafts/保留.md'), '![不安全](../assets/outside/private.png)')
    await symlink(join(root, '.lazynote'), join(root, 'assets/outside'))
    await symlink(join(root, 'drafts'), join(root, 'notes/shortcut'))
    await symlink(join(root, 'drafts/保留.md'), join(root, 'notes/alias.md'))
    for (/** Unsafe and internal paths cannot become blog sources.
     * @type {string} */ const source of ['README.md', 'config/prompts/taxonomy.md', 'notes/../drafts/保留.md', 'notes/shortcut/保留.md', 'notes/alias.md', 'alias'])
      await expect(store.blog(source)).rejects.toThrow()
    expect(await store.blog('保留')).toMatchObject({ failed: 1 })
    expect(await readFile(join(root, 'drafts/保留.md'), 'utf8')).toContain('private.png')
  })

test('blog --tag rejects concurrent edits and leaves no stale archive', /** Edit in the editor while the model is running.
 * @returns {Promise<void>} Even newly classified topics do not overwrite edited text.
 */ async () => {
    /** A model response racing an external filesystem edit.
     * @type {Workspace} */
    const store = new Workspace(root, {
      tagger: /** Return an obsolete classification.
       * @returns {Promise<string[]>} Topics for the original revision.
       */ async () => {
          await writeFile(join(root, 'drafts/并发.md'), '修改后的草稿')
          return ['已过时']
        },
    })
    await writeFile(join(root, 'drafts/并发.md'), '初稿')
    expect(await store.blog('并发', { tag: true })).toMatchObject({ failed: 1, processed: 0 })
    expect((await store.snapshot()).records).toMatchObject([{ archivePath: null, content: '修改后的草稿', tags: [] }])
  })

test('a draft containing ambiguous generated boundaries is not removed or published', /** Invalid archive bytes must not replace a readable source.
 * @returns {Promise<void>} The original is the only document after failure.
 */ async () => {
    /** Source that would corrupt the generated body range if blindly wrapped.
     * @type {string} */
    const original = '正文\n<!-- lazynote:body -->\n正文引用'
    await writeFile(join(root, 'drafts/边界.md'), original)
    /** Only the workflow may decide if the archive can be read back safely.
     * @type {Workspace} */
    const store = new Workspace(root)
    expect(await store.blog('边界')).toMatchObject({ failed: 1 })
    expect(await readFile(join(root, 'drafts/边界.md'), 'utf8')).toBe(original)
    expect((await store.snapshot()).records).toMatchObject([{ archivePath: null }])
  })

test('invalid tag shorthand never initializes storage in an unrelated directory', /** A missing document is not an instruction to create a workspace.
 * @returns {Promise<void>} No private locking directory was left behind.
 */ async () => {
    /** Empty invocation location.
     * @type {string} */
    const cwd = join(root, 'empty')
    await mkdir(cwd)
    await expect(new Workspace(cwd).tag('missing')).rejects.toThrow()
    expect(await readdir(cwd)).toEqual([])
  })
