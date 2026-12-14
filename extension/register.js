import { lstatSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { host as name } from './chrome/protocol.js'

/** Quote one trusted installation argument in a POSIX launcher. Browser messages travel only on stdin.
 * @param {string} value Absolute executable path, origin or approved workspace.
 * @returns {string} One literal argument, including embedded single quotes.
 */
function quote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** Install by replacement, including executable permissions on re-registration.
 * @param {string} path Destination in Chrome's native host directory.
 * @param {string} text Complete file contents.
 * @param {number} mode Owner-only permissions.
 * @returns {void}
 * @throws {Error} Reports installation errors to the local operator.
 */
function install(path, text, mode) {
  /** Exclusive creation avoids following an existing symlink or truncating its target.
   * @type {string} */
  const temporary = `${path}.${process.pid}`
  writeFileSync(temporary, text, { mode, flag: 'wx' })
  renameSync(temporary, path)
}

/** The unpacked extension ID is unique to the installation directory.
 * @type {string[]} */
const [id, ...roots] = process.argv.slice(2)
if (!/^[a-p]{32}$/.test(id) || !roots.length)
  throw new Error('用法：bun extension/register.js 扩展程序ID 工作区目录 [其他工作区目录…]')
if (!['darwin', 'linux'].includes(process.platform))
  throw new Error('注册程序仅支持 macOS 和 Linux 版的 Google Chrome。')

/** Only local setup can change the allowed destinations; never accept a browser-supplied command.
 * @type {Set<string>} */
const workspaces = new Set()
for (/** One operator-approved directory.
 * @type {string} */ const root of roots) {
  /** Bind to the actual directory, not a mutable symlink or invocation-relative path.
   * @type {string} */
  const path = realpathSync(root)
  if (!lstatSync(join(path, 'links.md'), { throwIfNoEntry: false })?.isFile())
    throw new Error(`${path} 缺少普通文件 links.md，请先运行 lazynote init。`)
  workspaces.add(path)
}

/** Standard per-user native messaging location for Google Chrome.
 * @type {string} */
const directory = join(process.env.HOME, process.platform === 'darwin' ? 'Library/Application Support/Google/Chrome' : '.config/google-chrome', 'NativeMessagingHosts')
/** Chrome requires an absolute executable path and does not inherit a login shell's PATH.
 * @type {string} */
const path = join(directory, name)
/** Chrome passes the caller origin separately from the JSON message.
 * @type {string} */
const origin = `chrome-extension://${id}/`
/** Pin the actual runtime, program and allowlist when the user grants access.
 * @type {string[]} */
const args = [process.execPath, '--no-install', '--no-env-file', join(import.meta.dir, 'host.js'), origin, ...workspaces]
mkdirSync(directory, { recursive: true, mode: 0o700 })
install(path, `#!/bin/sh\nexec ${args.map(quote).join(' ')} "$1"\n`, 0o700)
install(`${path}.json`, JSON.stringify({ name, description: '懒记 · 快捷记录', path, type: 'stdio', allowed_origins: [origin] }), 0o600)
console.log(`已注册 ${path}.json，允许 ${workspaces.size} 个工作区。请在扩展中选择目标工作区。`)
