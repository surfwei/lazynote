import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { createSettingApplication } from '../src/setting-api.js'
import { Workspace } from '../src/workspace.js'

/** Serve the real settings API without running a publish command.
 * @returns {Promise<{workspace:Workspace,url:string,request:Function,load:Function}>} Isolated publication endpoint.
 */
async function start() {
  /** Only this test's temporary workspace.
   * @type {Workspace} */
  const workspace = new Workspace(await mkdtemp(join(tmpdir(), 'setting-publish-')))
  await workspace.initialize()
  /** Ephemeral capability.
   * @type {string} */
  const token = randomUUID()
  /** Use the real protected loopback transport.
   * @type {import('node:http').Server} */
  const server = createSettingApplication(workspace, token).listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(/** Dispose this listener and directory.
   * @returns {Promise<void>} Cleanup completion.
   */ async () => {
    server.close()
    server.closeAllConnections()
    await rm(workspace.root, { recursive: true, force: true })
  })
  /** Endpoints share the protected settings port.
   * @type {string} */
  const url = `http://127.0.0.1:${server.address().port}/api/publish`
  /** Submit ordinary settings requests with no browser assets.
   * @param {string} method HTTP verb.
   * @param {object} [body] JSON payload.
   * @param {string} [suffix] Named operation.
   * @returns {Promise<Response>} Response including failure status.
   */
  function request(method, body, suffix = '') {
    return fetch(url + suffix, { method, body: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } })
  }
  /** Open or reload the publication form.
   * @returns {Promise<object>} Current fields and revision.
   */
  async function load() {
    /** Server envelope.
     * @type {object} */
    const result = await (await request('GET')).json()
    expect(result.code).toBe(0)
    return result.data
  }
  return { workspace, url, request, load }
}

test('授权预览只显示可公开的路径和警告，不接受发布目标或执行操作', /** Review a private and public mix.
 * @returns {Promise<void>} A preview cannot disclose source text or export a site.
 */ async () => {
  /** Settings on a newly initialized root.
   * @type {Awaited<ReturnType<typeof start>>} */
  const { workspace, url, request, load } = await start()
  await workspace.atomic('notes/read.md', 'BODY_SENTINEL')
  await workspace.atomic('notes/folder/skip.md', 'BODY_SENTINEL')
  await workspace.atomic('notes/private.md', '---\nprivate: true\n---\nBODY_SENTINEL')
  await workspace.atomic('drafts/soon.md', 'BODY_SENTINEL')
  await workspace.atomic('config/publish.yml', 'exclude: [folder/]\n')
  expect((await fetch(url)).status).toBe(401)
  expect((await fetch(`${url}/preview`, { method: 'POST' })).status).toBe(401)
  /** Preview is tied to the exact settings displayed.
   * @type {{revision:string}} */
  const { revision } = await load()
  expect((await request('POST', { revision, checkout: '/tmp' }, '/preview')).status).toBe(400)
  expect((await request('POST', { revision }, '/execute')).status).toBe(404)
  /** Authorized scope, not a copy of the record set.
   * @type {object} */
  const result = await (await request('POST', { revision }, '/preview')).json()
  expect(result).toMatchObject({ code: 0, data: { selected: ['notes/read.md'], notes: 1, warnings: expect.arrayContaining([expect.stringMatching(/原文.*附件/)]) } })
  expect(JSON.stringify(result)).not.toContain('BODY_SENTINEL')
})

