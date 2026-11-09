import { execFile } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vite-plus/test'

/** Exercise the updater in a separate Bun process with real executable manager fixtures.
 * @type {typeof execFile.__promisify__}
 */
const execute = promisify(execFile)

/** Installation scenarios retain all manager state outside the user's actual installation.
 * @typedef {object} Installation
 * @property {string} root Temporary installation boundary.
 * @property {string} installed Package root whose CLI invokes the production updater.
 * @property {string} prefix npm global prefix.
 * @property {string} notes Caller content directory that must remain untouched.
 * @property {string} config mise configuration file used to select the owning context.
 * @property {NodeJS.ProcessEnv} env Environment selecting only fixture manager executables.
 */

/** Create executable manager fixtures that install a newer package instead of echoing arguments.
 * @returns {Promise<Installation>} Isolated executable, source, configuration, and caller directories.
 */
async function installation() {
  /** Every test owns its filesystem and manager state.
   * @type {string}
   */
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lazynote-updater-')))
  /** Actual npm global installation layout.
   * @type {string}
   */
  const prefix = join(root, 'npm-prefix')
  /** Package root mirrors a published global installation.
   * @type {string}
   */
  const installed = join(prefix, 'lib/node_modules/lazynote')
  /** Fake executables are resolved by the real child-process PATH lookup.
   * @type {string}
   */
  const bin = join(root, 'bin')
  /** Upgrades must not use this directory for npm lifecycle commands.
   * @type {string}
   */
  const notes = join(root, 'notes')
  /** A real config file allows testing mise's configuration context.
   * @type {string}
   */
  const config = join(root, 'config/mise.toml')
  await mkdir(join(installed, 'src'), { recursive: true })
  await mkdir(bin)
  await mkdir(notes)
  await mkdir(dirname(config))
  await writeFile(config, '[tools]\n"github:fixture-owner/lazynote" = "1.0.0"\n')
  await writeFile(join(notes, 'inbox.md'), 'untouched private notes\n')
  await copyFile(fileURLToPath(new URL('../src/updater.js', import.meta.url)), join(installed, 'src/updater.js'))
  await copyFile(fileURLToPath(new URL('../src/version.js', import.meta.url)), join(installed, 'src/version.js'))
  await writeFile(join(installed, 'package.json'), JSON.stringify({ name: 'lazynote', version: '1.0.0', type: 'module' }))
  await writeFile(join(installed, 'src/cli.js'), `import { update } from './updater.js'
import { readFileSync } from 'node:fs'
if (process.argv[2] === '-v') console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
else { try { await update() } catch (error) { console.error(error.message); process.exitCode = 1 } }
`)
  await writeFile(join(root, 'mise.json'), '{}')
  /** Both managers enforce their installation semantics and mutate only the installed fixture.
   * @type {string}
   */
  const manager = `#!${process.execPath}
import { readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
const root = process.env.FIXTURE_ROOT
const installed = process.env.FIXTURE_INSTALLED
const args = process.argv.slice(2)
const name = basename(process.argv[1])
const state = JSON.parse(readFileSync(join(root, 'manager-state.json'), 'utf8'))
function die(message, code = 1) { console.error(message); process.exit(code) }
if (name === 'mise' && args.join(' ') === 'ls --installed --json') {
  if (state.discoveryFailure) die('mise discovery unavailable', 21)
  console.log(readFileSync(join(root, 'mise.json'), 'utf8'))
} else if (name === 'mise') {
  if (args[0] !== 'upgrade' || args[1] !== '--bump' || args.at(-1) !== 'github:fixture-owner/lazynote' || args.some(arg => !['upgrade', '--bump', '--inactive', 'github:fixture-owner/lazynote'].includes(arg))) die('refusing unscoped manager upgrade')
  if (state.requireInactive && !args.includes('--inactive')) die('inactive installation context requires explicit inclusion')
  if (state.requireConfig && realpathSync(process.cwd()) !== dirname(realpathSync(join(root, 'config/mise.toml')))) die('wrong mise configuration context')
  if (state.miseFailure) die('GitHub release download failed: fixture diagnostic', 23)
  const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')); pkg.version = '2.0.0'; writeFileSync(join(installed, 'package.json'), JSON.stringify(pkg))
  if (state.requireConfig) writeFileSync(join(root, 'config/mise.toml'), '[tools]\\n"github:fixture-owner/lazynote" = "2.0.0"\\n')
  console.log('installed LazyNote 2.0.0 from GitHub')
} else if (name === 'npm' && args.join(' ') === 'root --global') console.log(state.npmRoot || join(root, 'npm-prefix/lib/node_modules'))
else if (name === 'npm' && args.join(' ') === 'prefix --global') console.log(state.npmPrefix || join(root, 'npm-prefix'))
else if (name === 'npm') {
  if (args.length !== 5 || args[0] !== 'install' || args[1] !== '--global' || args[2] !== '--prefix' || args[3] !== join(root, 'npm-prefix') || args[4] !== 'lazynote@latest') die('refusing unscoped npm installation')
  if (realpathSync(process.cwd()) === realpathSync(join(root, 'notes'))) die('npm lifecycle ran inside private notes')
  if (state.npmFailure) die('npm registry refused fixture update', 24)
  const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')); pkg.version = '3.0.0'; writeFileSync(join(installed, 'package.json'), JSON.stringify(pkg))
  console.log('installed LazyNote 3.0.0 from npm')
} else die('unexpected manager invocation')
`
  await writeFile(join(root, 'manager-state.json'), '{}')
  for (/** Managers are separate real executables, not monkeypatched process calls.
   * @type {string}
   */ const name of ['mise', 'npm']) {
    await writeFile(join(bin, name), manager)
    await chmod(join(bin, name), 0o755)
  }
  return {
    root,
    installed,
    prefix,
    notes,
    config,
    env: {
      ...process.env,
      PATH: bin,
      FIXTURE_ROOT: root,
      FIXTURE_INSTALLED: installed,
    },
  }
}

