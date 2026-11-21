import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { Workspace } from '../src/workspace.js'

/** Isolate the real Markdown workspace and the external Habitica contract.
 * @param {(fixture: {root:string, workspace:Workspace, habitica:import('../src/habitica.js').HabiticaClient, remote:Map<string, import('../src/habitica.js').HabiticaTask>}) => Promise<void>} run Behavior driven through the public workspace workflow.
 * @returns {Promise<void>} Completes with all temporary content removed.
 */
async function withWorkspace(run) {
  /** Throwaway content root; never use the real personal notes.
   * @type {string}
   */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-habitica-'))
  /** Tasks visible to the independent external system.
   * @type {Map<string, import('../src/habitica.js').HabiticaTask>}
   */
  const remote = new Map()
  /** Small Habitica double retaining identities and independent phone edits.
   * @type {import('../src/habitica.js').HabiticaClient}
   */
  const habitica = {
    userId: 'fixture-account',
    /** Return the currently open personal tasks.
     * @returns {Promise<import('../src/habitica.js').HabiticaTask[]>} Open tasks.
     */
    async list() {
      return structuredClone([...remote.values()].filter(/** Only active tasks appear in the default list.
       * @param {import('../src/habitica.js').HabiticaTask} task Remote task.
       * @returns {boolean} Whether listed.
       */ task => !task.done))
    },
    /** Most scenarios use ID lookups rather than the recent completion list.
     * @returns {Promise<{tasks:import('../src/habitica.js').HabiticaTask[],possiblyTruncated:boolean}>} No newly discovered completions.
     */
    async listCompleted() {
      return { tasks: [], possiblyTruncated: false }
    },
    /** Look up a task regardless of its completion state.
     * @param {string} id Task ID or alias.
     * @returns {Promise<import('../src/habitica.js').HabiticaTask|null>} The current remote task.
     */
    async get(id) {
      for (/** External lookup candidates.
       * @type {import('../src/habitica.js').HabiticaTask}
       */ const task of remote.values()) {
        if (task.id === id || task.alias === id)
          return structuredClone(task)
      }
      return null
    },
    /** Create a remote task with its own identity.
     * @param {string} alias Stable cross-system creation alias.
     * @param {import('../src/habitica.js').TaskMaterial} material Shared fields.
     * @returns {Promise<import('../src/habitica.js').HabiticaTask>} Created task.
     */
    async create(alias, material) {
      /** Separate server identity.
       * @type {string}
       */
      const id = `habitica-${remote.size + 1}`
      /** To-Dos are created open.
       * @type {import('../src/habitica.js').HabiticaTask}
       */
      const task = { ...structuredClone(material), done: false, id, alias }
      remote.set(id, task)
      return structuredClone(task)
    },
    /** Update only changed fields.
     * @param {string} id Remote identity.
     * @param {import('../src/habitica.js').TaskPatch} changes Changed fields.
     * @returns {Promise<import('../src/habitica.js').HabiticaTask>} Updated task.
     */
    async update(id, changes) {
      Object.assign(remote.get(id), structuredClone(changes))
      return structuredClone(remote.get(id))
    },
    /** Change the remote completion state.
     * @param {string} id Remote identity.
     * @param {boolean} done Whether to complete or reopen.
     * @returns {Promise<void>} Completion acknowledged.
     */
    async score(id, done) {
      remote.get(id).done = done
    },
  }
  try {
    await run({ root, workspace: new Workspace(root, { now: /** Use a fixed completion date.
     * @returns {Date} Fixture instant.
     */ () => new Date('2026-11-19T12:00:00Z') }), habitica, remote })
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('手机完成已关联待办后，本地归档；手机撤销后恢复为同一条未完成待办', /** Check completion via the external task ID, not presence in the active list.
 * @returns {Promise<void>} Completes the isolated workflow.
 */ async () => {
  await withWorkspace(/** Exercise the user-facing sync operation.
   * @param {Parameters<Parameters<typeof withWorkspace>[0]>[0]} fixture Isolated local and remote state.
   * @returns {Promise<void>} Completes the round trip.
   */ async ({ root, workspace, habitica, remote }) => {
    await writeFile(join(root, 'todos.md'), '## 2026-11-24\n\n- [ ] 更换灯泡 #家务\n  记得量尺寸。\n')
    expect((await workspace.syncTodos(habitica)).failed).toBe(0)
    expect(remote.get('habitica-1')).toMatchObject({ title: '更换灯泡', due: '2026-11-24', notes: '记得量尺寸。', tags: ['家务'] })
    /** Visible identity must survive edits and completion.
     * @type {string}
     */
    const id = (await workspace.snapshot()).records[0].id
    remote.get('habitica-1').done = true
    expect((await workspace.syncTodos(habitica)).failed).toBe(0)
    expect(await readFile(join(root, 'todos.md'), 'utf8')).not.toContain('更换灯泡')
    expect((await workspace.snapshot()).records[0]).toMatchObject({ id, done: true, archiveStatus: 'archived' })
    remote.get('habitica-1').done = false
    expect((await workspace.syncTodos(habitica)).failed).toBe(0)
    expect((await workspace.snapshot()).records[0]).toMatchObject({ id, done: false, archivePath: null })
    expect(await readFile(join(root, 'todos.md'), 'utf8')).toContain('- [ ] 更换灯泡 #家务\n  记得量尺寸。')
    /** Re-completion on the Mac can be locally archived before sync.
     * @type {string}
     */
    const reopened = await readFile(join(root, 'todos.md'), 'utf8')
    await writeFile(join(root, 'todos.md'), reopened.replace('[ ]', '[x]'))
    expect((await workspace.todo()).failed).toBe(0)
    expect((await workspace.syncTodos(habitica)).failed).toBe(0)
    expect(remote.get('habitica-1').done).toBe(true)
    expect((await workspace.snapshot()).records[0]).toMatchObject({ id, done: true, archiveStatus: 'archived' })
  })
})

test('手机新建的待办保留截止日、缩进备注和带空格标签，随后合并两端不同字段的修改', /** Drive both authoring surfaces independently.
 * @returns {Promise<void>} Completes import and subsequent round trip.
 */ async () => {
  await withWorkspace(/** Use isolated local and external authoring.
   * @param {Parameters<Parameters<typeof withWorkspace>[0]>[0]} fixture Fixture workspace and external client.
   * @returns {Promise<void>} Completes the import, edit, and sync.
   */ async ({ root, workspace, habitica, remote }) => {
    remote.set('phone-existing', { id: 'phone-existing', alias: null, title: '练习 #速写', due: '2026-11-23', notes: '    笔记', tags: ['个人 收藏'], done: false })
    expect((await workspace.syncTodos(habitica)).failed).toBe(0)
    /** Local copy contains a literal hashtag and a distinct tag.
     * @type {string}
     */
    const first = await readFile(join(root, 'todos.md'), 'utf8')
    expect(first).toContain('## 2026-11-23\n\n- [ ] 练习 \\#速写 #"个人 收藏"\n      笔记')
    expect((await workspace.syncTodos(habitica)).failed).toBe(0)
    expect(remote.get('phone-existing').notes).toBe('    笔记')
    await writeFile(join(root, 'todos.md'), first.replace('笔记', '新的笔记'))
    remote.get('phone-existing').due = null
    expect((await workspace.syncTodos(habitica)).failed).toBe(0)
    expect(remote.get('phone-existing')).toMatchObject({ due: null, notes: '    新的笔记' })
    expect(await readFile(join(root, 'todos.md'), 'utf8')).toMatch(/## 待安排\n\n- \[ \] 练习/)
  })
})

test('同一字段的冲突保留两边；指定一侧后，远端删除也不会归档本地待办', /** Prove conflict resolution and missing-task classification.
 * @returns {Promise<void>} Completes isolated conflict and removal scenario.
 */ async () => {
  await withWorkspace(/** Edit both sides and then explicitly choose one.
   * @param {Parameters<Parameters<typeof withWorkspace>[0]>[0]} fixture Fixture workspace and external client.
   * @returns {Promise<void>} Completes the conflict check.
   */ async ({ root, workspace, habitica, remote }) => {
    await writeFile(join(root, 'todos.md'), '## 待安排\n\n- [ ] 看展\n')
    await workspace.syncTodos(habitica)
    /** Stable ID and current source.
     * @type {import('../src/shared.js').WorkspaceSnapshot}
     */
    const before = await workspace.snapshot()
    await writeFile(join(root, 'todos.md'), before.sources[0].content.replace('看展', 'Mac 约展'))
    remote.get('habitica-1').title = '手机约展'
    /** Unresolved versions remain intact.
     * @type {import('../src/shared.js').OperationReport}
     */
    const conflict = await workspace.syncTodos(habitica)
    expect(conflict.errors[0].id).toBe(before.records[0].id)
    expect(remote.get('habitica-1').title).toBe('手机约展')
    expect((await workspace.snapshot()).records[0].title).toBe('Mac 约展')
    expect((await workspace.syncTodos(habitica, { id: before.records[0].id, prefer: 'habitica' })).failed).toBe(0)
    remote.delete('habitica-1')
    expect((await workspace.syncTodos(habitica)).errors[0].message).toContain('未记为完成')
    expect((await workspace.snapshot()).records[0]).toMatchObject({ title: '手机约展', done: false, archivePath: null })
    expect(remote.size).toBe(0)
  })
})

test('Habitica 创建已成功但响应丢失时，重试认领原任务而不再创建', /** Exercise the failure between the network mutation and the durable receipt.
 * @returns {Promise<void>} Confirms no visible duplicate.
 */ async () => {
  await withWorkspace(/** Make the external response uncertain once.
   * @param {Parameters<Parameters<typeof withWorkspace>[0]>[0]} fixture Fixture workspace and external client.
   * @returns {Promise<void>} Completes recovery.
   */ async ({ root, workspace, habitica, remote }) => {
    await writeFile(join(root, 'todos.md'), '## 待安排\n\n- [ ] 装门铃\n')
    /** Original external write.
     * @type {typeof habitica.create}
     */
    const create = habitica.create
    /** Model a lost acknowledgement, not a rejected creation.
     * @param {string} alias Stable remote name.
     * @param {import('../src/habitica.js').TaskMaterial} material Task fields.
     * @returns {Promise<never>} Always loses the response after creation.
     */
    habitica.create = async (alias, material) => {
      await create(alias, material)
      throw new Error('fixture lost acknowledgement')
    }
    expect((await workspace.syncTodos(habitica)).failed).toBe(1)
    expect((await workspace.syncTodos(habitica)).failed).toBe(0)
    expect([...remote.values()].map(/** Check externally visible titles.
     * @param {import('../src/habitica.js').HabiticaTask} task One task.
     * @returns {string} Title.
     */ task => task.title)).toEqual(['装门铃'])
    expect((await workspace.snapshot()).records.map(/** Check the local active list.
     * @param {import('../src/shared.js').NoteRecord} task One record.
     * @returns {string} Title.
     */ task => task.title)).toEqual(['装门铃'])
  })
})

test('两次同步之间在手机新建并做完的待办仍进入完成归档', /** Verify a phone-only task need not appear in the open list.
 * @returns {Promise<void>} Completes an empty first pass and subsequent remote completion.
 */ async () => {
  await withWorkspace(/** Surface the new completion once despite overlapping reads.
   * @param {Parameters<Parameters<typeof withWorkspace>[0]>[0]} fixture Fixture workspace and external client.
   * @returns {Promise<void>} Verifies the archive.
   */ async ({ root, workspace, habitica, remote }) => {
    expect((await workspace.syncTodos(habitica)).failed).toBe(0)
    /** Task that was never listed as open for this workspace.
     * @type {import('../src/habitica.js').HabiticaTask}
     */
    const task = { id: 'between-passes', alias: null, title: '随手寄信', due: null, notes: '', tags: [], done: true }
    remote.set(task.id, task)
    /** Match one recent completion.
     * @param {string} cutoff The start of the previous scan.
     * @returns {Promise<{tasks:import('../src/habitica.js').HabiticaTask[],possiblyTruncated:boolean}>} Recent external completions.
     */
    habitica.listCompleted = async (cutoff) => ({
      tasks: cutoff === '2026-11-19T12:00:00.000Z' ? [task] : [],
      possiblyTruncated: false,
    })
    expect((await workspace.syncTodos(habitica)).failed).toBe(0)
    expect((await workspace.syncTodos(habitica)).failed).toBe(0)
    expect((await workspace.snapshot()).records).toMatchObject([{ title: '随手寄信', done: true, archiveStatus: 'archived' }])
    expect(await readFile(join(root, 'todos.md'), 'utf8')).not.toContain('随手寄信')
  })
})
