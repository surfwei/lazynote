import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseHTML } from 'linkedom'
import { expect, test, vi } from 'vitest'

/** Unpacked extension identity supplied by Chrome, not part of the request body.
 * @type {string} */
const id = 'abcdefghijklmnopabcdefghijklmnop'
/** Exact origin allowed to open this host.
 * @type {string} */
const origin = `chrome-extension://${id}/`
/** Executable Bun used by source and npm installations.
 * @type {string} */
const bun = Bun.which('bun')

/** Register the host only under a disposable home, with a different inherited CLI destination.
 * @param {import('vitest').TestContext} context Test cleanup scope.
 * @returns {{first:string,second:string,home:string,send:Function}} Native message transport and isolated content paths.
 */
function install(context) {
  /** Independent Chrome profile directory and content root.
   * @type {string} */
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'lazynote-chrome-')))
  context.onTestFinished(/** Remove only the test's private workspace and host registration.
   * @returns {void} */ () => rmSync(home, { recursive: true, force: true }))
  /** Run the actual installer and CLI without any real user configuration.
   * @type {NodeJS.ProcessEnv} */
  const env = { PATH: process.env.PATH, HOME: home, LAZYNOTE_ROOT: home }
  /** Two separate candidate destinations, including special characters in a path.
   * @type {string[]} */
  const [first, second] = [join(home, 'first'), join(home, "作者's notes $HOME")]
  for (/** Explicit workspace to initialize.
   * @type {string} */ const root of [first, second]) {
    expect(spawnSync(bun, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), 'init'], {
      env: { ...env, LAZYNOTE_ROOT: root }, cwd: home,
    }).status).toBe(0)
    writeFileSync(join(root, 'links.md'), 'https://example.org/existing\n')
  }
  /** Register two authorized roots using the installer users run.
   * @type {import('node:child_process').SpawnSyncReturns<string>} */
  const registration = spawnSync(bun, [fileURLToPath(new URL('../extension/register.js', import.meta.url)), id, first, second], { env, cwd: home, encoding: 'utf8' })
  expect(registration.status, registration.stderr).toBe(0)
  /** Locate the host just as Google Chrome does on this platform.
   * @type {string} */
  const profile = process.platform === 'darwin' ? 'Library/Application Support/Google/Chrome' : '.config/google-chrome'
  /** Chrome opens a separate executable for each sendNativeMessage call.
   * @type {{name:string,path:string,type:string,allowed_origins:string[]}} */
  const manifest = JSON.parse(readFileSync(join(home, profile, 'NativeMessagingHosts/com.lazynote.capture.json'), 'utf8'))
  expect(manifest).toMatchObject({ name: 'com.lazynote.capture', type: 'stdio', allowed_origins: [origin] })

  /** Use the browser's byte-counted, native-endian one-shot protocol.
   * @param {object|Buffer} request Message to frame or raw wire bytes.
   * @param {string} [caller] Invoking extension origin.
   * @returns {object} One complete JSON response without stray CLI output.
   */
  function send(request, caller = origin) {
    /** Byte lengths differ from string lengths for the second workspace.
     * @type {Buffer} */
    const body = Buffer.from(JSON.stringify(request))
    /** Frame both message directions as on macOS arm64 and Linux x64.
     * @type {Buffer} */
    const size = Buffer.alloc(4)
    size.writeUInt32LE(body.length)
    /** Reject a hung host instead of waiting for a real browser timeout.
     * @type {import('node:child_process').SpawnSyncReturns<Buffer>} */
    const result = spawnSync(manifest.path, [caller], { env, cwd: home, input: Buffer.isBuffer(request) ? request : Buffer.concat([size, body]), timeout: 3000 })
    expect(result.status, result.stderr?.toString()).toBe(0)
    expect(result.stdout.readUInt32LE()).toBe(result.stdout.length - 4)
    return JSON.parse(result.stdout.toString('utf8', 4))
  }
  return { home, first, second, send }
}

