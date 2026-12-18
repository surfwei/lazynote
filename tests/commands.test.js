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

test('tag 强制重新生成指定笔记的标签，归档保留身份和原文，后续离线归档不依赖模型', /** Exercise authored-file commands with the real model HTTP adapter.
 * @returns {Promise<void>} Completes isolated subprocess and persisted-byte assertions.
 */ async () => {
    /** Isolated content root and installed-style launch configuration.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-cli-'))
    /** Provider configuration comes from the selected workspace, not process credentials.
     * @type {import('node:child_process').ExecFileOptionsWithStringEncoding} */
    const options = { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, LAZYNOTE_ROOT: root } }
    /** Observe model charges and prove the second answer replaces a previous generation.
     * @type {number} */
    let requests = 0
    /** Loopback provider, not evidence of real model quality.
     * @type {import('node:http').Server} */
    const model = createServer(/** Alternate generated topics, never the hand-written one.
     * @param {import('node:http').IncomingMessage} _req Completion request.
     * @param {import('node:http').ServerResponse} res Completion response.
     * @returns {void} Ends the JSON response.
     */ (_req, res) => {
        requests++
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ choices: [{ message: { content: requests === 1 ? '{"tags":["缓存"]}' : '{"tags":["数据库"]}' } }] }))
      })
    try {
      model.listen(0, '127.0.0.1')
      await once(model, 'listening')
      /** Workspace used only to read the command's durable results.
       * @type {Workspace} */
      const workspace = new Workspace(root)
      await execute(commandPath, ['init'], options)
      await writeFile(join(root, '.env'), `OPENAI_API_KEY=local-contract-fixture\nOPENAI_MODEL=fixture\nOPENAI_BASE_URL=http://127.0.0.1:${(/** @type {import('node:net').AddressInfo} */ (model.address())).port}/v1\n`)
      await writeFile(join(root, 'notes/我的笔记.md'), '---\ncreated: 2023-04-05\ntags: [人工主题]\n---\n# 数据库缓存\n\n正文保持原样。\n')
      await execute(commandPath, ['tag', '我的笔记.md'], options)
      expect((await workspace.snapshot()).records[0].tags).toContain('缓存')
      await execute(commandPath, ['tag', 'notes/我的笔记.md'], options)
      expect(requests).toBe(2)
      /** Explicit tagging writes through to the selected note without moving it.
       * @type {import('../src/shared.js').NoteRecord} */
      const [note] = (await workspace.snapshot()).records
      expect(note).toMatchObject({ kind: 'note', source: 'notes/我的笔记.md', archivePath: null })
      expect(note.tags).toEqual(expect.arrayContaining(['人工主题', '数据库']))
      expect(note.tags).not.toContain('缓存')
      await writeFile(join(root, 'config/models.yml'), 'invalid: [')
      await execute(commandPath, ['archive'], options)
      expect(await workspace.read(note.source)).toBeNull()
      /** Monthly path is the new source of the same note, not a second copy.
       * @type {string} */
      const path = 'notes/2023/04/我的笔记.md'
      /** The first explicit archive must not be changed by an identical operation.
       * @type {string} */
      const archived = await readFile(join(root, path), 'utf8')
      expect(archived).toContain('正文保持原样。')
      await execute(commandPath, ['archive'], options)
      expect(requests).toBe(2)
      expect(await workspace.read(path)).toBe(archived)
      expect((await workspace.snapshot()).records).toEqual([
        expect.objectContaining({ id: note.id, source: path, archivePath: null, tags: note.tags }),
      ])
      await expect(execute(commandPath, ['tag', path], options)).rejects.toMatchObject({ code: 1 })
      expect(await workspace.read(path)).toBe(archived)
    }
    finally {
      model.close()
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000)