/** Invoke the installed CLI with the same runtime as the test environment.
 * @param {Installation} fixture Isolated installation and executable managers.
 * @param {string[]} args CLI arguments.
 * @returns {Promise<{stdout: string, stderr: string}>} Actual subprocess output or its nonzero rejection.
 */
async function run(fixture, args = ['update']) {
  return execute(process.execPath, [
    join(fixture.installed, 'src/cli.js'),
    ...args,
  ], {
    cwd: fixture.notes,
    env: fixture.env,
    encoding: 'utf8',
    timeout: 10_000,
  })
}

/** Store installed provenance exactly in mise's object-of-record-arrays format.
 * @param {Installation} fixture Isolated installation.
 * @param {Record<string, unknown[]>} records Installed metadata for external mise fixture.
 * @returns {Promise<void>} Writes only test-owned metadata.
 */
async function provenance(fixture, records) {
  await writeFile(join(fixture.root, 'mise.json'), JSON.stringify(records))
}

/** Configure only external-manager behavior, never updater internals.
 * @param {Installation} fixture Isolated installation.
 * @param {Record<string, unknown>} state Manager installation behavior.
 * @returns {Promise<void>} Persists fixture-manager inputs.
 */
async function managerState(fixture, state) {
  await writeFile(join(fixture.root, 'manager-state.json'), JSON.stringify(state))
}

test('mise provenance upgrades the matching GitHub installation in its owning configuration', /** Verify installed consumer version, preserved notes and untouched unrelated tools.
 * @returns {Promise<void>} Completes a real executable-manager upgrade.
 */ async () => {
  /** Independent installed package and caller workspace.
   * @type {Installation}
   */
    const fixture = await installation()
    try {
      await provenance(fixture, {
        'github:fixture-owner/lazynote': [
          {
            version: '1.0.0',
            requested_version: '1',
            install_path: fixture.installed,
            installed: true,
            active: true,
            source: { type: 'mise.toml', path: fixture.config },
          },
        ],
        'bun': [
          {
            version: '1.4.2',
            install_path: dirname(process.execPath),
            installed: true,
            active: true,
          },
        ],
      })
      await managerState(fixture, { requireConfig: true, npmFailure: true })
      expect((await run(fixture)).stdout).toContain('installed LazyNote 2.0.0 from GitHub')
      expect((await run(fixture, ['-v'])).stdout.trim()).toBe('2.0.0')
      expect(await readFile(join(fixture.notes, 'inbox.md'), 'utf8')).toBe('untouched private notes\n')
      expect(await readFile(fixture.config, 'utf8')).toContain('"github:fixture-owner/lazynote" = "2.0.0"')
    }
    finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })

