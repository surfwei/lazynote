import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vite-plus/test'
import { Workspace } from '../src/workspace.js'

/** Exercise the same public lifecycle for source commands and actual release executables.
 * @type {string}
 */
const commandPath = process.env.LAZYNOTE_TEST_BINARY || fileURLToPath(new URL('../src/cli.js', import.meta.url))

/** Bind a stopped command's loopback port to prove SIGTERM released the listener.
 * @param {number} port Actual port announced by the command before shutdown.
 * @returns {Promise<void>} Completes after proving the port is free and releasing the probe.
 * @throws {Error} Rejects binding or listener shutdown failures.
 */
async function releasedPort(port) {
  /** Short-lived TCP listener checks only the stopped command's loopback address.
   * @type {import('node:net').Server}
   */
  const listener = createServer()
  listener.listen(port, '127.0.0.1')
  await once(listener, 'listening')
  /** Close completion prevents leaving the release probe bound after the assertion.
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

/** Start a real web command without selecting or configuring its listening port.
 * @param {string} root Isolated content directory selected through the child working directory.
 * @returns {{ child: import('node:child_process').ChildProcessWithoutNullStreams; ready: Promise<string>; closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }> }} Child lifecycle and actual announced address.
 */
function startWeb(root) {
  /** Cwd selects the workspace; blank model settings prevent inherited credentials being used.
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
  /** Startup resolves with only the actual server's complete listening-address announcement.
   * @type {PromiseWithResolvers<string>}
   */
  const ready = Promise.withResolvers()
  /** Close completion includes drained stdout/stderr and cannot reject in the background.
   * @type {PromiseWithResolvers<{ code: number | null; signal: NodeJS.Signals | null }>}
   */
  const closed = Promise.withResolvers()
  /** Captured output explains an early startup failure without inspecting implementation files.
   * @type {string}
   */
  let stdout = ''
  /** Captured diagnostics remain available until the subprocess has completely closed.
   * @type {string}
   */
  let stderr = ''
  child.stdout.on('data', /** Observe the real listening signal across arbitrary stream chunks.
   * @param {Buffer} chunk Standard-output bytes from the executable.
   * @returns {void} Captures output and resolves readiness after the entire address line arrives.
   */ (chunk) => {
      stdout += chunk.toString()
      /** A complete line prevents accepting a port whose digits span multiple stream chunks.
     * @type {RegExpMatchArray | null}
     */
      const match = stdout.match(/懒记已启动：(http:\/\/127\.0\.0\.1:\d+)\r?\n/)
      if (match)
        ready.resolve(match[1])
    })
  child.stderr.on('data', /** Preserve startup and runtime errors for failed readiness assertions.
   * @param {Buffer} chunk Standard-error bytes from the executable.
   * @returns {void} Appends subprocess diagnostics.
   */ (chunk) => {
      stderr += chunk.toString()
    })
  child.once('error', /** Fail startup promptly when the operating system cannot execute the binary.
   * @param {Error} error Process creation or lifecycle failure.
   * @returns {void} Rejects the foreground startup wait.
   */ error => ready.reject(error))
  child.once('close', /** Record complete shutdown and reject premature startup termination.
   * @param {number | null} code Normal exit code, or null after signal termination.
   * @param {NodeJS.Signals | null} signal Terminating signal, or null after a normal exit.
   * @returns {void} Settles process cleanup and any unresolved startup wait.
   */ (code, signal) => {
      closed.resolve({ code, signal })
      ready.reject(new Error(`web 在就绪前退出（${code ?? signal}）：${stdout}${stderr}`))
    })
  return { child, ready: ready.promise, closed: closed.promise }
}

test('web 可从内容目录启动真实只读网页，并在 SIGTERM 后释放监听端口', /** Exercise the executable, current-directory configuration, readonly HTTP surface, and graceful process shutdown.
 * @returns {Promise<void>} Completes real HTTP assertions and removes every child and filesystem fixture.
 */ async () => {
  /** Isolated content directory contains no private notes or repository frontend files.
   * @type {string}
   */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-web-command-'))
    try {
      /** Explicit commands ingest fixtures; starting web must not ingest sources.
       * @type {Workspace} */
      const workspace = new Workspace(root)
      await workspace.initialize()
      await writeFile(join(root, '只读文章.md'), '只读命令夹具：来自当前内容目录。')
      await writeFile(join(root, 'todos.md'), '## 待安排\n\n- [ ] 只能在源文件完成的事项')
      await workspace.blog('只读文章.md')
      await workspace.todo()
      await writeFile(join(root, 'index.html'), '<title>内容目录不是前端根目录</title>')
      /** The command chooses its own port and reports its actual HTTP address.
       * @type {ReturnType<typeof startWeb>}
       */
      const { child, ready, closed } = startWeb(root)
      try {
        /** Same-origin loopback address comes only from the real listening announcement.
         * @type {string}
         */
        const address = await within(ready, 20_000, 'web 未在期限内报告实际监听地址')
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
            kind: 'article',
            content: expect.stringContaining('只读命令夹具：来自当前内容目录。'),
            tags: [],
            tagStatus: 'pending',
            archiveStatus: 'archived',
          }),
          expect.objectContaining({
            kind: 'task',
            source: 'todos.md',
            done: false,
            tagStatus: 'pending',
            archiveStatus: 'pending',
          }),
        ]))
        /** First synchronization may add identity markers; forbidden browser writes must preserve these exact bytes.
       * @type {string}
       */
        const original = await readFile(join(root, 'todos.md'), 'utf8')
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
        expect(await readFile(join(root, 'todos.md'), 'utf8')).toBe(original)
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
        expect(await within(closed, 5000, 'web 未在 SIGTERM 后退出')).toEqual({ code: 0, signal: null })
        await releasedPort(Number(new URL(address).port))
      }
      finally {
        if (child.exitCode === null && child.signalCode === null)
          child.kill('SIGKILL')
        await within(closed, 5000, 'web 子进程清理失败')
      }
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)