test('浏览器只记录到显式选择的工作区，保留网址和其他待收藏项', /** Exercise the installed host and real add command.
 * @param {import('vitest').TestContext} context Temporary directory lifetime.
 * @returns {void} */ context => {
  /** Registered workspace choices and native connection.
   * @type {ReturnType<typeof install>} */
  const { first, second, send } = install(context)
  /** Never invoke a shell or consume another inbox entry.
   * @type {string} */
  const url = 'https://example.org/a?q=$HOME&b=2#part'
  expect(send({ type: 'list' })).toEqual({ workspaces: [first, second] })
  expect(send({ type: 'add', workspace: second, url })).toEqual({ saved: true, workspace: second })
  expect(readFileSync(join(second, 'links.md'), 'utf8')).toBe(`https://example.org/existing\n${url}\n`)
  expect(readFileSync(join(first, 'links.md'), 'utf8')).toBe('https://example.org/existing\n')
})

test('未授权来源、路径替换、无效地址和损坏的消息不能写入，也不泄露路径', /** Test the host as an untrusted browser peer.
 * @param {import('vitest').TestContext} context Temporary directory lifetime.
 * @returns {void} */ context => {
  /** Disposable registered and unregistered targets.
   * @type {ReturnType<typeof install>} */
  const { home, first, second, send } = install(context)
  writeFileSync(join(home, 'links.md'), '')
  /** This request is valid only with the original origin, address and directory.
   * @type {{type:string,workspace:string,url:string}} */
  const request = { type: 'add', workspace: first, url: 'https://example.org/one' }
  expect(send({ type: 'list' }, 'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/')).toEqual({ saved: false })
  expect(send(request, 'https://example.org/')).toEqual({ saved: false })
  for (/** Each request must fail closed.
   * @type {object} */ const invalid of [
    { ...request, workspace: home },
    { ...request, workspace: '' },
    { ...request, type: 'publish' },
    { ...request, url: '--now' },
    { ...request, url: 'https://example.org/one\n' },
    { ...request, url: 'https://user:pass@example.org/' },
    { ...request, url: ['https://example.org/one'] },
    Buffer.from([1, 0, 0, 0, 123]),
    Buffer.from([255, 255, 255, 255]),
    Buffer.from([6, 0, 0, 0, 123, 125]),
  ]) expect(send(invalid)).toEqual({ saved: false })
  expect(readFileSync(join(first, 'links.md'), 'utf8')).toBe('https://example.org/existing\n')
  renameSync(first, `${first}-old`)
  symlinkSync(home, first)
  expect(send(request)).toEqual({ saved: false })
  expect(readFileSync(join(home, 'links.md'), 'utf8')).toBe('')
  rmSync(join(second, 'links.md'))
  expect(send({ ...request, workspace: second })).toEqual({ saved: false })
})

test('快捷键区分未选、无效网页、接收失败及确认记录，只有匹配的回执才算成功', /** Drive the real command listener with a simulated Chrome boundary.
 * @param {import('vitest').TestContext} context Temporary directory lifetime.
 * @returns {Promise<void>} */ async context => {
  /** Native registration supplies two destinations and an executable transport.
   * @type {ReturnType<typeof install>} */
  const { first, second, send } = install(context)
  /** Chrome records the handler when starting the service worker.
   * @type {Function} */
  let command
  /** User-visible action state, including an old success to be replaced on failure.
   * @type {{text?:string,title?:string,tabId?:number}} */
  const badge = {}
  /** No implicit workspace on a new profile.
   * @type {{workspace?:string}} */
  const selection = {}
  /** Native requests sent to the registered host only.
   * @type {ReturnType<typeof vi.fn>} */
  const native = vi.fn(/** Emulate Chrome's native host lookup and framing.
   * @param {string} name Registered native messaging name.
   * @param {object} message Request from the command listener.
   * @returns {object} Native response. */ (name, message) => {
    if (name !== 'com.lazynote.capture')
      throw new Error('Unknown native messaging host')
    return send(message)
  })
  /** Simulated toolbar records the badge and accessible tooltip Chrome would present.
   * @param {object} change Tab-scoped action update.
   * @returns {void} */ function update(change) {
    Object.assign(badge, change)
  }
  vi.stubGlobal('chrome', {
    commands: { onCommand: { /** Register the extension command.
     * @param {Function} listener Browser event callback.
     * @returns {void} */ addListener(listener) { command = listener } } },
    storage: { local: { /** Read the current profile selection on every keypress.
     * @returns {object} */ get() { return selection } } },
    action: { setBadgeText: update, setTitle: update, setBadgeBackgroundColor: update },
    runtime: { sendNativeMessage: native },
  })
  context.onTestFinished(vi.unstubAllGlobals)
  await import('../extension/chrome/worker.js')
  /** Document active when the user pressed the shortcut.
   * @type {{id:number,url:string}} */
  const tab = { id: 8, url: 'https://example.org/read' }
  await command('capture', tab)
  expect(badge).toMatchObject({ tabId: tab.id, text: 'SET', title: expect.stringContaining('选择工作区') })
  selection.workspace = second
  await command('capture', { id: 8, url: 'chrome://settings/' })
  expect(badge).toMatchObject({ text: 'URL', title: expect.stringContaining('HTTP') })
  expect(native).not.toHaveBeenCalled()
  await command('capture', tab)
  expect(badge).toMatchObject({ text: 'OK', title: expect.stringContaining(second) })
  expect(readFileSync(join(second, 'links.md'), 'utf8')).toContain(tab.url)
  native.mockRejectedValueOnce(new Error('Host unavailable'))
  await command('capture', tab)
  expect(badge).toMatchObject({ text: 'ERR', title: expect.stringContaining('未确认') })
  for (/** Unrelated, incomplete or failed receipts do not prove the target accepted the URL.
   * @type {object|undefined} */ const reply of [undefined, { saved: true, workspace: first }, { saved: false }, { saved: 'true', workspace: second }]) {
    native.mockResolvedValueOnce(reply)
    await command('capture', tab)
    expect(badge.text).toBe('ERR')
  }
})

