import { createHash, timingSafeEqual } from 'node:crypto'
import express from 'express'
import { parseDocument } from 'yaml'
import { healthRoutes } from './setting-health.js'
import { modelRoutes } from './setting-models.js'
import { publishRoutes } from './setting-publish.js'
import { parseSettings } from './settings.js'
import { taxonomyRoutes } from './setting-taxonomy.js'
import { WorkspaceError } from './workspace.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */
/** @typedef {import('./settings.js').Settings} Settings */
/** General preferences are the only file this form can access.
 * @type {string} */
const file = 'config/settings.yml'

/** Distinguish a missing file from an edited, empty file.
 * @param {string|null} raw Exact disk contents.
 * @returns {string} Opaque optimistic revision.
 */
function revision(raw) {
  return createHash('sha256').update(JSON.stringify(raw)).digest('hex')
}

/** Project statistics without returning the index or private content.
 * @param {Workspace} workspace Bound startup directory.
 * @returns {Promise<object>} Safe form data and live counts.
 */
async function overview(workspace) {
  /** Keep parsed fields paired with the exact bytes read.
   * @type {string|null} */
  const raw = await workspace.read(file)
  /** Count unarchived articles as drafts, not blogs.
   * @type {{blogs:number,drafts:number,links:number,notes:number}} */
  const counts = { blogs: 0, drafts: 0, links: 0, notes: 0 }
  for (/** Existing, readable workspace record.
   * @type {import('./shared.js').NoteRecord} */ const record of (await workspace.liveRecords()).records) {
    if (record.kind === 'article')
      counts[record.archivePath ? 'blogs' : 'drafts']++
    else
      counts[record.kind === 'note' ? 'notes' : 'links']++
  }
  return { root: workspace.root, counts, settings: parseSettings(raw), revision: revision(raw) }
}

/** Validate a partial form against the same schema used by direct file edits.
 * @param {Workspace} workspace Selected workspace.
 * @param {object} body Revision and changed settings only.
 * @returns {Promise<{settings:Settings,revision:string}>} New form state.
 */
async function update(workspace, body) {
  if (!body?.settings || typeof body.settings !== 'object' || Array.isArray(body.settings) || !Object.keys(body.settings).length)
    throw new WorkspaceError('请提交要修改的设置')
  return workspace.lock('write', /** Serialize with all other workspace writes.
   * @returns {Promise<{settings:Settings,revision:string}>} Saved settings and revision.
   */ async () => {
    /** Exact current bytes, never values cached at startup.
     * @type {string|null} */
    const raw = await workspace.read(file)
    if (revision(raw) !== body.revision)
      throw new WorkspaceError('设置文件已被修改。请保留输入，重新载入后再核对。', 409)
    /** The keys of the safe projection are also the write allowlist.
     * @type {Settings} */
    const known = parseSettings(raw)
    /** Keep comments and unrelated fields intact.
     * @type {import('yaml').Document} */
    const document = parseDocument(raw ?? '{}')
    for (/** One scalar from a named form.
     * @type {[string,unknown]} */ const [key, value] of Object.entries(body.settings)) {
      if (!Object.hasOwn(known, key) || typeof value !== typeof known[key])
        throw new WorkspaceError('设置项或值类型无效')
      document.set(key, value)
    }
    /** Validate the final serialized representation before any write.
     * @type {string} */
    const text = document.toString()
    /** Checked full projection.
     * @type {Settings} */
    let settings
    try {
      settings = parseSettings(text)
    }
    catch (error) {
      throw new WorkspaceError(error.message)
    }
    await workspace.atomic(file, text)
    return { settings, revision: revision(text) }
  })
}

/** Explicit service operations only. No arbitrary path, command or file handlers.
 * @type {Record<string,(workspace:Workspace,body:object)=>Promise<object>>} */
const routes = {
  ...taxonomyRoutes,
  'GET settings': overview,
  'PUT settings': update,
  ...healthRoutes,
  ...modelRoutes,
  ...publishRoutes,
}

/** Mount only the management API. Static assets are attached by the CLI separately.
 * @param {Workspace} workspace Explicit content root.
 * @param {string} token Capability for this listener only.
 * @returns {import('express').Express} Protected setting application.
 */
export function createSettingApplication(workspace, token) {
  /** No cross-origin middleware or implicit session cookies.
   * @type {import('express').Express} */
  const app = express()
  /** Never put the capability into a URL, log or error response.
   * @type {Buffer} */
  const expected = Buffer.from(`Bearer ${token}`)
  app.disable('x-powered-by')
  app.use(/** Reject rebinding and cross-origin loads before reading JSON or static files.
   * @param {import('express').Request} req Incoming loopback request.
   * @param {import('express').Response} res Uncacheable response.
   * @param {import('express').NextFunction} next Continue for allowed origins.
   * @returns {void} Ends rejected requests immediately.
   */ (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' })
    /** Derive authority from the socket, never a proxy header.
     * @type {string} */
    const host = `127.0.0.1:${req.socket.localPort}`
    if (req.get('host') !== host || (req.get('origin') !== undefined && req.get('origin') !== `http://${host}`)
      || !['none', 'same-origin'].includes(req.get('sec-fetch-site') ?? 'none')) {
      res.status(403).json({ code: 403, data: null, message: '仅允许本机同源访问' })
      return
    }
    next()
  })
  app.use('/api', /** Check capabilities even for reads, without interpreting user input.
   * @param {import('express').Request} req Untrusted headers.
   * @param {import('express').Response} res Rejection response.
   * @param {import('express').NextFunction} next Continue for valid requests.
   * @returns {void} Requires explicit JSON for mutations.
   */ (req, res, next) => {
    /** Fixed-width comparison protects the secret value.
     * @type {Buffer} */
    const supplied = Buffer.from(req.get('authorization') ?? '')
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      res.status(401).json({ code: 401, data: null, message: '授权已失效，请重新打开 setting 命令显示的完整地址。' })
      return
    }
    if (req.method !== 'GET' && !req.is('application/json')) {
      res.status(415).json({ code: 415, data: null, message: '只接受 JSON 表单' })
      return
    }
    next()
  }, express.json({ limit: '512kb', inflate: false }), /** Invoke a single route with the bound workspace, never a caller-supplied root.
   * @param {import('express').Request} req Authorized operation.
   * @param {import('express').Response} res API envelope.
   * @returns {Promise<void>} Validated result or guarded failure.
   */ async (req, res) => {
    /** No wildcard traversal or dynamic module lookup.
     * @type {Function|undefined} */
    const handler = routes[`${req.method} ${req.path.slice(1)}`]
    if (!handler)
      throw new WorkspaceError('没有此设置操作', 404)
    res.json({ code: 0, data: await handler(workspace, req.body), message: '' })
  })
  app.use(/** Filter parse errors and unexpected system errors without reflecting submitted bytes.
   * @param {Error} error Service failure.
   * @param {import('express').Request} _req Incoming request.
   * @param {import('express').Response} res Safe status and message.
   * @param {import('express').NextFunction} _next Express error handler marker.
   * @returns {void} Ends the response.
   */ (error, _req, res, _next) => {
    /** Only application validation failures carry user-visible text.
     * @type {boolean} */
    const safe = error instanceof WorkspaceError
    /** Preserve body-parser rejection codes without exposing payloads.
     * @type {number} */
    const code = safe || [400, 413, 415].includes(error.status) ? error.status : 500
    res.status(code).json({ code, data: null, message: safe ? error.message : '请检查配置文件、表单格式和工作区权限' })
  })
  return app
}
