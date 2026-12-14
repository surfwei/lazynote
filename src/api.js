import express from 'express'
import { readSettings, workspaceId } from './settings.js'
import { WorkspaceError } from './workspace.js'

/**
 * Expose same-origin loopback readonly workspace routes.
 * @param {import('./workspace.js').Workspace} workspace Content workspace.
 * @returns {import('express').Express} Readonly HTTP application.
 */
export function createApplication(workspace) {
  /** Readonly Express application with loopback and same-origin access guards.
 * @type {import('express').Express} */
  const app = express()
  app.disable('x-powered-by')
  app.use(/**
   * Protect both the installed frontend and the API from cross-origin requests and mutations.
   * @param {import('express').Request} req Incoming request.
   * @param {import('express').Response} res Outgoing response.
   * @param {import('express').NextFunction} next Continue a permitted request.
   * @returns {void} Writes a rejection or continues routing.
   */ (req, res, next) => {
    /** Untrusted Host header whose destination must be a permitted loopback name.
 * @type {string} */
      const host = req.get('host') || ''
      try {
      /** Parsed request target used to compare the browser Origin against the local service.
 * @type {URL} */
        const target = new URL(`http://${host}`)
        if (target.host !== host || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname))
          throw new Error('请求目标不是本机地址')
        /** Optional browser Origin header; a different origin is rejected before reading notes.
 * @type {string | undefined} */
        const origin = req.get('origin')
        if (origin !== undefined && origin !== target.origin)
          throw new Error('请求来源与本机服务不同源')
        if (!['same-origin', 'none'].includes(req.get('sec-fetch-site') ?? 'none'))
          throw new Error('拒绝跨站请求')
      }
      catch {
        res.status(403).json({ code: 403, data: null, message: '仅允许本机同源访问' })
        return
      }
      res.setHeader('Cache-Control', 'no-store')
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD')
        res.status(405).json({ code: 405, data: null, message: '网页仅支持只读访问' })
        return
      }
      next()
    })
  app.get('/api/settings', /** Expose only validated general preferences, never the source file.
   * @param {import('express').Request} _req Guarded same-origin request.
   * @param {import('express').Response} res Readonly preferences response.
   * @returns {Promise<void>} Supplies a stable local storage scope and current settings.
   */ async (_req, res) => {
      res.json({
        code: 0,
        data: { workspaceId: await workspaceId(workspace.root), ...await readSettings(workspace) },
        message: '',
      })
    })
  app.get('/api/workspace', /**
   * Return the current workspace using the standard response envelope.
   * @param {import('express').Request} req Incoming request.
   * @param {import('express').Response} res Outgoing response.
   * @returns {Promise<void>} Completes the snapshot response.
   */ async (req, res) => {
      /** An old tab may still have another directory's local history and scroll positions.
       * @type {string|undefined} */
      const expected = req.get('X-LazyNote-Workspace')
      if (expected && expected !== await workspaceId(workspace.root)) {
        res.status(409).json({ code: 409, data: null, message: '此地址已切换工作区，请重新加载网页后再阅读。' })
        return
      }
      res.json({
        code: 0,
        data: await workspace.snapshot(),
        message: '',
      })
    })
  app.use('/api', /**
   * Reject unknown readonly API routes.
   * @param {import('express').Request} _req Incoming request.
   * @param {import('express').Response} res Outgoing response.
   * @returns {void} Writes the not-found envelope.
   */ (_req, res) => {
      res.status(404).json({ code: 404, data: null, message: '接口不存在' })
    })
  /** Translate failures through the standard readonly API response envelope.
   * @type {import('express').ErrorRequestHandler}
   */
  const errors /**
   * Translate workspace and unexpected errors without exposing private paths.
   * @param {unknown} error Caught failure.
   * @param {import('express').Request} _req Incoming request.
   * @param {import('express').Response} res Outgoing response.
   * @param {import('express').NextFunction} _next Express error-handler arity.
   * @returns {void} Writes the failure envelope.
   */ = (error, _req, res, _next) => {
      if (error instanceof WorkspaceError) {
        res.status(error.status).json({ code: error.status, data: null, message: error.message })
        return
      }
      console.error('本地文件读取失败', error instanceof Error
        ? error.message
        : '未知错误')
      res.status(500).json({ code: 500, data: null, message: '本地文件读取失败，请检查终端输出与文件权限' })
    }
  app.use(errors)
  return app
}