test('同一份排除列表控制笔记、博客和收藏，保存站点设置时保留原有注释', /** Persist and read back the real publication files.
 * @returns {Promise<void>} Saved rules drive a fresh preview without publishing.
 */ async () => {
  /** Fresh temporary files and an authorized client.
   * @type {Awaited<ReturnType<typeof start>>} */
  const { workspace, request, load } = await start()
  await workspace.atomic('config/seo.yml', '# site\n{}\n')
  await workspace.atomic('config/publish.yml', '# review\nexclude: []\n')
  await workspace.atomic('notes/yes.md', '# Yes')
  await workspace.atomic('notes/skip.md', '# No')
  await workspace.atomic('blogs/2026/06/post.md', `---\nlazynote_generated: true\nlazynote_id: ${randomUUID()}\ntitle: 博客\ndate: 2026-06-01\ntags: [Topic]\n---\n<!-- lazynote:body -->\n# 文章\n<!-- lazynote:end -->\n`)
  await workspace.atomic('links/2026/06/book.md', `---\nlazynote_generated: true\nlazynote_id: ${randomUUID()}\ntitle: 收藏\nresource_type: article\nurl: https://example.org/book\ntags: [Topic]\n---\n<!-- lazynote:body -->\n正文\n<!-- lazynote:end -->\n`)
  /** Empty exclusions allow every eligible type without per-archive grants.
   * @type {object} */
  const initial = await load()
  expect(initial).not.toHaveProperty('manifest')
  expect(await (await request('POST', { revision: initial.revision }, '/preview')).json()).toMatchObject({
    data: { selected: ['blogs/2026/06/post.md', 'https://example.org/book', 'notes/skip.md', 'notes/yes.md'], notes: 2, articles: 1, bookmarks: 1 },
  })
  /** Absolute base including a deployment subpath.
   * @type {object} */
  const seo = { title: '站点', description: '读书笔记', url: 'https://example.org/blog/', index: true,
    topics: { 'tags/reading': { title: '阅读', description: '每月书单', index: false } } }
  /** Full form save, not a generic file editor.
   * @type {object} */
  const form = { ...initial, seo, exclude: ['notes/skip*.md', 'blogs/2026/', 'links/**/book.md', 'assets/private/'] }
  expect((await request('PUT', form)).status).toBe(200)
  /** Reload independently to ensure persistence.
   * @type {object} */
  const saved = await load()
  expect(saved).toMatchObject({ seo, exclude: form.exclude })
  expect(await workspace.read('config/publish.yml')).toContain('# review')
  expect(await workspace.read('config/seo.yml')).toContain('# site')
  expect(await workspace.read('publish.txt')).toBeNull()
  expect(await (await request('POST', { revision: saved.revision }, '/preview')).json()).toMatchObject({
    data: { selected: ['notes/yes.md'], notes: 1, articles: 0, bookmarks: 0 },
  })
})

test('旧清单阻止预览，但不阻止手动迁移排除规则，也不在表单中暴露或改写清单', /** Never mistake an old workspace for an unrestricted new one.
 * @returns {Promise<void>} The owner must finish migration before preview can succeed.
 */ async () => {
  /** Isolated workspace using the real preview route.
   * @type {Awaited<ReturnType<typeof start>>} */
  const { workspace, request, load } = await start()
  await workspace.atomic('publish.txt', 'blogs/2026/06/legacy.md\n')
  /** Only YAML settings are editable during migration.
   * @type {object} */
  const form = await load()
  expect(form).not.toHaveProperty('manifest')
  expect((await request('PUT', { ...form, exclude: ['blogs/', 'links/'] })).status).toBe(200)
  expect(await workspace.read('publish.txt')).toBe('blogs/2026/06/legacy.md\n')
  /** A valid new blacklist alone does not authorize publication.
   * @type {Response} */
  const blocked = await request('POST', { revision: (await load()).revision }, '/preview')
  expect(blocked.status).toBe(400)
  expect((await blocked.json()).message).toContain('publish.txt')
})

test('旧主题许可仅在词典中唯一时补齐类型；重名必须指定分类或标签才能保存', /** Follow a real legacy file through review, rejection, and repair.
 * @returns {Promise<void>} Both overrides survive reloading and stale dictionary snapshots cannot save.
 */ async () => {
  /** Isolated settings client and the files an editor can change.
   * @type {Awaited<ReturnType<typeof start>>} */
  const { workspace, request, load } = await start()
  await workspace.atomic('config/taxonomy.yml', 'tags: [{name: 语言, slug: shared}]\n')
  await workspace.atomic('config/seo.yml', 'topics:\n  shared: {description: 语言手册, index: true}\n')
  /** Unambiguous old keys can be reviewed and saved without reentering fields.
   * @type {object} */
  const old = await load()
  expect(old.seo.topics).toEqual({ 'tags/shared': { description: '语言手册', index: true } })
  await workspace.atomic('config/taxonomy.yml', 'tags: [{name: 语言, slug: shared}]\ncategories: [{name: 开发, slug: shared}]\n')
  expect((await request('PUT', old)).status).toBe(409)
  /** A fresh form preserves the ambiguous original for an explicit choice.
   * @type {object} */
  const form = await load()
  expect(form.seo.topics.shared.description).toBe('语言手册')
  expect((await request('PUT', form)).status).toBe(400)
  expect(await load()).toEqual(form)
  form.seo.topics = {
    'categories/shared': { description: '开发分类', index: false },
    'tags/shared': { description: '语言手册', index: true },
  }
  expect((await request('PUT', form)).status).toBe(200)
  expect((await load()).seo.topics).toEqual(form.seo.topics)
})

