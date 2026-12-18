import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
 * @param {string[]} args Complete command arguments.
 * @returns {Promise<{stdout:string,stderr:string}>} Command output, rejecting on nonzero exit.
 */
function run(...args) {
  return promisify(execFile)(fileURLToPath(new URL('../src/cli.js', import.meta.url)), args, {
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
    }
    if (body.includes('模型失败')) {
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

test('自动打标签只发送允许处理的新增和正文变化内容，私人笔记同样可以处理', /** Observe the provider boundary across archival, metadata edits and a later body edit.
 * @returns {Promise<void>} Only eligible prose crosses the boundary, once per body revision.
 */ async () => {
  await mkdir(join(workspace.root, 'drafts'), { recursive: true })
  await writeFile(join(workspace.root, 'drafts/草稿.md'), '草稿哨兵')
  await writeFile(join(workspace.root, 'notes/空白.md'), '---\ntitle: 空白哨兵\n---\n')
  await writeFile(join(workspace.root, 'notes/禁用.md'), '---\nai: false\n---\n禁用哨兵')
  await writeFile(join(workspace.root, 'notes/锁定.md'), '---\ntags_locked: true\ntags: [人工主题]\n---\n锁定哨兵')
  await writeFile(join(workspace.root, 'notes/笔记.md'), '---\ncreated: 2022-02-22\nprivate: true\ntags: [人工标签]\n---\n允许处理的私人笔记')
  await expect(run('tag', 'drafts/草稿.md')).rejects.toMatchObject({ code: 1 })
  await run('sync')
  expect(requests).toHaveLength(1)
  expect(requests[0]).toContain('允许处理的私人笔记')
  expect(requests[0]).not.toContain('哨兵')
  expect(await workspace.read('drafts/草稿.md')).toBe('草稿哨兵')
  /** The same identity moves to a dated path without requiring a new model call.
   * @type {string} */
  const path = 'notes/2022/02/笔记.md'
  /** Metadata changes should not be mistaken for changed prose.
   * @type {string} */
  const tagged = await workspace.read(path)
  expect(tagged).toContain('HTTP')
  expect(tagged).toContain('人工标签')
  await writeFile(join(workspace.root, path), tagged.replace('人工标签', '人工修订'))
  await run('sync')
  expect(requests).toHaveLength(1)
  await writeFile(join(workspace.root, path), `${await workspace.read(path)}\n追加正文`)
  await run('sync')
  expect(requests).toHaveLength(2)
  expect(requests[1]).toContain('追加正文')
  expect(await workspace.read(path)).toContain('人工修订')
})

test('模型部分失败不阻止归档和其他笔记，手动重新生成后不重复收费', /** A failed generation must not block the other file or discard manual tags.
 * @returns {Promise<void>} Explicit recovery uses the current dated path.
 */ async () => {
  await writeFile(join(workspace.root, 'notes/a failed.md'), '---\ncreated: 2021-11-10\ntags: [保留旧词]\n---\n模型失败')
  await writeFile(join(workspace.root, 'notes/b.md'), '---\ncreated: 2021-11-10\ntags: [人工主题]\n---\n正常生成')
  await expect(run('sync')).rejects.toMatchObject({
    code: 1, stdout: expect.stringMatching(/增量打标签.*更新 1 .*失败 1 /),
    stderr: expect.not.stringContaining('private-fixture'),
  })
  /** A failed model call leaves the author in control of the new source.
   * @type {string} */
  const path = 'notes/2021/11/a failed.md'
  /** The failed body is still available after independent archival.
   * @type {string} */
  const failed = await workspace.read(path)
  expect(failed).toContain('保留旧词')
  expect(failed).toContain('模型失败')
  expect(await workspace.read('notes/2021/11/b.md')).toContain('人工主题')
  expect(await workspace.read('notes/2021/11/b.md')).toContain('HTTP')
  await writeFile(join(workspace.root, path), failed.replace('模型失败', '修正后的正文'))
  await run('tag', path)
  await run('sync')
  expect(requests).toHaveLength(3)
  expect(requests[2]).toContain('修正后的正文')
  expect(requests[2]).not.toContain('正常生成')
  expect(await workspace.read(path)).toContain('HTTP')
})

test('打标签期间不覆盖正在编辑的文件，后续操作可读取用户的新修订', /** Edit the in-flight request source while the model is responding.
 * @returns {Promise<void>} User edits survive unchanged; no stale response is installed.
 */ async () => {
  await writeFile(join(workspace.root, 'notes/a.md'), '边整理边编辑')
  await expect(run('tag', 'notes/a.md')).rejects.toMatchObject({ code: 1 })
  expect(await workspace.read('notes/a.md')).toBe('正在生成时编辑')
  await run('tag', 'notes/a.md')
  expect(requests).toHaveLength(2)
  expect(requests[1]).toContain('正在生成时编辑')
  expect(await workspace.read('notes/a.md')).toContain('HTTP')
})