test('link 无需模型，抓取失败仍保存网址，重复输入不重新抓取，archive 才按收藏年月移动', /** Exercise the real CLI, replacing only the public network transport.
 * @returns {Promise<void>} Successful intake, independent fetch statuses and stable identities.
 */ async () => {
    /** Private workspace with a deliberately invalid model configuration.
     * @type {string} */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-resource-cli-'))
    /** Bun preload replaces only the public collector contract.
     * @type {string} */
    const preload = join(root, 'collector-preload.js')
    /** Explicit CLI launch from the private fixture.
     * @type {import('node:child_process').ExecFileOptionsWithStringEncoding} */
    const options = { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, LAZYNOTE_ROOT: root } }
    try {
      /** Inspect content through the same public workspace as the browser.
       * @type {Workspace} */
      const workspace = new Workspace(root)
      await workspace.initialize()
      await writeFile(join(root, 'config/models.yml'), 'invalid: [')
      await writeFile(preload, `import { mock } from 'bun:test'
import { appendFile } from 'node:fs/promises'
mock.module(${JSON.stringify(fileURLToPath(new URL('../src/collector.js', import.meta.url)))}, () => ({
  collectPublicResource: async url => {
    await appendFile('requests.log', url + '\\n')
    const name = new URL(url).pathname.slice(1)
    const resourceType = name === 'missing' ? 'article' : name
    return {
      url, resourceType,
      title: name === 'unknown' ? null : '公开' + name,
      description: name === 'unknown' ? null : '这是关于计算机技术的公开资源介绍。',
      siteName: null, author: null,
      content: name === 'article' ? '完整的公开文章正文。' : null,
      metadataError: name === 'unknown' ? '网站元数据暂不可用' : null,
      collectionError: name === 'missing' ? '正文不完整' : null,
    }
  },
}))
`)
      /** Include both a metadata failure and a body failure among the six new URLs.
       * @type {string} */
      const pending = 'https://example.org/article\nhttps://example.org/course\nhttps://example.org/tool\nhttps://example.org/video\nhttps://example.org/unknown\nhttps://example.org/missing\n'
      await writeFile(join(root, 'links.md'), pending)
      /** Same executable invocation for initial and duplicate input.
       * @type {string[]} */
      const args = ['--preload', preload, commandPath, 'link']
      expect((await execute('bun', args, options)).stdout).toContain('完成 6 条，未变化 0 条，未完成 0 条')
      expect(await workspace.read('links.md')).toBe('')
      /** No generated identifier or year directory in the initial filename.
       * @type {import('../src/shared.js').NoteRecord[]} */
      const saved = (await workspace.snapshot()).records
      expect(saved).toHaveLength(6)
      expect(saved).toEqual(expect.arrayContaining([
        expect.objectContaining({ archivePath: 'links/公开article.md', collectedContent: '完整的公开文章正文。', collectionStatus: 'saved' }),
        expect.objectContaining({ url: 'https://example.org/unknown', metadataStatus: 'error' }),
        expect.objectContaining({ url: 'https://example.org/missing', collectionStatus: 'error' }),
      ]))
      for (/** No classification is required to own these files.
       * @type {import('../src/shared.js').NoteRecord} */ const record of saved) {
        expect(record.archivePath).toMatch(/^links\/[^/]+\.md$/)
        expect(record.tags).toEqual([])
      }
      await writeFile(join(root, 'links.md'), pending)
      expect((await execute('bun', args, options)).stdout).toContain('未变化 6 条')
      expect(await workspace.read('links.md')).toBe('')
      await execute('bun', ['--preload', preload, commandPath, 'archive'], options)
      expect((await readFile(join(root, 'requests.log'), 'utf8')).trim().split('\n').sort()).toEqual(pending.trim().split('\n').sort())
      /** Verify first collection dates, original filenames and durable identities.
       * @type {import('../src/shared.js').NoteRecord[]} */
      const moved = (await workspace.snapshot()).records
      expect(moved).toHaveLength(6)
      for (/** Every item, including incomplete resources, is eligible for local archival.
       * @type {import('../src/shared.js').NoteRecord} */ const record of saved) {
        expect(await workspace.read(record.archivePath)).toBeNull()
        expect(moved).toContainEqual(expect.objectContaining({
          id: record.id, date: record.date,
          archivePath: `links/${record.date.slice(0, 7).replace('-', '/')}/${record.archivePath.slice(6)}`,
        }))
      }
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000)
