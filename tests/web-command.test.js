import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vite-plus/test'

/** Exercise the same public lifecycle for source commands and actual release executables.
 * @type {string}
 */
const commandPath = process.env.LAZYNOTE_TEST_BINARY || fileURLToPath(new URL('../src/cli.js', import.meta.url))

/** Bind and release a loopback port, selecting a free one or proving a previous listener is gone.
 * @param {number} [port] Requested port, or zero to select an unused ephemeral port.
 * @returns {Promise<number>} Port released after the listener has completely closed.
 * @throws {Error} Rejects binding or listener shutdown failures.
 */
async function availablePort(port = 0) {
  /** Short-lived TCP listener reserves only the selected loopback address.
   * @type {import('node:net').Server}
   */
  const listener = createServer()
  listener.listen(port, '127.0.0.1')
  await once(listener, 'listening')
  /** Actual listener port remains available after the reservation is closed.
   * @type {number}
   */
  const selected = (/** @type {import('node:net').AddressInfo} */ (listener.address())).port
  /** Close completion prevents returning a port still owned by the fixture.
   * @type {PromiseWithResolvers<void>}
   */
  const closed = Promise.withResolvers()
  listener.close(/** Finish releasing the reservation or report the listener cleanup failure.
   * @param {Error | undefined} error Shutdown failure reported by the TCP server.
   * @returns {void} Settles the reservation cleanup.
   */ (error) => {
      if (error)
        closed.reject(error)
      else
        closed.resolve()
    },
  )
  await closed.promise
  return selected
}

/** Bound an event-driven wait without leaving a timeout running after success or failure.
 * @template T
 * @param {Promise<T>} pending Startup or process-exit event completion.
 * @param {number} milliseconds Maximum wait before reporting a stuck subprocess.
 * @param {string} message Failure explanation for the bounded event wait.
 * @returns {Promise<T>} Original event result when it arrives before the deadline.
 * @throws {Error} Rejects the original event failure or a missed deadline.
 */
async function within(pending, milliseconds, message) {
  /** Deadline completion competes with the actual event instead of delaying the test.
   * @type {PromiseWithResolvers<T>}
   */
  const deadline = Promise.withResolvers()
  /** Disposable timeout ensures a hung child cannot keep the entire suite waiting.
   * @type {NodeJS.Timeout}
   */
  const timer = setTimeout(/** Report the missing startup or shutdown event.
   * @returns {void} Rejects the deadline with its operation-specific failure.
   */ () => deadline.reject(new Error(message)),
    milliseconds,
  )
  try {
    return await Promise.race([pending, deadline.promise])
  }
  finally {
    clearTimeout(timer)
  }
}

