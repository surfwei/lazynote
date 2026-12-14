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

/** Bun's compile.assets is the API equivalent of the installed --compile --asset dist flags.
 * The directory is embedded at /$bunfs/root/dist, beside the compiled entry point.
 * @type {Awaited<ReturnType<typeof build>>} */
const result = await build({
  entrypoints: ['./src/cli.js'],
  target: 'bun',
  minify: true,
  compile: {
    outfile: join(staging, packageName),
    assets: [
      './dist', './src/client/carbon.css', './src/client/fonts', './src/publication.css',
      './src/client/publication-search.js', './src/client/search.js',
      './public/IBM-Plex-LICENSE.txt', './public/IBM-Plex-Mono-LICENSE.txt',
    ],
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