test('损坏规则不等于空列表；无效或越权的输入不会改动任何文件', /** Invalid settings cannot broaden publication.
 * @returns {Promise<void>} The entire form is validated before any write.
 */ async () => {
  /** Actual files and privileged setting endpoint.
   * @type {Awaited<ReturnType<typeof start>>} */
  const { workspace, request, load } = await start()
  await workspace.atomic('notes/hidden.md', '# Hidden')
  await workspace.atomic('config/publish.yml', 'exclude: ["../bad"]\n')
  /** An unreadable list does not authorize the note.
   * @type {object} */
  const invalid = await load()
  expect(invalid.exclude).toBeNull()
  expect(await (await request('POST', { revision: invalid.revision }, '/preview')).json()).toMatchObject({ data: { selected: [], notes: 0 } })
  expect((await request('PUT', invalid)).status).toBe(400)
  await workspace.atomic('config/publish.yml', 'exclude: [hidden.md]\n')
  /** Even a valid SEO change should be rejected alongside an invalid rule.
   * @type {object} */
  const form = await load()
  for (/** One independently malformed submission.
   * @type {object} */ const change of [
    { exclude: ['../escape'] }, { manifest: 'blogs/2026/06/a.md\n' },
    { seo: { url: 'https://user:password@example.org/' } }, { seo: { index: 'false' } },
    { seo: { topics: { '../outside': { description: 'x', index: true } } } },
    { seo: { topics: { 'archive/reading': { description: 'x', index: true } } } },
    { seo: { topics: { 'tags/extra/reading': { description: 'x', index: true } } } },
    { seo: { topics: { 'tags/reading': { description: 'x', index: 'no' } } } },
    { seo: { url: 'https://example.org/%zz' } }, { path: '.env' },
  ]) {
    expect((await request('PUT', { ...form, seo: { ...form.seo, title: 'Not saved' }, ...change })).status).toBe(400)
    expect(await load()).toEqual(form)
  }
})

test('设置与发布文件任一外部修订都会阻止过期保存和预览，保留编辑器改动', /** Change only comments so comparisons must include raw bytes.
 * @returns {Promise<void>} Rejects stale combined edits before touching any file.
 */ async () => {
  /** Independent local editor and settings client.
   * @type {Awaited<ReturnType<typeof start>>} */
  const { workspace, request, load } = await start()
  for (/** All files that participate in the revision.
   * @type {string} */ const path of ['config/settings.yml', 'config/seo.yml', 'config/publish.yml', 'config/taxonomy.yml']) {
    /** Uncommitted form.
     * @type {object} */
    const form = await load()
    /** A legitimate out-of-band file edit.
     * @type {string} */
    const edited = `# editor\n${await workspace.read(path)}`
    await workspace.atomic(path, edited)
    expect((await request('POST', { revision: form.revision }, '/preview')).status).toBe(409)
    expect((await request('PUT', { ...form, exclude: ['**'], seo: { ...form.seo, title: 'Overwritten' } })).status).toBe(409)
    expect(await workspace.read(path)).toBe(edited)
    expect(await load()).toMatchObject({ seo: form.seo, exclude: form.exclude })
  }
})

test('明确重设损坏的排除规则后可再次预览，其他设置不会自动放行内容', /** Allow deliberate repair only.
 * @returns {Promise<void>} Explicitly replacing the invalid list applies the submitted exclusions.
 */ async () => {
  /** Broken manual edit before opening settings.
   * @type {Awaited<ReturnType<typeof start>>} */
  const { workspace, request, load } = await start()
  await workspace.atomic('config/publish.yml', 'exclude: [\n')
  await workspace.atomic('notes/a.md', '# public')
  await workspace.atomic('notes/b.md', '# private')
  /** No list can be inferred.
   * @type {object} */
  const form = await load()
  expect((await request('PUT', { ...form, exclude: [] })).status).toBe(400)
  expect((await request('PUT', { ...form, exclude: ['b.md'], replaceInvalid: true })).status).toBe(200)
  expect(await (await request('POST', { revision: (await load()).revision }, '/preview')).json()).toMatchObject({ data: { selected: ['notes/a.md'] } })
})
