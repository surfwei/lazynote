import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
  /** Initialized fixture workspace containing one archived blog.
 * @type {import('../src/workspace.js').Workspace} */
  const store = new Workspace(root)
  await store.initialize()
  await writeFile(join(root, 'notes/只读文章.md'), '保留在归档中的记录')
  await store.archive()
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

test('同源网页也不能新建、编辑或删除内容，归档保持不变', /** Verify browser mutation routes remain disabled even for same-origin callers.
 * @returns {Promise<void>} Resolves after asserting 405 envelopes and unchanged Markdown sources.
 */
  async () => {
    await withApplication(/** Attempt each browser mutation and verify the readonly workspace response.
 * @param {string} address Loopback HTTP origin of the isolated application.
 * @param {string} root Temporary workspace containing the source fixtures.
 * @returns {Promise<void>} Resolves after checking mutation rejection and the successful snapshot envelope.
 */
      async (address, root) => {
        /** The archived blog must remain byte-identical after all HTTP requests.
         * @type {string} */
        const archive = (await new Workspace(root).snapshot()).records[0].source
        /** User-authored archive before the denied requests.
         * @type {string} */
        const original = await readFile(join(root, archive), 'utf8')
        for (/** Forbidden browser method, mutation route, and request body exercised by the readonly policy test.
 * @type {[string,string,Record<string,string>]} */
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
              { title: '不得修改标题' },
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
        /** Successful readonly snapshot response fetched after all mutation attempts have been rejected.
 * @type {Response} */
        const response = await fetch(`${address}/api/workspace`)
        expect(response.status).toBe(200)
        /** Standard success envelope checked for unmodified article content.
 * @type {import('../src/shared.js').ApiResponse<import('../src/shared.js').WorkspaceSnapshot>} */
        const snapshot = await response.json()
        expect(snapshot.code).toBe(0)
        expect(snapshot.message).toBe('')
        expect(snapshot.data.records.find(/** Locate the note returned by the readonly workspace endpoint.
 * @param {{ kind: string; }} record Public record from the response envelope.
 * @returns {boolean} Whether this is the source note.
 */
          record => record.kind === 'note',
        ).content).toContain('保留在归档中的记录')
        expect(await readFile(join(root, archive), 'utf8')).toBe(original)
      },
    )
  })

test('网页只读当前工作区的阅读设置，不泄露其他配置或路径', /** Read settings as a local reader, not as an administrator.
 * @returns {Promise<void>} Checks the live projection and its access policy.
 */
  async () => {
    await withApplication(/** Change the file in an editor while web is running.
     * @param {string} address Loopback origin.
     * @param {string} root Isolated content directory.
     * @returns {Promise<void>} Checks settings refresh, scope and source preservation.
     */ async (address, root) => {
        /** Public preferences endpoint, guarded just like article reads.
         * @type {string} */
        const url = `${address}/api/settings`
        /** Workspace identity must not depend on preference revisions.
         * @type {{data:{workspaceId:string}}} */
        const initial = await (await fetch(url)).json()
        expect(initial.data.workspaceId).toMatch(/^[a-f0-9]{64}$/)
        /** An open reader may be pointing at a restarted port owned by a different directory.
         * @type {Response} */
        const changed = await fetch(`${address}/api/workspace`, { headers: { 'X-LazyNote-Workspace': '0'.repeat(64) } })
        expect(changed.status).toBe(409)
        expect(await changed.json()).toMatchObject({ data: null, message: expect.stringContaining('重新加载') })
        expect((await fetch(`${address}/api/workspace`, { headers: { 'X-LazyNote-Workspace': initial.data.workspaceId } })).status).toBe(200)
        /** Unknown YAML fields can contain credentials and are never public settings.
         * @type {string} */
        const raw = 'theme: dark\nwebPort: 5891\nhome: notes\nsecret: private-value\n'
        await writeFile(join(root, 'config/settings.yml'), raw)
        /** Read back the complete response to check for unexpected disclosures.
         * @type {string} */
        const body = await (await fetch(url)).text()
        expect(body).not.toContain('private-value')
        expect(body).not.toContain(root)
        expect(JSON.parse(body)).toMatchObject({
          code: 0, message: '',
          data: { workspaceId: initial.data.workspaceId, theme: 'dark', webPort: 5891, settingPort: 4320, home: 'notes' },
        })
        expect((await fetch(url, { headers: { Origin: 'https://untrusted.example' } })).status).toBe(403)
        expect((await fetch(url, { method: 'PUT', headers: { Origin: address } })).status).toBe(405)
        expect(await readFile(join(root, 'config/settings.yml'), 'utf8')).toBe(raw)
      })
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

test('旧待办不会进入网页或归档刷新，原文件和索引条目保留', /** Exercise the cutover with both old files and an indexed completion.
 * @returns {Promise<void>} Checks read isolation and archive preservation.
 */ async () => {
    await withApplication(/** Load an existing workspace with a completion archive from before removal.
     * @param {string} address Fixture origin.
     * @param {string} root Fixture root.
     * @returns {Promise<void>} Verifies no legacy material is exposed or rewritten.
     */ async (address, root) => {
        /** Legacy pending source bytes.
         * @type {string} */
        const pending = '## 待安排\n- [ ] 私人事项\n'
        /** Legacy archived completion bytes.
         * @type {string} */
        const archive = 'dones/2026/11/10.md'
        /** Durable index entry belonging to the retired feature.
         * @type {{id:string,kind:string,title:string,archivePath:string,tags:string[]}} */
        const completion = { id: 'legacy', kind: 'task', title: '私人已办', archivePath: archive, tags: ['私人标签'] }
        await mkdir(join(root, 'dones/2026/11'), { recursive: true })
        await writeFile(join(root, archive), '私人已办\n')
        await writeFile(join(root, 'todos.md'), pending)
        /** Legacy entries coexist with currently supported records in the same index.
         * @type {import('../src/shared.js').State} */
        const state = JSON.parse(await readFile(join(root, '.lazynote/state.json'), 'utf8'))
        await writeFile(join(root, '.lazynote/state.json'), JSON.stringify({
          ...state,
          records: { ...state.records, legacy: completion },
        }))
        /** Only the blog record is exposed; old source bytes cannot leak in the envelope.
         * @type {Response} */
        const response = await fetch(`${address}/api/workspace`)
        expect(response.status).toBe(200)
        /** Raw response detects accidental inclusion in any part of the snapshot.
         * @type {string} */
        const body = await response.text()
        expect(body).toContain('保留在归档中的记录')
        expect(body).not.toMatch(/私人事项|私人已办|私人标签/)
        /** Update the note to exercise an actual index write alongside the legacy entry.
         * @type {string} */
        const note = Object.values(state.records)[0].source
        await writeFile(join(root, note), (await readFile(join(root, note), 'utf8')).replace('保留在归档中的记录', '更新过的笔记正文'))
        expect(await new Workspace(root).archive()).toMatchObject({ failed: 0 })
        expect(Object.values((await new Workspace(root).state()).records)[0].content).toContain('更新过的笔记正文')
        expect(await readFile(join(root, 'todos.md'), 'utf8')).toBe(pending)
        expect(await readFile(join(root, archive), 'utf8')).toBe('私人已办\n')
        expect(JSON.parse(await readFile(join(root, '.lazynote/state.json'), 'utf8')).records.legacy).toEqual(completion)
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
        /** Identify the safely persisted bookmark alongside the blog fixture.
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