test('弹窗按完整路径选择工作区，明确保存后才生效，重新打开仍保留选择', /** Simulate Chrome storage and native transport, not the selection UI.
 * @param {import('vitest').TestContext} context Temporary directory lifetime.
 * @returns {Promise<void>} */ async context => {
  /** Real host provides choices, including a path with special characters.
   * @type {ReturnType<typeof install>} */
  const { first, second, send } = install(context)
  /** This browser profile has never selected a target.
   * @type {{workspace?:string}} */
  const local = {}
  vi.stubGlobal('chrome', {
    storage: { local: {
      /** Read this profile's stored preferences.
       * @returns {object} */ get() { return local },
      /** Simulate saving to the local Chrome profile.
       * @param {object} values Updated preferences.
       * @returns {void} */ set(values) { Object.assign(local, values) },
    } },
    commands: { /** Chrome's shortcut may differ from the manifest default.
     * @returns {object[]} */ getAll() { return [{ name: 'capture', shortcut: 'Ctrl+Shift+8' }] } },
    runtime: { /** Launch the registered host.
     * @param {string} _host Native host name.
     * @param {object} message Native request.
     * @returns {object} */ sendNativeMessage(_host, message) { return send(message) } },
  })
  context.onTestFinished(vi.unstubAllGlobals)
  /** Open the same popup after disposal, as Chrome does after losing focus.
   * @returns {Promise<Document>} Browser action document. */
  async function open() {
    /** Only the DOM and browser APIs are simulated.
     * @type {{document:Document}} */
    const { document } = parseHTML(readFileSync(new URL('../extension/chrome/popup.html', import.meta.url), 'utf8'))
    vi.stubGlobal('document', document)
    vi.resetModules()
    await import('../extension/chrome/popup.js')
    return document
  }
  /** Complete choice list without a guessed first target.
   * @type {Document} */
  const popup = await open()
  expect(popup.body.textContent).toContain(first)
  expect(popup.body.textContent).toContain(second)
  expect(popup.body.textContent).toContain('Ctrl+Shift+8')
  for (/** Simulate selecting exactly one native radio option with the keyboard.
   * @type {HTMLInputElement} */ const radio of popup.querySelectorAll('input[type=radio]')) {
    expect(radio.value && radio.checked).toBeFalsy()
    radio.checked = radio.value === second
  }
  expect(local.workspace).toBeUndefined()
  popup.querySelector('form').dispatchEvent(new popup.defaultView.Event('submit', { cancelable: true }))
  await vi.waitFor(/** Observe a persisted preference, not a pending browser API call.
   * @returns {void} */ () => expect(local.workspace).toBe(second))
  /** Read the chosen workspace after Chrome discards and recreates the popup.
   * @type {Document} */
  const reopened = await open()
  expect(Array.from(reopened.querySelectorAll('input[type=radio]')).find(/** A matching selection must be visible.
   * @param {HTMLInputElement} radio One workspace option.
   * @returns {boolean} */ radio => radio.checked)?.value).toBe(second)
})
