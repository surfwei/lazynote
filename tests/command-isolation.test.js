import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import { Workspace } from '../src/workspace.js'

/** Run the real command in an isolated process rather than mocking CLI routing.
 * @type {typeof execFile.__promisify__}
 */
const execute = promisify(execFile)

/** Absolute Bun executable used directly without a Node runtime fallback.
 * @type {string}
 */
const commandPath = fileURLToPath(new URL('../src/cli.js', import.meta.url))

test('待办与博客归档不读取模型配置，archive 不收录新草稿', /** Exercise local commands with invalid model settings and untouched pending inputs.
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
      await writeFile(join(root, 'todos.md'), '## 待安排\n\n- [x] 已完成的行动\n  补充说明也须归档。\n- [ ] 还没完成\n')
      await writeFile(join(root, '我的文章.md'), '# 无需模型的文章\n\n正文。\n')
      await execute(commandPath, ['todo'], options)
      await execute(commandPath, ['blog', '我的文章.md'], options)
      await writeFile(join(root, '尚未完成.md'), '# 新草稿\n\n不能被 archive 移走。')
      await writeFile(join(root, 'links.md'), 'https://example.org/pending\n')
      await execute(commandPath, ['archive'], options)
      /** Public results include only explicitly processed records.
       * @type {import('../src/shared.js').WorkspaceSnapshot} */
      const snapshot = await new Workspace(root).snapshot()
      expect(snapshot.records.map(/** Expose visible categories.
       * @param {import('../src/shared.js').NoteRecord} record Indexed result.
       * @returns {string} Category.
       */ record => record.kind,
      ).sort()).toEqual(['article', 'task', 'task'])
      expect(await readFile(join(root, 'todos.md'), 'utf8')).not.toContain('补充说明也须归档')
      expect(await readFile(join(root, 'todos.md'), 'utf8')).toContain('还没完成')
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe('https://example.org/pending\n')
      expect(await readFile(join(root, '尚未完成.md'), 'utf8')).toContain('不能被 archive 移走')
      /** Completed record remains readable after source removal.
       * @type {import('../src/shared.js').NoteRecord} */
      const done = snapshot.records.find(/** Find completed history.
       * @param {import('../src/shared.js').NoteRecord} record Candidate.
       * @returns {boolean} Whether it is completed.
       */ record => record.kind === 'task' && record.done,
      )
      expect(done.archivePath).toMatch(/^dones\/\d{4}\/\d{2}\/\d{2}\.md$/)
      expect(done.completionKnown).toBe(false)
      expect(await readFile(join(root, done.archivePath), 'utf8')).toContain('补充说明也须归档')
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

test.each(['\n', '\r\n'])('todo 统一标识前后空行，保留任务身份与说明，重复执行不变（%j）', /** Exercise the executable and user-visible Markdown rather than private formatting helpers.
 * @param {string} newline Authored file line ending.
 * @returns {Promise<void>} Verifies existing, new, and legacy identities through the real CLI.
 */ async (newline) => {
  /** Private content directory, never a user's workspace.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-todo-spacing-'))
  /** Execute exactly the todo command with bounded runtime and no inherited content root.
   * @type {import('node:child_process').ExecFileOptionsWithStringEncoding} */
  const options = {
    cwd: root,
    env: { ...process.env, LAZYNOTE_ROOT: '' },
    encoding: 'utf8',
    timeout: 5000,
  }
  try {
    await writeFile(join(root, 'todos.md'), [
      '## 待安排',
      '',
      '- [ ] 已有任务 #个人',
      '  第一段说明。',
      '',
      '  第二段说明。',
      '',
      '',
      '[ln:11111111-1111-4111-8111-111111111111]: #',
      '- [ ] 新增任务 #工作',
      '',
      '',
      '- [ ] 旧标识任务',
      '<!-- lazynote:22222222-2222-4222-8222-222222222222 -->',
      '',
      '## 2026-12-01',
      '',
    ].join(newline))
    await execute(commandPath, ['todo'], options)
    /** Saved Markdown is the public artifact the user edits and previews.
     * @type {string} */
    const output = await readFile(join(root, 'todos.md'), 'utf8')
    /** New task receives a stable UUID without assigning the preceding task's identity.
     * @type {RegExpMatchArray|null} */
    const generated = output.match(/- \[ \] 新增任务 #工作\r?\n\r?\n\[ln:([a-f0-9-]{36})\]: #/)
    expect(generated).not.toBeNull()
    expect(output).toBe([
      '## 待安排',
      '',
      '- [ ] 已有任务 #个人',
      '  第一段说明。',
      '',
      '  第二段说明。',
      '',
      '[ln:11111111-1111-4111-8111-111111111111]: #',
      '',
      '- [ ] 新增任务 #工作',
      '',
      `[ln:${generated[1]}]: #`,
      '',
      '- [ ] 旧标识任务',
      '',
      '[ln:22222222-2222-4222-8222-222222222222]: #',
      '',
      '## 2026-12-01',
      '',
    ].join(newline))
    await execute(commandPath, ['todo'], options)
    expect(await readFile(join(root, 'todos.md'), 'utf8')).toBe(output)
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
      await execute(commandPath, [], options)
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
      await expect(execute(commandPath, ['todo', '--retry'], options)).rejects.toMatchObject({ code: 1 })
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
      expect(await readFile(join(root, 'todos.md'), 'utf8')).toBe('## 待安排\n')
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe('')
      /** Existing user-owned bytes must survive every later initialization.
       * @type {{path:string;content:string}[]} */
      const originals = [
        { path: 'todos.md', content: '## 待安排\n\n- [x] 已完成的事项\n' },
        { path: 'links.md', content: 'https://example.org/original\n' },
        { path: '我的文章.md', content: '# 自己命名的文章\n\n原文。\n' },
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
