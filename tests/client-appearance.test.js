import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseHTML } from 'linkedom'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { expect, test, vi } from 'vitest'
import { createApplication } from '../src/api.js'
import { createSettingApplication } from '../src/setting-api.js'
import { client } from '../src/client/api/client.js'
import { loadPreferences, preferences } from '../src/client/preferences.js'
import { useLocalView } from '../src/client/stores/local-view.js'
import { displayDate, useWorkspace } from '../src/client/stores/workspace.js'
import { Workspace } from '../src/workspace.js'

test('浏览器只按工作区恢复用户更改的外观与列表偏好，不保存筛选和专注模式', /** Reopen a shared origin after changing workspace defaults and switching libraries.
 * @returns {Promise<void>} Persistence flushes with Vue watchers.
 */ async () => {
  /** Shared browser storage for two independent file roots.
   * @type {Map<string,string>} */
  const storage = new Map()
  vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) })
  try {
    preferences.value = { workspaceId: 'one', theme: 'dark', fontSize: 16, lineWidth: 760, density: 'compact' }
    /** One browsing session with local changes and a sensitive query.
     * @type {ReturnType<typeof createPinia>} */
    const first = createPinia()
    /** Display state and filter state are deliberately separate.
     * @type {ReturnType<typeof useWorkspace>} */
    const list = useWorkspace(first)
    list.nav = 'link'
    list.listView = 'cards'
    list.sort = 'title-asc'
    list.query = 'private query'
    useLocalView(first).collapsed = true
    useLocalView(first).focus = true
    useLocalView(first).fontSize = 22
    await nextTick()
    expect([...storage.values()].join()).not.toContain('private query')
    preferences.value = { ...preferences.value, theme: 'light' }
    /** Fresh application on the same workspace.
     * @type {ReturnType<typeof createPinia>} */
    const reopened = createPinia()
    useWorkspace(reopened).nav = 'link'
    expect(useWorkspace(reopened)).toMatchObject({ query: '', listView: 'cards', sort: 'title-asc' })
    expect(useLocalView(reopened)).toMatchObject({ focus: false, collapsed: true, fontSize: 22, theme: 'light' })
    preferences.value = { ...preferences.value, workspaceId: 'two' }
    expect(useLocalView(createPinia())).toMatchObject({ collapsed: false, fontSize: 16, theme: 'light' })
  }
  finally {
    preferences.value = null
    vi.unstubAllGlobals()
  }
})

test('本机阅读入口把工作区外观应用到文档，重开时跟随更新后的系统设置', /** Exercise the actual reader projection and the document contract consumed by Carbon.
 * @returns {Promise<void>} Checks that prior overrides do not survive a new preference load.
 */ async () => {
  /** Never use the caller’s preferences or port.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-appearance-'))
  /** One live read-only workspace, as on a directly opened article route.
   * @type {Workspace} */
  const workspace = new Workspace(root)
  await workspace.initialize()
  /** Serve real local preferences without building the browser bundle.
   * @type {import('node:http').Server} */
  const server = createApplication(workspace).listen(0, '127.0.0.1')
  await once(server, 'listening')
  /** Restore the shared transport after this isolated exercise.
   * @type {string|undefined} */
  const base = client.defaults.baseURL
  /** The reader receives no setting capability or browser credentials.
   * @type {Document} */
  const { document } = parseHTML('<html><body></body></html>')
  vi.stubGlobal('document', document)
  vi.stubGlobal('sessionStorage', { getItem: vi.fn().mockReturnValue(null) })
  try {
    client.defaults.baseURL = `http://127.0.0.1:${(/** @type {import('node:net').AddressInfo} */ (server.address())).port}/api`
    /** User-editable settings, not a copy of the application defaults.
     * @type {string} */
    const file = join(root, 'config/settings.yml')
    await writeFile(file, 'theme: dark\ndensity: compact\nfontSize: 24\nlineWidth: 980\nlanguage: en-US\n')
    await loadPreferences()
    expect(document.documentElement.lang).toBe('en-US')
    expect(displayDate('2026-12-28', 'Pacific/Honolulu')).toBe('12/28/2026')
    expect(displayDate('2026-12-28T01:00:00Z', 'Pacific/Honolulu')).toBe('12/27/2026')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.density).toBe('compact')
    expect(document.documentElement.style.getPropertyValue('--reading-size')).toBe('1.5rem')
    expect(document.documentElement.style.getPropertyValue('--reading-width')).toBe('980px')
    await writeFile(file, 'theme: light\ndensity: comfortable\nfontSize: 16\nlineWidth: 420\n')
    await loadPreferences()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.lang).toBe('zh-CN')
    expect(displayDate('2026-12-28', 'Pacific/Honolulu')).toBe('2026.12.28')
    expect(document.documentElement.dataset.density).toBe('comfortable')
    expect(document.documentElement.style.getPropertyValue('--reading-size')).toBe('1rem')
    expect(document.documentElement.style.getPropertyValue('--reading-width')).toBe('420px')
    await writeFile(file, 'theme: system\n')
    await loadPreferences()
    expect(document.documentElement.dataset.theme).toBe('system')
  }
  finally {
    client.defaults.baseURL = base
    preferences.value = null
    vi.unstubAllGlobals()
    server.close()
    server.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  }
})

