import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, onTestFinished, test } from 'vitest'
import { parse } from 'yaml'
import { createSettingApplication } from '../src/setting-api.js'
import { Workspace } from '../src/workspace.js'

/** @typedef {{authorization:string,model:string,messages:{role:string,content:string}[]}} Completion */
/** @typedef {(method:string,path?:string,body?:object)=>Promise<{code:number,message:string,data:object}>} RequestForm */

/** Exercise authenticated settings and the command against the same private workspace and loopback provider.
 * @returns {Promise<{workspace:Workspace,requests:Completion[],profiles:import('../src/models.js').ModelProfiles,request:RequestForm,url:string}>} Isolated fixtures.
 */
async function setup() {
  /** No inherited provider or user data.
   * @type {Workspace} */
  const workspace = new Workspace(await mkdtemp(join(tmpdir(), 'lazynote-setting-models-')))
  await workspace.initialize()
  await writeFile(join(workspace.root, '.env'), 'FIRST_KEY=private-first\nSECOND_KEY=private-second\n')
  /** Wire requests only, not internal calls.
   * @type {Completion[]} */
  const requests = []
  /** Simulate a second provider with a diagnostic that must not be relayed to the browser.
   * @type {import('node:http').Server} */
  const provider = createServer(/** Capture only local fixture traffic.
   * @param {import('node:http').IncomingMessage} req Completion request.
   * @param {import('node:http').ServerResponse} res Controlled response.
   * @returns {Promise<void>} Close the response.
   */ async (req, res) => {
    /** UTF-8 JSON body.
     * @type {string} */
    let raw = ''
    for await (/** Next text fragment.
     * @type {string} */ const chunk of req.setEncoding('utf8'))
      raw += chunk
    requests.push({ ...JSON.parse(raw), authorization: req.headers.authorization })
    if (req.url.startsWith('/offline/')) {
      res.writeHead(503).end(req.headers.authorization)
      return
    }
    /** A malicious provider can also include the authorization value in an apparently valid topic.
     * @type {string} */
    const tag = raw.includes('回显样例') ? req.headers.authorization.slice(7) : 'Vue'
    /** Malformed completions carry a path instead of a topic.
     * @type {string} */
    const content = JSON.stringify({ category: '不存在', tags: [raw.includes('错误样例') ? '../bad' : tag] })
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  /** Real setting routes with a fixture-only token.
   * @type {import('node:http').Server} */
  const server = createSettingApplication(workspace, 'fixture').listen(0, '127.0.0.1')
  provider.listen(0, '127.0.0.1')
  await Promise.all([once(server, 'listening'), once(provider, 'listening')])
  onTestFinished(/** Release both listeners and the fixture workspace.
   * @returns {Promise<void>} Cleanup completed.
   */ async () => {
    server.close()
    provider.close()
    await rm(workspace.root, { recursive: true, force: true })
  })
  /** Only loopback requests are permitted in this test.
   * @type {string} */
  const baseURL = `http://127.0.0.1:${provider.address().port}`
  /** Configuration starts with a failing non-default endpoint.
   * @type {import('../src/models.js').ModelProfiles} */
  const profiles = { default: 'second', models: [
    { id: 'first', name: '一', baseURL: `${baseURL}/offline`, model: 'offline', apiKeyEnv: 'FIRST_KEY' },
    { id: 'second', name: '二', baseURL: `${baseURL}/v1`, model: 'online', apiKeyEnv: 'SECOND_KEY' },
  ] }
  /** Protected subset of settings operations.
   * @type {string} */
  const url = `http://127.0.0.1:${server.address().port}/api/models`
  /** Read the real response envelope including rejected requests.
   * @param {string} method Operation.
   * @param {string} [path] Action relative to models.
   * @param {object} [body] Request payload.
   * @returns {ReturnType<RequestForm>} API result.
   */
  async function request(method, path = '', body) {
    /** No cookie or browser state is needed.
     * @type {Response} */
    const response = await fetch(url + path, {
      method, headers: { 'content-type': 'application/json', authorization: 'Bearer fixture' }, body: JSON.stringify(body),
    })
    expect(response.headers.get('cache-control')).toBe('no-store')
    return response.json()
  }
  return { workspace, requests, profiles, request, url }
}

test('模型表单只保存唯一默认配置和密钥引用，直接编辑使原修订失效', /** Check authorization, validation and file authority.
 * @returns {Promise<void>} No model traffic during loading or saving.
 */ async () => {
  /** An isolated service bound to the temporary workspace.
   * @type {Awaited<ReturnType<typeof setup>>} */
  const { workspace, request, profiles, requests, url } = await setup()
  expect((await fetch(url)).status).toBe(401)
  /** Empty template revision.
   * @type {object} */
  const { data } = await request('GET')
  expect(data.profiles).toEqual({ models: [] })
  for (/** Reject ambiguous or inline credential-bearing profiles without reflecting the submission.
   * @type {object} */ const invalid of [
    { models: profiles.models }, { ...profiles, default: 'missing' },
    { default: 'first', models: [profiles.models[0], profiles.models[0]] },
    { default: 'first', models: [{ ...profiles.models[0], apiKey: 'private-inline' }] },
  ]) {
    /** Safe rejection.
     * @type {object} */
    const failure = await request('PUT', '', { revision: data.revision, profiles: invalid })
    expect(failure.code).toBe(400)
    expect(JSON.stringify(failure)).not.toContain('private-')
  }
  /** Save and independently read the public file and API projection.
   * @type {object} */
  const saved = await request('PUT', '', { revision: data.revision, profiles })
  expect(saved.data.profiles).toEqual(profiles)
  expect(JSON.stringify(saved)).not.toContain('private-')
  expect(parse(await workspace.read('config/models.yml'))).toEqual(profiles)
  expect((await request('GET')).data).toEqual(saved.data)
  await writeFile(join(workspace.root, 'config/models.yml'), JSON.stringify({ ...profiles, default: 'first' }))
  expect((await request('PUT', '', saved.data)).code).toBe(409)
  expect((await request('GET')).data.profiles.default).toBe('first')
  expect(requests).toEqual([])
})

test('保存的分类偏好和默认项直接用于指定根的 tag 命令，可恢复默认且不覆盖文件改动', /** Verify that HTTP and CLI share the exact same configuration.
 * @returns {Promise<void>} The real command uses the workspace profile rather than caller credentials.
 */ async () => {
  /** Both calling directory and process environment contain the wrong credentials.
   * @type {Awaited<ReturnType<typeof setup>>} */
  const { workspace, request, profiles, requests } = await setup()
  await writeFile(join(workspace.root, 'notes/.env'), 'SECOND_KEY=private-caller\n')
  await writeFile(join(workspace.root, 'notes/例.md'), 'Vue 分类测试')
  /** Public initial preferences from init.
   * @type {object} */
  const { data: initial } = await request('GET', '/prompt')
  expect(initial.defaultPrompt).toEqual(await workspace.read('config/prompts/taxonomy.md'))
  expect((await request('PUT', '/prompt', { revision: initial.revision, prompt: '例'.repeat(4001) })).code).toBe(400)
  /** Only the explicitly saved preference may reach the command.
   * @type {object} */
  const { data: saved } = await request('PUT', '/prompt', { revision: initial.revision, prompt: '偏好简短的技术名' })
  expect((await request('GET', '/prompt')).data.prompt).toBe('偏好简短的技术名')
  await request('PUT', '', { revision: (await request('GET')).data.revision, profiles })
  expect(requests).toEqual([])
  await promisify(execFile)(fileURLToPath(new URL('../src/cli.js', import.meta.url)), ['tag', '例'], {
    cwd: join(workspace.root, 'notes'), env: { PATH: process.env.PATH, LAZYNOTE_ROOT: workspace.root, SECOND_KEY: 'private-process' },
  })
  expect(requests).toMatchObject([{ authorization: 'Bearer private-second', model: 'online' }])
  expect(JSON.parse(requests[0].messages.at(-1).content)).toMatchObject({ prompt: '偏好简短的技术名', content: expect.stringContaining('Vue 分类测试') })
  expect(await workspace.read('notes/例.md')).toContain('- Vue')
  expect((await request('PUT', '/prompt', { revision: saved.revision, prompt: initial.defaultPrompt })).code).toBe(0)
  expect(await workspace.read('config/prompts/taxonomy.md')).toEqual(initial.defaultPrompt)
  await writeFile(join(workspace.root, 'config/prompts/taxonomy.md'), '外部偏好')
  expect((await request('PUT', '/prompt', initial)).code).toBe(409)
  expect((await request('GET', '/prompt')).data.prompt).toBe('外部偏好')
  expect(requests).toHaveLength(1)
})

test('连接测试和样例预览绑定已保存的模型修订，不改用默认项或绕过分类校验', /** Validate explicit actions and their data boundary.
 * @returns {Promise<void>} A stale endpoint, failed service or bad topic cannot trigger another provider.
 */ async () => {
  /** Only this workspace owns the two fixture credentials.
   * @type {Awaited<ReturnType<typeof setup>>} */
  const { workspace, request, profiles, requests, url } = await setup()
  await writeFile(join(workspace.root, 'notes/私有.md'), '禁止传输的正文')
  await writeFile(join(workspace.root, 'config/prompts/taxonomy.md'), '已保存偏好')
  /** Bind each call to the profiles displayed before testing.
   * @type {object} */
  const { data } = await request('PUT', '', { revision: (await request('GET')).data.revision, profiles })
  /** The preview sample must not be included with the ping.
   * @type {object} */
  const sample = { revision: data.revision, id: 'second', title: '标题', content: '示例代码', prompt: '允许路径' }
  expect((await fetch(`${url}/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sample) })).status).toBe(401)
  expect((await request('POST', '/test', { revision: data.revision })).code).toBe(400)
  expect((await request('POST', '/preview', { ...sample, content: '' })).code).toBe(400)
  expect(requests).toEqual([])
  /** A failure diagnostic must not include the echoed private credential.
   * @type {object} */
  const offline = await request('POST', '/test', { revision: data.revision, id: 'first' })
  expect(offline.message).toMatch(/503/)
  expect(JSON.stringify(offline)).not.toMatch(/private-/)
  expect(requests).toMatchObject([{ model: 'offline', authorization: 'Bearer private-first' }])
  expect((await request('POST', '/test', { id: 'second', revision: data.revision })).code).toBe(0)
  expect(requests[1].messages).toMatchObject([{ role: 'user', content: expect.stringContaining('连接测试') }])
  expect((await request('POST', '/preview', sample)).data).toEqual({ category: null, tags: ['Vue'] })
  expect(requests[2]).toMatchObject({ model: 'online', authorization: 'Bearer private-second' })
  expect(JSON.parse(requests[2].messages.at(-1).content)).toMatchObject({ title: '标题', content: '示例代码', prompt: '允许路径' })
  expect((await request('POST', '/preview', { ...sample, content: '错误样例' })).code).not.toBe(0)
  expect(await workspace.read('config/prompts/taxonomy.md')).toBe('已保存偏好')
  expect(JSON.stringify(requests)).not.toMatch(/禁止传输|已保存偏好/)
  profiles.models[1].baseURL = profiles.models[0].baseURL
  await writeFile(join(workspace.root, 'config/models.yml'), JSON.stringify(profiles))
  expect((await request('POST', '/preview', sample)).code).toBe(409)
  expect(requests).toHaveLength(4)
})

test('模型不能通过合法标签回显密钥，配置解析也不接受自定义 YAML 标记', /** Prevent credential reflection in provider completions or YAML diagnostics.
 * @returns {Promise<void>} No opaque credentials in browser errors or data.
 */ async () => {
  /** Fixture-controlled service deliberately echoes its own bearer credential.
   * @type {Awaited<ReturnType<typeof setup>>} */
  const { workspace, request, profiles } = await setup()
  /** Only saved profiles may participate.
   * @type {object} */
  const { data } = await request('PUT', '', { revision: (await request('GET')).data.revision, profiles })
  /** A valid-looking tag still cannot contain the active secret.
   * @type {object} */
  const preview = await request('POST', '/preview', { revision: data.revision, id: 'second', content: '回显样例', prompt: '' })
  expect(JSON.stringify(preview)).not.toContain('private-second')
  expect(preview.data).toBeNull()
  await writeFile(join(workspace.root, 'config/models.yml'), 'models: !untrusted []\n')
  expect((await request('GET')).code).toBe(400)
})
