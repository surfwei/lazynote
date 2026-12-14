import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createSettingApplication } from '../src/setting-api.js'
import { Workspace } from '../src/workspace.js'

/** Isolated initialized root, never the developer's content.
 * @type {Workspace} */
let workspace
beforeEach(/** Use actual files and workspace ownership rules.
 * @returns {Promise<void>} Ready to load.
 */ async () => {
  workspace = new Workspace(await mkdtemp(join(tmpdir(), 'lazynote-health-')))
  await workspace.initialize()
})
afterEach(/** Remove this scenario only.
 * @returns {Promise<void>} Cleanup completion.
 */ async () => {
  await rm(workspace.root, { force: true, recursive: true })
})

test('check 只读检查实时内容、词典、附件与索引，忽略代码和外部图片', /** Check actual CLI evidence without indexing untracked files.
 * @returns {Promise<void>} Changes nothing, not even a repair receipt.
 */ async () => {
  /** Same prose in two documents with different metadata.
   * @type {string} */
  const prose = 'PRIVATE_BODY\n![图][photo]\n\n[photo]: ../assets/lost.png\n\n`![图](code.png)`\n![外部](https://example.org/web.png)'
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), 'tags: [{name: 可以闲置, slug: unused}, {name: JavaScript, slug: js, aliases: [JS]}]\n')
  await writeFile(join(workspace.root, 'notes/a.md'), `---\ntags: [JS]\n---\n${prose}`)
  await writeFile(join(workspace.root, 'drafts/b.md'), prose)
  /** Check even for hidden state writes.
   * @type {string[]} */
  const before = await readdir(join(workspace.root, '.lazynote'), { recursive: true })
  /** Real command, no model credentials or network required.
   * @type {{stdout:string}} */
  const { stdout } = await promisify(execFile)(fileURLToPath(new URL('../src/cli.js', import.meta.url)), ['check'], {
    cwd: workspace.root, env: { ...process.env, LAZYNOTE_ROOT: workspace.root }, encoding: 'utf8',
  })
  expect(stdout).toMatch(/未分类.*notes\/a.md/)
  expect(stdout).toMatch(/缺失标签.*drafts\/b.md/)
  expect(stdout).toMatch(/标签待更新.*notes\/a.md/)
  expect(stdout).toMatch(/疑似重复.*a.md.*b.md|疑似重复.*b.md.*a.md/)
  expect(stdout).toMatch(/未使用.*可以闲置/)
  expect(stdout).toMatch(/附件.*lost.png/)
  expect(stdout).toMatch(/索引不一致.*notes\/a.md/)
  expect(stdout).not.toMatch(/PRIVATE_BODY|code.png|web.png|JavaScript/)
  expect(await readdir(join(workspace.root, '.lazynote'), { recursive: true })).toEqual(before)
})

/** Use the real protected service; no built assets needed.
 * @returns {Promise<Function>} Authenticated requests with optional JSON body.
 */
async function client() {
  /** One listener, one capability.
   * @type {string} */
  const token = randomUUID()
  /** Real per-test server.
   * @type {import('node:http').Server} */
  const server = createSettingApplication(workspace, token).listen(0, '127.0.0.1')
  await once(server, 'listening')
  /** Bound origin, including its ephemeral port.
   * @type {string} */
  const origin = `http://127.0.0.1:${server.address().port}`
  return Object.assign(/** Request only this test's management endpoints.
   * @param {string} route Health operation.
   * @param {object} [payload] POST payload, omitted for GET.
   * @param {boolean} [authorized] Whether to send the listener capability.
   * @returns {Promise<object>} Management envelope.
   */ async (route, payload, authorized = true) => {
    /** Actual JSON envelope, including HTTP errors.
     * @type {Response} */
    const response = await fetch(`${origin}/api/${route}`, {
      headers: { authorization: authorized ? `Bearer ${token}` : '', 'Content-Type': 'application/json' },
      method: payload ? 'POST' : 'GET', body: JSON.stringify(payload),
    })
    return response.json()
  }, { close: /** Release connections even on assertion failures.
   * @returns {void} Listener is no longer available.
   */ () => { server.close(); server.closeAllConnections() } })
}

