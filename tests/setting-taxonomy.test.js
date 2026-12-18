import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { createSettingApplication } from '../src/setting-api.js'
import { Workspace } from '../src/workspace.js'

/** Hand-written configuration with one confirmed alias.
 * @type {string} */
const original = '# 保留说明\ntags:\n  - {name: JavaScript, slug: js, aliases: [JS], description: 语言}\ndisabled: [禁用]\n'
/** One unsynced source with a repeated reference and a possible synonym.
 * @type {string} */
const note = '---\ntags: [JS, JavaScript, Java-Script, 禁用]\n---\nPRIVATE_BODY'

/** Exercise only the actual loopback management service and a fresh local workspace.
 * @returns {Promise<{workspace:Workspace,url:string,request:Function}>} Authenticated operations and editable files.
 */
async function start() {
  /** Unique content root and write lock.
   * @type {Workspace} */
  const workspace = new Workspace(await mkdtemp(join(tmpdir(), 'lazynote-rules-')))
  await workspace.initialize()
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), original)
  await writeFile(join(workspace.root, 'notes/a.md'), note)
  /** Per-listener capability.
   * @type {string} */
  const token = randomBytes(32).toString('hex')
  /** Bind an ephemeral port for this test only.
   * @type {import('node:http').Server} */
  const server = createSettingApplication(workspace, token).listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(/** Release this isolated fixture.
   * @returns {Promise<void>} Cleanup completion.
   */ async () => {
    server.close()
    server.closeAllConnections()
    await rm(workspace.root, { recursive: true, force: true })
  })
  /** Listener-specific API prefix.
   * @type {string} */
  const url = `http://127.0.0.1:${server.address().port}/api/taxonomy`
  /** Send a settings form with its listener capability.
   * @param {string} [method] Operation method.
   * @param {object} [body] Submitted form.
   * @param {string} [suffix] Batch operation endpoint.
   * @returns {Promise<object>} Management API envelope.
   */
  async function request(method = 'GET', body, suffix = '') {
    return (await fetch(url + suffix, {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    })).json()
  }
  return { workspace, url, request }
}

test('设置仅向授权用户展示按记录去重的正式、候选和禁用标签，不泄漏正文', /** No sync or promotion on read.
 * @returns {Promise<void>} Same counts as the command report.
 */ async () => {
  /** Management listener with a live note.
   * @type {Awaited<ReturnType<typeof start>>} */
  const { workspace, url, request } = await start()
  expect((await fetch(url)).status).toBe(401)
  /** Form configuration and usage report share a revision.
   * @type {object} */
  const { data } = await request()
  expect(data.usage).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'JavaScript', status: 'formal', aliases: ['JS'], count: 1 }),
    expect.objectContaining({ name: 'Java-Script', status: 'pending', count: 1 }),
    expect.objectContaining({ name: '禁用', status: 'disabled', sources: ['notes/a.md'] }),
  ]))
  expect(JSON.stringify(data)).not.toContain('PRIVATE_BODY')
  expect(await workspace.read('config/taxonomy.yml')).toBe(original)
})

