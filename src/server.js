import { once } from 'node:events'
import { access, readFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { extname, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { createApplication } from './api.js'
import { workspaceRoot } from './config.js'
import { Workspace } from './workspace.js'

/** Serve the installed production frontend and readonly API on loopback.
 * @returns {Promise<void>} Resolves after the loopback server is listening and shutdown handlers are installed.
 * @throws {Error} Rejects missing built assets, workspace failures, or listener startup failures.
 */
export async function start() {
  /** Bun flattens the compiled entry into its virtual root; npm retains the src directory.
   * @type {boolean} */
  const compiled = import.meta.url.startsWith('file:///$bunfs/')
  /** Installation-owned frontend, never the caller's content directory or original build machine.
   * @type {string} */
  const frontendRoot = fileURLToPath(new URL(compiled ? './dist/' : '../dist/', import.meta.url))
  try {
    await access(join(frontendRoot, 'index.html'))
  }
  catch {
    throw new Error('缺少网页构建产物：源码安装请在安装目录执行 bun run build；npm 或原生安装请重新安装完整的 LazyNote 发行包')
  }
  /** Content workspace exposed only through readonly browser routes.
 * @type {import('./workspace.js').Workspace} */
  const workspace = new Workspace(workspaceRoot())
  /** Same-origin readonly API application receiving frontend middleware after its protected routes.
 * @type {import('express').Express} */
  const app = createApplication(workspace)
  app.use(/** Keep diagrams and code local even while a renderer creates temporary DOM.
   * @param {import('express').Request} _request Static frontend request.
   * @param {import('express').Response} response Frontend response carrying the browser policy.
   * @param {import('express').NextFunction} next Continue to installation-owned static assets.
   * @returns {void} Applies the same policy to source and native installations.
   */
    (_request, response, next) => {
      // Carbon icons use local data-URI masks; network images remain prohibited.
      response.setHeader('Content-Security-Policy', 'default-src \'self\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src data:; font-src \'self\'; connect-src \'self\'; object-src \'none\'; frame-src \'none\'; base-uri \'none\'')
      next()
    },
  )
  if (compiled) {
    app.use(/** Bun embedded assets support readFile but not Express/send's file-descriptor streams.
     * @param {import('express').Request} request Readonly asset request after protected API routes.
     * @param {import('express').Response} response Native executable's HTTP response.
     * @param {import('express').NextFunction} next Continue for absent assets or propagate genuine read failures.
     * @returns {Promise<void>} Sends only installation-owned embedded frontend bytes.
     */
      async (request, response, next) => {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          next()
          return
        }
        /** Decode before resolving so encoded traversal cannot leave the embedded frontend.
         * @type {string} */
        let pathname
        try {
          pathname = decodeURIComponent(request.path)
        }
        catch {
          response.sendStatus(400)
          return
        }
        /** Match normal static index behavior without exposing any other virtual filesystem location.
         * @type {string} */
        const target = resolve(frontendRoot, `.${pathname === '/'
          ? '/index.html'
          : pathname}`)
        /** Component-wise containment also rejects hidden installation files.
         * @type {string} */
        const child = relative(frontendRoot, target)
        if (!child || child === '..' || child.startsWith(`..${sep}`) || child.split(sep).some(/** Keep hidden paths inaccessible like the npm static server.
         * @param {string} segment Relative asset path component.
         * @returns {boolean} Whether this component denotes a hidden path.
         */ segment => segment.startsWith('.'),
        )) {
          next()
          return
        }
        try {
          /** Direct embedded reads avoid unsupported fs.open/createReadStream handles.
           * @type {Buffer} */
          const content = await readFile(target)
          response.type(extname(target)).send(content)
        }
        catch (error) {
          if ((/** @type {NodeJS.ErrnoException} */ (error)).code === 'ENOENT' || (/** @type {NodeJS.ErrnoException} */ (error)).code === 'EISDIR')
            next()
          else
            next(error)
        }
      },
    )
  }
  else {
    app.use(express.static(frontendRoot, {
      dotfiles: 'deny',
      index: 'index.html',
      redirect: false,
    }))
  }
  /** HTTP listener owns no development watchers or runtime build services.
   * @type {import('node:http').Server} */
  const server = createHttpServer(app)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  /** Actual loopback address allocated atomically by the operating system.
   * @type {import('node:net').AddressInfo} */
  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  console.log(`懒记已启动：http://127.0.0.1:${address.port}`)
  console.log(`内容目录：${workspace.root}`)
  console.log('按需另开终端执行：lazynote todo、lazynote link、lazynote tag 文件.md 或 lazynote blog 文件.md')
  /** Close the listener and active loopback connections without leaving background resources.
   * @type {() => void}
   */
  const stop /** Release the loopback port and terminate active HTTP connections.
   * @returns {void} Initiates graceful listener shutdown.
   */
    = () => {
      server.close()
      server.closeAllConnections()
    }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
