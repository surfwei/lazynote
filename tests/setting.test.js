import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { createSettingApplication } from '../src/setting-api.js'
import { Workspace } from '../src/workspace.js'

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
  await writeFile(join(root, 'drafts/private.md'), 'PRIVATE_DRAFT')
  await writeFile(join(root, 'config/settings.yml'), 'home: notes\nsecret: PRIVATE_KEY\n')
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
  expect(result).toMatchObject({ code: 0, data: { root, counts: { notes: 1, drafts: 1, links: 0, blogs: 0 }, settings: { home: 'notes' } } })
  expect(JSON.stringify(result)).not.toContain('PRIVATE_')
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
  await writeFile(join(root, 'config/settings.yml'), 'home: blogs\n')
  expect((await save({ home: 'tags' })).status).toBe(409)
  expect(await (await fetch(url, { headers })).json()).toMatchObject({ data: { settings: { home: 'blogs' } } })
})