test('索引修复仅限授权预览范围，拒绝源文件和索引并发修改，成功后重新检查', /** Review changed, removed, new and archived records together.
 * @returns {Promise<void>} One guarded update without changing Markdown.
 */ async () => {
  await writeFile(join(workspace.root, 'notes/old.md'), 'PRIVATE_OLD')
  await writeFile(join(workspace.root, 'notes/gone.md'), '已移除')
  await writeFile(join(workspace.root, 'drafts/post.md'), '旧博客')
  await workspace.syncDocuments()
  await workspace.blog('drafts/post.md')
  /** Use the real generated archive and preserve its ownership.
   * @type {string} */
  const blog = Object.values((await workspace.state()).records).find(/** Locate the blog by its stable owner.
   * @param {import('../src/shared.js').StoredRecord} record Record to select.
   * @returns {boolean} Already archived.
   */ record => Boolean(record.archivePath)).archivePath
  /** A manual edit, not a generated rewrite.
   * @type {string} */
  const edited = (await workspace.read(blog)).replace('旧博客', '新博客')
  await writeFile(join(workspace.root, blog), edited)
  await rm(join(workspace.root, 'notes/gone.md'))
  await writeFile(join(workspace.root, 'notes/new.md'), '新增')
  await writeFile(join(workspace.root, 'notes/old.md'), '编辑中')
  /** Capture the raw persisted index, not the live reading view.
   * @type {string} */
  const original = await workspace.read('.lazynote/state.json')
  /** Real service.
   * @type {Function} */
  const api = await client()
  try {
    expect((await api('health', undefined, false)).code).toBe(401)
    expect((await api('health/repair', {}, false)).code).toBe(401)
    expect((await api('health/repair', {})).code).toBe(400)
    /** Preview is read-only and can simply be discarded.
     * @type {object} */
    const { data } = await api('health/preview', {})
    expect(data.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'notes/gone.md', detail: expect.stringContaining('移除') }),
      expect.objectContaining({ path: 'notes/new.md', detail: '新增' }),
      expect.objectContaining({ path: blog, detail: '更新' }),
    ]))
    expect(JSON.stringify(data)).not.toMatch(/PRIVATE_|新博客/)
    expect(await workspace.read('.lazynote/state.json')).toBe(original)
    await writeFile(join(workspace.root, 'notes/old.md'), 'PRIVATE_NEW')
    expect((await api('health/repair', { revision: data.revision })).code).toBe(409)
    expect(await workspace.read('.lazynote/state.json')).toBe(original)
    /** Index-only revision changes must also invalidate confirmation.
     * @type {object} */
    const preview = await api('health/preview', {})
    await writeFile(join(workspace.root, '.lazynote/state.json'), `${original}\n`)
    expect((await api('health/repair', { revision: preview.data.revision })).code).toBe(409)
    expect(await workspace.read('.lazynote/state.json')).toBe(`${original}\n`)
    /** Accept just the current preview.
     * @type {string} */
    const { revision } = (await api('health/preview', {})).data
    /** Should retain only non-index findings.
     * @type {object} */
    const result = await api('health/repair', { revision })
    expect(result).toMatchObject({ code: 0, data: { checked: 3 } })
    expect(JSON.stringify(result)).not.toMatch(/索引不一致|PRIVATE_/)
    expect((await api('health/preview', {})).data.changes).toEqual([])
    expect(await workspace.read(blog)).toBe(edited)
    expect(await workspace.read('notes/old.md')).toBe('PRIVATE_NEW')
    expect(await workspace.read('.lazynote/state.json')).toContain('PRIVATE_NEW')
    expect(await workspace.read('.lazynote/state.json')).not.toMatch(/已移除|旧博客|PRIVATE_OLD/)
  }
  finally {
    api.close()
  }
})

test('历史按文稿和修订读取；拒绝穿越、符号链接和已被篡改的历史', /** Removed sources retain authenticated immutable history.
 * @returns {Promise<void>} Never disclose unrelated files or read their contents by path.
 */ async () => {
  await writeFile(join(workspace.root, 'notes/lost.md'), '历史内容')
  await workspace.syncDocuments()
  await rm(join(workspace.root, 'notes/lost.md'))
  /** Isolated listener.
   * @type {Function} */
  const api = await client()
  try {
    /** The previous indexed content survives removal.
     * @type {string} */
    const { revision } = (await api('health/preview', {})).data
    expect((await api('health/repair', { revision })).code).toBe(0)
    expect((await api('history', undefined, false)).code).toBe(401)
    /** Listings must not bulk-return the entire history.
     * @type {object} */
    const result = await api('history')
    expect(JSON.stringify(result)).not.toContain('历史内容')
    expect(result.data.entries).toHaveLength(1)
    /** Select only a concrete immutable revision.
     * @type {{id:string,digest:string}} */
    const { id, digest } = result.data.entries[0]
    expect((await api('history/read', { id, digest })).data.content).toBe('历史内容')
    expect((await api('history/read', { id: '../../.env', digest })).code).toBe(400)
    expect((await api('history/read', { id, digest: '../../.env' })).code).toBe(400)
    /** Tampering invalidates the digest.
     * @type {string} */
    const path = join(workspace.root, '.lazynote/history', id, `${digest}.md`)
    await writeFile(path, 'PRIVATE_OVERWRITE')
    expect((await api('history/read', { id, digest })).code).toBe(409)
    await rm(path)
    await symlink(join(workspace.root, '.env'), path)
    expect((await api('history/read', { id, digest })).code).toBe(400)
    expect((await api('history')).data.entries).toEqual([])
  }
  finally {
    api.close()
  }
})

test('未登记的归档不得自动认领，损坏的索引也不得被空索引覆盖', /** Unowned archives need evidence and manual recovery.
 * @returns {Promise<void>} A damaged index never authorizes owner replacement.
 */ async () => {
  await writeFile(join(workspace.root, 'drafts/lost.md'), '旧博客')
  await workspace.blog('drafts/lost.md')
  await rm(join(workspace.root, '.lazynote/state.json'))
  /** No index entry remains to prove ownership.
   * @type {Function} */
  const api = await client()
  try {
    expect((await api('health')).data.issues).toContainEqual(expect.objectContaining({
      kind: '索引冲突', path: expect.stringMatching(/blogs\/.*lost\.md/),
    }))
    expect((await api('health/preview', {})).code).toBe(409)
    expect(await workspace.read('.lazynote/state.json')).toBeNull()
    await writeFile(join(workspace.root, '.lazynote/state.json'), '{broken')
    expect((await api('health')).data.issues).toContainEqual(expect.objectContaining({
      kind: '索引冲突', path: '.lazynote/state.json',
    }))
    expect((await api('health/preview', {})).code).toBe(409)
    expect(await workspace.read('.lazynote/state.json')).toBe('{broken')
    expect((await api('history')).data.entries).toHaveLength(1)
  }
  finally {
    api.close()
  }
})
