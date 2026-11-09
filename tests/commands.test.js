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

/** Promise-based child-process launcher for the executable Bun stage commands.
 * @type {(file: string, args: string[], options: import('node:child_process').ExecFileOptions) => Promise<{stdout: string | Buffer; stderr: string | Buffer}>} */
const execute = promisify(execFile)

/** Absolute executable path remains valid when a command starts inside its content workspace.
 * @type {string} */
const commandPath = fileURLToPath(new URL('../src/cli.js', import.meta.url))

test('真实标签和归档命令相互独立，重复标签不增加模型费用，模型失败后仍可本地归档', /** Verify real CLI stage isolation, dated paths, classification idempotence, and archival after a model outage.
 * @returns {Promise<void>} Resolves after subprocess assertions and complete fixture cleanup.
 */
  async () => {
    /** Temporary content workspace used by subprocesses without touching user Markdown.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-cli-'))
    /** Counted HTTP requests expose accidental archive network access or repeat classification costs.
     * @type {number} */
    let requests = 0
    /** Model outage starts only after successful tags and archives have been recorded.
     * @type {boolean} */
    let unavailable = false
    /** Ephemeral OpenAI-compatible listener used by the actual classifier adapter.
     * @type {import('node:http').Server} */
    const model = createServer(/** Count requests and serve valid tags or the selected service outage.
     * @param {import('node:http').IncomingMessage} _req Incoming classification request.
     * @param {import('node:http').ServerResponse} res HTTP response for the local model fixture.
     * @returns {void} Sends the fixture completion or a deliberate HTTP 503 response.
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
    /** Child environment binds the workspace and model to the isolated local fixtures.
     * @type {NodeJS.ProcessEnv} */
    const env = {
      ...process.env,
      LAZYNOTE_ROOT: root,
      OPENAI_API_KEY: 'local-contract-fixture',
      OPENAI_MODEL: 'fixture',
      OPENAI_BASE_URL: `http://127.0.0.1:${(/** @type {import('node:net').AddressInfo} */ (model.address())).port}/v1`,
    }
    /** Launch a real stage command with optional intentionally missing model credentials.
     * @param {'tag' | 'archive'} command Explicit CLI stage under test.
     * @param {NodeJS.ProcessEnv} [environment] Environment override used for configuration-free archival.
     * @returns {Promise<{stdout: string | Buffer; stderr: string | Buffer}>} Subprocess completion and captured terminal output.
     */
    function run(command, environment = env) {
      return execute(commandPath, [command], {
        cwd: root,
        env: environment,
      })
    }
    try {
      await mkdir(join(root, 'articles/inbox'), { recursive: true })
      await writeFile(join(root, 'inbox.md'), '## 2026-10-31 阅读\n\n原始读书记录。\n')
      await writeFile(join(root, 'articles/inbox/我自己起的名字.md'), '---\ndate: 2026-10-30\n---\n\n我写的文章正文。\n')
      await run('tag')
      expect(requests).toBe(2)
      /** Explicitly dated daily archive must not exist after tagging alone.
       * @type {string} */
      const notePath = join(root, 'archive/notes/2026/10/31.md')
      /** Standalone destination preserves the original filename and explicit archive month.
       * @type {string} */
      const articlePath = join(root, 'archive/articles/2026/10/我自己起的名字.md')
      await expect(readFile(notePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(readFile(articlePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      await run('archive')
      /** First archive bytes must remain untouched by later repeat tags or a model outage.
       * @type {string} */
      const originalArchive = await readFile(notePath, 'utf8')
      expect(originalArchive).toContain('原始读书记录。')
      expect(originalArchive).toContain('个人记录')
      expect(await readFile(articlePath, 'utf8')).toContain('我写的文章正文。')
      expect(await readFile(join(root, 'articles/inbox/我自己起的名字.md'), 'utf8')).toContain('我写的文章正文。')
      expect(requests).toBe(2)
      await utimes(join(root, 'inbox.md'), dayjs('2040-01-01').toDate(), dayjs('2040-01-01').toDate())
      await run('tag')
      await run('archive')
      expect(requests).toBe(2)
      expect(await readFile(notePath, 'utf8')).toBe(originalArchive)
      unavailable = true
      await writeFile(join(root, 'inbox.md'), (await readFile(join(root, 'inbox.md'), 'utf8')).replace('原始读书记录。', '修改后的读书记录。'))
      await expect(run('tag')).rejects.toMatchObject({ code: 1 })
      expect(requests).toBe(3)
      expect(await readFile(notePath, 'utf8')).toBe(originalArchive)
      await run('archive', {
        ...env,
        OPENAI_API_KEY: '',
        OPENAI_MODEL: '',
        OPENAI_BASE_URL: 'invalid-model-address',
      })
      expect(requests).toBe(3)
      expect(await readFile(notePath, 'utf8')).toContain('修改后的读书记录。')
      /** Final readonly state keeps the model failure separate from successful local archival.
       * @type {import('../src/shared.js').NoteRecord} */
      const note = (await new Workspace(root).snapshot()).records.find(/** Locate the edited note after independent archival succeeds.
       * @param {import('../src/shared.js').NoteRecord} record Public record from the CLI workspace.
       * @returns {boolean} Whether this is the ordinary note fixture.
       */
        record => record.kind === 'note',
      )
      expect(note.tagStatus).toBe('error')
      expect(note.tagError).toBeTruthy()
      expect(note.archiveStatus).toBe('archived')
      expect(note.archiveError).toBeNull()
    }
    finally {
      /** Listener-shutdown completion precedes removal of the fixture filesystem.
       * @type {PromiseWithResolvers<void>} */
      const closed = Promise.withResolvers()
      model.close(/** Settle model-listener cleanup before removing the subprocess workspace.
       * @param {Error | undefined} error Listener shutdown failure, when Node reports one.
       * @returns {void} Resolves cleanup or propagates the listener shutdown failure.
       */
        error => error
          ? closed.reject(error)
          : closed.resolve(),
      )
      await closed.promise
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000)
