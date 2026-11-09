import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { promisify } from 'node:util'
import dayjs from 'dayjs'
import { expect, test } from 'vite-plus/test'
import { Workspace } from '../src/workspace.js'

/** Promise-based child-process launcher used to run the real JavaScript organize command.
 * @type {(file: string, args: string[], options: import("node:child_process").ExecFileOptions) => Promise<{stdout: string | Buffer; stderr: string | Buffer}>} */
const execute = promisify(execFile)

test('真实整理命令按明确日期归档并保留文章名，重复执行不产生额外模型费用，API 失败不覆盖旧归档', /** Verify the real organize process preserves dated archive layout, request idempotence, and old archives on model failure.
 * @returns {Promise<void>} Resolves after CLI subprocess assertions and listener/workspace cleanup.
 */
  async () => {
  /** Temporary content workspace used by CLI subprocesses without touching real user files.
 * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-cli-'))
    /** Actual model-request count checked to prove repeat organization is idempotent.
 * @type {number} */
    let requests = 0
    /** Fixture switch selecting a model HTTP outage after successful archives already exist.
 * @type {boolean} */
    let unavailable = false
    /** Ephemeral OpenAI-compatible server returning tags or the deliberate service outage.
 * @type {import('node:http').Server} */
    const model = createServer(/** Count model calls and serve valid tags or the explicitly selected service failure.
 * @param {import('node:http').IncomingMessage} _req Incoming classification request; its content is irrelevant to this fixture.
 * @param {import('node:http').ServerResponse} res HTTP response used for the simulated model service.
 * @returns {void} Sends valid completion JSON or an HTTP 503 fixture failure.
 */
      (_req, res) => {
        requests++
        res.setHeader('Content-Type', 'application/json')
        if (unavailable) {
          res.statusCode = 503
          res.end('{"error":"unavailable"}')
          return
        }
        res.end(JSON.stringify({
          choices: [
            {
              message: { content: '{"tags":["阅读","个人记录"]}' },
            },
          ],
        }))
      },
    )
    model.listen(0, '127.0.0.1')
    await once(model, 'listening')
    /** Child environment selecting only the isolated workspace, fixture model, and loopback API endpoint.
 * @type {{ LAZYNOTE_ROOT: string; OPENAI_API_KEY: string; OPENAI_MODEL: string; OPENAI_BASE_URL: string; }} */
    const env = {
      ...process.env,
      LAZYNOTE_ROOT: root,
      OPENAI_API_KEY: 'local-contract-fixture',
      OPENAI_MODEL: 'fixture',
      OPENAI_BASE_URL: `http://127.0.0.1:${(/** @type {import('node:net').AddressInfo} */ (model.address())).port}/v1`,
    }
    /** Launch the organize CLI with the isolated workspace and model fixture.
     * @type {() => import('node:child_process').PromiseWithChild<{ stdout: string; stderr: string; }>}
     */
    const run /** Launch the plain JavaScript organize command against the isolated model and workspace.
 * @returns {import('node:child_process').PromiseWithChild<{ stdout: string; stderr: string; }>} Child process completion with captured terminal output.
 */
      = () => execute(process.execPath, ['src/cli.js', 'organize'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env,
      })
    try {
      await mkdir(join(root, 'articles/inbox'), { recursive: true })
      await writeFile(join(root, 'inbox.md'), '## 2026-10-31 阅读\n\n原始读书记录。\n')
      await writeFile(join(root, 'articles/inbox/我自己起的名字.md'), '---\ndate: 2026-10-30\n---\n\n我写的文章正文。\n')
      await run()
      /** Expected daily-note archive derived from the explicitly dated source heading.
 * @type {string} */
      const notePath = join(root, 'archive/notes/2026/10/31.md')
      /** Expected standalone article archive preserving the user-authored filename and explicit month.
 * @type {string} */
      const articlePath = join(root, 'archive/articles/2026/10/我自己起的名字.md')
      /** First successful generated archive text compared after repeat runs and a later model outage.
 * @type {string} */
      const originalArchive = await readFile(notePath, 'utf8')
      expect(originalArchive).toContain('原始读书记录。')
      expect(await readFile(articlePath, 'utf8')).toContain('我写的文章正文。')
      expect(await readFile(join(root, 'articles/inbox/我自己起的名字.md'), 'utf8')).toContain('我写的文章正文。')
      expect(requests).toBe(2)
      await utimes(join(root, 'inbox.md'), dayjs('2040-01-01').toDate(), dayjs('2040-01-01').toDate())
      await run()
      expect(requests).toBe(2)
      expect(await readFile(notePath, 'utf8')).toBe(originalArchive)
      unavailable = true
      await writeFile(join(root, 'inbox.md'), (await readFile(join(root, 'inbox.md'), 'utf8')).replace('原始读书记录。', '修改后的读书记录。'))
      await expect(run()).rejects.toMatchObject({ code: 1 })
      expect(await readFile(notePath, 'utf8')).toBe(originalArchive)
      /** Latest readonly snapshot loaded after the CLI reports the simulated classification failure.
 * @type {import('../src/shared.js').WorkspaceSnapshot} */
      const snapshot = await new Workspace(root).snapshot()
      /** Changed source note expected to report an error while its earlier archive remains untouched.
 * @type {import('../src/shared.js').NoteRecord} */
      const note = snapshot.records.find(/** Locate the note whose source changed before the simulated model outage.
 * @param {import('../src/shared.js').NoteRecord} record Public record after the failed organize command.
 * @returns {boolean} Whether the record is the note fixture.
 */
        record => record.kind === 'note',
      )
      expect(note.status).toBe('error')
      expect(note.content).toContain('修改后的读书记录。')
    }
    finally {
    /** Model-listener shutdown completion awaited before removing the temporary CLI workspace.
 * @type {PromiseWithResolvers<void>} */
      const closed = Promise.withResolvers()
      model.close(/** Settle model-listener cleanup before removing the CLI workspace.
 * @param {Error | undefined} error Listener shutdown failure, if Node reports one.
 * @returns {void} Resolves cleanup or propagates its shutdown failure.
 */
        error => error
          ? closed.reject(error)
          : closed.resolve(),
      )
      await closed.promise
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000)
