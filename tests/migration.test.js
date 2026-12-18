import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import { articleMetadata, Workspace } from '../src/workspace.js'

/** Exercise the installed command contract in a separate process.
 * @type {typeof execFile.__promisify__} */
const execute = promisify(execFile)

/** Start the command against a private fixture with an explicit workspace root.
 * @param {string} root Content directory.
 * @param {...string} args Optional migration arguments.
 * @returns {Promise<string>} User-visible report.
 */
async function migrate(root, ...args) {
  return (await execute(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), 'migrate', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, LAZYNOTE_ROOT: root },
  })).stdout
}

test('迁移预览区分原稿、未知文件和旧标签问题，不写入工作区或回显密钥', /** Check the command against a pre-index workspace.
 * @returns {Promise<void>} Completes report and zero-write checks.
 */ async () => {
  /** Legacy files with neither grouped configuration nor private index.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-preview-'))
  try {
    /** User spelling and duplicates are evidence, not permission to normalize.
     * @type {string} */
    const draft = '---\ntags: [Vue, vue, 笔记]\n---\n原文\n'
    await writeFile(join(root, '原稿.md'), draft)
    await writeFile(join(root, 'links.md'), 'https://example.org/pending\n')
    await writeFile(join(root, 'todos.md'), '保留')
    await writeFile(join(root, 'AGENTS.md'), '约定')
    await writeFile(join(root, '另存.bak'), '未知')
    await writeFile(join(root, '.env'), 'OPENAI_API_KEY=not-for-report\nOPENAI_MODEL=sample\n')
    /** The preview must not even initialize the private lock directory.
     * @type {string[]} */
    const before = await readdir(root)
    /** Changes and non-actionable diagnostics must be distinguishable.
     * @type {string} */
    const report = await migrate(root)
    expect(report).toContain('原稿.md → notes/原稿.md')
    expect(report).toContain('config/models.yml')
    expect(report).toMatch(/未知.*另存.bak/)
    expect(report).toMatch(/历史标签.*Vue.*vue/)
    expect(report).toMatch(/历史标签.*笔记/)
    expect(report).not.toMatch(/not-for-report|notes\/(?:AGENTS|links|todos)\.md/)
    expect(report).toContain('--apply')
    await expect(migrate(root, '--apply', '--force')).rejects.toMatchObject({ code: 1 })
    expect(await readdir(root)).toEqual(before)
    expect(await readFile(join(root, '原稿.md'), 'utf8')).toBe(draft)
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('应用迁移保留首次日期、身份、历史和可恢复副本，重复执行不再写入', /** Migrate a legacy index, untagged writing and an existing archive together.
 * @returns {Promise<void>} Checks public reading results and recoverable files.
 */ async () => {
  /** No live services or user content.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-apply-'))
  try {
    /** Stable pre-migration identities.
     * @type {string} */
    const id = 'cafebabe-aaaa-4111-8111-111111111111'
    /** Archived blog must not be redated or moved.
     * @type {string} */
    const blog = 'deadbeef-aaaa-4111-8111-111111111111'
    /** First archive path, unrelated to the current clock.
     * @type {string} */
    const archivePath = 'blogs/2020/02/旧文.md'
    /** Historical projection as written by the old command.
     * @type {string} */
    const archive = `---\nlazynote_generated: true\nlazynote_id: ${blog}\ntags: [教程]\n---\n\n<!-- lazynote:body -->\n旧文\n<!-- lazynote:end -->\n`
    /** Private legacy index, including a tracked root original.
     * @type {string} */
    const index = JSON.stringify({
      version: 2, timeZone: 'Asia/Shanghai', records: {
        [id]: { id, kind: 'article', source: '草稿.md', tags: ['Vue'], createdAt: '2019-09-01T00:00:00Z', date: '2019-09-01' },
        [blog]: {
          id: blog, kind: 'article', source: '旧文.md', tags: ['教程'], archivePath,
          date: '2020-02-29', createdAt: '2020-02-02T12:00:00Z', archivedAt: '2020-02-29T12:00:00Z',
        },
      },
    })
    /** User comments, attachments, code examples and marker survive the move.
     * @type {string} */
    const draft = `---\ntitle: 草稿\ncustom: 42 # 保留\ntags: [Vue, vue]\n---\n![图](assets/x.png)\n\`![图](assets/x.png)\`\n<!-- lazynote:${id} -->`
    /** The old model definition must not export its credential.
     * @type {string} */
    const env = 'OPENAI_API_KEY=private-key\nOPENAI_BASE_URL=https://example.org/v1\nOPENAI_MODEL=sample\n'
    await mkdir(join(root, 'blogs/2020/02'), { recursive: true })
    await mkdir(join(root, `.lazynote/history/${id}`), { recursive: true })
    await mkdir(join(root, 'assets'))
    await mkdir(join(root, 'config'))
    await mkdir(join(root, 'drafts'))
    await writeFile(join(root, 'drafts/草稿.md'), '不属于迁移范围')
    await writeFile(join(root, 'config/settings.yml'), 'home: blogs\ntimeZone: Asia/Shanghai\nai: {exclude: [notes/private/]}\n')
    await writeFile(join(root, `.lazynote/history/${id}/old.md`), '旧版本')
    await writeFile(join(root, '.lazynote/state.json'), index)
    await writeFile(join(root, archivePath), archive)
    await writeFile(join(root, 'assets/x.png'), '图片')
    await writeFile(join(root, '草稿.md'), draft)
    await writeFile(join(root, '未打标签.md'), '# 继续写')
    await writeFile(join(root, 'links.md'), 'https://example.org/pending\n')
    await writeFile(join(root, '.env'), env)
    /** Existing aliases and disabled words must be reported, never applied to source.
     * @type {string} */
    const taxonomy = 'categories: []\ntags: [{name: Vue.js, slug: vue-js, aliases: [Vue]}]\ndisabled: [教程] # 保留\n'
    await writeFile(join(root, 'config/taxonomy.yml'), taxonomy)
    /** The recovery directory must be discoverable without reading a private log.
     * @type {string} */
    const report = await migrate(root, '--apply')
    expect(report).not.toMatch(/旧文\.md|drafts\//)
    expect(report).toMatch(/历史标签.*草稿.md.*别名.*Vue.*Vue\.js/)
    expect(report).not.toContain('private-key')
    /** Backup path is printed relative to the workspace.
     * @type {string|undefined} */
    const backup = report.match(/备份：(\.lazynote\/backups\/[^\s]+)/)?.[1]
    expect(backup).toBeTruthy()
    expect(await readFile(join(root, backup, '草稿.md'), 'utf8')).toBe(draft)
    expect(await readFile(join(root, backup, '.lazynote/state.json'), 'utf8')).toBe(index)
    expect(await readFile(join(root, `.lazynote/history/${id}/old.md`), 'utf8')).toBe('旧版本')
    expect(await readFile(join(root, 'drafts/草稿.md'), 'utf8')).toBe('不属于迁移范围')
    /** Check actual policy and content separately from YAML formatting.
     * @type {string} */
    const note = await readFile(join(root, 'notes/草稿.md'), 'utf8')
    expect(articleMetadata(note)).toMatchObject({ private: true, ai: false, title: '草稿', custom: 42, tags: ['Vue', 'vue'] })
    expect(note).toContain('# 保留')
    expect(note).toContain(draft.slice(draft.indexOf('![图]')).replace('](assets/', '](../assets/'))
    expect(await readFile(join(root, 'assets/x.png'), 'utf8')).toBe('图片')
    expect(await readFile(join(root, 'notes/未打标签.md'), 'utf8')).toBe('---\nprivate: true\nai: false\n---\n# 继续写')
    await expect(readFile(join(root, '草稿.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(root, archivePath), 'utf8')).toBe(archive)
    expect(await readFile(join(root, '.env'), 'utf8')).toBe(env)
    expect(await readFile(join(root, backup, 'config/taxonomy.yml'), 'utf8')).toBe(taxonomy)
    expect(await readFile(join(root, backup, 'config/settings.yml'), 'utf8')).toContain('home: blogs')
    expect(parse(await readFile(join(root, 'config/taxonomy.yml'), 'utf8'))).toEqual({
      tags: [{ name: 'Vue.js', slug: 'vue-js', aliases: ['Vue'] }], disabled: ['教程'],
    })
    expect(parse(await readFile(join(root, 'config/settings.yml'), 'utf8'))).toMatchObject({
      timeZone: 'Asia/Shanghai', home: 'notes', ai: { exclude: ['notes/private/'] },
    })
    expect(parse(await readFile(join(root, 'config/models.yml'), 'utf8'))).toEqual({
      default: 'openai', models: [{ id: 'openai', name: 'OpenAI', apiKeyEnv: 'OPENAI_API_KEY', model: 'sample', baseURL: 'https://example.org/v1' }],
    })
    expect(await readFile(join(root, 'links.md'), 'utf8')).toBe('https://example.org/pending\n')
    expect((await new Workspace(root).snapshot()).records).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, kind: 'note', source: 'notes/草稿.md', createdAt: '2019-09-01T00:00:00Z', tags: ['Vue.js'] }),
      expect.objectContaining({ kind: 'note', source: 'notes/未打标签.md' }),
    ]))
    expect(await migrate(root, '--apply')).toContain('无需迁移')
    expect(await readdir(join(root, '.lazynote/backups'))).toHaveLength(1)
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('同名目标先报告冲突，保留双方与其余原稿，人工移开目标后可重跑', /** A late conflict must not strand an earlier source or partially install configuration.
 * @returns {Promise<void>} Exercises refusal and successful retry through the CLI.
 */ async () => {
  /** Simulate an author with both old and new drafts.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-conflict-'))
  try {
    await mkdir(join(root, 'notes'))
    await writeFile(join(root, 'links.md'), '')
    await writeFile(join(root, 'a.md'), '无冲突')
    await writeFile(join(root, 'b.md'), '旧草稿')
    await writeFile(join(root, 'notes/b.md'), '编辑器的新版本')
    expect(await migrate(root)).toMatch(/冲突.*notes\/b\.md/)
    await expect(migrate(root, '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('notes/b.md') })
    expect(await readdir(join(root, 'notes'))).toEqual(['b.md'])
    expect(await readFile(join(root, 'notes/b.md'), 'utf8')).toBe('编辑器的新版本')
    expect(await readFile(join(root, 'a.md'), 'utf8')).toBe('无冲突')
    expect(await readFile(join(root, 'b.md'), 'utf8')).toBe('旧草稿')
    expect(await readdir(root)).not.toContain('config')
    await rm(join(root, 'notes/b.md'))
    await migrate(root, '--apply')
    expect(await readFile(join(root, 'notes/b.md'), 'utf8')).toMatch(/\n旧草稿$/)
    expect(await readFile(join(root, 'notes/a.md'), 'utf8')).toMatch(/\n无冲突$/)
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('陌生目录不推断为旧工作区，已有工作区也不移动二进制伪装的文稿', /** Non-workspaces and undecodable user data must survive a mistaken invocation.
 * @returns {Promise<void>} Confirms refusal and preservation of unrelated files.
 */ async () => {
  /** Simulate a neighboring repository.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-unknown-'))
  try {
    await writeFile(join(root, 'plan.md'), '# 其他项目')
    await expect(migrate(root, '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('工作区') })
    expect(await readdir(root)).toEqual(['plan.md'])
    await writeFile(join(root, 'links.md'), '')
    await writeFile(join(root, '不识别.md'), Buffer.from([0xff, 0, 0x80]))
    await writeFile(join(root, '.env'), 'OPENAI_MODEL=sample\nOPENAI_BASE_URL=https://example.org/api?token=private-token\n')
    /** URL credentials must never be copied to public model definitions or errors.
     * @type {string} */
    const report = await migrate(root, '--apply')
    expect(report).toMatch(/未知.*不识别.md/)
    expect(report).not.toContain('private-token')
    expect(parse(await readFile(join(root, 'config/models.yml'), 'utf8'))).toEqual({ models: [] })
    expect(await readFile(join(root, '不识别.md'))).toEqual(Buffer.from([0xff, 0, 0x80]))
    expect(await readdir(root)).toEqual(expect.arrayContaining(['notes', 'links', 'assets']))
    expect(await readdir(root)).not.toContain('drafts')
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('历史无法落盘时提示备份位置，保留原稿，修复后能安全重跑', /** An actual filesystem obstruction, not a mock of the writer.
 * @returns {Promise<void>} Confirms recoverability and attachment history.
 */ async () => {
  /** Create a legacy history location that cannot contain revisions.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-history-'))
  try {
    await mkdir(join(root, '.lazynote'))
    await writeFile(join(root, '.lazynote/history'), '不可覆盖')
    await writeFile(join(root, 'links.md'), '')
    await writeFile(join(root, 'draft.md'), '# 保留')
    await expect(migrate(root, '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('.lazynote/backups/') })
    expect(await readFile(join(root, 'draft.md'), 'utf8')).toBe('# 保留')
    expect(await readFile(join(root, '.lazynote/history'), 'utf8')).toBe('不可覆盖')
    expect(await readdir(root)).not.toContain('config')
    await rm(join(root, '.lazynote/history'))
    await migrate(root, '--apply')
    /** History must follow the reading identity assigned to the untagged draft.
     * @type {import('../src/shared.js').NoteRecord} */
    const [draft] = (await new Workspace(root).snapshot()).records
    /** The backed-up revision must remain available after subsequent migration attempts.
     * @type {string} */
    const history = join(root, '.lazynote/history', draft.id)
    expect(await readFile(join(history, (await readdir(history))[0]), 'utf8')).toBe('# 保留')
    expect(await readFile(join(root, 'notes/draft.md'), 'utf8')).toMatch(/\n# 保留$/)
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})
