import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Workspace } from '../src/workspace.js'

/** Public command entry point.
 * @type {string} */
const executable = fileURLToPath(new URL('../src/cli.js', import.meta.url))
/** Invoke the CLI without a shell.
 * @type {typeof execFile.__promisify__} */
const execute = promisify(execFile)
/** Local authoring workspace for this test only.
 * @type {Workspace} */
let workspace
/** A dictionary with an explicit synonym and a blocked spelling.
 * @type {string} */
const dictionary = `# 维护说明
tags:
  - {name: JavaScript, slug: js, aliases: [JS]}
disabled: [无效词]
`

beforeEach(/** Create fresh local sources and editable settings.
 * @returns {Promise<void>} Ready for offline analysis.
 */ async () => {
  workspace = new Workspace(await mkdtemp(join(tmpdir(), 'lazynote-candidates-')))
  await workspace.initialize()
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), dictionary)
})

afterEach(/** Remove the isolated workspace.
 * @returns {Promise<void>} Fixtures removed.
 */ async () => {
  await rm(workspace.root, { recursive: true, force: true })
})

/** Inspect tags through the CLI with the isolated workspace selected.
 * @param {...string} args Optional subcommand.
 * @returns {Promise<string>} Terminal output for the author.
 */
async function tags(...args) {
  return (await execute(executable, ['tags', ...args], {
    cwd: workspace.root, env: { ...process.env, LAZYNOTE_ROOT: workspace.root }, encoding: 'utf8',
  })).stdout
}

test('tags 按记录统计规范词与候选，别名和重复拼写不增加引用，pending 只读', /** Include local changes that have not been synchronized.
 * @returns {Promise<void>} Distinct live references with no writes, even at the threshold.
 */ async () => {
  await writeFile(join(workspace.root, 'notes/a.md'), '---\ntags: [JS, JavaScript, 缓存, Redis, redis]\n---\n甲')
  await writeFile(join(workspace.root, 'drafts/b.md'), '---\ntags: [js, 缓存, 无效词]\n---\n乙')
  await writeFile(join(workspace.root, 'notes/c.md'), '---\ntags: [缓存]\n---\n丙')
  /** Formal names show aliases rather than counting them separately.
   * @type {string} */
  const all = await tags()
  expect(all).toMatch(/JavaScript.*2 条.*JS/)
  expect(all).toMatch(/Redis.*1 条/)
  /** Even eligible candidates remain pending until sync.
   * @type {string} */
  const pending = await tags('pending')
  expect(pending).toMatch(/缓存.*3 条/)
  expect(pending).not.toMatch(/JavaScript|无效词/)
  expect(await workspace.read('config/taxonomy.yml')).toBe(dictionary)
  expect(await workspace.read('.lazynote/state.json')).toBeNull()
})

test('tags check 定位低质量词、禁用词与闲置词，别名冲突时指明词典位置', /** Keep all manual topics available for review, including unsuitable model output.
 * @returns {Promise<void>} Actionable evidence without changing the source or merging conflicts.
 */ async () => {
  /** The valid technology topic should not be diagnosed as punctuation.
   * @type {string} */
  const note = '---\ntags: [教程, 个人记录, 无效词, "C++", "2026-02-03", "https://example.org", "bad\\u001b[0m"]\n---\n甲'
  await writeFile(join(workspace.root, 'notes/a.md'), note)
  /** One diagnostic per concept, naming the affected files.
   * @type {string} */
  const report = await tags('check')
  expect(report).toMatch(/教程.*低质量.*notes\/a.md/)
  expect(report).toMatch(/个人记录.*低质量/)
  expect(report).toMatch(/无效词.*禁用/)
  expect(report).toMatch(/JavaScript.*未使用/)
  expect(report).toMatch(/2026-02-03.*日期/)
  expect(report).toMatch(/https:.*网址/)
  expect(report).not.toContain('C++')
  expect(report).not.toContain('\x1B')
  expect(await workspace.read('notes/a.md')).toBe(note)
  await writeFile(join(workspace.root, 'config/taxonomy.yml'), dictionary.replace('disabled:', '  - {name: JSON, slug: json, aliases: [js]}\ndisabled:'))
  await expect(tags('check')).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/config\/taxonomy.yml.*别名冲突.*js/) })
})