test('npm upgrade identifies the CLI package rather than its mise-managed Bun interpreter', /** Interpreter provenance must never route a source CLI to a Bun upgrade.
 * @returns {Promise<void>} Confirms actual installed version changes through npm only.
 */ async () => {
  /** Real package installation with an unrelated runtime owner.
   * @type {Installation}
   */
    const fixture = await installation()
    try {
      await provenance(fixture, {
        bun: [
          {
            version: '1.4.2',
            install_path: dirname(await realpath(process.execPath)),
            installed: true,
            active: true,
          },
        ],
      })
      expect((await run(fixture)).stdout).toContain('installed LazyNote 3.0.0 from npm')
      expect((await run(fixture, ['-v'])).stdout.trim()).toBe('3.0.0')
      expect(await readFile(join(fixture.notes, 'inbox.md'), 'utf8')).toBe('untouched private notes\n')
    }
    finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })

test('mise records without config metadata remain scoped to their exact GitHub backend', /** Missing source metadata requires inclusion outside its originating project, not a guessed owner.
 * @returns {Promise<void>} Upgrades the identified executable through the exact backend.
 */ async () => {
  /** Installed provenance deliberately lacks requested_version and source.
   * @type {Installation}
   */
    const fixture = await installation()
    try {
      await provenance(fixture, {
        'github:fixture-owner/lazynote': [
          {
            version: '1.0.0',
            install_path: fixture.installed,
            installed: true,
            active: true,
          },
        ],
      })
      await managerState(fixture, { requireInactive: true })
      await run(fixture)
      expect((await run(fixture, ['-v'])).stdout.trim()).toBe('2.0.0')
    }
    finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })

test('a sibling path prefix is not mise installation containment', /** app and app-other cannot share ownership merely because their strings overlap.
 * @returns {Promise<void>} Uses npm when a GitHub record owns only a sibling path.
 */ async () => {
  /** Separate filesystem installation and misleading sibling prefix.
   * @type {Installation}
   */
    const fixture = await installation()
    try {
    /** Removing the last character forms a real but non-owning path prefix.
     * @type {string}
     */
      const sibling = fixture.installed.slice(0, -1)
      await mkdir(sibling)
      await provenance(fixture, {
        'github:fixture-owner/lazynote': [
          {
            version: '1.0.0',
            install_path: sibling,
            installed: true,
            active: true,
          },
        ],
      })
      await run(fixture)
      expect((await run(fixture, ['-v'])).stdout.trim()).toBe('3.0.0')
    }
    finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })

test.each([
  [
    'inactive',
    {
      'github:fixture-owner/lazynote': [
        { active: false },
      ],
    },
  ],
  [
    'non-GitHub',
    {
      'npm:lazynote': [
        { active: true },
      ],
    },
  ],
  [
    'ambiguous',
    {
      'github:fixture-owner/lazynote': [
        { active: true },
        { active: true },
      ],
    },
  ],
])('refuses %s matched mise provenance without trying npm', /** A matched but unsafe owner must not fall through to an otherwise upgradable npm installation.
 * @param {string} label Scenario description.
 * @param {Record<string, {active: boolean}[]>} records Ownership records to complete with this installation.
 * @returns {Promise<void>} Preserves the original installed version on refusal.
 */ async (label, records) => {
  /** npm would successfully upgrade if the unsafe mise route accidentally fell through.
   * @type {Installation}
   */
    const fixture = await installation()
    try {
    /** Complete metadata shares the real CLI installation boundary.
     * @type {Record<string, unknown[]>}
     */
      const metadata = {}
      for (/** Explicit backend names are supplied by the real manager metadata shape.
     * @type {[string, {active: boolean}[]]}
     */ const [tool, rows] of Object.entries(records)) {
        metadata[tool] = rows.map(/** Add actual installed filesystem provenance.
       * @param {{active: boolean}} row Active ownership supplied by the scenario.
       * @returns {object} Complete mise installation record.
       */ row => ({
            ...row,
            install_path: fixture.installed,
            installed: true,
            version: '1.0.0',
          }),
        )
      }
      await provenance(fixture, metadata)
      await expect(run(fixture)).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringMatching(/mise/i),
      })
      expect((await run(fixture, ['-v'])).stdout.trim()).toBe('1.0.0')
    }
    finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })

test.each(['mise', 'npm'])('%s failures preserve manager diagnostics and never switch channel', /** Nonzero package-manager failure must stay a failure rather than triggering another installer.
 * @param {string} manager Selected manager whose real executable fails.
 * @returns {Promise<void>} Leaves the installed version and notes unchanged.
 */ async (manager) => {
  /** The alternative manager is capable of succeeding, exposing accidental fallback.
   * @type {Installation}
   */
    const fixture = await installation()
    try {
      if (manager === 'mise') {
        await provenance(fixture, {
          'github:fixture-owner/lazynote': [
            {
              version: '1.0.0',
              install_path: fixture.installed,
              installed: true,
              active: true,
            },
          ],
        })
      }
      await managerState(fixture, manager === 'mise'
        ? { miseFailure: true }
        : { npmFailure: true })
      await expect(run(fixture)).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining(manager === 'mise'
          ? 'GitHub release download failed'
          : 'npm registry refused'),
      })
      expect((await run(fixture, ['-v'])).stdout.trim()).toBe('1.0.0')
    }
    finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })

