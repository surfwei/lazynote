import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Digests of the exact older generated workflows, never custom workflow files.
 * @type {Set<string>}
 */
const legacyWorkflowDigests = new Set([
  '39737f81395d028272f9ef6c773a2aadb230e54dca9708d4bedb27f4950f48fb',
  '49c852520fb5e359c56c0c7225965a9be090d942697afb1395b7496e90ceb053',
  '5543a1edfb75b0957d40f0dd98f1fde14c932ae1667ee848270637274805885b',
  '98df426416d5e69db2ffbb447cc0c160e6068748ceeddee6cabf9e23838c7ae3',
  '40c04c45129bd37ac5bbc7638edcfa526bf208e5f7e957a2e6563cb3b38d2f34',
  'f1d9c9e8db69aef3eb512fd2c182ed3b50e64ee2de26a716bb61d96fe36aac19',
  '69b76652e0952ff23c5adaad182949d1b48c966e2f6e743368396fe6a56cca1c',
  '85a732f05fa927523e8d51d580520bd2740742e1642f0ebb01e94da6eeed7879',
  '44b76fae6ace61490af637ee5ba4317cbeeb282020bdec0ce0454f4f454986f4',
])

/** Assemble a Pages artifact on the runner using only validated public files.
 * @type {string}
 */
const workflow = `name: Publish LazyNote site

on:
  push:
    branches: [master]
  workflow_dispatch:

permissions: {}

jobs:
  upload:
    if: github.ref == 'refs/heads/master'
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - name: Assemble Pages artifact
        run: |
          python3 -I - <<'PY'
          from pathlib import Path
          import hashlib
          import json
          import os
          import re
          import stat

          def regular(path):
              info = path.lstat()
              if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                  raise SystemExit(f'Expected a regular, unlinked file: {path!r}')
              return path.read_bytes()

          manifest = json.loads(regular(Path('.lazynote-site')))
          if manifest.get('version') != 3 or not isinstance(manifest.get('files'), dict):
              raise SystemExit('Re-export with the current LazyNote version')
          expected = {path: sha for path, sha in manifest['files'].items() if path.startswith('site/')}
          if not {'site/index.html', 'site/links/index.html', 'site/search/index.html',
                  'site/tags/index.html', 'site/archives/index.html', 'site/site.css', 'site/sitemap.xml',
                  'site/publication-search.js', 'site/search.js', 'site/reader.js', 'site/library.json',
                  'site/favicon.svg', 'site/vendor/CARBON-LICENSE'} <= expected.keys():
              raise SystemExit('Missing static site manifest entries')

          output = Path(os.environ['RUNNER_TEMP']) / 'lazynote-pages'
          output.mkdir()
          root = Path('site')
          # Reject stale exports even if their old manifest still matches every byte.
          allowed = re.compile(
              r'(?:search/|tags/|archives/|notes/[\\w-]+/)index[.]html|'
              r'(?:links/|tags/(?:[\\w-]+|pending/[a-f0-9]{64})/|archives/[0-9]{4}/(?:0[1-9]|1[0-2])/)?'
              r'(?:page/(?:[2-9]|[1-9][0-9]+)/)?index[.]html|sitemap[.]xml|site[.]css|'
              r'(?:publication-)?search[.]js|reader[.]js|library[.]json|favicon[.]svg|vendor/CARBON-LICENSE|'
              r'assets/[a-f0-9]{64}[.](?:png|jpg|gif|webp|avif)|'
              r'IBM-Plex(?:-Mono)?-LICENSE[.]txt'
          )

          def copy_site(directory):
              if not stat.S_ISDIR(directory.lstat().st_mode):
                  raise SystemExit(f'Expected a real directory: {directory!r}')
              for path in directory.iterdir():
                  if stat.S_ISDIR(path.lstat().st_mode):
                      copy_site(path)
                      continue
                  name = path.relative_to(root).as_posix()
                  if not allowed.fullmatch(name):
                      raise SystemExit(f'Unexpected static path: {name!r}')
                  data = regular(path)
                  if hashlib.sha256(data).hexdigest() != expected.pop(path.as_posix(), None):
                      raise SystemExit(f'Unexpected or modified static file: {name!r}')
                  target = output / name
                  target.parent.mkdir(parents=True, exist_ok=True)
                  target.write_bytes(data)

          copy_site(root)
          if expected:
              raise SystemExit('Static site incomplete; re-export before deploying')
          PY
      - uses: actions/upload-pages-artifact@v5
        with:
          path: \${{ runner.temp }}/lazynote-pages
          include-hidden-files: false

  deploy:
    needs: upload
    runs-on: ubuntu-latest
    concurrency:
      group: github-pages
      cancel-in-progress: false
    permissions:
      pages: write
      id-token: write
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    steps:
      - uses: actions/deploy-pages@v5
        id: deployment
`

