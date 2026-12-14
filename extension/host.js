import { spawnSync } from 'node:child_process'
import { readSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { isPage } from './chrome/protocol.js'

/** Read a single frame without waiting for the browser to close stdin.
 * @param {number} length Number of bytes required, not characters.
 * @returns {Buffer} Complete length prefix or payload.
 * @throws {Error} Rejects truncated input.
 */
function read(length) {
  /** Native pipes may split the header and payload at arbitrary boundaries.
   * @type {Buffer} */
  const bytes = Buffer.alloc(length)
  /** Bytes consumed so far.
   * @type {number} */
  let offset = 0
  while (offset < length) {
    /** Read only to the end of this message.
     * @type {number} */
    const count = readSync(0, bytes, offset, length - offset, null)
    if (!count)
      throw new Error('Incomplete message')
    offset += count
  }
  return bytes
}

/** Chrome starts a fresh process for each sendNativeMessage call.
 * @returns {{workspaces:string[]}|{saved:boolean,workspace?:string}} Choices or a receipt for the selected destination.
 * @throws {Error} Invalid frames and missing workspaces are reported without exposing local details.
 */
function receive() {
  /** Only the installer defines allowed paths. The last argument is Chrome's origin.
   * @type {string[]} */
  const [origin, ...workspaces] = process.argv.slice(2)
  if (workspaces.pop() !== origin)
    return { saved: false }
  /** Chrome frames use unsigned 32-bit lengths in native byte order.
   * @type {number} */
  const length = new Uint32Array(read(4).buffer)[0]
  if (!length || length > 64 * 1024)
    return { saved: false }
  /** Decode strictly so corrupt bytes cannot be silently persisted as another URL.
   * @type {{type:string,workspace?:string,url?:string}} */
  const { type, workspace, url } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(read(length)))
  if (type === 'list')
    return { workspaces }
  if (type !== 'add' || !isPage(url) || !workspaces.includes(workspace) || realpathSync(workspace) !== workspace)
    return { saved: false }
  /** The CLI owns URL validation, workspace locking, duplicate handling and atomic writes.
   * @type {import('node:child_process').SpawnSyncReturns<Buffer>} */
  const result = spawnSync(process.execPath, ['--no-install', '--no-env-file', join(import.meta.dir, '../src/cli.js'), 'add', url], {
    cwd: import.meta.dir,
    env: { LAZYNOTE_ROOT: workspace },
    stdio: 'ignore',
    timeout: 15000,
  })
  return result.status === 0 && !result.error ? { saved: true, workspace } : { saved: false }
}

/** On bad input or transport failure never echo URLs, configuration or CLI diagnostics.
 * @type {ReturnType<typeof receive>} */
let reply
try {
  reply = receive()
}
catch {
  reply = { saved: false }
}
/** stdout is reserved for exactly one length-prefixed UTF-8 message.
 * @type {Buffer} */
const body = Buffer.from(JSON.stringify(reply))
await Bun.write(Bun.stdout, Buffer.concat([new Uint8Array(new Uint32Array([body.length]).buffer), body]))
