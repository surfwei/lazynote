import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { createSettingApplication } from '../src/setting-api.js'
import { Workspace } from '../src/workspace.js'

test('设置可单独取消或重试并行读取，不取消保存，也不让旧读取覆盖已保存的外观', /** Exercise the same authenticated requests and pending controls as the settings shell.
 * @returns {Promise<void>} Checks that the original caller receives the retry result without remounting its form.
 */ async () => {
  /** Isolate both on-disk preferences and the listener capability.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-setting-reads-'))
  /** Use the same revision checks as the installed service.
   * @type {Workspace} */
  const workspace = new Workspace(root)
  await workspace.initialize()
  /** One authorized session.
   * @type {string} */
  const token = crypto.randomUUID()
  /** Keep the first prompt response in flight until the user retries.
   * @type {import('express').Express} */
  const app = createSettingApplication(workspace, token)
  /** Real loopback listener, independent of other tests.
   * @type {import('node:http').Server} */
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  vi.stubGlobal('location', new URL(`http://127.0.0.1:${server.address().port}/#token=${token}`))
  vi.stubGlobal('history', { replaceState: vi.fn() })
  try {
    /** Load the settings transport only after the browser origin is available.
     * @type {typeof import('../src/client/api/modules/setting.api.js')} */
    const { settingApi, pendingReads, savedSettings } = await import('../src/client/api/modules/setting.api.js')
    /** Start from a real revision and preserve the user's draft on cancellation.
     * @type {{revision:string}} */
    const { revision } = await settingApi('GET', 'settings')
    server.off('request', app)
    /** Hold one network response without changing any client code or clocks.
     * @type {Promise<unknown[]>} */
    const delayed = once(server, 'request')
    /** The form keeps waiting for the same promise, including across retries.
     * @type {Promise<object>} */
    const prompt = settingApi('GET', 'models/prompt')
    /** The stale response must not become a form error after the user retries.
     * @type {[unknown, import('node:http').ServerResponse]} */
    const [, stale] = await delayed
    server.on('request', app)
    /** Keep the three original callers attached while choosing the outcome of each read.
     * @type {Promise<PromiseSettledResult<object>[]>} */
    const operations = Promise.allSettled([
      settingApi('GET', 'settings'),
      prompt,
      settingApi('PUT', 'settings', { revision, settings: { theme: 'dark' } }),
    ])
    pendingReads.get('settings').cancel()
    pendingReads.get('models/prompt').retry()
    stale.writeHead(503).end()
    expect(await operations).toMatchObject([
      { status: 'rejected', reason: { message: '读取已取消。' } },
      { status: 'fulfilled', value: { prompt: expect.any(String) } },
      { status: 'fulfilled', value: { settings: { theme: 'dark' } } },
    ])
    expect(savedSettings.value.theme).toBe('dark')
    expect(pendingReads.size).toBe(0)
  }
  finally {
    vi.unstubAllGlobals()
    server.close()
    server.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  }
})