/** Create a directory without accepting an existing symlink or non-directory.
 * @param {string} path Directory below the validated checkout.
 * @returns {Promise<void>} Resolves only for a real directory.
 * @throws {Error} Rejects unsafe paths and filesystem errors.
 */
async function ensureDirectory(path) {
  try {
    await mkdir(path)
  }
  catch (error) {
    if (error?.code !== 'EEXIST')
      throw error
  }
  if (!(await lstat(path)).isDirectory())
    throw new Error(`发布工作流目录必须是真实目录：${path}`)
}

/** Install the generated Pages workflow, upgrading only the exact previous template.
 * @param {string} checkout Root of the local workspace or publication checkout.
 * @param {boolean} [initialize] Preserve custom workflows during workspace initialization.
 * @returns {Promise<'created'|'existing'>} Whether the workflow was created or already present.
 */
export async function ensurePagesWorkflow(checkout, initialize = false) {
  if (!(await lstat(checkout)).isDirectory())
    throw new Error(`发布仓库必须是真实目录：${checkout}`)
  /** Top-level directory for GitHub configuration.
   * @type {string}
   */
  const github = join(checkout, '.github')
  await ensureDirectory(github)
  /** Directory for GitHub Actions workflow files.
   * @type {string}
   */
  const workflows = join(github, 'workflows')
  await ensureDirectory(workflows)
  /** This workflow is the only file the command owns here.
   * @type {string}
   */
  const path = join(workflows, 'pages.yml')
  try {
    await writeFile(path, workflow, { flag: 'wx' })
    return 'created'
  }
  catch (error) {
    if (error?.code !== 'EEXIST')
      throw error
  }
  if (!(await lstat(path)).isFile())
    throw new Error(`拒绝使用非普通文件作为发布工作流：${path}`)
  /** Open the existing workflow without following a symlink or blocking on a named pipe.
   * @type {import('node:fs/promises').FileHandle}
   */
  const existing = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    /** Metadata sampled before checking ownership of the existing file.
     * @type {import('node:fs').Stats}
     */
    const info = await existing.stat()
    if (!info.isFile() || info.nlink !== 1)
      throw new Error(`拒绝使用非普通文件作为发布工作流：${path}`)
    /** Existing workflow bytes, compared without normalizing whitespace or line endings.
     * @type {Buffer}
     */
    const contents = await existing.readFile()
    if (contents.equals(Buffer.from(workflow)))
      return 'existing'
    if (!legacyWorkflowDigests.has(createHash('sha256').update(contents).digest('hex'))) {
      if (initialize)
        return 'existing'
      throw new Error(`已有不同的发布工作流，未覆盖：${path}`)
    }
    /** Sibling staging path for atomic replacement of the generated workflow.
     * @type {string}
     */
    const staging = join(workflows, `.pages-${randomUUID()}.tmp`)
    await writeFile(staging, workflow, { flag: 'wx' })
    try {
      /** Confirm the legacy workflow did not change while staging its replacement.
       * @type {import('node:fs').Stats}
       */
      const current = await lstat(path)
      if (!current.isFile() || current.nlink !== 1 || current.dev !== info.dev || current.ino !== info.ino
        || current.size !== info.size || current.mtimeMs !== info.mtimeMs || current.ctimeMs !== info.ctimeMs)
        throw new Error(`已有不同的发布工作流，未覆盖：${path}`)
      await rename(staging, path)
      return 'existing'
    }
    catch (error) {
      await unlink(staging)
      throw error
    }
  }
  finally {
    await existing.close()
  }
}
