import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from 'vitest'
import { createApplication } from '../src/api.js'
import { Workspace } from '../src/workspace.js'

/** Run an action against an isolated loopback application and clean up.
 * @param {(address: string, root: string) => Promise<void>} action Async assertions receiving the loopback origin and isolated content root.
 * @returns {Promise<void>} Resolves after the action completes and the listener and workspace are cleaned up.
 */
async function withApplication(action) {
  /** Temporary content directory isolated from all real user records for the HTTP fixture.
 * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-api-'))
  /** Initialized fixture workspace containing the fixed note and task source documents.
 * @type {import('../src/workspace.js').Workspace} */
  const store = new Workspace(root)
  await store.initialize()
  await writeFile(join(root, '只读文章.md'), '保留在归档中的记录')
  await writeFile(join(root, 'todos.md'), '## 待安排\n\n- [ ] 只在文件中完成的事项')
  await store.blog('只读文章.md')
  await store.todo()
  /** Ephemeral loopback listener serving the protected readonly API during one test action.
 * @type {import('node:http').Server} */
  const server = createApplication(store).listen(0, '127.0.0.1')
  await once(server, 'listening')
  /** Loopback origin including the selected ephemeral port, used for same-origin request headers.
 * @type {string} */
  const address = `http://127.0.0.1:${(/** @type {import('node:net').AddressInfo} */ (server.address())).port}`
  try {
    await action(address, root)
  }
  finally {
    /** Shutdown completion controls ensuring fixture cleanup waits for the listener to close.
 * @type {PromiseWithResolvers<void>} */
    const completion = Promise.withResolvers()
    server.close(/** Settle application fixture cleanup according to the HTTP listener close result.
 * @param {Error | undefined} error Listener shutdown failure, if Node reports one.
 * @returns {void} Resolves cleanup or rejects it with the shutdown failure.
 */
      error => error
        ? completion.reject(error)
        : completion.resolve(),
    )
    await completion.promise
    await rm(root, { recursive: true, force: true })
  }
}

