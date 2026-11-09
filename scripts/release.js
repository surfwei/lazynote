import { build } from 'bun'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { packageName, version } from '../src/version.js'

/** Build root selects only repository-owned inputs, regardless of the invoking directory.
 * @type {string} */
const root = fileURLToPath(new URL('..', import.meta.url))
process.chdir(root)
if (!['darwin', 'linux'].includes(process.platform) || !['arm64', 'x64'].includes(process.arch))
  throw new Error('Native releases currently support macOS and Linux on arm64 or x64')
if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version))
  throw new Error('The package manifest must contain a release version')
await readFile(join(root, 'dist/index.html'))

/** Native platform name used by GitHub release asset selection, including mise.
 * @type {string} */
const platform = `${process.platform}-${process.arch}`
/** All generated release files remain outside package source and frontend output.
 * @type {string} */
const output = join(root, 'release')
/** Archive staging directory contains only the standalone executable.
 * @type {string} */
const staging = join(output, platform)
await rm(staging, { recursive: true, force: true })
await mkdir(staging, { recursive: true })

/** Convert jsdom's disk-only asset lookups into actual embedded assets, not build-machine paths.
 * Scripts and external resources remain disabled by LazyNote's collector.
 * @type {import('bun').BunPlugin} */
const jsdomAssets = {
  name: 'jsdom-runtime-assets',
  /** Register loaders for the two jsdom modules that eagerly resolve runtime files.
   * @param {import('bun').PluginBuilder} builder Bun build hooks.
   * @returns {void} Installs dependency-specific asset loaders.
   */
  setup(builder) {
    builder.onLoad({ filter: /[/\\]jsdom[/\\]lib[/\\]jsdom[/\\]living[/\\](?:helpers[/\\]style-rules|xhr[/\\]XMLHttpRequest-impl)\.js$/ }, /** Preserve real dependency code while embedding its runtime files.
     * @param {{ path: string }} args Dependency module selected by the build.
     * @returns {Promise<{ contents: string; loader: 'js' }>} Module with build-resolved asset imports.
     * @throws {Error} Rejects changed dependency layouts instead of silently shipping a broken binary.
     */ async (args) => {
        /** Original installed dependency source, transformed only during bundling.
         * @type {string} */
        const source = await readFile(args.path, 'utf8')
        /** Asset-loading expression replaced by Bun's own text or file import loader.
         * @type {RegExp} */
        const lookup = args.path.endsWith('style-rules.js')
          ? /const defaultStyleSheet = fs\.readFileSync\(\s*path\.resolve\(__dirname, "\.\.\/\.\.\/browser\/default-stylesheet\.css"\),\s*\{ encoding: "utf-8" \}\s*\);/
          : /const syncWorkerFile = require\.resolve \? require\.resolve\("\.\/xhr-sync-worker\.js"\) : null;/
        if (!lookup.test(source))
          throw new Error(`Unsupported jsdom runtime asset loader: ${args.path}`)
        /** Imported CSS is embedded as text; the lazily used worker retains its actual file bytes.
         * @type {string} */
        const assetImport = args.path.endsWith('style-rules.js')
          ? 'import defaultStyleSheet from "../../browser/default-stylesheet.css" with { type: "text" };'
          : 'import syncWorkerFile from "./xhr-sync-worker.js" with { type: "file" };'
        return { contents: `${assetImport}\n${source.replace(lookup, '')}`, loader: 'js' }
      })
  },
}

/** Bun's compile.assets is the API equivalent of the installed --compile --asset dist flags.
 * The directory is embedded at /$bunfs/root/dist, beside the compiled entry point.
 * @type {Awaited<ReturnType<typeof build>>} */
const result = await build({
  entrypoints: ['./src/cli.js'],
  target: 'bun',
  minify: true,
  plugins: [jsdomAssets],
  compile: {
    outfile: join(staging, packageName),
    assets: ['./dist'],
  },
})
if (!result.success)
  throw new AggregateError(result.logs, 'Unable to compile the standalone LazyNote executable')

/** Versioned native archive name contains platform and architecture for mise discovery.
 * @type {string} */
const archiveName = `${packageName}-${version}-${platform}.tar.gz`
/** Archive path outside staging avoids including the archive in itself.
 * @type {string} */
const archivePath = join(output, archiveName)
execFileSync('tar', [
  '-czf',
  archivePath,
  '-C',
  staging,
  packageName,
], { stdio: 'inherit' })
/** SHA256 is recorded over the exact downloadable archive bytes.
 * @type {string} */
const checksum = createHash('sha256').update(await readFile(archivePath)).digest('hex')
await writeFile(join(output, `${packageName}-${version}-${platform}.sha256`), `${checksum}  ${archiveName}\n`)