test('设置中心只采用已读取或已保存的外观，无效输入与过期修订不会覆盖配置', /** Use a real protected settings endpoint in place of a browser origin.
 * @returns {Promise<void>} Covers first load, validation, conflict and reopening.
 */ async () => {
  /** Isolate the file, server and authorization.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-appearance-setting-'))
  /** Workspace independent of the reader test.
   * @type {Workspace} */
  const workspace = new Workspace(root)
  await workspace.initialize()
  /** Bind a temporary capability to this test only.
   * @type {string} */
  const token = crypto.randomUUID()
  /** Loopback management origin.
   * @type {import('node:http').Server} */
  const server = createSettingApplication(workspace, token).listen(0, '127.0.0.1')
  await once(server, 'listening')
  /** Resolve same-origin calls as in a browser while still using the real transport.
   * @type {URL} */
  const address = new URL(`http://127.0.0.1:${(/** @type {import('node:net').AddressInfo} */ (server.address())).port}/#token=${token}`)
  vi.stubGlobal('location', address)
  vi.stubGlobal('history', { replaceState: vi.fn() })
  try {
    /** Load after the listener capability is available.
     * @type {typeof import('../src/client/api/modules/setting.api.js')} */
    const { settingApi, savedSettings } = await import('../src/client/api/modules/setting.api.js')
    await writeFile(join(root, 'config/settings.yml'), 'theme: light\nhome: notes\n')
    /** Use the same revision for invalid writes, valid submission and a stale resubmission.
     * @type {{revision:string}} */
    const { revision } = await settingApi('GET', 'settings')
    expect(savedSettings.value.theme).toBe('light')
    for (/** Each field must be rejected independently.
     * @type {object} */ const settings of [{ theme: 'automatic' }, { fontSize: 11 }, { lineWidth: 1601 }, { density: 'small' }])
      await expect(settingApi('PUT', 'settings', { revision, settings })).rejects.toMatchObject({ status: 400 })
    /** The appearance tab cannot replace settings owned by another tab.
     * @type {import('../src/client/appearance.js').Appearance} */
    const settings = { theme: 'dark', density: 'compact', fontSize: 32, lineWidth: 320 }
    await settingApi('PUT', 'settings', { revision, settings })
    await expect(settingApi('PUT', 'settings', { revision, settings: { theme: 'system' } })).rejects.toMatchObject({ status: 409 })
    expect(savedSettings.value).toMatchObject(settings)
    expect((await settingApi('GET', 'settings')).settings).toMatchObject({ ...settings, home: 'notes' })
  }
  finally {
    vi.unstubAllGlobals()
    server.close()
    server.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  }
})
