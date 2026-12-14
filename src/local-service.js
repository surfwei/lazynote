import { execFile } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { parseArgs, promisify } from 'node:util'
import lockfile from 'proper-lockfile'
import { readSettings, workspaceId } from './settings.js'

/** Private discovery material; neither the key nor the setting token is sent during verification.
 * @typedef {{port:number,key:string}} Instance
 */

/** Use local owner-only runtime files even for read-only or shared content directories.
 * @param {string} identity Service kind and canonical workspace digest.
 * @returns {Promise<string>} Path to the ephemeral instance record.
 * @throws {Error} Refuses linked or shared runtime directories.
 */
async function instancePath(identity) {
  /** Private per-user namespace in the OS temporary directory.
   * @type {string} */
  const directory = join(tmpdir(), `lazynote-${process.getuid()}`)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  /** Check existing directories too, especially under a shared /tmp.
   * @type {import('node:fs').Stats} */
  const stats = await lstat(directory)
  if (!stats.isDirectory() || stats.uid !== process.getuid() || (stats.mode & 0o077))
    throw new Error('本机服务临时目录权限不安全，请检查临时目录')
  return join(directory, `${identity}.json`)
}

/** Serialize discovery through listener publication, not for the lifetime of the service.
 * @param {string} path Private record path.
 * @returns {Promise<() => Promise<void>>} Release the short-lived startup lock.
 */
function acquire(path) {
  return lockfile.lock(path, {
    realpath: false, stale: 2000,
    retries: { retries: 60, minTimeout: 50, maxTimeout: 50 },
  })
}

/** A record is only a candidate; never trust a port number or follow arbitrary URLs.
 * @param {string} path Private record path.
 * @returns {Promise<Instance|null>} Valid candidate or null for absent or interrupted writes.
 * @throws {Error} Reports genuine filesystem failures rather than silently duplicating an owner.
 */
async function candidate(path) {
  try {
    /** Only numeric ports and random hex keys are valid discovery fields.
     * @type {Instance|null} */
    const record = JSON.parse(await readFile(path, 'utf8'))
    if (record && Number.isInteger(record.port) && record.port > 0 && record.port <= 65535
      && typeof record.key === 'string' && /^[0-9a-f]{64}$/.test(record.key))
      return record
  }
  catch (error) {
    if (!(error instanceof SyntaxError) && (/** @type {NodeJS.ErrnoException} */ (error)).code !== 'ENOENT')
      throw error
  }
  return null
}

/** Domain-separate service proofs from the management capability.
 * @param {string} key Private, per-start random secret.
 * @param {string} message Purpose and service-specific challenge.
 * @returns {string} Hexadecimal authentication code.
 */
function sign(key, message) {
  return createHmac('sha256', key).update(message).digest('hex')
}

/** Require a fresh signed reply from this root and service, without exposing a token to a stale port.
 * @param {Instance} instance Previous startup record.
 * @param {string} identity Requested kind and workspace identity.
 * @returns {Promise<boolean>} Whether that service still owns the recorded address.
 */
async function verified(instance, identity) {
  /** One-use challenge prevents replay of a previously observed response.
   * @type {string} */
  const challenge = randomBytes(32).toString('hex')
  try {
    /** HEAD avoids downloading content from an unrelated application.
     * @type {Response} */
    const response = await fetch(`http://127.0.0.1:${instance.port}/`, {
      method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(1000),
      headers: { 'X-LazyNote-Challenge': challenge },
    })
    return response.status === 204
      && response.headers.get('X-LazyNote-Proof') === sign(instance.key, `${identity}:${challenge}`)
  }
  catch {
    // A crashed owner may have left an unreachable or non-HTTP port behind.
    return false
  }
}

/** Bun's HTTP adapter reports errno 0 / EADDRINUSE for *all* bind failures, even EPERM.
 * Only on that ambiguous failure, ask the TCP adapter for the actual system error.
 * @param {number} port Failed HTTP candidate.
 * @returns {Promise<void>} Resolves for a collision, including one released since HTTP binding.
 * @throws {Error} Propagates permission, descriptor and other non-collision failures.
 */
