import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { Workspace } from '../src/workspace.js'

/** Isolated authoring directory owned by each test.
 * @type {string} */
let root

/** Open a workspace without initializing any private storage or model settings.
 * @param {import('../src/shared.js').Services} [services] External integrations under test.
 * @returns {Promise<Workspace>} Empty temporary workspace.
 */
async function workspace(services = {}) {
  root = await mkdtemp(join(tmpdir(), 'lazynote-documents-'))
  return new Workspace(root, services)
}

afterEach(/** Remove only the test-created workspace.
 * @returns {Promise<void>} Cleanup completion.
 */ async () => {
    await rm(root, { recursive: true, force: true })
  })

test('local reading discovers nested Markdown and untagged drafts without writing or calling integrations', /** Read a workspace before its first sync.
 * @returns {Promise<void>} Checks distinct kinds, searchable prose and read isolation.
 */ async () => {
    /** No workflow integration should receive these private files.
     * @type {ReturnType<typeof vi.fn>} */
    const external = vi.fn()
    /** Fixture with no saved index.
     * @type {Workspace} */
    const store = await workspace({ collector: external, tagger: external })
    await mkdir(join(root, 'notes/资料/网络'), { recursive: true })
    await mkdir(join(root, 'drafts/随笔'), { recursive: true })
    await writeFile(join(root, 'notes/资料/网络/第一篇.md'), '正文保留\r\n  https://example.org/\r\n')
    await writeFile(join(root, 'drafts/随笔/第一篇.MD'), '未完稿\n')
    await writeFile(join(root, 'notes/附件.txt'), '附件不收录')
    await writeFile(join(root, 'drafts/空.md'), '   \n')
    await writeFile(join(root, '旧文件.md'), '未知用途')
    /** Same-name documents in different trees must have different stable reading routes.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const { records } = await store.snapshot()
    expect(records).toHaveLength(2)
    expect(records).toContainEqual(expect.objectContaining({
      kind: 'note', title: '第一篇', source: 'notes/资料/网络/第一篇.md', archivePath: null,
      content: '正文保留\r\n  https://example.org/\r\n', tags: [], sourceAvailable: true,
    }))
    expect(records).toContainEqual(expect.objectContaining({
      kind: 'article', title: '第一篇', source: 'drafts/随笔/第一篇.MD', archivePath: null,
      content: '未完稿\n', tags: [], tagStatus: 'pending',
    }))
    expect(records[0].id).not.toBe(records[1].id)
    expect((await new Workspace(root).snapshot()).records).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: records[0].id, source: records[0].source }),
      expect.objectContaining({ id: records[1].id, source: records[1].source }),
    ]))
    expect(await readFile(join(root, 'drafts/随笔/第一篇.MD'), 'utf8')).toBe('未完稿\n')
    await expect(readFile(join(root, '.lazynote'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(external).not.toHaveBeenCalled()
  })

test('document sync indexes authored metadata and never revives removed tags or writes to a Markdown file', /** Compare editor changes with both the live view and the next persisted sync.
 * @returns {Promise<void>} Checks stable identities and the separate read and write boundaries.
 */ async () => {
    /** Tagging and fetching must remain opt-in.
     * @type {ReturnType<typeof vi.fn>} */
    const external = vi.fn()
    /** Isolated authoring workspace.
     * @type {Workspace} */
    const store = await workspace({ tagger: external, collector: external })
    await store.initialize()
    /** Exact metadata and prose, including a custom field and duplicate manual tag.
     * @type {string} */
    const original = '---\ntitle: 会话设计\ncategory: 网络\ntags: [协议, HTTP, HTTP]\nowner: Jane\n---\n\nhttps://example.com/\n'
    await writeFile(join(root, 'drafts/草稿.md'), original)
    /** The first successful sync should not break a link opened before indexing.
     * @type {import('../src/shared.js').NoteRecord} */
    const [first] = (await store.snapshot()).records
    expect(await store.syncDocuments()).toEqual({ processed: 1, skipped: 0, failed: 0, errors: [] })
    expect(await readFile(join(root, 'drafts/草稿.md'), 'utf8')).toBe(original)
    expect((await store.state()).records[first.id]).toMatchObject({
      title: '会话设计', category: '网络', tags: ['协议', 'HTTP'], source: 'drafts/草稿.md', content: original,
    })
    /** Read-only edits must not leak into the index until an explicit sync.
     * @type {string} */
    const index = await readFile(join(root, '.lazynote/state.json'), 'utf8')
    expect(await store.syncDocuments()).toMatchObject({ processed: 0, skipped: 1, failed: 0 })
    await writeFile(join(root, 'drafts/草稿.md'), '去掉文件头后的正文\n')
    expect(await store.snapshot()).toMatchObject({
      records: [{ id: first.id, title: '草稿', tags: [], category: null, content: '去掉文件头后的正文\n' }],
      tags: [],
    })
    expect(await readFile(join(root, '.lazynote/state.json'), 'utf8')).toBe(index)
    expect(await store.syncDocuments()).toMatchObject({ processed: 1, skipped: 0, failed: 0 })
    expect((await store.state()).records[first.id]).toMatchObject({ tags: [], category: null, content: '去掉文件头后的正文\n' })
    expect(external).not.toHaveBeenCalled()
  })

test('moving a note retains its reading route, while copies, deletion and path reuse are independent', /** Exercise a real rename, then reoccupy the previous path.
 * @returns {Promise<void>} Checks live reconciliation and retained history after deletion.
 */ async () => {
    /** No drafts folder exists in this workspace.
     * @type {Workspace} */
    const store = await workspace()
    await mkdir(join(root, 'notes/新目录'), { recursive: true })
    await writeFile(join(root, 'notes/旧名.md'), '---\ntags: [归属]\n---\n正文')
    await store.syncDocuments()
    /** Capture an existing record and its private history before moving its source.
     * @type {import('../src/shared.js').NoteRecord} */
    const [note] = (await store.snapshot()).records
    await store.preserve(note.id, note.content)
    await rename(join(root, note.source), join(root, 'notes/新目录/新名.md'))
    expect((await store.snapshot()).records).toMatchObject([{
      id: note.id, title: '新名', source: 'notes/新目录/新名.md', createdAt: note.createdAt,
    }])
    expect(await store.syncDocuments()).toMatchObject({ processed: 1, skipped: 0, failed: 0 })
    await writeFile(join(root, note.source), note.content)
    expect(await store.syncDocuments()).toMatchObject({ processed: 1, skipped: 1, failed: 0 })
    /** Only the copy is removed; it has an independent identity despite identical bytes.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const copies = (await store.snapshot()).records
    expect(copies).toHaveLength(2)
    expect(copies[0].id).not.toBe(copies[1].id)
    await rm(join(root, note.source))
    expect((await store.snapshot()).records).toMatchObject([{ id: note.id, source: 'notes/新目录/新名.md' }])
    await rm(join(root, 'notes/新目录/新名.md'))
    expect(await store.snapshot()).toMatchObject({ records: [], tags: [] })
    expect(await store.syncDocuments()).toMatchObject({ processed: 2, skipped: 0, failed: 0 })
    expect((await store.state()).records).toEqual({})
    expect(await readFile(join(root, '.lazynote/history', note.id, `${note.revision}.md`), 'utf8')).toBe(note.content)
  })

test('a migrated draft keeps its marker identity across edits and moves; copies cannot claim it or an archive', /** Preserve existing tagged sources alongside untrusted copies.
 * @returns {Promise<void>} Conflicts remain local to the duplicate files, without altering publishing inputs.
 */ async () => {
    /** Real archive and private index.
     * @type {Workspace} */
    const store = await workspace()
    await store.initialize()
    await writeFile(join(root, '博客.md'), '归档正文')
    await store.blog('博客.md')
    /** This immutable identity already belongs to an archive.
     * @type {import('../src/shared.js').NoteRecord} */
    const [blog] = (await store.snapshot()).records
    /** Marker retained by a previously tagged file.
     * @type {string} */
    const id = '11111111-1111-4111-8111-111111111111'
    await writeFile(join(root, 'drafts/旧稿.md'), `旧正文\n<!-- lazynote:${id} -->`)
    await store.syncDocuments()
    expect((await store.state()).records[id]).toMatchObject({ source: 'drafts/旧稿.md', content: '旧正文' })
    await rename(join(root, 'drafts/旧稿.md'), join(root, 'drafts/新稿.md'))
    await writeFile(join(root, 'drafts/新稿.md'), `新正文\n<!-- lazynote:${id} -->`)
    expect(await store.syncDocuments()).toMatchObject({ processed: 1, failed: 0 })
    await writeFile(join(root, 'notes/冲突.md'), `不能冒名\n<!-- lazynote:${id} -->`)
    await writeFile(join(root, 'notes/归档副本.md'), `不能覆盖\n<!-- lazynote:${blog.id} -->`)
    await writeFile(join(root, 'notes/正常.md'), '独立笔记')
    expect(await store.syncDocuments()).toMatchObject({ processed: 1, skipped: 1, failed: 2 })
    /** The bad files do not shadow good records during a read either.
     * @type {import('../src/shared.js').WorkspaceSnapshot} */
    const view = await store.snapshot()
    expect(view.records).toHaveLength(3)
    expect(view.records).toContainEqual(expect.objectContaining({ id, source: 'drafts/新稿.md', content: '新正文' }))
    expect(view.records).toContainEqual(expect.objectContaining({ id: blog.id, archivePath: blog.archivePath, content: '归档正文' }))
    expect(view.records).toContainEqual(expect.objectContaining({ kind: 'note', content: '独立笔记' }))
    expect(await readFile(join(root, 'publish.txt'), 'utf8')).toBe('')
  })

test('a linked tree or file cannot expose internal content or hide unrelated safe documents', /** Refuse symlinks at multiple depths and hidden internal paths.
 * @returns {Promise<void>} A partial folder failure is reported without aborting safe siblings.
 */ async () => {
    /** Private data deliberately resembles ordinary Markdown.
     * @type {Workspace} */
    const store = await workspace()
    await mkdir(join(root, 'config'))
    await mkdir(join(root, 'notes/.lazynote'), { recursive: true })
    await writeFile(join(root, 'config/secret.md'), '不能从别名读取')
    await writeFile(join(root, 'notes/.lazynote/隐藏.md'), '不读取内部文件')
    await symlink(join(root, 'config'), join(root, 'drafts'))
    await symlink(join(root, 'config/secret.md'), join(root, 'notes/别名.md'))
    await writeFile(join(root, 'notes/普通.md'), '安全文稿')
    expect((await store.snapshot()).records).toMatchObject([{ source: 'notes/普通.md', content: '安全文稿' }])
    expect(await store.syncDocuments()).toMatchObject({
      processed: 1, skipped: 0, failed: 2,
      errors: expect.arrayContaining([
        expect.objectContaining({ title: 'drafts' }),
        expect.objectContaining({ title: 'notes/别名.md' }),
      ]),
    })
    expect(await readFile(join(root, '.lazynote/state.json'), 'utf8')).not.toMatch(/不能从别名读取|不读取内部文件/)
  })

test('an unresolved marker collision after a move retains the first-seen identity for recovery', /** Never select a winner based on directory order.
 * @returns {Promise<void>} The bad pair is isolated and can be repaired without losing its original timestamp.
 */ async () => {
    /** A known initial instant makes an accidental recreation observable.
     * @type {Workspace} */
    const store = await workspace({ now: /** Fix the time of first indexing.
     * @returns {Date} Historical instant.
     */ () => new Date('2024-01-01T00:00:00Z') })
    await mkdir(join(root, 'drafts'))
    /** One moved document and another copy both claim this existing identity.
     * @type {string} */
    const raw = '文稿\n<!-- lazynote:11111111-1111-4111-8111-111111111111 -->'
    await writeFile(join(root, 'drafts/原稿.md'), raw)
    await store.syncDocuments()
    await rename(join(root, 'drafts/原稿.md'), join(root, 'drafts/第二版.md'))
    await writeFile(join(root, 'drafts/副本.md'), raw)
    /** A fresh command must recover without relying on process memory.
     * @type {Workspace} */
    const next = new Workspace(root)
    expect(await next.syncDocuments()).toMatchObject({ processed: 0, failed: 2 })
    expect((await next.snapshot()).records).toEqual([])
    await rm(join(root, 'drafts/副本.md'))
    expect(await next.syncDocuments()).toMatchObject({ processed: 1, failed: 0 })
    expect((await next.snapshot()).records).toMatchObject([{ source: 'drafts/第二版.md', createdAt: '2024-01-01T00:00:00.000Z' }])
  })