test('npm-linked source workspaces refuse automatic replacement with manual reinstall guidance', /** A global link is not evidence that npm owns the source checkout.
 * @returns {Promise<void>} Leaves both linked source and private caller content unchanged.
 */ async () => {
  /** Move the package into a source checkout and expose it via a normal npm link.
   * @type {Installation}
   */
    const fixture = await installation()
    try {
    /** Separate global directory holds only a symlink to the actual checkout.
     * @type {string}
     */
      const globalRoot = join(fixture.root, 'linked-global/lib/node_modules')
      await mkdir(globalRoot, { recursive: true })
      await symlink(fixture.installed, join(globalRoot, 'lazynote'), 'dir')
      await managerState(fixture, {
        npmRoot: globalRoot,
        npmPrefix: join(fixture.root, 'linked-global'),
      })
      await expect(run(fixture)).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringMatching(/source|源码|link|链接/i),
      })
      expect((await run(fixture, ['-v'])).stdout.trim()).toBe('1.0.0')
      expect(await readFile(join(fixture.notes, 'inbox.md'), 'utf8')).toBe('untouched private notes\n')
    }
    finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })

test('npm root and prefix disagreement cannot redirect an update to another installation', /** Both manager location queries must agree on the global installation being replaced.
 * @returns {Promise<void>} Refuses an unconfirmed destination prefix.
 */ async () => {
  /** npm root still points at this package, but npm prefix names a different destination.
   * @type {Installation}
   */
    const fixture = await installation()
    try {
      await mkdir(join(fixture.root, 'other-prefix'))
      await managerState(fixture, {
        npmPrefix: join(fixture.root, 'other-prefix'),
      })
      await expect(run(fixture)).rejects.toMatchObject({ code: 1 })
      expect((await run(fixture, ['-v'])).stdout.trim()).toBe('1.0.0')
    }
    finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })

test('canonical mise installation paths may resolve through a filesystem alias', /** Provenance follows real installation paths rather than requiring identical symlink spelling.
 * @returns {Promise<void>} Upgrades the canonical executable installation.
 */ async () => {
  /** Alias points to the same physical package root.
   * @type {Installation}
   */
    const fixture = await installation()
    try {
    /** mise may report an installation through its configured data-directory symlink.
     * @type {string}
     */
      const alias = join(fixture.root, 'mise-install-alias')
      await symlink(fixture.installed, alias, 'dir')
      await provenance(fixture, {
        'github:fixture-owner/lazynote': [
          {
            version: '1.0.0',
            install_path: alias,
            installed: true,
            active: true,
          },
        ],
      })
      await run(fixture)
      expect((await run(fixture, ['-v'])).stdout.trim()).toBe('2.0.0')
    }
    finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })

test('mise discovery failure cannot silently switch an installation to npm', /** Unknown manager state is not permission to replace a potentially mise-owned installation.
 * @returns {Promise<void>} Preserves both original version and useful discovery diagnostics.
 */ async () => {
  /** npm would succeed if a failed provenance lookup were incorrectly treated as absence.
   * @type {Installation}
   */
    const fixture = await installation()
    try {
      await managerState(fixture, { discoveryFailure: true })
      await expect(run(fixture)).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining('mise discovery unavailable'),
      })
      expect((await run(fixture, ['-v'])).stdout.trim()).toBe('1.0.0')
    }
    finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })

test('source installations without a global npm package receive manual reinstall guidance', /** A missing global root must be a clear refusal, not a raw filesystem error or an implicit install.
 * @returns {Promise<void>} Leaves the source fixture untouched.
 */ async () => {
  /** Simulate Bun-link or a direct source command when npm has never installed LazyNote.
   * @type {Installation}
   */
    const fixture = await installation()
    try {
      await managerState(fixture, {
        npmRoot: join(fixture.root, 'absent-prefix/lib/node_modules'),
        npmPrefix: join(fixture.root, 'absent-prefix'),
      })
      await expect(run(fixture)).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringMatching(/source\/link/),
      })
      expect((await run(fixture, ['-v'])).stdout.trim()).toBe('1.0.0')
    }
    finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })
