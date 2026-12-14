import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import { Workspace } from '../src/workspace.js'

/** Run the executable in a private directory, without inherited model settings.
 * @type {typeof execFile.__promisify__} */
const execute = promisify(execFile)
/** Absolute source entrypoint so nested fixture directories are independent of installation.
 * @type {string} */
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))

/** Invoke the same command with or without a root override.
 * @param {string} cwd Isolated launch directory.
 * @param {string[]} args Public arguments.
 * @param {string} [root] Selected workspace.
 * @returns {Promise<{stdout:string,stderr:string}>} Terminal output on success.
 */
function run(cwd, args, root = '') {
  return execute(cli, args, { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, LAZYNOTE_ROOT: root } })
}

test('sync never initializes a directory or falls back from an explicitly selected non-workspace', /** A coincidental inbox is not permission to process its contents.
 * @returns {Promise<void>} Failure leaves both directories intact and suggests initialization.
 */ async () => {
    /** The parent will become a valid workspace partway through the test.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-sync-root-'))
    try {
      await writeFile(join(root, 'links.md'), 'not a URL\n')
      await expect(run(root, ['sync'])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('lazynote init') })
      expect(await readdir(root)).toEqual(['links.md'])
      await expect(run(root, ['archive'])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('lazynote init') })
      expect(await readdir(root)).toEqual(['links.md'])
      await new Workspace(root).initialize()
      /** An explicit missing root must never cause parent discovery.
       * @type {string} */
      const child = join(root, 'empty')
      await mkdir(child)
      await expect(run(root, ['sync'], child)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('未找到工作区') })
      expect(await readdir(child)).toEqual([])
      await expect(run(root, ['sync', '--retry'])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('用法') })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

test('nested sync refreshes only the selected workspace, promotes live topics and leaves drafts alone offline', /** Archive, local documents and promotion must survive unusable model settings.
 * @returns {Promise<void>} Reruns keep stable counts; manual removals win over previous index data.
 */ async () => {
    /** Outer workspace whose malformed inbox reveals accidental upward traversal.
     * @type {string} */
    const outer = await mkdtemp(join(tmpdir(), 'lazynote-sync-nested-'))
    try {
      await new Workspace(outer).initialize()
      await writeFile(join(outer, 'links.md'), 'invalid outer URL\n')
      /** Stronger nested marker, containing both archived and unarchived records.
       * @type {string} */
      const root = join(outer, 'nested')
      /** Launch below the nearest workspace.
       * @type {string} */
      const cwd = join(root, 'notes', 'deep')
      /** Inspect durable identity, not transient discovery during a snapshot.
       * @type {Workspace} */
      const workspace = new Workspace(root)
      await workspace.initialize()
      await mkdir(join(cwd, '.lazynote/write.lock'), { recursive: true })
      await writeFile(join(root, 'config/models.yml'), 'invalid: [\n')
      await writeFile(join(root, 'drafts/blog.md'), '---\ntags: [数据库]\n---\n# Blog\n')
      await run(root, ['blog', 'blog'])
      /** Preserve the destination while editing its original body.
       * @type {import('../src/shared.js').NoteRecord} */
      const [blog] = (await workspace.snapshot()).records
      /** One independently editable monthly archive.
       * @type {string} */
      const path = join(root, blog.archivePath)
      await writeFile(path, (await readFile(path, 'utf8')).replace('# Blog', '# Edited'))
      await writeFile(join(cwd, 'note.md'), '---\ntags: [数据库]\n---\n# Note\n')
      /** Draft remains byte-identical even when it supplies the third reference.
       * @type {string} */
      const draft = '---\ntags: [数据库]\nprivate: true\n---\n# Not for publication\n'
      await writeFile(join(root, 'drafts/draft.md'), draft)
      /** An invalid line cannot block archive refresh or local indexing.
       * @type {string} */
      const inbox = join(root, 'links.md')
      await writeFile(inbox, 'bad inbox line\n')
      await run(root, ['archive'])
      expect(await readFile(inbox, 'utf8')).toBe('bad inbox line\n')
      expect(Object.values((await workspace.state()).records)).toEqual([expect.objectContaining({ content: expect.stringContaining('# Edited') })])
      await writeFile(path, (await readFile(path, 'utf8')).replace('# Edited', '# Synced'))
      await expect(run(cwd, ['sync'])).rejects.toMatchObject({
        code: 1,
        stdout: expect.stringMatching(/(?=[\s\S]*归档刷新.*更新 1 )(?=[\s\S]*笔记与草稿.*新增 2 )[\s\S]*标签引用.*转正 1 .*数据库/),
        stderr: expect.stringMatching(/links\.md:1.*HTTP[\s\S]*lazynote sync/),
      })
      expect((await workspace.state()).records[blog.id].content).toContain('# Synced')
      expect(await readFile(join(root, 'drafts/draft.md'), 'utf8')).toBe(draft)
      expect(await readFile(inbox, 'utf8')).toBe('bad inbox line\n')
      expect((await run(root, ['tags'])).stdout).toContain('正式 · 数据库：3 条')
      await writeFile(inbox, '')
      /** The promoted term must not cause an unchanged file to be reported as a fresh update.
       * @type {string} */
      const repeated = (await run(cwd, ['sync'])).stdout
      expect(repeated).toMatch(/笔记与草稿.*新增 0 .*更新 0 .*跳过 2 /)
      expect(repeated).toContain('转正 0 ')
      await writeFile(join(cwd, 'note.md'), '# Note\n')
      await rm(join(root, 'drafts/draft.md'))
      expect((await run(outer, ['sync'], root)).stdout).toMatch(/笔记与草稿.*更新 1 .*移除 1 /)
      expect((await run(root, ['tags'])).stdout).toContain('正式 · 数据库：1 条')
      expect(await readFile(join(outer, 'links.md'), 'utf8')).toBe('invalid outer URL\n')
    }
    finally {
      await rm(outer, { recursive: true, force: true })
    }
  })

test('a blocked intake stage cannot hide successful document changes or distinct reference counts', /** Reject symlinks before reading a redirected inbox, still process independent local stages.
 * @returns {Promise<void>} Aggregate failure, actionable diagnostics and deduplication across reruns.
 */ async () => {
    /** Isolated target for the redirected inbox.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-sync-blocked-'))
    try {
      await new Workspace(root).initialize()
      await writeFile(join(root, 'notes/one.md'), '---\ntags: [缓存, 缓存, 数据库]\n---\n内容')
      await writeFile(join(root, 'notes/two.md'), '---\ntags: [缓存]\n---\n内容')
      await rm(join(root, 'links.md'))
      await symlink('notes/one.md', join(root, 'links.md'))
      await expect(run(root, ['sync'])).rejects.toMatchObject({
        code: 1,
        stdout: expect.stringMatching(/标签引用：3 次/),
        stderr: expect.stringMatching(/符号链接[\s\S]*links\.md[\s\S]*lazynote sync/),
      })
      await rm(join(root, 'links.md'))
      await writeFile(join(root, 'links.md'), '')
      await writeFile(join(root, 'notes/one.md'), '内容')
      /** The earlier successful indexing must not be repeated as two additions.
       * @type {string} */
      const { stdout } = await run(root, ['sync'])
      expect(stdout).toContain('标签引用：1 次')
      expect(stdout).toMatch(/笔记与草稿.*新增 0 .*更新 1 .*跳过 1 /)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

test('bare CLI shows a read-only live overview, distinguishing incomplete bookmarks and stale topics', /** Zero writes, no implicit parent discovery, no model configuration required.
 * @returns {Promise<void>} All seven counters refer to the selected root and the right recovery commands.
 */ async () => {
    /** Initialize a private workspace with two bookmarks at different recovery stages.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-overview-'))
    try {
      /** Controlled external adapters seed a saved article and a tool without any network access.
       * @type {Workspace} */
      const workspace = new Workspace(root, {
        collector: /** Provide the public resource type selected by each test URL.
         * @param {string} url Requested page.
         * @returns {Promise<import('../src/shared.js').CollectedResource>} Local public fixture.
         */ async url => ({
            url, title: '资源', description: '数据库介绍', author: null, siteName: null,
            resourceType: url.endsWith('/tool') ? 'tool' : 'article',
            content: url.endsWith('/tool') ? null : '公开正文', collectionError: null, metadataError: null,
          }),
        tagger: /** Start with current tags on both bookmarks.
         * @returns {Promise<string[]>} Known topics.
         */ async () => ['数据库'],
      })
      await workspace.initialize()
      await writeFile(join(root, 'links.md'), 'https://example.org/tool\nhttps://example.org/article\n')
      await workspace.link()
      for (/** One archive lacks a newly required body; the other already has a manually edited body.
       * @type {import('../src/shared.js').NoteRecord} */ const record of (await workspace.snapshot()).records) {
        /** Both edits are visible without refreshing the index.
         * @type {string} */
        const path = join(root, record.archivePath)
        await writeFile(path, (await readFile(path, 'utf8')).replace('resource_type: tool', 'resource_type: article').replace('公开正文', '新正文'))
      }
      await writeFile(join(root, 'drafts/blog.md'), '待归档')
      await workspace.blog('blog')
      await writeFile(join(root, 'notes/note.md'), '正文')
      await writeFile(join(root, 'drafts/new.md'), '新稿')
      await writeFile(join(root, 'config/models.yml'), 'invalid: [')
      await writeFile(join(root, 'links.md'), '\nhttps://example.org/new\n  \n')
      /** Preserve the actual persisted view, not a newly synthesized snapshot.
       * @type {string} */
      const state = await readFile(join(root, '.lazynote/state.json'), 'utf8')
      /** The same launch directory may not see the enclosing workspace until explicitly selected.
       * @type {string} */
      const cwd = join(root, 'drafts')
      expect((await run(cwd, [])).stdout).toContain('lazynote init')
      /** Plain CLI output makes the stale/completion distinction actionable.
       * @type {string} */
      const { stdout } = await run(cwd, [], root)
      expect(stdout).toMatch(/待收藏 1 条.*已收藏 2 条/)
      expect(stdout).toMatch(/笔记 1 篇.*草稿 1 篇.*博客归档 1 篇/)
      expect(stdout).toMatch(/需补全 1 条.*标签待更新 1 条/)
      expect(stdout).toContain('lazynote link --retry')
      expect(stdout).toContain('lazynote tag')
      expect(stdout).toContain('sync')
      expect(await readFile(join(root, '.lazynote/state.json'), 'utf8')).toBe(state)
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe('\nhttps://example.org/new\n  \n')
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

test('standalone recovery distinguishes new intake, existing retry, targeted refetch and offline refresh', /** A missing archive or rejected inbox must not lead the user to run the wrong operation.
 * @returns {Promise<void>} Retained inputs, safe diagnostics and the appropriate command for each failure.
 */ async () => {
    /** Private fixture for four distinct failure modes.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-recovery-'))
    try {
      /** The stored archive is deliberately removed after a successful collection.
       * @type {Workspace} */
      const workspace = new Workspace(root, {
        collector: /** Simulate a saved article before its archive is moved out of the workspace.
         * @param {string} url Source URL.
         * @returns {Promise<import('../src/shared.js').CollectedResource>} Local fixture.
         */ async url => ({
            url, title: '旧文章', resourceType: 'article', content: '原文', description: null,
            siteName: null, author: null, collectionError: null, metadataError: null,
          }),
        tagger: /** Seed a successful bookmark.
         * @returns {Promise<string[]>} Valid topics.
         */ async () => ['数据库'],
      })
      await workspace.initialize()
      await writeFile(join(root, 'links.md'), 'https://example.org/saved\n')
      await workspace.link()
      /** A missing durable file cannot be silently recreated by retry or refresh.
       * @type {import('../src/shared.js').NoteRecord} */
      const [record] = (await workspace.snapshot()).records
      await rm(join(root, record.archivePath))
      /** A rejected entry containing credentials must be identified by line, not echoed.
       * @type {string} */
      const rejected = 'https://user:fixture-password@example.org/\n'
      await writeFile(join(root, 'links.md'), rejected)
      await expect(run(root, ['link'])).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringMatching(/^(?![\s\S]*fixture-password)[\s\S]*links\.md:1[\s\S]*lazynote link 重试/),
      })
      await expect(run(root, ['link', '--retry'])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('lazynote link --retry') })
      await expect(run(root, ['link', '--refresh', record.archivePath])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('lazynote link --refresh') })
      await expect(run(root, ['archive'])).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('lazynote archive') })
      expect(await readFile(join(root, 'links.md'), 'utf8')).toBe(rejected)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

