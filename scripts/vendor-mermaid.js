import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/** The complete browser bundle is versioned with source, not rebuilt from Mermaid's dependency tree.
 * @type {string} */
const vendor = fileURLToPath(new URL('../public/vendor/', import.meta.url))
/** Package pin and byte identity make restoring the vendored distribution reproducible.
 * @type {{package:string,version:string,file:string,sha256:string,license:string}} */
const pin = JSON.parse(await readFile(join(vendor, 'mermaid.json'), 'utf8'))
/** Dependency installation is temporary and never touches the application's manifest or lock.
 * @type {string} */
const temporary = await mkdtemp(join(tmpdir(), 'lazynote-mermaid-'))
try {
  await writeFile(join(temporary, 'package.json'), JSON.stringify({ private: true, dependencies: { mermaid: pin.version } }))
  /** Download the pinned official distribution without executing third-party lifecycle scripts.
   * @type {import('node:child_process').SpawnSyncReturns<Buffer>} */
  const result = spawnSync(process.execPath, ['install', '--production', '--ignore-scripts', '--linker=hoisted'], { cwd: temporary, stdio: 'inherit' })
  if (result.error)
    throw result.error
  if (result.status !== 0)
    throw new Error('Unable to download the pinned Mermaid distribution')
  /** Complete browser runtime, including all supported diagram types.
   * @type {Buffer} */
  const bundle = await readFile(join(temporary, 'node_modules/mermaid/dist', pin.file))
  /** Preserve the upstream license beside the browser code.
   * @type {Buffer} */
  const license = await readFile(join(temporary, 'node_modules/mermaid/LICENSE'))
  if (createHash('sha256').update(bundle).digest('hex') !== pin.sha256)
    throw new Error('Mermaid browser bundle does not match the recorded SHA256; no vendor files were replaced')
  await writeFile(join(vendor, pin.file), bundle)
  await writeFile(join(vendor, pin.license), license)
}
finally {
  await rm(temporary, { recursive: true, force: true })
}
console.log(`Restored complete Mermaid ${pin.version} browser distribution`)