test('web 可从内容目录启动真实只读网页，并在 SIGTERM 后释放监听端口', /** Exercise the executable, current-directory configuration, readonly HTTP surface, and graceful process shutdown.
 * @returns {Promise<void>} Completes real HTTP assertions and removes every child and filesystem fixture.
 */ async () => {
  /** Isolated content directory contains no private notes or repository frontend files.
   * @type {string}
   */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-web-command-'))
    try {
    /** Explicitly selected loopback port is configured through the content directory's own .env.
     * @type {number}
     */
      const port = await availablePort()
      await writeFile(join(root, '.env'), `LAZYNOTE_PORT=${port}\n`)
      await writeFile(join(root, 'inbox.md'), '只读命令夹具：来自当前内容目录。')
      await writeFile(join(root, 'tasks.md'), '- [ ] 只能在源文件完成的事项')
      await writeFile(join(root, 'index.html'), '<title>内容目录不是前端根目录</title>')
      /** Cwd selects the workspace; blank model settings prevent any inherited credentials being used.
     * @type {NodeJS.ProcessEnv}
     */
      const env = {
        ...process.env,
        LAZYNOTE_ROOT: '',
        OPENAI_API_KEY: '',
        OPENAI_MODEL: '',
        OPENAI_BASE_URL: '',
      }
      delete env.LAZYNOTE_PORT
      delete env.DOTENV_CONFIG_PATH
      /** Actual shebang executable loads Bun from PATH, not the test runner's Node executable.
     * @type {import('node:child_process').ChildProcessWithoutNullStreams}
     */
      const child = spawn(commandPath, ['web'], { cwd: root, env, stdio: 'pipe' })
      child.stdin.end()
      /** Startup is signaled only by the actual server's listening-address announcement.
     * @type {PromiseWithResolvers<void>}
     */
      const ready = Promise.withResolvers()
      /** Close completion includes drained stdout/stderr and never leaves a rejected background promise.
     * @type {PromiseWithResolvers<{ code: number | null; signal: NodeJS.Signals | null }>}
     */
      const closed = Promise.withResolvers()
      /** Captured terminal output explains an early startup failure without inspecting implementation files.
     * @type {string}
     */
      let stdout = ''
      /** Captured diagnostics are retained until the subprocess has completely closed.
     * @type {string}
     */
      let stderr = ''
      child.stdout.on('data', /** Observe the server's real listening signal across arbitrary stream chunks.
     * @param {Buffer} chunk Standard-output bytes from the executable.
     * @returns {void} Captures output and resolves readiness once the loopback URL is announced.
     */ (chunk) => {
          stdout += chunk.toString()
          if (stdout.includes(`懒记已启动：http://127.0.0.1:${port}`))
            ready.resolve()
        })
      child.stderr.on('data', /** Preserve startup and runtime errors for a failed readiness assertion.
     * @param {Buffer} chunk Standard-error bytes from the executable.
     * @returns {void} Appends subprocess diagnostics.
     */ (chunk) => {
          stderr += chunk.toString()
        })
      child.once('error', /** Fail startup promptly when the operating system cannot execute the binary.
     * @param {Error} error Process creation or lifecycle failure.
     * @returns {void} Rejects the foreground startup wait.
     */ error => ready.reject(error))
      child.once('close', /** Record complete child shutdown and reject premature startup termination.
     * @param {number | null} code Normal exit code, or null after signal termination.
     * @param {NodeJS.Signals | null} signal Terminating signal, or null after a normal exit.
     * @returns {void} Settles process cleanup and any unresolved startup wait.
     */ (code, signal) => {
          closed.resolve({ code, signal })
          ready.reject(new Error(`web 在就绪前退出（${code ?? signal}）：${stdout}${stderr}`))
        })
      try {
        await within(ready.promise, 20_000, 'web 未在期限内报告实际监听地址')
        /** Same-origin loopback address reported by the command, not the repository's default port.
       * @type {string}
       */
        const address = `http://127.0.0.1:${port}`
        /** Real snapshot response verifies the executable serves the current content directory.
       * @type {Response}
       */
        const response = await fetch(`${address}/api/workspace`, {
          signal: AbortSignal.timeout(5000),
        })
        expect(response.status).toBe(200)
        /** Public snapshot preserves independent tagging and archival states without running either stage.
       * @type {import('../src/shared.js').ApiResponse<import('../src/shared.js').WorkspaceSnapshot>}
       */
        const snapshot = await response.json()
        expect(snapshot.code).toBe(0)
        expect(snapshot.message).toBe('')
        expect(snapshot.data.records).toEqual(expect.arrayContaining([
          expect.objectContaining({
            kind: 'note',
            source: 'inbox.md',
            content: '只读命令夹具：来自当前内容目录。',
            tags: [],
            tagStatus: 'pending',
            archiveStatus: 'pending',
          }),
          expect.objectContaining({
            kind: 'task',
            source: 'tasks.md',
            done: false,
            tagStatus: 'pending',
            archiveStatus: 'pending',
          }),
        ]))
        /** First synchronization may add identity markers; forbidden browser writes must preserve these exact bytes.
       * @type {string}
       */
        const original = await readFile(join(root, 'inbox.md'), 'utf8')
        /** Actual browser-style mutation is rejected even with the correct local Origin.
       * @type {Response}
       */
        const mutation = await fetch(`${address}/api/records`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Origin': address },
          body: JSON.stringify({ kind: 'note', content: '不得写入的内容' }),
          signal: AbortSignal.timeout(5000),
        })
        expect(mutation.status).toBe(405)
        expect(mutation.headers.get('allow')).toBe('GET, HEAD')
        expect(await mutation.json()).toEqual({ code: 405, data: null, message: '网页仅支持只读访问' })
        expect(await readFile(join(root, 'inbox.md'), 'utf8')).toBe(original)
        /** HTML must come from the installed build, not the decoy in the content directory.
       * @type {Response}
       */
        const frontend = await fetch(address, {
          signal: AbortSignal.timeout(5000),
        })
        expect(frontend.status).toBe(200)
        expect(frontend.headers.get('content-type')).toContain('text/html')
        /** Build-generated asset URLs select real browser resources without coupling to UI markup.
       * @type {string}
       */
        const html = await frontend.text()
        expect(html).not.toContain('内容目录不是前端根目录')
        /** Bundled JavaScript entries referenced by the served production document.
         * @type {string[]} */
        const scripts = Array.from(html.matchAll(/<script\b[^>]+\bsrc=["']([^"']+\.js(?:\?[^"']*)?)["']/g), /** Keep the actual built script URL.
         * @param {RegExpExecArray} match Script element and its source URL.
         * @returns {string} Script URL from the build output.
         */ match => match[1])
        /** Bundled stylesheet URLs referenced by the same document.
         * @type {string[]} */
        const styles = Array.from(html.matchAll(/<link\b[^>]+\bhref=["']([^"']+\.css(?:\?[^"']*)?)["']/g), /** Keep the actual built stylesheet URL.
         * @param {RegExpExecArray} match Link element and its stylesheet URL.
         * @returns {string} Stylesheet URL from the build output.
         */ match => match[1])
        expect(scripts.length).toBeGreaterThan(0)
        expect(styles.length).toBeGreaterThan(0)
        for (/** Production assets requested exactly as the browser discovers them.
          * @type {string} */
          const url of [
            ...scripts,
            ...styles,
          ]) {
          /** Real bundled resource response must not fall back to an HTML shell.
           * @type {Response} */
          const asset = await fetch(new URL(url, address), {
            signal: AbortSignal.timeout(5000),
          })
          expect(asset.status).toBe(200)
          expect(asset.headers.get('content-type')).toContain(url.includes('.css')
            ? 'text/css'
            : 'javascript')
          expect((await asset.text()).length).toBeGreaterThan(0)
        }
        for (/** Neither installation source nor content-directory files are static assets.
          * @type {string} */
          const path of [
            '/src/client/App.vue',
            '/src/server.js',
            '/package.json',
            '/.env',
            '/inbox.md',
            '/.lazynote/state.json',
            '/node_modules/jsdom/package.json',
          ]) {
          /** Private or source URL must remain absent rather than receiving SPA fallback content.
           * @type {Response} */
          const privateFile = await fetch(`${address}${path}`, {
            signal: AbortSignal.timeout(5000),
          })
          expect(privateFile.status).toBe(404)
        }
        /** API not-found handling must precede the frontend static middleware.
         * @type {Response} */
        const missingApi = await fetch(`${address}/api/missing`, {
          signal: AbortSignal.timeout(5000),
        })
        expect(missingApi.status).toBe(404)
        expect(await missingApi.json()).toEqual({ code: 404, data: null, message: '接口不存在' })
        expect(child.kill('SIGTERM')).toBe(true)
        expect(await within(closed.promise, 5000, 'web 未在 SIGTERM 后退出')).toEqual({ code: 0, signal: null })
        expect(await availablePort(port)).toBe(port)
      }
      finally {
        if (child.exitCode === null && child.signalCode === null)
          child.kill('SIGKILL')
        await within(closed.promise, 5000, 'web 子进程清理失败')
      }
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)

test('web 端口被占用时以失败状态退出而不挂起', /** Verify rejected listener startup releases its frontend resources and returns a real failure exit code.
 * @returns {Promise<void>} Completes the occupied-port command and releases all isolated resources.
 */
  async () => {
    /** Existing listener is kept open throughout startup so the collision is deterministic.
     * @type {import('node:net').Server} */
    const listener = createServer()
    listener.listen(0, '127.0.0.1')
    await once(listener, 'listening')
    /** New content directory cannot affect the user's notes or configuration.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-web-collision-'))
    try {
      await writeFile(join(root, 'inbox.md'), '端口冲突时不应修改这条原文。')
      /** Real executable launcher distinguishes a clean failure from timeout termination.
       * @type {typeof execFile.__promisify__} */
      const execute = promisify(execFile)
      await expect(execute(commandPath, ['web'], {
        cwd: root,
        env: {
          ...process.env,
          LAZYNOTE_ROOT: root,
          LAZYNOTE_PORT: String((/** @type {import('node:net').AddressInfo} */ (listener.address())).port),
        },
        timeout: 5000,
      })).rejects.toMatchObject({ code: 1, killed: false })
      expect(await readFile(join(root, 'inbox.md'), 'utf8')).toBe('端口冲突时不应修改这条原文。')
    }
    finally {
      /** Listener close event is registered before requesting cleanup.
       * @type {Promise<unknown[]>} */
      const closed = once(listener, 'close')
      listener.close()
      await closed
      await rm(root, { recursive: true, force: true })
    }
  }, 10_000)