async function checkCollision(port) {
  /** Unlike the HTTP adapter, TCP preserves the OS error code.
   * @type {import('node:net').Server} */
  const probe = createTcpServer()
  try {
    probe.listen(port, '127.0.0.1')
    await once(probe, 'listening')
    probe.close()
  }
  catch (error) {
    /** Preserve the actionable system code even if Bun omitted it from the message.
     * @type {NodeJS.ErrnoException} */
    const cause = /** @type {NodeJS.ErrnoException} */ (error)
    if (cause.code !== 'EADDRINUSE')
      throw new Error(`无法监听本机端口 ${port}（${cause.code}）：${cause.message}`)
  }
}

/** Bind each candidate directly; a preliminary port scan would race another process.
 * @param {import('node:http').Server} server Local application listener.
 * @param {number} start Preferred port.
 * @returns {Promise<number>} Bound loopback port.
 * @throws {Error} Only address collisions permit another attempt.
 */
async function listen(server, start) {
  for (/** Candidate port in ascending order.
   * @type {number} */ let port = start; port <= 65535; port++) {
    try {
      server.listen(port, '127.0.0.1')
      await once(server, 'listening')
      return port
    }
    catch (error) {
      /** Native HTTP errors need no second bind; Bun's synthetic one has errno zero.
       * @type {NodeJS.ErrnoException} */
      const cause = /** @type {NodeJS.ErrnoException} */ (error)
      if (cause.code !== 'EADDRINUSE')
        throw error
      if (cause.errno === 0)
        await checkCollision(port)
    }
  }
  throw new Error(`本机端口 ${start}–65535 均已占用，请使用 --port 指定其他端口`)
}

/** Allow only one opt-in browser action and one explicit decimal port.
 * @param {string[]} args Command arguments after web or setting.
 * @returns {{port?:number, open:boolean}} Explicit options, before applying defaults.
 * @throws {Error} Rejects malformed options before starting a listener.
 */
function options(args) {
  /** Strict parser rejects positional arguments, missing values and unknown flags.
   * @type {{values:{port?:string[],open?:boolean[]}}} */
  const { values } = parseArgs({
    args,
    options: {
      port: { type: 'string', multiple: true },
      open: { type: 'boolean', multiple: true },
    },
  })
  if (values.open?.length > 1 || values.port?.length > 1)
    throw new Error('--open 和 --port 不可重复指定')
  /** Raw decimal string, never a named pipe, zero or a fractional port.
   * @type {string|undefined} */
  const raw = values.port?.[0]
  if (raw !== undefined && (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535))
    throw new Error('--port 必须是 1–65535 的整数')
  return { port: raw ? Number(raw) : undefined, open: Boolean(values.open) }
}

/** Install the owner while holding the discovery lock. Failed publication cannot leave a listener.
 * @param {string} path Private instance record.
 * @param {string} identity Requested kind and workspace identity.
 * @param {number} preferred First port to try.
 * @param {(token:string)=>import('express').Express} createApp Construct routes only for the winning command.
 * @returns {Promise<Instance>} New listening instance.
 * @throws {Error} Propagates startup or publication failures.
 */
