import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import fs, { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { createSettingApplication } from '../src/setting-api.js'
import { readAiExclusions } from '../src/settings.js'
import { Workspace } from '../src/workspace.js'

vi.mock('node:fs/promises', /** Keep real disk I/O and allow an editor to run just after a write.
 * @param {Function} original Native filesystem module loader.
 * @returns {Promise<object>} Real filesystem with an interceptable write boundary.
 */ async (original) => {
  /** Unmodified filesystem calls, also available through the default import.
   * @type {typeof import('node:fs/promises')} */
  const native = await original()
  return { ...native, writeFile: vi.fn(native.writeFile) }
})

/** Finish an independent editor save while a replacement is staged, without timers.
 * @param {string} file Absolute destination.
 * @param {() => Promise<void>} edit Editor action.
 * @returns {void} Restore ordinary writes at test teardown.
 */
function duringSave(file, edit) {
  vi.mocked(writeFile).mockImplementation(/** Pause after the temporary sibling is durable to the reader.
   * @param {string} path File being written.
   * @param {string} data Actual save data.
   * @param {object} options File creation options.
   * @returns {Promise<void>} Both operations complete before installation resumes.
   */ async (path, data, options) => {
    await fs.writeFile(path, data, options)
    if (path.startsWith(`${file}.tmp-`))
      await edit()
  })
  onTestFinished(/** Remove the test-specific editor.
   * @returns {void} Other tests use normal disk writes.
   */ () => {
    vi.mocked(writeFile).mockReset()
  })
}

/** Run the actual management API without requiring browser assets.
 * @returns {Promise<{root:string,url:string,headers:Record<string,string>}>} Isolated workspace and its authenticated settings endpoint.
 */
async function startSetting() {
  /** Unique root and write lock for each test.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-setting-'))
  /** Use the documented init templates and actual path guards.
   * @type {Workspace} */
  const workspace = new Workspace(root)
  await workspace.initialize()
  /** This capability must only work for this listener.
   * @type {string} */
  const token = randomBytes(32).toString('hex')
  /** Ephemeral loopback listener.
   * @type {import('node:http').Server} */
  const server = createSettingApplication(workspace, token).listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(/** Release only this test's listener and workspace.
   * @returns {Promise<void>} Cleanup completion.
   */ async () => {
    server.close()
    server.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  })
  /** Address with the actual port for origin checks.
   * @type {string} */
  const origin = `http://127.0.0.1:${(/** @type {import('node:net').AddressInfo} */ (server.address())).port}`
  return { root, url: `${origin}/api/settings`, headers: { authorization: `Bearer ${token}`, origin, 'content-type': 'application/json' } }
}

test('设置只允许本实例的同源授权，统计不返回文稿或未知配置', /** Verify real authorization and safe workspace projection.
 * @returns {Promise<void>} Checks isolated tokens, cross-origin denial and live counts.
 */ async () => {
  /** A separate workspace cannot delegate its own credential.
   * @type {Awaited<ReturnType<typeof startSetting>>} */
  const other = await startSetting()
  /** Actual workspace containing private content.
   * @type {Awaited<ReturnType<typeof startSetting>>} */
  const { root, url, headers } = await startSetting()
  await writeFile(join(root, 'notes/private.md'), 'PRIVATE_BODY')
  await mkdir(join(root, 'drafts'), { recursive: true })
  await writeFile(join(root, 'drafts/private.md'), 'PRIVATE_DRAFT')
  await writeFile(join(root, 'config/settings.yml'), 'home: notes\nsecret: PRIVATE_KEY\nai:\n  exclude: [notes/PRIVATE_PATH/]\n')
  expect((await fetch(url)).status).toBe(401)
  expect((await fetch(url, { headers: { authorization: other.headers.authorization } })).status).toBe(401)
  expect((await fetch(url, { headers: { ...headers, origin: other.headers.origin } })).status).toBe(403)
  expect((await fetch(url, { headers: { ...headers, 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
  /** Only selected settings and counts may cross the management boundary.
   * @type {Response} */
  const response = await fetch(url, { headers })
  expect(response.headers.get('cache-control')).toBe('no-store')
  /** The same envelope as other local APIs.
   * @type {object} */
  const result = await response.json()
  expect(result).toMatchObject({ code: 0, data: { root, settings: { home: 'notes' } } })
  expect(result.data.counts).toEqual({ notes: 1, links: 0 })
  expect(JSON.stringify(result)).not.toContain('PRIVATE_')
})

test.each([
  'ai: null',
  'ai: {exclude: notes/}',
  'ai: {excluded: [notes/]}',
  'ai: {exclude: [notes/../links/]}',
  'ai: {exclude: [notes//secret]}',
  'ai: {exclude: [null]}',
  'ai: {exclude: [notes/*]}',
  'policy: &p [notes/]\nai: {exclude: *p}',
])('无效 AI 权限不能隐式允许发送文稿：%s', /** A malformed exclusion must never silently produce an empty list.
 * @param {string} config Unsafe policy.
 * @returns {Promise<void>} Only a sanitized configuration diagnostic is exposed.
 */ async (config) => {
  /** An isolated workspace with an intentionally invalid policy.
   * @type {Awaited<ReturnType<typeof startSetting>>} */
  const { root } = await startSetting()
  await writeFile(join(root, 'config/settings.yml'), config)
  await expect(readAiExclusions(new Workspace(root))).rejects.toThrow(/config\/settings\.yml/)
})

test('设置按修订保存，拒绝冲突、未知字段和任意路径', /** Simulate a concurrent direct edit after loading the form.
 * @returns {Promise<void>} Neither editor overwrites the other one.
 */ async () => {
  /** Isolated settings endpoint.
   * @type {Awaited<ReturnType<typeof startSetting>>} */
  const { root, url, headers } = await startSetting()
  /** Current form revision.
   * @type {{data:{revision:string}}} */
  const { data } = await (await fetch(url, { headers })).json()
  /** Submit a partial form using the original revision.
   * @param {object} settings Form fields.
   * @param {string} [endpoint] Override for testing route denial.
   * @returns {Promise<Response>} Server result.
   */
  function save(settings, endpoint = url) {
    return fetch(endpoint, { method: 'PUT', headers, body: JSON.stringify({ revision: data.revision, settings }) })
  }
  expect((await save({ home: 'other' })).status).toBe(400)
  expect((await save({ path: '.env' })).status).toBe(400)
  expect((await save({ home: 'notes' }, `${url}/file`)).status).toBe(404)
  expect(await (await save({ home: 'notes' })).json()).toMatchObject({ data: { settings: { home: 'notes' } } })
  await writeFile(join(root, 'config/settings.yml'), 'home: links\n')
  expect((await save({ home: 'tags' })).status).toBe(409)
  expect(await (await fetch(url, { headers })).json()).toMatchObject({ data: { settings: { home: 'links' } } })
})

test.each([
  ['settings', 'config/settings.yml', { settings: { home: 'notes' } }],
  ['models', 'config/models.yml', { profiles: { models: [] } }],
  ['models/prompt', 'config/prompts/taxonomy.md', { prompt: '优先使用规范名称' }],
  ['taxonomy', 'config/taxonomy.yml', { taxonomy: { threshold: 5 } }],
])('%s 保存过程中直接修改文件，保留外部修订并提示重载', /** Editor changes after validation must still win.
 * @param {string} route Protected endpoint.
 * @param {string} path Independent file.
 * @param {object} changes Valid form submission.
 * @returns {Promise<void>} Exact disk bytes remain the editor's.
 */ async (route, path, changes) => {
  /** Authenticated client in a private workspace.
   * @type {Awaited<ReturnType<typeof startSetting>>} */
  const { root, url, headers } = await startSetting()
  /** Real settings form and current revision.
   * @type {URL} */
  const endpoint = new URL(route, url)
  /** Revision captured before the save.
   * @type {object} */
  const { data } = await (await fetch(endpoint, { headers })).json()
  /** Only a comment changes; parsing the same fields is insufficient.
   * @type {string} */
  const file = join(root, path)
  /** Exact new editor text.
   * @type {string} */
  const edited = `# 编辑器\r\n${await readFile(file, 'utf8')}`
  duringSave(file, /** Write independently of the workspace lock.
   * @returns {Promise<void>} Editor save.
   */ () => fs.writeFile(file, edited))
  /** Submit through the protected HTTP endpoint.
   * @type {Response} */
  const response = await fetch(endpoint, { headers, method: 'PUT', body: JSON.stringify({ revision: data.revision, ...changes }) })
  expect(response.status).toBe(409)
  expect((await response.json()).message).toContain('重新载入')
  expect(await readFile(file, 'utf8')).toBe(edited)
})

test('保存排除规则时发生冲突，保留编辑器改动并恢复站点设置', /** An editor changes the destination of the last staged replacement.
 * @returns {Promise<void>} Only the service's own unmodified changes are rolled back.
 */ async () => {
  /** Real two-file save in an isolated workspace.
   * @type {Awaited<ReturnType<typeof startSetting>>} */
  const { root, url, headers } = await startSetting()
  /** One revision covers both editable files and related preferences.
   * @type {URL} */
  const endpoint = new URL('publish', url)
  /** Original settings.
   * @type {object} */
  const { data } = await (await fetch(endpoint, { headers })).json()
  /** Installation of this file should be undone on conflict.
   * @type {string} */
  const seo = await readFile(join(root, 'config/seo.yml'), 'utf8')
  /** Editor-owned rules.
   * @type {string} */
  const rules = join(root, 'config/publish.yml')
  duringSave(rules, /** Change the rules before the staged replacement is installed.
   * @returns {Promise<void>} Complete independent write.
   */ () => fs.writeFile(rules, 'exclude: [private/]\n'))
  /** Every submitted field differs from the original.
   * @type {object} */
  const body = { ...data, seo: { ...data.seo, title: '站点' }, exclude: ['notes/'] }
  expect((await fetch(endpoint, { headers, method: 'PUT', body: JSON.stringify(body) })).status).toBe(409)
  expect(await readFile(rules, 'utf8')).toBe('exclude: [private/]\n')
  expect(await readFile(join(root, 'config/seo.yml'), 'utf8')).toBe(seo)
})

test('发布回滚不能删除解码后相同但字节不同的新文件', /** Simulate an editor writing non-UTF-8 bytes to a newly created SEO file.
 * @returns {Promise<void>} A failed multi-file save does not unlink another writer's bytes.
 */ async () => {
  /** Older workspace without SEO configuration.
   * @type {Awaited<ReturnType<typeof startSetting>>} */
  const { root, url, headers } = await startSetting()
  /** Missing at the approved revision.
   * @type {string} */
  const seo = join(root, 'config/seo.yml')
  await rm(seo)
  /** Protected publication endpoint.
   * @type {URL} */
  const endpoint = new URL('publish', url)
  /** Protected publication form.
   * @type {object} */
  const { data } = await (await fetch(endpoint, { headers })).json()
  /** Exact external edit, not its lossy UTF-8 projection.
   * @type {Buffer} */
  let edited
  /** Trigger a conflict on the last file.
   * @type {string} */
  const rules = join(root, 'config/publish.yml')
  duringSave(rules, /** A malformed byte decodes to the same replacement character.
   * @returns {Promise<void>} Both files now belong to the editor.
   */ async () => {
    edited = Buffer.from((await readFile(seo, 'utf8')).replace('\uFFFD', '\xFF'), 'latin1')
    await fs.writeFile(seo, edited)
    await fs.writeFile(rules, 'exclude: [private/]\n')
  })
  /** Use ASCII elsewhere so only the replacement character's encoding changes.
   * @type {object} */
  const body = { ...data, seo: { ...data.seo, title: '\uFFFD' }, exclude: ['links/'] }
  expect((await fetch(endpoint, { headers, method: 'PUT', body: JSON.stringify(body) })).status).toBe(409)
  expect(await readFile(seo)).toEqual(edited)
  expect(await readFile(rules, 'utf8')).toBe('exclude: [private/]\n')
})
