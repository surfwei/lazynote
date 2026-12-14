import { access, readFile } from 'node:fs/promises'
import { extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { createApplication } from './api.js'
import { createSettingApplication } from './setting-api.js'
import { workspaceRoot } from './config.js'
import { startLocalService } from './local-service.js'
import { Workspace } from './workspace.js'

/** Serve one installed frontend and its corresponding API on loopback.
 * @param {'web'|'setting'} kind Explicit service, never derived from HTTP input.
 * @param {string[]} args Explicit web options.
 * @returns {Promise<void>} Resolves after the loopback server is listening and shutdown handlers are installed.
 * @throws {Error} Rejects missing built assets, workspace failures, or listener startup failures.
 */
export async function start(kind, args) {
  /** Bun flattens the compiled entry into its virtual root; npm retains the src directory.
   * @type {boolean} */
  const compiled = import.meta.url.startsWith('file:///$bunfs/')
  /** Installation-owned frontend, never the caller's content directory or original build machine.
   * @type {string} */
  const frontendRoot = join(fileURLToPath(new URL(compiled ? './dist/' : '../dist/', import.meta.url)), kind === 'setting' ? 'setting' : '')
  try {
    await access(join(frontendRoot, 'index.html'))
  }
  catch {
    throw new Error('缺少网页构建产物：源码安装请在安装目录执行 bun run build；npm 或原生安装请重新安装完整的 LazyNote 发行包')
  }
  /** Both services bind to the explicitly selected directory only.
   * @type {Workspace} */
  const workspace = new Workspace(workspaceRoot())
  await startLocalService(workspace, kind, args, /** Never mount management endpoints in Web.
   * @param {string} token Listener-specific management capability.
   * @returns {import('express').Express} One API plus its own frontend.
   */ token => withFrontend(kind === 'web' ? createApplication(workspace) : createSettingApplication(workspace, token), frontendRoot, compiled))
  if (kind === 'web')
    console.log('按需另开终端执行：lazynote link、lazynote tag 文件.md 或 lazynote blog 文件.md')
}

/** Restrict static responses to the installed or embedded frontend.
 * @param {import('express').Express} app Already protected local API.
 * @param {string} frontendRoot Installation-owned built assets.
 * @param {boolean} compiled Whether the installation is an embedded Bun executable.
 * @returns {import('express').Express} Local service.
 */
function withFrontend(app, frontendRoot, compiled) {
  app.use(/** Keep diagrams and code local even while a renderer creates temporary DOM.
   * @param {import('express').Request} _request Static frontend request.
   * @param {import('express').Response} response Frontend response carrying the browser policy.
   * @param {import('express').NextFunction} next Continue to installation-owned static assets.
   * @returns {void} Applies the same policy to source and native installations.
   */
    (_request, response, next) => {
      // Only canonical public asset paths; in particular Web must never serve dist/setting.
      if (!/^\/(?:index\.html|(?:assets|vendor)\/[\w.-]+(?:\/[\w.-]+)*|[\w.-]+\.txt)?$/.test(_request.path)
        || _request.path.split('/').includes('..')) {
        response.sendStatus(404)
        return
      }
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
  return app
}
