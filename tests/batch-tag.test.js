import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Workspace } from '../src/workspace.js'

/** Private workspace and loopback model for this test only.
 * @type {Workspace} */
let workspace
/** Only the model HTTP boundary is simulated.
 * @type {import('node:http').Server} */
let server
/** Requests crossing the workspace boundary, including unsuccessful attempts.
 * @type {string[]} */
let requests

/** Execute the installed-style CLI with no inherited provider settings.
 * @param {string[]} args Arguments following tag.
 * @returns {Promise<{stdout:string,stderr:string}>} Command output, rejecting on nonzero exit.
 */
function tag(...args) {
  return promisify(execFile)(fileURLToPath(new URL('../src/cli.js', import.meta.url)), ['tag', ...args], {
    cwd: workspace.root, env: { PATH: process.env.PATH, LAZYNOTE_ROOT: workspace.root },
  })
}

beforeEach(/** Make every attempted disclosure observable without real credentials.
 * @returns {Promise<void>} Empty initialized workspace with a local model.
 */ async () => {
  workspace = new Workspace(await mkdtemp(join(tmpdir(), 'lazynote-batch-tag-')))
  await workspace.initialize()
  requests = []
  server = createServer(/** Record the entire request before answering.
   * @param {import('node:http').IncomingMessage} req Model request.
   * @param {import('node:http').ServerResponse} res Response envelope.
   * @returns {Promise<void>} Completes one request.
   */ async (req, res) => {
    /** UTF-8 request text including submitted prose.
     * @type {string} */
    let body = ''
    for await (/** Incoming JSON fragment.
     * @type {string} */ const chunk of req.setEncoding('utf8'))
      body += chunk
    requests.push(body)
    if (body.includes('边整理边编辑')) {
      await writeFile(join(workspace.root, 'notes/a.md'), '正在生成时编辑')
      await writeFile(join(workspace.root, 'notes/b.md'), '排队时新增的私密正文')
      await rm(join(workspace.root, 'notes/c.md'))
      await writeFile(join(workspace.root, 'notes/new.md'), '预览之外的新文件')
    }
    if (body.includes('模型失败') && requests.length === 1) {
      res.writeHead(503).end('private-fixture')
      return
    }
    res.end(JSON.stringify({ choices: [{ message: { content: '{"tags":["HTTP"]}' } }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  /** Ephemeral listener isolated from real providers.
   * @type {import('node:net').AddressInfo} */
  const { port } = server.address()
  await writeFile(join(workspace.root, '.env'), 'FIXTURE_KEY=private-fixture\n')
  await writeFile(join(workspace.root, 'config/models.yml'), `default: local
models:
  - {id: local, name: Local, model: local, baseURL: http://127.0.0.1:${port}/v1, apiKeyEnv: FIXTURE_KEY}
`)
})

afterEach(/** Close the fixture even if a command fails unexpectedly.
 * @returns {Promise<void>} Release the workspace and listener.
 */ async () => {
  server.close()
  await rm(workspace.root, { recursive: true, force: true })
})

test('草稿预览列出具体路径和预计调用次数；取消不发送文稿，也不改写文稿或索引', /** Preview newly written drafts without a prior sync.
 * @returns {Promise<void>} Only unlocked drafts with prose are proposed.
 */ async () => {
  await writeFile(join(workspace.root, 'drafts/草稿.md'), '正文哨兵')
  await writeFile(join(workspace.root, 'drafts/锁定.md'), '---\ntaxonomy_locked: true\n---\n保密')
  await writeFile(join(workspace.root, 'drafts/空白.md'), '---\ntitle: 空白\n---\n')
  await writeFile(join(workspace.root, 'notes/笔记.md'), '范围外')
  /** No index should be created or updated by reviewing a scope.
   * @type {string|null} */
  const before = await workspace.read('.lazynote/state.json')
  /** Listing the draft path is necessary to review what would be disclosed.
   * @type {{stdout:string}} */
  const { stdout } = await tag('--drafts')
  expect(stdout).toContain('drafts/草稿.md')
  expect(stdout).toMatch(/预计调用.*1 次/)
  expect(stdout).toContain('lazynote tag --drafts --apply')
  expect(stdout).not.toMatch(/锁定.md|空白.md|笔记.md|正文哨兵/)
  expect(requests).toEqual([])
  expect(await workspace.read('drafts/草稿.md')).toBe('正文哨兵')
  expect(await workspace.read('.lazynote/state.json')).toBe(before)
})

test('缺失与过期区分已有标签，使用归档实际路径，按文件锁和最新修订跳过无需处理的项', /** Exercise classification freshness through a real model round-trip and later local edit.
 * @returns {Promise<void>} Each scope shows exactly the actionable files.
 */ async () => {
  await writeFile(join(workspace.root, 'drafts/已完成.md'), '当前正文')
  await writeFile(join(workspace.root, 'notes/需更新.md'), '最初正文')
  await tag('已完成')
  await tag('需更新')
  await writeFile(join(workspace.root, 'notes/需更新.md'), `${await workspace.read('notes/需更新.md')}\n修订正文`)
  await writeFile(join(workspace.root, 'notes/缺失.md'), '---\ncategory_locked: true\n---\n保留主分类')
  await writeFile(join(workspace.root, 'notes/锁定.md'), '---\ntags_locked: true\n---\n锁定标签')
  await writeFile(join(workspace.root, 'drafts/归档.md'), '已归档正文')
  expect(await workspace.blog('归档')).toMatchObject({ processed: 1 })
  /** Public path of a blog that no longer has a draft source.
   * @type {string} */
  const archive = (await workspace.snapshot()).records.find(/** Locate the archived article.
   * @param {import('../src/shared.js').NoteRecord} record Live record.
   * @returns {boolean} Whether the user can read an archive.
   */ record => record.archivePath).archivePath
  /** Missing covers editable tags in notes and in owned archives.
   * @type {{stdout:string}} */
  const missing = await tag('--missing')
  expect(missing.stdout).toContain(archive)
  expect(missing.stdout).toContain('notes/缺失.md')
  expect(missing.stdout).toMatch(/预计调用.*2 次/)
  expect(missing.stdout).not.toMatch(/已完成.md|需更新.md|锁定.md|drafts\//)
  /** Only a stale, previously tagged document qualifies here.
   * @type {{stdout:string}} */
  const outdated = await tag('--outdated')
  expect(outdated.stdout).toContain('notes/需更新.md')
  expect(outdated.stdout).toMatch(/预计调用.*1 次/)
  expect((await tag('--drafts')).stdout).toMatch(/预计调用.*0 次/)
  expect(requests).toHaveLength(2)
})

test('仅 --apply 确认同一范围的预览，新增与改写的资料不会被旧预览授权发送', /** Approval must be bound to live paths and revisions, not just a count.
 * @returns {Promise<void>} Unreviewed or changed files never reach the provider.
 */ async () => {
  await writeFile(join(workspace.root, 'drafts/审批.md'), '已预览的草稿')
  await expect(tag('--drafts', '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('预览') })
  await tag('--drafts')
  await expect(tag('--missing', '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('预览') })
  await writeFile(join(workspace.root, 'drafts/审批.md'), '未预览的内容')
  await expect(tag('--drafts', '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('重新预览') })
  await tag('--drafts')
  await writeFile(join(workspace.root, 'drafts/新建.md'), '未预览的新稿')
  await expect(tag('--drafts', '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('重新预览') })
  expect(requests).toEqual([])
  await tag('--drafts')
  expect((await tag('--drafts', '--apply')).stdout).toContain('完成 2 条')
  expect(requests).toHaveLength(2)
  expect(await workspace.read('drafts/审批.md')).toContain('HTTP')
  expect(await workspace.read('drafts/新建.md')).toContain('HTTP')
  expect((await tag('--drafts')).stdout).toMatch(/预计调用.*0 次/)
})

test('过期批量部分失败保留旧标签，错误附单独重试命令，不重复收费处理成功项', /** The first file fails at the HTTP boundary; the next one still commits.
 * @returns {Promise<void>} Following the reported single-file retry recovers the failed item.
 */ async () => {
  /** Hand-authored topics are independent of model success.
   * @type {string} */
  const failed = '---\ntags: [保留旧词]\n---\n模型失败'
  await writeFile(join(workspace.root, 'notes/a failed.md'), failed)
  await writeFile(join(workspace.root, 'notes/b.md'), '---\ntags: [人工主题]\n---\n正常生成')
  await tag('--outdated')
  await expect(tag('--outdated', '--apply')).rejects.toMatchObject({
    code: 1, stdout: expect.stringContaining('完成 1 条，未变化 0 条，未完成 1 条'),
    stderr: expect.stringContaining("lazynote tag 'notes/a failed.md'"),
  })
  expect(await workspace.read('notes/a failed.md')).toBe(failed)
  expect(await workspace.read('notes/b.md')).toContain('人工主题')
  expect(await workspace.read('notes/b.md')).toContain('HTTP')
  expect((await tag('--outdated')).stdout).toMatch(/预计调用.*1 次/)
  await tag('notes/a failed.md')
  expect(requests).toHaveLength(3)
  expect(requests[2]).not.toContain('正常生成')
  expect(await workspace.read('notes/a failed.md')).toContain('HTTP')
  expect((await tag('--outdated')).stdout).toMatch(/预计调用.*0 次/)
})

test('处理中不覆盖正在编辑的文件，不发送排队时的新修订或新增文件，失效目标不阻塞其他文稿', /** Edit both the in-flight request and pending files while the model is responding.
 * @returns {Promise<void>} Independent success, nonzero status and no unintended disclosure.
 */ async () => {
  await writeFile(join(workspace.root, 'notes/a.md'), '边整理边编辑')
  await writeFile(join(workspace.root, 'notes/b.md'), '排队的正文')
  await writeFile(join(workspace.root, 'notes/c.md'), '即将移除')
  await writeFile(join(workspace.root, 'notes/d.md'), '保持原样')
  await tag('--missing')
  await expect(tag('--missing', '--apply')).rejects.toMatchObject({
    code: 1, stdout: expect.stringContaining('完成 1 条，未变化 0 条，未完成 3 条'),
    stderr: expect.stringMatching(/notes\/a\.md.*变化[\s\S]*notes\/b\.md.*变化[\s\S]*notes\/c\.md/),
  })
  expect(requests).toHaveLength(2)
  expect(requests.join('')).not.toMatch(/排队|新增|移除|预览之外/)
  expect(await workspace.read('notes/a.md')).toBe('正在生成时编辑')
  expect(await workspace.read('notes/b.md')).toBe('排队时新增的私密正文')
  expect(await workspace.read('notes/c.md')).toBeNull()
  expect(await workspace.read('notes/d.md')).toContain('HTTP')
  expect(await workspace.read('notes/new.md')).toBe('预览之外的新文件')
})

test('空预览撤销之前的范围，即使原来的文件恢复也须重新预览', /** Removing every target should not leave an older authorization active.
 * @returns {Promise<void>} Restoring identical bytes cannot bypass the most recent empty scope.
 */ async () => {
  await writeFile(join(workspace.root, 'drafts/恢复.md'), '不再纳入')
  await tag('--drafts')
  await rm(join(workspace.root, 'drafts/恢复.md'))
  expect((await tag('--drafts')).stdout).toMatch(/预计调用.*0 次/)
  await writeFile(join(workspace.root, 'drafts/恢复.md'), '不再纳入')
  await expect(tag('--drafts', '--apply')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('重新预览') })
  expect(requests).toEqual([])
})