test('sync sends only new public material to the selected model, never local edits or duplicate redirect targets', /** Real subprocess, isolated public fetch and a local OpenAI-compatible endpoint.
 * @returns {Promise<void>} Mixed success commits only complete resources and leaves private sources out of requests.
 */ async () => {
    /** Discard the entire fixture, including the provider environment and collector preload.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-sync-private-'))
    /** Observe bytes that actually leave the command, not classifier internals.
     * @type {string[]} */
    const requests = []
    /** One response fails so a sibling can still succeed.
     * @type {import('node:http').Server} */
    const model = createServer(/** Capture the complete request.
     * @param {import('node:http').IncomingMessage} req Completion request.
     * @param {import('node:http').ServerResponse} res Completion response.
     * @returns {Promise<void>} Ends the selected response.
     */ async (req, res) => {
        /** UTF-8 payload to inspect for unrelated prose.
         * @type {string} */
        let body = ''
        for await (/** One decoded chunk.
         * @type {string} */ const chunk of req.setEncoding('utf8'))
          body += chunk
        requests.push(body)
        if (body.includes('reject-this'))
          res.writeHead(503).end('provider secret')
        else
          res.end(JSON.stringify({ choices: [{ message: { content: '{"tags":["数据库"]}' } }] }))
      })
    try {
      model.listen(0, '127.0.0.1')
      await once(model, 'listening')
      /** All sources and credentials belong to this root rather than the launch directory.
       * @type {Workspace} */
      const workspace = new Workspace(root)
      await workspace.initialize()
      await writeFile(join(root, '.env'), `OPENAI_API_KEY=fixture-key\nOPENAI_MODEL=selected\nOPENAI_BASE_URL=http://127.0.0.1:${(/** @type {import('node:net').AddressInfo} */ (model.address())).port}/v1\n`)
      await writeFile(join(root, 'drafts/draft.md'), '---\nprivate: true\n---\nprivate-draft')
      await writeFile(join(root, 'notes/note.md'), 'private-note')
      /** Only public page transport is substituted; both alias paths redirect to one article.
       * @type {string} */
      const preload = join(root, 'collector.js')
      await writeFile(preload, `import { mock } from 'bun:test'
mock.module(${JSON.stringify(fileURLToPath(new URL('../src/collector.js', import.meta.url)))}, () => ({
  collectPublicResource: async url => ({
    url: url.endsWith('/alias') ? 'https://example.org/saved' : url,
    title: '公开文章', content: 'Public article ' + new URL(url).pathname, resourceType: 'article',
    metadataError: null, collectionError: null, siteName: null, description: null, author: null,
  }),
}))
`)
      /** Launch from the drafts directory with no credentials of its own.
       * @returns {Promise<{stdout:string,stderr:string}>} CLI result.
       */
      function organize() {
        return execute('bun', ['--preload', preload, cli, 'sync'], {
          cwd: join(root, 'drafts'), encoding: 'utf8', env: { PATH: process.env.PATH, LAZYNOTE_ROOT: '' },
        })
      }
      /** A rejected new item is retried with ordinary sync, not stored-only retry.
       * @type {string} */
      const inbox = join(root, 'links.md')
      await writeFile(inbox, 'https://example.org/reject-this\nhttps://example.org/saved\n')
      await expect(organize()).rejects.toMatchObject({
        code: 1,
        stdout: expect.stringMatching(/待收藏.*新增 1 .*失败 1 /),
        stderr: expect.not.stringMatching(/fixture-key|provider secret/),
      })
      expect(await readFile(inbox, 'utf8')).toBe('https://example.org/reject-this\n')
      /** A subsequent local edit is private even though the original came from a public URL.
       * @type {import('../src/shared.js').NoteRecord} */
      const saved = (await workspace.snapshot()).records.find(/** Locate the only archived bookmark.
       * @param {import('../src/shared.js').NoteRecord} record Current source.
       * @returns {boolean} Bookmark rather than note or draft.
       */ record => record.kind === 'link')
      /** Existing archive path, which must never change on duplicate intake.
       * @type {string} */
      const archive = join(root, saved.archivePath)
      /** Simulate a private locally edited body.
       * @type {string} */
      const edited = (await readFile(archive, 'utf8')).replace('Public article /saved', 'private-bookmark')
      await writeFile(archive, edited)
      await writeFile(inbox, 'https://example.org/alias\nhttps://example.org/saved\n')
      expect((await organize()).stdout).toMatch(/待收藏.*新增 0 .*跳过 2 /)
      expect(requests).toHaveLength(2)
      expect(requests.join('')).toContain('Public article /saved')
      expect(requests.join('')).not.toContain('private-')
      expect(await readFile(archive, 'utf8')).toBe(edited)
      expect(await readFile(inbox, 'utf8')).toBe('')
    }
    finally {
      model.close()
      await rm(root, { recursive: true, force: true })
    }
  })
