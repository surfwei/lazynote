import { once } from 'node:events'
import { createServer as createHttpServer } from 'node:http'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { createApplication } from './api.js'
import { workspaceRoot } from './config.js'
import { Workspace } from './workspace.js'

/** Serve the readonly loopback application with the development frontend.
 * @returns {Promise<void>} Resolves after the loopback server is listening and shutdown handlers are installed.
 * @throws {Error} Rejects invalid port configuration or workspace and development-server startup failures.
 */
async function start() {
  /** Configured listener-port text before validating the allowed TCP port range.
 * @type {string} */
  const rawPort = process.env.LAZYNOTE_PORT || '5173'
  /** Numeric loopback listener port checked before opening the application server.
 * @type {number} */
  const port = Number(rawPort)
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('LAZYNOTE_PORT 必须是 1–65535 的端口号')
  /** Content workspace exposed only through readonly browser routes.
 * @type {import('./workspace.js').Workspace} */
  const workspace = new Workspace(workspaceRoot())
  await workspace.initialize()
  /** Same-origin readonly API application receiving frontend middleware after its protected routes.
 * @type {import('express').Express} */
  const app = createApplication(workspace)
  /** Loopback HTTP listener shared with the frontend websocket transport.
 * @type {import('node:http').Server} */
  const server = createHttpServer(app)
  /** Frontend development server mounted in middleware mode on the protected local application.
 * @type {import('vite').ViteDevServer} */
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: {
      middlewareMode: true,
      ws: { server },
    },
    appType: 'spa',
  })
  app.use(vite.middlewares)
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  console.log(`懒记已启动：http://127.0.0.1:${port}`)
  console.log(`内容目录：${workspace.root}`)
  console.log('按需另开终端执行：pnpm tag（打标签）或 pnpm archive（归档）')
  /** Close frontend services, the listener, and active loopback connections during shutdown.
   * @type {() => Promise<void>}
   */
  const stop /** Stop frontend services and close the loopback listener and active HTTP connections.
 * @returns {Promise<void>} Resolves once Vite has closed and HTTP shutdown has been initiated.
 */
    = async () => {
      await vite.close()
      server.close()
      server.closeAllConnections()
    }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
start().catch(/** Report a startup failure and mark the process unsuccessful.
 * @param {unknown} error Uncaught workspace, port, or development-server startup failure.
 * @returns {void} Writes the startup error and sets exitCode to one.
 */
  (error) => {
    console.error(error instanceof Error
      ? error.message
      : '启动失败')
    process.exitCode = 1
  },
)