async function serve(path, identity, preferred, createApp) {
  /** A restart invalidates both proof and management capabilities.
   * @type {string} */
  const key = randomBytes(32).toString('hex')
  /** No probe may grant access to application routes.
   * @type {import('express').Express} */
  const app = createApp(sign(key, 'setting'))
  /** Discovery handles only anonymous loopback HEAD probes; all other requests use application guards.
   * @type {import('node:http').Server} */
  const server = createServer(/** Provide proof without disclosing a root, service kind or credentials.
   * @param {import('node:http').IncomingMessage} req Local HTTP request.
   * @param {import('node:http').ServerResponse} res Local HTTP response.
   * @returns {void} Responds to a probe or continues normal application routing.
   */ (req, res) => {
      /** Browser requests, cross-origin requests and non-probes always pass through application policy.
       * @type {string|string[]|undefined} */
      const challenge = req.headers['x-lazynote-challenge']
      if (req.method === 'HEAD' && req.url === '/' && !req.headers.origin && !req.headers['sec-fetch-site']
        && typeof challenge === 'string' && /^[0-9a-f]{64}$/.test(challenge)) {
        res.writeHead(204, { 'X-LazyNote-Proof': sign(key, `${identity}:${challenge}`), 'Cache-Control': 'no-store' })
        res.end()
        return
      }
      app(req, res)
    })
  /** The listener is already bound before the record is published.
   * @type {Instance} */
  const instance = { port: await listen(server, preferred), key }
  try {
    await writeFile(path, JSON.stringify(instance), { mode: 0o600, flag: 'wx' })
  }
  catch (error) {
    server.close()
    server.closeAllConnections()
    throw error
  }
  /** Release the listener and remove only our own record, even during a simultaneous restart.
   * @returns {Promise<void>} Finishes retiring this instance.
   */
  async function stop() {
    server.close()
    server.closeAllConnections()
    /** Serialize stale-record removal with new launches.
     * @type {() => Promise<void>} */
    const release = await acquire(path)
    try {
      if ((await candidate(path))?.key === key)
        await rm(path)
    }
    finally {
      await release()
    }
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  return instance
}

/** Serve just the selected workspace on loopback.
 * @param {import('./workspace.js').Workspace} workspace Explicit content directory.
 * @param {'web'|'setting'} kind Local service selected by the command.
 * @param {string[]} args Explicit service options.
 * @param {(token:string)=>import('express').Express} createApp Local routes, with an access capability for Setting.
 * @returns {Promise<void>} Resolves after announcing the active listener.
 * @throws {Error} Rejects invalid configuration and startup failures.
 */
export async function startLocalService(workspace, kind, args, createApp) {
  /** Explicit options supersede workspace preferences.
   * @type {ReturnType<typeof options>} */
  const { port: preferred, open } = options(args)
  /** Canonical aliases share an owner, but web and setting never do.
   * @type {string} */
  const identity = `${kind}-${await workspaceId(workspace.root)}`
  /** No runtime files are created under the content root.
   * @type {string} */
  const path = await instancePath(identity)
  /** Exactly one process may probe and publish an owner at a time.
   * @type {() => Promise<void>} */
  const release = await acquire(path)
  /** Live instance, newly bound or verified.
   * @type {Instance} */
  let instance
  /** Reusing processes return without installing their own listener or signal handlers.
   * @type {boolean} */
  let reused = false
  try {
    /** Any previous record must prove its identity before reuse.
     * @type {Instance|null} */
    const existing = await candidate(path)
    if (existing && await verified(existing, identity)) {
      instance = existing
      reused = true
    }
    else {
      await rm(path, { force: true })
      instance = await serve(path, identity, preferred ?? (await readSettings(workspace))[`${kind}Port`], createApp)
    }
  }
  finally {
    await release()
  }
  /** The management token stays in the fragment, never an HTTP URL path or query.
   * @type {string} */
  const fragment = kind === 'setting' ? `/#token=${sign(instance.key, 'setting')}` : ''
  /** Same URL is printed and handed to the system browser without a shell.
   * @type {string} */
  const address = `http://127.0.0.1:${instance.port}${fragment}`
  console.log(`懒记已${reused ? '复用' : '启动'}：${address}`)
  console.log(`内容目录：${workspace.root}`)
  if (open) {
    try {
      await promisify(execFile)(process.platform === 'darwin' ? 'open' : 'xdg-open', [address], { timeout: 10000 })
    }
    catch {
      console.error('浏览器未能自动打开，请手动访问上方地址')
    }
  }
}
