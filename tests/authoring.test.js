import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Workspace } from '../src/workspace.js'

/** Fresh workspace per example, never the user's project.
 * @type {string} */
let root
/** Direct CLI execution exercises argument validation and nonzero results.
 * @type {typeof execFile.__promisify__} */
const execute = promisify(execFile)

/** Run authoring without any usable provider or real credentials.
 * @param {...string} args Public command and arguments.
 * @returns {Promise<{stdout:string,stderr:string}>} Process output on success.
 */
function run(...args) {
  return execute(fileURLToPath(new URL('../src/cli.js', import.meta.url)), args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, LAZYNOTE_ROOT: root, OPENAI_API_KEY: '', OPENAI_MODEL: '', OPENAI_BASE_URL: 'invalid' },
  })
}

beforeEach(/** Create only isolated fixture content.
 * @returns {Promise<void>} Empty workspace ready for editing.
 */ async () => {
    root = await mkdtemp(join(tmpdir(), 'lazynote-authoring-'))
    await new Workspace(root).initialize()
  })
afterEach(/** Release temporary files.
 * @returns {Promise<void>} Cleanup completion.
 */ async () => {
    await rm(root, { recursive: true, force: true })
  })

test('ambiguous basenames list eligible paths and a qualified selection tags only the chosen note', /** A duplicate must never select one file by traversal order.
 * @returns {Promise<void>} A disambiguated note keeps its kind and identity.
 */ async () => {
    await mkdir(join(root, 'notes/other'))
    await writeFile(join(root, 'notes/other/同名.md'), '草稿')
    await writeFile(join(root, 'notes/同名.md'), '笔记')
    await expect(run('tag', '同名.md')).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/notes\/other\/同名\.md[\s\S]*notes\/同名\.md/) })
    /** Only an explicit, safe note path may proceed.
     * @type {Workspace} */
    const store = new Workspace(root, {
      tagger: /** External provider fixture.
       * @returns {Promise<string[]>} A topic for the selected note.
       */ async () => ['读书'],
    })
    expect(await store.tag('./notes/同名')).toMatchObject({ processed: 1 })
    expect((await store.snapshot()).records).toContainEqual(expect.objectContaining({ kind: 'note', source: 'notes/同名.md', tags: ['读书'] }))
    expect(await readFile(join(root, 'notes/other/同名.md'), 'utf8')).toBe('草稿')
    expect(await readFile(join(root, 'notes/同名.md'), 'utf8')).toContain('读书')
  })

test('invalid tag shorthand never initializes storage in an unrelated directory', /** A missing document is not an instruction to create a workspace.
 * @returns {Promise<void>} No private locking directory was left behind.
 */ async () => {
    /** Empty invocation location.
     * @type {string} */
    const cwd = join(root, 'empty')
    await mkdir(cwd)
    await expect(new Workspace(cwd).tag('missing')).rejects.toThrow()
    expect(await readdir(cwd)).toEqual([])
  })
