import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import { Workspace } from '../src/workspace.js'

/** Actual CLI launcher, never an in-process dispatch mock.
 * @type {typeof execFile.__promisify__} */
const execute = promisify(execFile)
/** Source executable independent of fixture cwd.
 * @type {string} */
const commandPath = fileURLToPath(new URL('../src/cli.js', import.meta.url))

test('指定文章打标签幂等，博客成功移走原稿，归档刷新不收录新草稿且不依赖模型', /** Exercise authored-file commands with the real classifier HTTP adapter.
 * @returns {Promise<void>} Completes isolated subprocess and persisted-byte assertions.
 */ async () => {
  /** Isolated content root.
   * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-cli-'))
    /** Number of actual completion requests.
   * @type {number} */
    let requests = 0
    /** Local external model contract fixture, not evidence of real model quality.
   * @type {import('node:http').Server} */
    const model = createServer(/** Return valid Chinese topic tags and count paid-path calls.
   * @param {import('node:http').IncomingMessage} _req Completion request.
   * @param {import('node:http').ServerResponse} res Completion response.
   * @returns {void} Ends the JSON response.
   */ (_req, res) => {
        requests++
        res.setHeader('Content-Type', 'application/json')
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
    /** Launch as an installed CLI user: model configuration comes from the user's project .env.
     * @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, LAZYNOTE_ROOT: root }
    delete env.OPENAI_API_KEY
    delete env.OPENAI_MODEL
    delete env.OPENAI_BASE_URL
    delete env.DOTENV_CONFIG_PATH
    delete env.DOTENV_CONFIG_OVERRIDE
    /** Launch the public executable with real arguments.
   * @param {string[]} args Workflow arguments.
   * @param {NodeJS.ProcessEnv} [environment] Configuration override.
   * @returns {Promise<{stdout:string,stderr:string}>} Terminal result.
   */
    function run(args, environment = env) {
      return execute(commandPath, args, { cwd: root, env: environment, encoding: 'utf8' })
    }
    try {
      await run(['init'])
      await writeFile(join(root, '.env'), `OPENAI_API_KEY=local-contract-fixture\nOPENAI_MODEL=fixture\nOPENAI_BASE_URL=http://127.0.0.1:${(/** @type {import('node:net').AddressInfo} */ (model.address())).port}/v1\n`)
      await writeFile(join(root, '我的文章.md'), '# 自己的文章\n\n正文保持原样。\n')
      await run(['tag', '我的文章.md'])
      await run(['tag', '我的文章.md'])
      expect(requests).toBe(1)
      /** Tagged drafts must be visible without being archived.
     * @type {import('../src/shared.js').NoteRecord} */
      const [draft] = (await new Workspace(root).snapshot()).records
      expect(draft.tags).toEqual(['阅读'])
      expect(draft.archivePath).toBeNull()
      await run(['blog', '我的文章.md'])
      await expect(readFile(join(root, '我的文章.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      /** Monthly path retains the user filename.
     * @type {import('../src/shared.js').NoteRecord} */
      const [article] = (await new Workspace(root).snapshot()).records
      expect(article.archivePath).toMatch(/^blogs\/\d{4}\/\d{2}\/我的文章\.md$/)
      /** Last explicit archive bytes cannot change from unrelated drafts.
     * @type {string} */
      const archived = await readFile(join(root, article.archivePath), 'utf8')
      expect(archived).toContain('正文保持原样。')
      expect(archived).toContain('阅读')
      expect(archived).not.toContain('个人记录')
      await writeFile(join(root, '另一个草稿.md'), '# 尚未完成\n\n不得批量收录。\n')
      await run(['archive'], {
        ...env,
        OPENAI_BASE_URL: 'invalid',
        OPENAI_API_KEY: '',
        OPENAI_MODEL: '',
      })
      expect(requests).toBe(1)
      expect(await readFile(join(root, article.archivePath), 'utf8')).toBe(archived)
      expect((await new Workspace(root).snapshot()).records.map(/** Extract visible titles to reject accidental draft intake.
     * @param {import('../src/shared.js').NoteRecord} record Visible record.
     * @returns {string} Display title.
     */ record => record.title,
      )).not.toContain('尚未完成')
      await writeFile(join(root, article.archivePath), archived.replace('正文保持原样。', '归档后继续编辑的正文。'))
      await run(['archive'], { ...env, OPENAI_BASE_URL: 'invalid' })
      expect((await new Workspace(root).snapshot()).records[0].content).toContain('归档后继续编辑的正文。')
    }
    finally {
      await new Promise(/** Close the external fixture before filesystem cleanup.
     * @param {(value?:unknown)=>void} resolve Resolve cleanup.
     * @param {(reason?:unknown)=>void} reject Reject cleanup failure.
     * @returns {void} Starts listener shutdown.
     */ (resolve, reject) => model.close(/** Complete listener shutdown.
       * @param {Error|undefined} error Shutdown failure.
       * @returns {void} Settles cleanup.
       */ error => error
            ? reject(error)
            : resolve(),
        ),
      )
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000)

test('CLI add records a single URL in the selected workspace without processing pending input', /** Capture preserves hand-written lines even with invalid model configuration.
 * @returns {Promise<void>} Checks user-visible destination, source bytes and absence of any collection.
 */ async () => {
    /** The caller and its selected workspace are distinct.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-add-'))
    /** Explicit worktree target, independent of the isolated command directory.
     * @type {string} */
    const selected = await mkdtemp(join(root, 'workspace-'))
    /** CLI arguments must not depend on valid model credentials.
     * @type {import('node:child_process').ExecFileOptionsWithStringEncoding} */
    const options = {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, LAZYNOTE_ROOT: selected, OPENAI_API_KEY: 'fixture', OPENAI_MODEL: 'fixture', OPENAI_BASE_URL: 'invalid' },
    }
    try {
      /** An incomplete final line still needs its own delimiter before the captured URL.
       * @type {string} */
      const original = 'https://example.org/pending\r\n\r\n手写内容'
      await writeFile(join(selected, 'links.md'), original)
      /** Preserve the exact URL including its query, fragment and shell metacharacters.
       * @type {string} */
      const url = 'https://example.org/保存?q=one&v=two#section'
      expect((await execute(commandPath, ['add', url], options)).stdout).toContain(join(selected, 'links.md'))
      expect(await readFile(join(selected, 'links.md'), 'utf8')).toBe(`${original}\r\n${url}\r\n`)
      await expect(readFile(join(selected, '.lazynote/state.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

test('CLI add reads the clipboard only when requested and rejects invalid captures without writing', /** Substitute only the OS clipboard program in this isolated process.
 * @returns {Promise<void>} Verifies clipboard privacy, validation, explicit URL handling and recovery diagnostics.
 */ async () => {
    /** Clipboard fixtures never consult a real display or clipboard.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-clipboard-'))
    /** Simulate paste via the normal operating-system adapter, including an inaccessible clipboard.
     * @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, PATH: `${root}:${process.env.PATH}`, WAYLAND_DISPLAY: 'fixture', LAZYNOTE_ROOT: root }
    /** Isolated command invocation.
     * @type {import('node:child_process').ExecFileOptionsWithStringEncoding} */
    const options = { cwd: root, env, encoding: 'utf8' }
    try {
      await writeFile(join(root, 'links.md'), '')
      await writeFile(join(root, process.platform === 'darwin' ? 'pbpaste' : 'wl-paste'),
        '#!/bin/sh\n: > pasted\n[ -n "$PASTE_TEXT" ] || exit 1\nprintf "%s" "$PASTE_TEXT"\n', { mode: 0o700 })
      await execute(commandPath, ['add', 'https://example.org/explicit'], options)
      for (/** Invalid arguments must not be reinterpreted as a clipboard request.
       * @type {string[]} */
        const args of [[''], ['--unknown'], ['ftp://example.org/'], ['https://user:secret@example.org'], ['https://a.org', 'https://b.org']])
        await expect(execute(commandPath, ['add', ...args], options)).rejects.toMatchObject({ code: 1 })
      await expect(readFile(join(root, 'pasted'))).rejects.toMatchObject({ code: 'ENOENT' })
      env.PASTE_TEXT = 'https://example.org/first\nhttps://example.org/second'
      await expect(execute(commandPath, ['add'], options)).rejects.toMatchObject({ code: 1 })
      env.PASTE_TEXT = ''
      await expect(execute(commandPath, ['add'], options)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('剪贴板') })
      env.PASTE_TEXT = ' https://example.org/pasted \r\n'
      await execute(commandPath, ['add'], options)
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe('https://example.org/explicit\nhttps://example.org/pasted\n')
      // A malformed model endpoint must not lose a URL before immediate collection starts.
      env.PASTE_TEXT = 'http://127.0.0.1/clipboard'
      env.OPENAI_API_KEY = 'fixture'
      env.OPENAI_MODEL = 'fixture'
      env.OPENAI_BASE_URL = 'http://127.0.0.1/v1?invalid=1'
      await expect(execute(commandPath, ['add', '--now'], options)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('lazynote link') })
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe('https://example.org/explicit\nhttps://example.org/pasted\nhttp://127.0.0.1/clipboard\n')
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

test('CLI add --now reports a blocked destination and leaves only the new URL to retry', /** The public address guard rejects loopback without fetching pending entries.
 * @returns {Promise<void>} Verifies a nonzero exit, ordinary recovery command, exact source and no partial record.
 */ async () => {
    /** Neither the existing malformed line nor the local URL requires network access.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-add-now-'))
    try {
      await writeFile(join(root, 'links.md'), '手写说明\n')
      await expect(execute(commandPath, ['add', 'http://127.0.0.1/private', '--now'], {
        cwd: root, env: { PATH: process.env.PATH, LAZYNOTE_ROOT: root }, encoding: 'utf8',
      })).rejects.toMatchObject({
        code: 1,
        stdout: expect.stringContaining('未完成 1 条'),
        stderr: expect.stringContaining('lazynote link'),
      })
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe('手写说明\nhttp://127.0.0.1/private\n')
      expect((await new Workspace(root).snapshot()).records).toEqual([])
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

test('CLI link reports required-stage failures without saving or consuming URLs and stored retry leaves pending input alone', /** Exercise real arguments, exit status and terminal outcomes with only collection isolated.
 * @returns {Promise<void>} Unconfigured tags and failed metadata are hard failures, not successful saves with warnings.
 */ async () => {
  /** Private project used only by this command test.
   * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-resource-cli-'))
    /** Bun preload replaces only the public collector contract, never workspace persistence.
   * @type {string} */
    const preload = join(root, 'collector-preload.js')
    /** Absolute adapter module path for subprocess module mocking.
   * @type {string} */
    const collectorPath = fileURLToPath(new URL('../src/collector.js', import.meta.url))
    /** Explicitly remove inherited user model settings from this isolated process.
   * @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, LAZYNOTE_ROOT: root }
    delete env.OPENAI_API_KEY
    delete env.OPENAI_MODEL
    delete env.OPENAI_BASE_URL
    delete env.DOTENV_CONFIG_PATH
    delete env.DOTENV_CONFIG_OVERRIDE
    try {
      await new Workspace(root).initialize()
      await writeFile(join(root, '.env'), '')
      await writeFile(preload, `import { mock } from 'bun:test'
mock.module(${JSON.stringify(collectorPath)}, () => ({
  collectPublicResource: async (url) => {
    const resourceType = new URL(url).pathname.slice(1)
    return {
      url, resourceType,
      title: resourceType === 'unknown' ? null : '公开' + resourceType,
      description: resourceType === 'unknown' ? null : '这是关于计算机技术的公开资源介绍。',
      siteName: null, author: null,
      content: resourceType === 'article' ? '完整的公开文章正文。' : null,
      metadataError: resourceType === 'unknown' ? '网站元数据暂不可用' : null,
      collectionError: null,
    }
  },
}))
`)
      /** Every unsuccessful source line remains available for a normal later run.
       * @type {string} */
      const pending = 'https://example.org/article\nhttps://example.org/course\nhttps://example.org/tool\nhttps://example.org/video\nhttps://example.org/unknown\n'
      await writeFile(join(root, 'links.md'), pending)
      /** Observe the real CLI exit code and diagnostics rather than dispatch internals.
       * @type {unknown} */
      const failure = await execute('bun', [
        '--preload',
        preload,
        commandPath,
        'link',
      ], { cwd: root, env, encoding: 'utf8' }).catch(/** Preserve the subprocess error for public exit/output assertions.
       * @param {unknown} error Process failure.
       * @returns {unknown} Captured failure.
       */ error => error,
      )
      expect(failure).toMatchObject({
        code: 1,
        stdout: expect.stringContaining('完成 0 条，未变化 0 条，未完成 5 条'),
        stderr: expect.stringContaining('✗'),
      })
      expect(failure).not.toMatchObject({
        stderr: expect.stringContaining('WARN'),
      })
      expect(failure).not.toMatchObject({
        stderr: expect.stringContaining('已收藏'),
      })
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe(pending)
      expect((await new Workspace(root).snapshot()).records).toEqual([])
      await writeFile(join(root, '.env'), 'OPENAI_API_KEY=fixture\nOPENAI_MODEL=fixture\nOPENAI_BASE_URL=invalid\n')
      /** Stored-only retry must not treat pending URLs as indexed bookmarks.
       * @type {{stdout:string,stderr:string}} */
      const retry = await execute('bun', [
        '--preload',
        preload,
        commandPath,
        'link',
        '--retry',
      ], { cwd: root, env, encoding: 'utf8' })
      expect(retry.stdout).toContain('完成 0 条，未变化 0 条，未完成 0 条')
      expect(retry.stderr).toBe('')
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe(pending)
      expect((await new Workspace(root).snapshot()).records).toEqual([])
      await writeFile(join(root, '需要严格配置.md'), '# 原稿\n')
      await expect(execute(commandPath, ['tag', '需要严格配置.md'], { cwd: root, env, encoding: 'utf8' })).rejects.toMatchObject({ code: 1 })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000)

test('CLI link --refresh upgrades one saved article with invalid model settings and no AI import', /** Exercise the executable, argument parser and real workspace publication with only external collection isolated.
 * @returns {Promise<void>} Checks selected body replacement, readonly sources and identical-fetch skipping.
 */ async () => {
    /** Private content root contains no real user notes.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-refetch-cli-'))
    /** Network-only fixture module loaded by the real Bun subprocess.
     * @type {string} */
    const preload = join(root, 'collector-preload.js')
    /** Public collector adapter boundary.
     * @type {string} */
    const collectorPath = fileURLToPath(new URL('../src/collector.js', import.meta.url))
    /** Importing any classifier implementation is a refresh failure.
     * @type {string} */
    const aiPath = fileURLToPath(new URL('../src/ai.js', import.meta.url))
    /** Collector calls are recorded outside the content entry file.
     * @type {string} */
    const callsPath = join(root, 'calls.jsonl')
    /** Invalid model settings expose accidental classifier configuration coupling.
     * @type {NodeJS.ProcessEnv} */
    const env = {
      ...process.env,
      LAZYNOTE_ROOT: root,
      OPENAI_API_KEY: 'fixture',
      OPENAI_MODEL: 'fixture',
      OPENAI_BASE_URL: 'invalid',
    }
    try {
      /** Initial bookmark is persisted through the public workspace boundary.
       * @type {Workspace} */
      const store = new Workspace(root, {
        collector: /** Supply an old-format successful article at the external collector seam.
         * @param {string} url Requested article URL.
         * @returns {Promise<import('../src/shared.js').CollectedResource>} Deterministic initial public resource.
         */ async url => ({
          url,
          resourceType: 'article',
          title: '旧文章',
          description: null,
          siteName: null,
          author: null,
          content: '旧版纯文本正文。',
          metadataError: null,
          collectionError: null,
        }),
        tagger: /** Complete initial intake before the network-only refresh subprocess.
         * @returns {Promise<string[]>} Deterministic initial topics.
         */ async () => ['原标签'],
      })
      await store.initialize()
      await writeFile(join(root, 'links.md'), 'https://example.org/selected-article\n')
      await store.link()
      /** Saved identity selected by its actual archive path.
       * @type {import('../src/shared.js').NoteRecord} */
      const [before] = (await store.snapshot()).records
      await writeFile(join(root, 'links.md'), 'https://example.org/must-not-fetch\n')
      await writeFile(preload, `import { mock } from 'bun:test'
import { appendFile } from 'node:fs/promises'
mock.module(${JSON.stringify(aiPath)}, /** Fail if the refresh execution imports AI.
 * @returns {never} Import boundary failure.
 */ () => { throw new Error('refresh must not import AI') })
mock.module(${JSON.stringify(collectorPath)}, /** Provide only the public collector contract.
 * @returns {{collectPublicResource:import(${JSON.stringify(fileURLToPath(new URL('../src/shared.js', import.meta.url)))}).Collector}} External collection adapter.
 */ () => ({
  collectPublicResource: /** Record precisely the one selected request.
   * @param {string} url Saved article URL.
   * @param {{resourceType?:string,metadataOnly?:boolean}} options Collection options.
   * @returns {Promise<object>} Complete deterministic resource result.
   */ async (url, options) => {
    await appendFile(${JSON.stringify(callsPath)}, JSON.stringify({url, options}) + '\\n')
    return {url, resourceType:'article', title:'不能改标题', description:null,
      siteName:null, author:null, content:'## 新章节\\n\\n- 条目\\n\\n> 引用',
      metadataError:null, collectionError:null}
  },
}))
`)
      /** Actual CLI launch uses the same parser and runtime as an installed command.
       * @type {string[]} */
      const args = [
        '--preload',
        preload,
        commandPath,
        'link',
        '--refresh',
        before.archivePath,
      ]
      /** Successful network-only body upgrade despite invalid model settings.
       * @type {{stdout:string,stderr:string}} */
      const result = await execute('bun', args, { cwd: root, env, encoding: 'utf8' })
      expect(result.stdout).toContain('正文重新获取完成 1 条')
      expect(result.stderr).not.toContain('模型配置')
      /** Read saved public state, not an internal dispatch expectation.
       * @type {import('../src/shared.js').NoteRecord} */
      const [after] = (await store.snapshot()).records
      expect(after).toMatchObject({
        id: before.id,
        archivePath: before.archivePath,
        date: before.date,
        createdAt: before.createdAt,
        title: before.title,
        tagStatus: 'pending',
        collectedContent: '## 新章节\n\n- 条目\n\n> 引用',
      })
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe('https://example.org/must-not-fetch\n')
      expect(await readFile(callsPath, 'utf8')).toBe('{"url":"https://example.org/selected-article","options":{"resourceType":"article"}}\n')
      /** Same fetched bytes do not rewrite successful publication metadata.
       * @type {string} */
      const index = await readFile(join(root, '.lazynote/state.json'), 'utf8')
      expect((await execute('bun', args, { cwd: root, env, encoding: 'utf8' })).stdout).toContain('未变化 1 条')
      expect(await readFile(join(root, '.lazynote/state.json'), 'utf8')).toBe(index)
      await writeFile(join(root, 'draft.md'), '# 不可用于正文重新获取\n')
      await expect(execute('bun', [
        '--preload',
        preload,
        commandPath,
        'link',
        '--refresh',
        'draft.md',
      ], { cwd: root, env, encoding: 'utf8' })).rejects.toMatchObject({ code: 1 })
      expect((await readFile(callsPath, 'utf8')).trim().split('\n')).toHaveLength(2)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000)
