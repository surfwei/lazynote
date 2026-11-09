import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from 'vite-plus/test'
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
  await writeFile(join(root, 'inbox.md'), '保留在源文件中的记录')
  await writeFile(join(root, 'tasks.md'), '- [ ] 只在文件中完成的事项')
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
        /** Exact inbox Markdown before forbidden browser mutations, used to detect accidental writes.
 * @type {string} */
        const originalNote = await readFile(join(root, 'inbox.md'), 'utf8')
        /** Exact task Markdown before forbidden browser mutations, including its unchecked checkbox.
 * @type {string} */
        const originalTasks = await readFile(join(root, 'tasks.md'), 'utf8')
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
        expect(await readFile(join(root, 'inbox.md'), 'utf8')).toBe(originalNote)
        expect(await readFile(join(root, 'tasks.md'), 'utf8')).toBe(originalTasks)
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
          record => record.kind === 'note',
        ).content).toBe(originalNote)
        expect(snapshot.data.records.find(/** Locate the task returned by the readonly workspace endpoint.
 * @param {{ kind: string; }} record Public record from the response envelope.
 * @returns {boolean} Whether this is the source task.
 */
          record => record.kind === 'task',
        ).done).toBe(false)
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