test('两个 web 进程无需配置即可同时使用不同可用端口并提供 API', /** Verify simultaneous real commands receive independent ports and keep both readonly APIs available.
 * @returns {Promise<void>} Completes both HTTP lifecycles and removes every isolated resource.
 */
  async () => {
    /** Parent fixture keeps both content directories outside the user's workspace.
     * @type {string}
     */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-web-concurrent-'))
    try {
      /** Each command receives its own isolated content directory.
       * @type {string}
       */
      const firstRoot = await mkdtemp(join(root, 'first-'))
      /** Second workspace avoids sharing state while both servers remain alive.
       * @type {string}
       */
      const secondRoot = await mkdtemp(join(root, 'second-'))
      for (/** Neither command may ingest or rewrite its source merely by serving HTTP.
        * @type {string}
        */
        const contentRoot of [firstRoot, secondRoot]) {
        await new Workspace(contentRoot).initialize()
        await writeFile(join(contentRoot, 'inbox.md'), '同时启动网页不应修改这条原文。')
      }
      /** Both subprocesses start without a port setting or an advance port reservation.
       * @type {ReturnType<typeof startWeb>}
       */
      const first = startWeb(firstRoot)
      /** Second real process starts while the first process is still running.
       * @type {ReturnType<typeof startWeb>}
       */
      const second = startWeb(secondRoot)
      try {
        /** Only completed stdout announcements supply the two HTTP addresses.
         * @type {string[]}
         */
        const addresses = await Promise.all([
          within(first.ready, 20_000, '第一个 web 未在期限内报告实际监听地址'),
          within(second.ready, 20_000, '第二个 web 未在期限内报告实际监听地址'),
        ])
        expect(new URL(addresses[0]).port).not.toBe(new URL(addresses[1]).port)
        for (/** Fetch both APIs after startup to prove the listeners coexist.
          * @type {string}
          */
          const address of addresses) {
          /** Real snapshot response comes from one of the simultaneously running commands.
           * @type {Response}
           */
          const response = await fetch(`${address}/api/workspace`, {
            signal: AbortSignal.timeout(5000),
          })
          expect(response.status).toBe(200)
          expect(await response.json()).toMatchObject({
            code: 0,
            message: '',
            data: { records: [] },
          })
        }
        expect(first.child.kill('SIGTERM')).toBe(true)
        expect(second.child.kill('SIGTERM')).toBe(true)
        expect(await within(Promise.all([first.closed, second.closed]), 5000, '并行 web 未在 SIGTERM 后退出')).toEqual([
          { code: 0, signal: null },
          { code: 0, signal: null },
        ])
        expect(await readFile(join(firstRoot, 'inbox.md'), 'utf8')).toBe('同时启动网页不应修改这条原文。')
        expect(await readFile(join(secondRoot, 'inbox.md'), 'utf8')).toBe('同时启动网页不应修改这条原文。')
      }
      finally {
        if (first.child.exitCode === null && first.child.signalCode === null)
          first.child.kill('SIGKILL')
        if (second.child.exitCode === null && second.child.signalCode === null)
          second.child.kill('SIGKILL')
        await within(Promise.all([first.closed, second.closed]), 5000, '并行 web 子进程清理失败')
      }
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)