test('同源网页也不能新建、编辑、勾选或删除内容，源文件保持不变', /** Verify browser mutation routes remain disabled even for same-origin callers.
 * @returns {Promise<void>} Resolves after asserting 405 envelopes and unchanged Markdown sources.
 */
  async () => {
    await withApplication(/** Attempt each browser mutation and verify the readonly workspace response.
 * @param {string} address Loopback HTTP origin of the isolated application.
 * @param {string} root Temporary workspace containing the source fixtures.
 * @returns {Promise<void>} Resolves after checking mutation rejection and the successful snapshot envelope.
 */
      async (address, root) => {
        /** Complete todo source bytes must not change on mutation or GET.
         * @type {string} */
        const originalTasks = await readFile(join(root, 'todos.md'), 'utf8')
        for (/** Forbidden browser method, mutation route, and request body exercised by the readonly policy test.
 * @type {["POST", "/api/records", { kind: "note"; content: "不得写入"; }] | ["PUT", "/api/records/record-id", { content: "不得修改"; revision: "old"; }] | ["PATCH", "/api/records/record-id", { done: true; revision: "old"; }] | ["DELETE", "/api/records/record-id", {}]} */
          const [method, path, body] of [
            [
              'POST',
              '/api/records',
              { kind: 'note', content: '不得写入' },
            ],
            [
              'PUT',
              '/api/records/record-id',
              { content: '不得修改', revision: 'old' },
            ],
            [
              'PATCH',
              '/api/records/record-id',
              { done: true, revision: 'old' },
            ],
            ['DELETE', '/api/records/record-id', {}],
          ]) {
          /** Mutation response expected to reject the attempted write with a 405 envelope.
 * @type {Response} */
          const response = await fetch(`${address}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json', 'Origin': address },
            body: JSON.stringify(body),
          })
          expect(response.status).toBe(405)
          expect(response.headers.get('allow')).toBe('GET, HEAD')
          expect(await response.json()).toEqual({ code: 405, data: null, message: '网页仅支持只读访问' })
        }
        expect(await readFile(join(root, 'todos.md'), 'utf8')).toBe(originalTasks)
        /** Successful readonly snapshot response fetched after all mutation attempts have been rejected.
 * @type {Response} */
        const response = await fetch(`${address}/api/workspace`)
        expect(response.status).toBe(200)
        /** Standard success envelope checked for unmodified source content and task completion state.
 * @type {import('../src/shared.js').ApiResponse<import('../src/shared.js').WorkspaceSnapshot>} */
        const snapshot = await response.json()
        expect(snapshot.code).toBe(0)
        expect(snapshot.message).toBe('')
        expect(snapshot.data.records.find(/** Locate the note returned by the readonly workspace endpoint.
 * @param {{ kind: string; }} record Public record from the response envelope.
 * @returns {boolean} Whether this is the source note.
 */
          record => record.kind === 'article',
        ).content).toContain('保留在归档中的记录')
        expect(snapshot.data.records.find(/** Locate the task returned by the readonly workspace endpoint.
 * @param {{ kind: string; }} record Public record from the response envelope.
 * @returns {boolean} Whether this is the source task.
 */
          record => record.kind === 'task',
        ).done).toBe(false)
        expect(await readFile(join(root, 'todos.md'), 'utf8')).toBe(originalTasks)
      },
    )
  })

test('其他网站不能读取本机笔记', /** Verify an unrelated web origin cannot read local workspace records.
 * @returns {Promise<void>} Resolves after asserting the cross-origin 403 envelope.
 */
  async () => {
    await withApplication(/** Request local records with an untrusted Origin header.
 * @param {string} address Loopback origin of the isolated application.
 * @returns {Promise<void>} Resolves after checking access is denied without a snapshot payload.
 */
      async (address) => {
        /** Cross-origin snapshot response expected to deny access before exposing note data.
 * @type {Response} */
        const response = await fetch(`${address}/api/workspace`, {
          headers: { Origin: 'https://untrusted.example' },
        })
        expect(response.status).toBe(403)
        expect(await response.json()).toEqual({ code: 403, data: null, message: '仅允许本机同源访问' })
      },
    )
  })

test('未知接口和索引读取失败均返回标准错误响应，HEAD 不返回正文', /**
 * Exercise readonly error and HEAD response contracts.
 * @returns {Promise<void>} Completes the isolated HTTP checks.
 */ async () => {
    await withApplication(/**
   * Exercise unknown routes, HEAD, and a damaged workspace index.
   * @param {string} address Loopback origin.
   * @param {string} root Isolated content directory.
   * @returns {Promise<void>} Completes the requests.
   */ async (address, root) => {
        /** Unknown readonly route response checked for a standard not-found envelope.
 * @type {Response} */
        const missing = await fetch(`${address}/api/missing`)
        expect(missing.status).toBe(404)
        expect(await missing.json()).toEqual({ code: 404, data: null, message: '接口不存在' })
        /** HEAD snapshot response checked for a successful status and an empty response body.
 * @type {Response} */
        const head = await fetch(`${address}/api/workspace`, { method: 'HEAD' })
        expect(head.status).toBe(200)
        expect(await head.text()).toBe('')
        await writeFile(join(root, '.lazynote/state.json'), '{')
        /** Workspace-read response after deliberately corrupting only the isolated fixture index.
 * @type {Response} */
        const failure = await fetch(`${address}/api/workspace`)
        expect(failure.status).toBe(500)
        expect(await failure.json()).toEqual({ code: 500, data: null, message: '本地索引损坏；请保留 .lazynote 并检查备份' })
      },
    )
  })

test('读取展示当前待办但不处理新草稿、不索引新任务也不归档完成项', /** Keep source-only todos visible while GET leaves source and index bytes unchanged.
 * @returns {Promise<void>} Completes readonly source revision and no-intake assertions.
 */ async () => {
    await withApplication(/** Edit tracked sources, then inspect the HTTP read without running a command.
   * @param {string} address Fixture origin.
   * @param {string} root Fixture root.
   * @returns {Promise<void>} Completes readonly invariants.
   */ async (address, root) => {
        /** Exact source revision after the user manually checks the task.
     * @type {string} */
        const checked = `${(await readFile(join(root, 'todos.md'), 'utf8')).replace('- [ ]', '- [x]')}\n- [ ] 刚写入未整理的事项 #工作\n`
        await writeFile(join(root, 'todos.md'), checked)
        await writeFile(join(root, '未打标签的草稿.md'), '不应通过 GET 收录。')
        /** Persisted index must not be changed by reading newly checked state.
     * @type {string} */
        const index = await readFile(join(root, '.lazynote/state.json'), 'utf8')
        /** Response sees current source content, not a stale record object.
     * @type {import('../src/shared.js').ApiResponse<import('../src/shared.js').WorkspaceSnapshot>} */
        const response = await (await fetch(`${address}/api/workspace`)).json()
        expect(response.data.records.find(/** Identify the tracked task.
     * @param {import('../src/shared.js').NoteRecord} record Candidate.
     * @returns {boolean} Whether task.
     */ record => record.kind === 'task' && record.title === '只在文件中完成的事项',
        ).done).toBe(true)
        expect(response.data.records.find(/** Source-only tasks need no marker or explicit todo run to be readable.
         * @param {import('../src/shared.js').NoteRecord} record Snapshot candidate.
         * @returns {boolean} Whether this is the new source-only task.
         */ record => record.title === '刚写入未整理的事项')).toMatchObject({
          kind: 'task',
          source: 'todos.md',
          done: false,
          tags: ['工作'],
          archivePath: null,
        })
        expect(response.data.records.some(/** Reject implicit draft ingestion.
     * @param {import('../src/shared.js').NoteRecord} record Candidate.
     * @returns {boolean} Whether the new draft leaked.
     */ record => record.source === '未打标签的草稿.md',
        )).toBe(false)
        expect(await readFile(join(root, 'todos.md'), 'utf8')).toBe(checked)
        expect(await readFile(join(root, '.lazynote/state.json'), 'utf8')).toBe(index)
      },
    )
  })

test('GET exposes resource metadata and manual type overrides without fetching or rewriting bookmarks', /** Completed bookmarks remain readonly HTTP data after manual metadata edits.
 * @returns {Promise<void>} Checks public stage fields, metadata-only body semantics, and byte-identical persisted files.
 */ async () => {
    await withApplication(/** Create one resource through the explicit command seam, then read only through HTTP.
   * @param {string} address Fixture loopback origin.
   * @param {string} root Isolated project root.
   * @returns {Promise<void>} Completes readonly bookmark assertions.
   */ async (address, root) => {
        /** Counter proves HTTP GET never invokes public collection.
     * @type {number} */
        let requests = 0
        /** The explicit link operation uses a complete metadata-only collector fixture.
     * @type {Workspace} */
        const store = new Workspace(root, {
          collector: /** Supply a checked course landing page, never crawl its children.
       * @param {string} url Checked public resource URL.
       * @returns {Promise<import('../src/shared.js').CollectedResource>} Complete resource metadata.
       */ async (url) => {
            requests++
            return {
              url,
              resourceType: 'course',
              title: '公开课程',
              description: '关于图形学的公开课程目录。',
              siteName: '学习站点',
              author: null,
              content: null,
              metadataError: null,
              collectionError: null,
            }
          },
          tagger: /** Complete intake classification before exercising readonly HTTP metadata.
           * @returns {Promise<string[]>} Deterministic topic tags.
           */ async () => ['图形学'],
        })
        await writeFile(join(root, 'links.md'), 'https://example.org/course\n')
        await store.link()
        /** Identify the safely persisted bookmark alongside existing article and task fixtures.
     * @type {import('../src/shared.js').NoteRecord} */
        const record = (await store.snapshot()).records.find(/** Select only the bookmark created by this test.
     * @param {import('../src/shared.js').NoteRecord} item Current record.
     * @returns {boolean} Whether this is the bookmark.
     */ item => item.kind === 'link',
        )
        /** Direct user edit is authoritative but must not be persisted by GET.
     * @type {string} */
        const raw = (await readFile(join(root, record.archivePath), 'utf8')).replace('resource_type: course', 'resource_type: video').replace('title: 公开课程', 'title: 我的公开视频')
        await writeFile(join(root, record.archivePath), raw)
        /** Index bytes before the readonly HTTP request.
     * @type {string} */
        const index = await readFile(join(root, '.lazynote/state.json'), 'utf8')
        /** HTTP consumer receives split resource and enrichment fields.
     * @type {import('../src/shared.js').ApiResponse<import('../src/shared.js').WorkspaceSnapshot>} */
        const response = await (await fetch(`${address}/api/workspace`)).json()
        expect(response.data.records.find(/** Select the bookmark by stable identity.
     * @param {import('../src/shared.js').NoteRecord} item Response record.
     * @returns {boolean} Whether this is the bookmark.
     */ item => item.id === record.id,
        )).toMatchObject({
          resourceType: 'video',
          collectedTitle: '我的公开视频',
          description: '关于图形学的公开课程目录。',
          siteName: '学习站点',
          metadataStatus: 'saved',
          collectionStatus: 'none',
          collectedContent: null,
          tagStatus: 'pending',
        })
        expect(requests).toBe(1)
        expect(await readFile(join(root, record.archivePath), 'utf8')).toBe(raw)
        expect(await readFile(join(root, '.lazynote/state.json'), 'utf8')).toBe(index)
      },
    )
  })
