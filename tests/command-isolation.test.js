import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import { Workspace } from '../src/workspace.js'

/** Run the real command in an isolated process rather than mocking CLI routing.
 * @type {typeof execFile.__promisify__}
 */
const execute = promisify(execFile)

/** Absolute Bun executable used directly without a Node runtime fallback.
 * @type {string}
 */
const commandPath = fileURLToPath(new URL('../src/cli.js', import.meta.url))

test('博客归档不读取模型配置，archive 不收录新草稿', /** Exercise local commands with invalid model settings and untouched pending inputs.
 * @returns {Promise<void>} Completes isolated filesystem and subprocess checks.
 */ async () => {
    /** Private workspace containing no user notes.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-local-only-'))
    /** Invalid model config must not affect any local operation.
     * @type {import('node:child_process').ExecFileOptionsWithStringEncoding} */
    const options = {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        LAZYNOTE_ROOT: root,
        OPENAI_API_KEY: 'fixture',
        OPENAI_MODEL: 'fixture',
        OPENAI_BASE_URL: 'invalid',
      },
    }
    try {
      await execute(commandPath, ['init'], options)
      await writeFile(join(root, '我的文章.md'), '# 无需模型的文章\n\n正文。\n')
      await execute(commandPath, ['blog', '我的文章.md'], options)
      await writeFile(join(root, '尚未完成.md'), '# 新草稿\n\n不能被 archive 移走。')
      await writeFile(join(root, 'links.md'), 'https://example.org/pending\n')
      await execute(commandPath, ['archive'], options)
      /** Public results include only explicitly processed records.
       * @type {import('../src/shared.js').WorkspaceSnapshot} */
      const snapshot = await new Workspace(root).snapshot()
      expect(snapshot.records).toEqual([
        expect.objectContaining({ kind: 'article', archiveStatus: 'archived' }),
      ])
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe('https://example.org/pending\n')
      expect(await readFile(join(root, '尚未完成.md'), 'utf8')).toContain('不能被 archive 移走')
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
      expect((await execute(commandPath, [], options)).stdout).not.toMatch(/^\s+todo\b/m)
      expect(await readdir(root)).toEqual([])
      await expect(execute(commandPath, ['unknown'], options)).rejects.toMatchObject({ code: 1 })
      expect(await readdir(root)).toEqual([])
      await expect(execute(commandPath, ['archive', 'unexpected'], options)).rejects.toMatchObject({ code: 1 })
      expect(await readdir(root)).toEqual([])
      await expect(execute(commandPath, ['tag'], options)).rejects.toMatchObject({ code: 1 })
      await expect(execute(commandPath, ['blog'], options)).rejects.toMatchObject({ code: 1 })
      await expect(execute(commandPath, ['link', '--unknown'], options)).rejects.toMatchObject({ code: 1 })
      await expect(execute(commandPath, ['link', '--retry', 'unexpected'], options)).rejects.toMatchObject({ code: 1 })
      await expect(execute(commandPath, ['link', '--refresh'], options)).rejects.toMatchObject({ code: 1 })
      await expect(execute(commandPath, ['link', '--refresh', 'article.txt'], options)).rejects.toMatchObject({ code: 1 })
      await expect(execute(commandPath, ['link', '--refresh', '--retry'], options)).rejects.toMatchObject({ code: 1 })
      await expect(execute(commandPath, [
        'link',
        '--refresh',
        'article.md',
        'extra.md',
      ], options)).rejects.toMatchObject({ code: 1 })
      await expect(execute(commandPath, ['link', 'article.md'], options)).rejects.toMatchObject({ code: 1 })
      await expect(execute(commandPath, ['todo'], options)).rejects.toMatchObject({ code: 1 })
      await expect(execute(commandPath, ['todo', '--watch'], options)).rejects.toMatchObject({ code: 1 })
      await expect(execute(commandPath, [
        'todo',
        '--resolve',
        '11111111-1111-4111-8111-111111111111',
        '--prefer',
        'local',
      ], options)).rejects.toMatchObject({ code: 1 })
      expect(await readdir(root)).toEqual([])
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000)

test('init --template 仅在指定工作区首次创建分类，不覆盖用户词典', /** Run templated initialization from outside the target.
 * @returns {Promise<void>} Confirms argument rejection, isolation and dictionary preservation.
 */ async () => {
    /** Empty invocation directory distinct from the configured workspace.
     * @type {string} */
    const cwd = await mkdtemp(join(tmpdir(), 'lazynote-template-'))
    /** Explicit workspace that does not exist at invocation time.
     * @type {string} */
    const root = join(cwd, 'target')
    /** Direct all command writes to the selected workspace.
     * @type {import('node:child_process').ExecFileOptionsWithStringEncoding} */
    const options = { cwd, encoding: 'utf8', env: { ...process.env, LAZYNOTE_ROOT: root } }
    try {
      await expect(execute(commandPath, ['init', '--template', 'extra'], options)).rejects.toMatchObject({ code: 1 })
      expect(await readdir(cwd)).toEqual([])
      await execute(commandPath, ['init', '--template'], options)
      expect(await readdir(cwd)).toEqual(['target'])
      /** Editable shared taxonomy, not an internal index.
       * @type {string} */
      const file = join(root, 'config/taxonomy.yml')
      expect(parse(await readFile(file, 'utf8'))).toMatchObject({
        categories: expect.arrayContaining([expect.objectContaining({
          name: expect.any(String), slug: expect.any(String), aliases: [],
        })]),
        tags: [],
      })
      await writeFile(file, 'threshold: 9\n')
      await execute(commandPath, ['init', '--template'], options)
      expect(await readFile(file, 'utf8')).toBe('threshold: 9\n')
    }
    finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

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
      await expect(readFile(join(root, 'todos.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe('')
      expect(await readFile(join(root, 'publish.txt'), 'utf8')).toBe('')
      expect(await readdir(root)).toEqual(expect.arrayContaining(['blogs', 'links', 'assets']))
      expect(parse(await readFile(join(root, 'config/settings.yml'), 'utf8'))).toMatchObject({
        webPort: 4310, settingPort: 4320, timeZone: expect.any(String),
      })
      expect(parse(await readFile(join(root, 'config/taxonomy.yml'), 'utf8'))).toMatchObject({
        categories: [], tags: [], disabled: [], threshold: 3,
      })
      expect(parse(await readFile(join(root, 'config/publish.yml'), 'utf8')).exclude).toEqual([])
      expect(await readFile(join(root, 'config/prompts/taxonomy.md'), 'utf8')).toContain('分类')
      expect(await readdir(join(root, 'config'))).toEqual(expect.arrayContaining(['models.yml', 'seo.yml']))
      /** Existing user-owned bytes must survive every later initialization.
       * @type {{path:string;content:string}[]} */
      const originals = [
        { path: 'todos.md', content: '## 待安排\n\n- [x] 已完成的事项\n' },
        { path: 'links.md', content: 'https://example.org/original\n' },
        { path: '我的文章.md', content: '# 自己命名的文章\n\n原文。\n' },
        { path: '.env', content: 'MY_SETTING=keep\n' },
        { path: 'notes/笔记.md', content: '# 笔记\n' },
        { path: 'drafts/草稿.md', content: '# 草稿\n' },
        { path: 'publish.txt', content: 'blogs/2026/01/文章.md\n' },
        { path: 'config/publish.yml', content: 'exclude: [私人/, "**/日志-*.md"]\n' },
        { path: 'config/taxonomy.yml', content: 'threshold: 8\n' },
        { path: '.github/workflows/pages.yml', content: 'name: custom\n' },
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
