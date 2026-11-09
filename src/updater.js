import { execFile } from 'node:child_process'
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { packageName } from './version.js'

/** Invoke package managers directly, never through an interpolated shell command.
 * @type {typeof execFile.__promisify__}
 */
const execute = promisify(execFile)

/** Installation records are parsed from mise's installed-tools JSON, not guessed from PATH names.
 * @typedef {object} MiseInstallation
 * @property {string} tool Full backend-qualified tool identity.
 * @property {boolean} active Whether mise selected this installed version in the caller context.
 * @property {string|undefined} config Owning mise configuration path when supplied by the manager.
 */

/** Provide actionable source-install guidance without guessing an unpublished repository owner.
 * @type {string}
 */
const manualGuidance = '无法自动更新此 LazyNote 源码或链接安装（source/link）。请在原源码目录手动更新并重新构建、重新链接，或从已发布的 LazyNote npm 包 / GitHub release 重新安装；不会更新 Bun、mise 或 npm 本身。'

/** Check canonical path containment without confusing app with app-other.
 * @param {string} root Canonical installation directory.
 * @param {string} path Canonical executable or package path.
 * @returns {boolean} True only for the directory itself or an actual descendant.
 */
function contains(root, path) {
  /** Path-component-relative comparison handles sibling prefixes and separate volumes safely.
   * @type {string}
   */
  const child = relative(root, path)
  return child === '' || (child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child))
}

/** Extract a filesystem/process error code without treating arbitrary thrown values as records.
 * @param {unknown} error A failed filesystem operation or child process.
 * @returns {string|number|undefined} Structured code supplied by Node's process/filesystem boundary.
 */
function errorCode(error) {
  return error !== null && typeof error === 'object' && 'code' in error && (typeof error.code === 'string' || typeof error.code === 'number')
    ? error.code
    : undefined
}

/** Run one explicit package-manager operation while retaining useful provider diagnostics.
 * @param {string} command Manager executable resolved normally through PATH.
 * @param {string[]} args Exact argument vector; no shell evaluation is permitted.
 * @param {string} cwd Explicit configuration or scratch directory.
 * @returns {Promise<string>} Manager stdout, with stderr forwarded on successful invocations.
 * @throws {Error} Preserves nonzero manager status and output; ENOENT retains its structured code.
 */
async function run(command, args, cwd) {
  try {
    /** Bounded output capture prevents unbounded installation logs from exhausting memory.
     * @type {{stdout: string, stderr: string}}
     */
    const result = await execute(command, args, {
      cwd,
      encoding: 'utf8',
      shell: false,
      maxBuffer: 8 * 1024 * 1024,
    })
    if (result.stderr)
      process.stderr.write(result.stderr)
    return result.stdout
  }
  catch (error) {
    if (errorCode(error) === 'ENOENT')
      throw error
    /** execFile supplies both output streams even when the manager exits nonzero.
     * @type {string[]}
     */
    const details = []
    if (error !== null && typeof error === 'object') {
      for (/** Only process output fields are surfaced; no environment values are inspected.
       * @type {string}
       */ const field of ['stdout', 'stderr']) {
        if (field in error && typeof error[field] === 'string' && error[field].trim())
          details.push(error[field].trim())
      }
    }
    throw new Error(`${command} ${args.join(' ')} 失败（${errorCode(error) ?? 'unknown'}）：${details.join('\n') || (error instanceof Error
      ? error.message
      : 'unknown error')}`, { cause: error })
  }
}

/** Find only mise installations that actually contain this LazyNote executable.
 * @param {string} executable Canonical LazyNote executable, never its source-mode Bun interpreter.
 * @returns {Promise<MiseInstallation|null>} One safe GitHub owner, or no matching mise installation.
 * @throws {Error} Rejects malformed metadata, ambiguous ownership and unsafe matched backends.
 */
async function miseOwner(executable) {
  /** Installed metadata is queried in the caller context so inactive versions cannot impersonate the running selection.
   * @type {string}
   */
  let output
  try {
    output = await run('mise', ['ls', '--installed', '--json'], process.cwd())
  }
  catch (error) {
    if (errorCode(error) === 'ENOENT')
      return null
    throw error
  }
  /** Treat manager data as untrusted until its actual object-of-arrays structure is established.
   * @type {unknown}
   */
  const metadata = JSON.parse(output)
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata))
    throw new Error('mise 安装元数据格式无效；拒绝猜测更新来源。')
  /** Multiple matching records remain ambiguous even when they use the same backend name.
   * @type {MiseInstallation[]}
   */
  const matches = []
  for (/** Full keys preserve the real repository owner from mise, not a configured application constant.
   * @type {[string, unknown]}
   */ const [tool, records] of Object.entries(metadata)) {
    if (!Array.isArray(records))
      throw new TypeError('mise 安装元数据格式无效；拒绝猜测更新来源。')
    for (/** Individual installation fields must be checked before accessing paths.
     * @type {unknown}
     */ const record of records) {
      if (record === null || typeof record !== 'object' || !('install_path' in record) || typeof record.install_path !== 'string' || !isAbsolute(record.install_path))
        throw new Error('mise install_path 元数据无效；拒绝猜测更新来源。')
      /** Canonicalization prevents symlinks and path aliases from supplying a false installation boundary.
       * @type {string}
       */
      let installed
      try {
        installed = await realpath(record.install_path)
      }
      catch (error) {
        if (errorCode(error) === 'ENOENT')
          continue
        throw error
      }
      if (!contains(installed, executable))
        continue
      /** Optional provenance is used only when it really names a configuration file.
       * @type {unknown}
       */
      const source = 'source' in record
        ? record.source
        : undefined
      matches.push({
        tool,
        active: 'active' in record && record.active === true && 'installed' in record && record.installed === true,
        config: source !== null && typeof source === 'object' && 'type' in source && source.type === 'mise.toml' && 'path' in source && typeof source.path === 'string' && isAbsolute(source.path)
          ? source.path
          : undefined,
      })
    }
  }
  if (!matches.length)
    return null
  if (matches.length !== 1)
    throw new Error('mise 对此 LazyNote 安装报告了多个所有者；拒绝自动更新。')
  /** A backend match owns the update decision even if it is unsafe; never fall through to npm.
   * @type {MiseInstallation}
   */
  const owner = matches[0]
  if (!/^github:[\w.-]+\/lazynote$/i.test(owner.tool))
    throw new Error(`mise 匹配的 ${owner.tool} 不是 LazyNote GitHub release 安装；拒绝更新其他工具。`)
  if (!owner.active)
    throw new Error('mise 匹配的 LazyNote 版本未激活或未确认安装；请先选择正确版本再更新。')
  return owner
}