test('设置保存校验标签、别名与门槛，保留旧版本并拒绝外部冲突', /** Only configuration is saved; even eligible candidates await sync.
 * @returns {Promise<void>} File changes are validated, protected and immediately visible.
 */ async () => {
  /** Live configuration and revision.
   * @type {Awaited<ReturnType<typeof start>>} */
  const { workspace, request } = await start()
  /** Submitted changes must match this complete revision.
   * @type {object} */
  const { data } = await request()
  /** Allow only validated taxonomy edits.
   * @param {object} taxonomy Edited groups.
   * @returns {Promise<object>} Save result.
   */
  function save(taxonomy) {
    return request('PUT', { revision: data.revision, taxonomy })
  }
  /** Alias validation must span original and newly added terms.
   * @type {import('../src/taxonomy.js').Term} */
  const term = { name: '前端', slug: 'web', aliases: ['Frontend'] }
  expect((await save({ tags: [...data.taxonomy.tags, { ...term, aliases: ['js'] }] })).code).toBe(400)
  expect((await save({ tags: [{ ...term, children: [] }] })).code).toBe(400)
  expect((await save({ disabled: ['js'] })).code).toBe(400)
  expect((await save({ threshold: 0 })).code).toBe(400)
  expect((await save({ path: '.env' })).code).toBe(400)
  expect(await workspace.read('config/taxonomy.yml')).toBe(original)
  expect((await save({ tags: [...data.taxonomy.tags, term], threshold: 1, disabled: ['禁用', '旧词'] })).code).toBe(0)
  expect((await request()).data.taxonomy).toEqual({
    threshold: 1, disabled: ['禁用', '旧词'], tags: [{ name: 'JavaScript', slug: 'js', aliases: ['JS'], description: '语言' }, term],
  })
  expect(await workspace.read('config/taxonomy.yml')).toContain('# 保留说明')
  expect(await readdir(join(workspace.root, '.lazynote/history'))).toContain('taxonomy')
  expect(await workspace.read('notes/a.md')).toBe(note)
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), `# 编辑器修改\n${original}`)
  expect((await save({ threshold: 4 })).code).toBe(409)
  expect(await workspace.read('config/taxonomy.yml')).toBe(`# 编辑器修改\n${original}`)
})

test('设置改名先预览，确认时重查文稿修订，成功后保留词典和原文历史', /** A cancelled preview and stale confirmation must leave no edits.
 * @returns {Promise<void>} Conflicts require fresh evidence; only confirmed changes are written.
 */ async () => {
  /** Fixture with a canonical name, an alias and a similar candidate.
   * @type {Awaited<ReturnType<typeof start>>} */
  const { workspace, request, url } = await start()
  /** Keep suggestions out of deterministic edits.
   * @type {object} */
  const normalize = await request('POST', { action: 'normalize' }, '/preview')
  expect(normalize.data).toMatchObject({
    suggestions: [{ from: 'Java-Script', to: 'JavaScript' }],
    changes: [{ path: 'notes/a.md', after: ['JavaScript', 'Java-Script', '禁用'] }],
  })
  /** Explicit new spelling, not a merge.
   * @type {object} */
  const rename = { action: 'rename', from: 'JavaScript', to: '脚本语言' }
  /** The author may cancel by taking no action.
   * @type {object} */
  const { data } = await request('POST', rename, '/preview')
  expect(data.dictionary).toMatchObject({ to: '脚本语言', slug: 'js', aliases: ['JS', 'JavaScript'] })
  expect(JSON.stringify(data)).not.toContain('PRIVATE_BODY')
  expect(await workspace.read('notes/a.md')).toBe(note)
  expect(await workspace.read('config/taxonomy.yml')).toBe(original)
  expect(await readdir(join(workspace.root, '.lazynote/history'))).toEqual([])
  /** A preview token alone cannot authorize the request.
   * @type {object} */
  const apply = { ...rename, revision: data.revision }
  expect((await fetch(`${url}/apply`, { method: 'POST', body: JSON.stringify(apply) })).status).toBe(401)
  await writeFile(join(workspace.root, 'notes/a.md'), `${note} 编辑器修改`)
  expect((await request('POST', apply, '/apply')).code).toBe(409)
  expect(await workspace.read('config/taxonomy.yml')).toBe(original)
  /** Re-preview includes the changed source revision.
   * @type {object} */
  const fresh = await request('POST', rename, '/preview')
  expect((await request('POST', { ...rename, revision: fresh.data.revision }, '/apply')).code).toBe(0)
  expect(await workspace.read('notes/a.md')).toContain('脚本语言')
  expect(await workspace.read('notes/a.md')).toContain('PRIVATE_BODY 编辑器修改')
  expect((await request()).data.taxonomy.tags).toMatchObject([{ name: '脚本语言', slug: 'js' }])
  expect(await readdir(join(workspace.root, '.lazynote/history'))).toHaveLength(2)
})
