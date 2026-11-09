import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vite-plus/test'
import { Workspace } from '../src/workspace.js'

/** Run the real command in an isolated process rather than mocking CLI routing.
 * @type {typeof execFile.__promisify__}
 */
const execute = promisify(execFile)

/** Absolute Bun executable used directly without a Node runtime fallback.
 * @type {string}
 */
const commandPath = fileURLToPath(new URL('../src/cli.js', import.meta.url))

test('归档不依赖模型配置，也不需要先生成标签或抓取收藏正文', /** Exercise local archival with deliberately invalid model settings.
 * @returns {Promise<void>} Completes independent archive and source-preservation checks.
 */ async () => {
  /** Private content root never shared with the user's real notes.
   * @type {string}
   */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-archive-only-'))
    try {
    /** Initialize source directories without providing a classifier or collector.
     * @type {Workspace}
     */
      const workspace = new Workspace(root)
      await workspace.initialize()
      await writeFile(join(root, 'inbox.md'), '## 2026-11-08 本地记录\n\n没有模型也要归档。\n\n---\n\n收藏：https://example.org/article\n\n仅保留链接与备注。')
      await execute(commandPath, ['archive'], {
        cwd: root,
        env: {
          ...process.env,
          LAZYNOTE_ROOT: root,
          OPENAI_API_KEY: 'fixture-not-a-secret',
          OPENAI_MODEL: 'fixture',
          OPENAI_BASE_URL: 'not-a-url',
        },
      })
      expect(await readFile(join(root, 'archive/notes/2026/11/08.md'), 'utf8')).toContain('没有模型也要归档。')
      /** Inspect actual persisted user-facing outcomes, not internal dispatch details.
     * @type {import('../src/shared.js').WorkspaceSnapshot}
     */
      const snapshot = await workspace.snapshot()
      expect(snapshot.records).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'link', url: 'https://example.org/article', collectionStatus: 'pending' }),
      ]))
      for (/** Every source must be archived while tagging remains independent and pending.
     * @type {import('../src/shared.js').NoteRecord}
     */ const record of snapshot.records) {
        expect(record.archiveStatus).toBe('archived')
        expect(record.tagStatus).toBe('pending')
        expect(record.tags).toEqual([])
        expect(await readFile(join(root, record.archivePath), 'utf8')).toContain(record.content)
      }
      expect(await readFile(join(root, 'inbox.md'), 'utf8')).toContain('仅保留链接与备注。')
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

test('帮助与无效参数不初始化内容目录，也不执行归档', /** Keep informational and rejected command invocations free of workspace side effects.
 * @returns {Promise<void>} Completes executable help, rejection, and untouched-directory assertions.
 */ async () => {
  /** Empty content directory reveals any accidental source, index, or archive initialization.
   * @type {string}
   */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-command-arguments-'))
    /** Force current-directory selection without inheriting a user's content-root override.
   * @type {NodeJS.ProcessEnv}
   */
    const env = { ...process.env, LAZYNOTE_ROOT: '' }
    /** Bounded direct execution also reaps a misrouted long-running command on failure.
   * @type {import('node:child_process').ExecFileOptionsWithStringEncoding}
   */
    const options = {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 5000,
      killSignal: 'SIGKILL',
    }
    try {
    /** Public help output must advertise all three commands without creating a workspace.
     * @type {{ stdout: string; stderr: string }}
     */
      const help = await execute(commandPath, [], options)
      expect(help.stdout).toMatch(/\bweb\b/)
      expect(help.stdout).toMatch(/\btag\b/)
      expect(help.stdout).toMatch(/\barchive\b/)
      expect(await readdir(root)).toEqual([])
      await expect(execute(commandPath, ['unknown'], options)).rejects.toMatchObject({ code: 1 })
      expect(await readdir(root)).toEqual([])
      await expect(execute(commandPath, ['archive', 'unexpected'], options)).rejects.toMatchObject({ code: 1 })
      expect(await readdir(root)).toEqual([])
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000)

test('init 在空目录创建入口，重复执行不覆盖原文、配置或历史', /** Verify explicit initialization is model-independent and never destroys existing workspace material.
 * @returns {Promise<void>} Completes real CLI initialization and source-preservation assertions.
 */
  async () => {
    /** Isolated current directory never shares the user's actual notes.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-init-'))
    /** Invalid model settings expose any accidental tagging or configuration validation.
     * @type {import('node:child_process').ExecFileOptionsWithStringEncoding} */
    const options = {
      cwd: root,
      env: {
        ...process.env,
        LAZYNOTE_ROOT: '',
        OPENAI_API_KEY: 'fixture',
        OPENAI_MODEL: 'fixture',
        OPENAI_BASE_URL: 'not-a-url',
      },
      encoding: 'utf8',
      timeout: 5000,
    }
    try {
      await execute(commandPath, ['init'], options)
      expect(await readFile(join(root, 'inbox.md'), 'utf8')).toBe('')
      expect(await readFile(join(root, 'tasks.md'), 'utf8')).toBe('')
      /** Existing user-owned bytes must survive every later initialization.
       * @type {{path:string;content:string}[]} */
      const originals = [
        { path: 'inbox.md', content: '我的笔记，包含未修改的空白。  \n' },
        { path: 'tasks.md', content: '- [x] 已完成的事项\n' },
        { path: 'articles/inbox/我的文章.md', content: '# 自己命名的文章\n\n原文。\n' },
        { path: '.env', content: 'MY_SETTING=keep\n' },
        { path: '.lazynote/history/keep.md', content: '不可变历史副本\n' },
      ]
      for (/** Seed existing files at all user-owned initialization boundaries.
       * @type {{path:string;content:string}} */
        const original of originals)
        await writeFile(join(root, original.path), original.content)
      await execute(commandPath, ['init'], options)
      for (/** Verify idempotence preserves actual file bytes, not just record counts.
       * @type {{path:string;content:string}} */
        const original of originals)
        expect(await readFile(join(root, original.path), 'utf8')).toBe(original.content)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