/** Upgrade LazyNote only through the package manager that demonstrably owns the running installation.
 * @returns {Promise<void>} Completes the selected manager operation and relays its output.
 * @throws {Error} Rejects source links, unsafe provenance and failed manager operations without fallback.
 */
export async function update() {
  /** Bun embeds module URLs under $bunfs (or ~BUN on Windows) for standalone executables.
   * @type {boolean}
   */
  const compiled = import.meta.url.includes('/$bunfs/') || import.meta.url.includes('/~BUN/')
  /** Source mode resolves LazyNote's own entrypoint, not process.execPath (which is merely Bun).
   * @type {string}
   */
  const executable = await realpath(compiled
    ? process.execPath
    : fileURLToPath(new URL('./cli.js', import.meta.url)))
  /** mise ownership takes precedence only when canonical installation containment proves it.
   * @type {MiseInstallation|null}
   */
  const owner = await miseOwner(executable)
  if (owner) {
    /** Config context preserves the owning pin; records without a source require explicit inactive inclusion away from caller notes.
     * @type {string}
     */
    const cwd = owner.config
      ? dirname(await realpath(owner.config))
      : homedir()
    /** Every upgrade names precisely one full GitHub backend; --bump moves beyond an exact configured release pin.
     * @type {string[]}
     */
    const args = [
      'upgrade',
      '--bump',
      ...(owner.config
        ? []
        : ['--inactive']),
      owner.tool,
    ]
    process.stdout.write(await run('mise', args, cwd))
    return
  }
  if (compiled)
    throw new Error(`无法确认此 LazyNote 二进制的 mise 安装来源。${manualGuidance}`)
  /** npm commands and package lifecycle scripts run outside the caller's notes directory.
   * @type {string}
   */
  const scratch = await mkdtemp(join(tmpdir(), 'lazynote-update-'))
  try {
    /** Both npm location queries must describe one consistent global destination.
     * @type {string}
     */
    const root = (await run('npm', ['root', '--global'], scratch)).trim()
    /** Explicit prefix prevents npm from redirecting the upgrade based on the caller's project configuration.
     * @type {string}
     */
    const prefix = (await run('npm', ['prefix', '--global'], scratch)).trim()
    if (!isAbsolute(root) || !isAbsolute(prefix))
      throw new Error(manualGuidance)
    /** npm's platform-specific global layout must agree with the separately confirmed prefix.
     * @type {string}
     */
    const expectedRoot = join(prefix, ...(process.platform === 'win32'
      ? ['node_modules']
      : ['lib', 'node_modules']))
    if (await realpath(root) !== await realpath(expectedRoot))
      throw new Error(`npm root 与 prefix 不一致。${manualGuidance}`)
    /** A global npm link points at user-owned source and must never be replaced automatically.
     * @type {string}
     */
    const candidate = join(root, packageName)
    /** Installed source root is independent of the caller's cwd and its package.json.
     * @type {string}
     */
    const sourceRoot = await realpath(fileURLToPath(new URL('../', import.meta.url)))
    if ((await lstat(candidate)).isSymbolicLink() || await realpath(candidate) !== sourceRoot || sourceRoot !== resolve(await realpath(root), packageName) || !contains(sourceRoot, executable))
      throw new Error(manualGuidance)
    /** Private packages identify development checkouts rather than a published npm installation.
     * @type {unknown}
     */
    const manifest = JSON.parse(await readFile(join(candidate, 'package.json'), 'utf8'))
    if (manifest === null || typeof manifest !== 'object' || !('name' in manifest) || manifest.name !== packageName || ('private' in manifest && manifest.private === true))
      throw new Error(manualGuidance)
    process.stdout.write(await run('npm', [
      'install',
      '--global',
      '--prefix',
      await realpath(prefix),
      `${packageName}@latest`,
    ], scratch))
  }
  catch (error) {
    if (errorCode(error) === 'ENOENT')
      throw new Error(manualGuidance, { cause: error })
    throw error
  }
  finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
