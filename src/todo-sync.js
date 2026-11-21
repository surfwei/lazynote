import { randomUUID } from 'node:crypto'
import { localMaterial, renderSource, renderTask, sameField, titleText } from './todo-sync-source.js'
import { parseTodos, taskIdentities } from './workflow.js'

/** @typedef {import('./habitica.js').HabiticaClient} Client */
/** @typedef {import('./habitica.js').HabiticaTask} RemoteTask */
/** @typedef {import('./todo-sync-source.js').Material} Material */
/** @typedef {import('./todo-sync-source.js').LocalTask} LocalTask */
/** @typedef {import('./todo-sync-source.js').Edit} Edit */
/** @typedef {{id:string,prefer:'local'|'habitica'}} Resolution */
/** @typedef {{localId:string,remoteId:string|null,base:Material,importing?:boolean}} Link */
/** @typedef {{version:number,userId:string,scannedAt:string,links:Link[]}} Journal */
/** @typedef {(raw:string,id:string,eol:string) => string} MarkTask */

/** Private, account-bound comparison and creation journal.
 * @type {string}
 */
const receiptPath = '.lazynote/habitica.json'
/** Fields that can be represented by both personal To-Do lists.
 * @type {(keyof Material)[]}
 */
const fields = ['title', 'due', 'notes', 'tags', 'done']

/** Normalize only the shared fields of an external task.
 * @param {RemoteTask} task Personal To-Do.
 * @returns {Material} Comparable fields.
 */
function remoteMaterial(task) {
  return { title: titleText(task.title), due: task.due, notes: task.notes.replace(/\r\n?/g, '\n').replace(/\n[\n \t]*$/, ''), tags: task.tags, done: task.done }
}

/** Merge disjoint changes against the last agreement.
 * @param {Material} base Last agreement.
 * @param {Material} local Local version.
 * @param {Material} remote Remote version.
 * @param {Resolution['prefer']} [prefer] Explicit tie-break for disputed fields.
 * @returns {{material:Material,conflicts:string[]}} Agreed fields and unresolved fields.
 */
function merge(base, local, remote, prefer) {
  /** Selected values.
   * @type {Material}
   */
  const material = { ...local }
  /** Fields that must not be silently overwritten.
   * @type {string[]}
   */
  const conflicts = []
  for (/** Comparable field.
   * @type {keyof Material}
   */ const key of fields) {
    if (sameField(local[key], remote[key]) || sameField(remote[key], base[key]))
      continue
    if (sameField(local[key], base[key]) || prefer === 'habitica')
      Object.assign(material, { [key]: remote[key] })
    else if (!prefer)
      conflicts.push(key)
  }
  return { material, conflicts }
}

/** Read an account's stable mappings; corruption never resets sync.
 * @param {string|null} raw Private journal contents.
 * @param {string} userId Authenticated account.
 * @returns {{links:Map<string,Link>,scannedAt:string|null}} Links and the last successful discovery cutoff.
 */
function readLinks(raw, userId) {
  if (raw === null)
    return { links: new Map(), scannedAt: null }
  /** Consistent recovery guidance.
   * @type {string}
   */
  const invalid = 'Habitica 同步记录损坏，请检查 .lazynote/habitica.json 的备份'
  /** Untrusted JSON from disk.
   * @type {Journal}
   */
  let journal
  try { journal = JSON.parse(raw) }
  catch { throw new Error(invalid) }
  if (journal?.version !== 1 || !Array.isArray(journal.links) || !Number.isFinite(Date.parse(journal.scannedAt)))
    throw new Error(invalid)
  if (journal.userId !== userId)
    throw new Error('当前工作区已绑定另一个 Habitica 账号，未发出同步请求')
  /** Local ID uniqueness.
   * @type {Map<string,Link>}
   */
  const links = new Map()
  /** Remote ID uniqueness.
   * @type {Set<string>}
   */
  const remoteIds = new Set()
  for (/** Persisted row.
   * @type {Link}
   */ const row of journal.links) {
    if (!row || typeof row.localId !== 'string' || !/^[a-f0-9-]{36}$/.test(row.localId) || links.has(row.localId) || (row.remoteId !== null && (typeof row.remoteId !== 'string' || !row.remoteId || remoteIds.has(row.remoteId))) || !row.base || typeof row.base.title !== 'string' || (row.base.due !== null && typeof row.base.due !== 'string') || typeof row.base.notes !== 'string' || typeof row.base.done !== 'boolean' || !Array.isArray(row.base.tags) || row.base.tags.some(/** Validate label values.
     * @param {unknown} tag Persisted value.
     * @returns {boolean} Invalid label.
     */ tag => typeof tag !== 'string'))
      throw new Error(invalid)
    links.set(row.localId, row)
    if (row.remoteId)
      remoteIds.add(row.remoteId)
  }
  return { links, scannedAt: journal.scannedAt }
}

/** Reconcile only personal To-Dos while the workspace write lock is held.
 * @param {import('./workspace.js').Workspace} workspace File and archive owner.
 * @param {Client} habitica Account-bound task interface.
 * @param {Resolution|undefined} resolution Explicit tie-break for one local identity.
 * @param {MarkTask} mark Add the workspace's stable Markdown marker.
 * @returns {Promise<{report:import('./shared.js').OperationReport,processLocal:boolean,blocked:Set<string>}>} Sync results and archive eligibility.
 */
export async function reconcileTodos(workspace, habitica, resolution, mark) {
  /** Workflow diagnostics.
   * @type {ReturnType<typeof workspace.report>}
   */
  const report = workspace.report()
  /** Failed entries should not get archived during this pass.
   * @type {Set<string>}
   */
  const blocked = new Set()
  /** Preserve absence for a revision-checked write.
   * @type {string|null}
   */
  let expected = await workspace.read('todos.md')
  /** Markdown before reconciliation.
   * @type {string}
   */
  let source = expected ?? ''
  /** Validate source before any network request.
   * @type {ReturnType<typeof parseTodos>}
   */
  let parsed = parseTodos(source)
  if (parsed.errors.length) {
    for (/** Source diagnostic.
     * @type {{line:number,message:string}}
     */ const error of parsed.errors)
      workspace.failure(report, `line:${error.line}`, `todos.md:${error.line}`, new Error(error.message))
    return { report, processLocal: false, blocked }
  }
  /** Existing local history, never a substitute for a missing active item unless completed.
   * @type {Awaited<ReturnType<typeof workspace.state>>}
   */
  const state = await workspace.state()
  /** Check the destination account before making any request.
   * @type {ReturnType<typeof readLinks>}
   */
  const { links, scannedAt } = readLinks(await workspace.read(receiptPath), habitica.userId)
  /** Use the scan's beginning to include completions occurring during a pass next time.
   * @type {string}
   */
  const scanStart = workspace.now().toISOString()
  /** Authenticate before writing local IDs.
   * @type {RemoteTask[]}
   */
  const remoteTasks = await habitica.list()
  /** Previously unseen tasks may have already been completed while the Mac was away.
   * @type {Awaited<ReturnType<Client['listCompleted']>>}
   */
  const recent = scannedAt ? await habitica.listCompleted(scannedAt) : { tasks: [], possiblyTruncated: false }
  if (recent.possiblyTruncated)
    workspace.failure(report, 'recent-completions', 'Habitica 已完成待办', new Error('已完成列表可能达到 API 上限；部分未曾关联的待办可能未导入，请在手机核对'))
  /** Preserve the authored file's newline.
   * @type {string}
   */
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  /** Assign durable IDs before any corresponding remote mutation.
   * @type {Edit[]}
   */
  const markers = []
  for (/** Original source span.
   * @type {typeof parsed.items[number]}
   */ const item of parsed.items) {
    /** UUID already created by `todo`, if present.
     * @type {string|undefined}
     */
    const id = taskIdentities(item.raw)[0]
    if (id && state.records[id] && state.records[id].kind !== 'task')
      throw new Error('任务标识已被其他来源使用')
    if (!id)
      markers.push({ start: item.start, end: item.end, text: `${mark(item.raw, randomUUID(), eol)}${eol}${item.end < source.length ? eol : ''}` })
  }
  if (markers.length) {
    source = renderSource(source, markers, new Map(), eol)
    await workspace.replaceSource('todos.md', expected, source)
    expected = source
    parsed = parseTodos(source)
  }
  /** Current local source spans.
   * @type {Map<string,LocalTask>}
   */
  const active = new Map()
  for (/** Identified source span.
   * @type {typeof parsed.items[number]}
   */ const item of parsed.items) {
    /** Stable local identity.
     * @type {string}
     */
    const id = taskIdentities(item.raw)[0]
    active.set(id, { ...item, id, material: localMaterial(item.raw, item.due) })
  }
  /** Remote open tasks by server ID, never title.
   * @type {Map<string,RemoteTask>}
   */
  const remote = new Map()
  /** Open tasks that can recover a timed-out create.
   * @type {Map<string,RemoteTask>}
   */
  const aliases = new Map()
  for (/** Personal open To-Do.
   * @type {RemoteTask}
   */ const task of remoteTasks.concat(recent.tasks)) {
    remote.set(task.id, task)
    if (task.alias)
      aliases.set(task.alias, task)
  }
  /** Write reservations before side effects, and agreements only after local writes.
   * @returns {Promise<void>} Journal replacement.
   */
  async function persist() {
    await workspace.atomic(receiptPath, `${JSON.stringify({ version: 1, userId: habitica.userId, scannedAt: scanStart, links: [...links.values()] }, null, 2)}\n`)
  }
  /** Protect against external editors as well as other LazyNote commands.
   * @returns {Promise<void>} Rejects when the source revision changed.
   */
  async function guard() {
    if (await workspace.read('todos.md') !== expected)
      throw new Error('todos.md 在同步期间被修改，未覆盖；请重试')
  }
  /** Remote IDs already reserved for another row.
   * @type {Set<string>}
   */
  const claimed = new Set()
  for (/** Existing or uncertain link.
   * @type {Link}
   */ const row of links.values()) {
    /** Resolve known and recovered identities.
     * @type {string|undefined}
     */
    const id = row.remoteId ?? aliases.get(`lazynote-${row.localId}`)?.id
    if (id)
      claimed.add(id)
  }
  /** Only new reservations can avoid looking for an earlier, uncertain create.
   * @type {Set<string>}
   */
  const fresh = new Set()
  /** Checked, unlinked tasks still need the ordinary local archiver.
   * @type {boolean}
   */
  let processLocal = markers.length > 0
  /** Whether the journal must be updated.
   * @type {boolean}
   */
  let dirty = false
  for (/** Current local task.
   * @type {LocalTask}
   */ const task of active.values()) {
    if (links.has(task.id))
      continue
    /** Recover an external creation even if a prior journal write failed.
     * @type {RemoteTask|undefined}
     */
    const known = aliases.get(`lazynote-${task.id}`)
    if (task.material.done && !known && !scannedAt) {
      processLocal = true
      continue
    }
    if (known && claimed.has(known.id)) {
      workspace.failure(report, task.id, task.material.title, new Error('Habitica 待办已关联另一条本地记录'))
      blocked.add(task.id)
      continue
    }
    links.set(task.id, { localId: task.id, remoteId: known?.id ?? null, base: known ? task.material : { ...task.material, done: false } })
    if (known)
      claimed.add(known.id)
    else
      fresh.add(task.id)
    dirty = true
  }
  if (scannedAt) {
    for (/** Tasks that were created and archived locally between passes.
     * @type {import('./shared.js').StoredRecord}
     */ const record of Object.values(state.records)) {
      if (record.kind !== 'task' || !record.done || !record.archived || !record.archivedAt || record.archivedAt < scannedAt || links.has(record.id))
        continue
      /** Recover an identity from a previously created remote task, if present.
       * @type {RemoteTask|undefined}
       */
      const known = aliases.get(`lazynote-${record.id}`)
      if (known && claimed.has(known.id))
        continue
      links.set(record.id, { localId: record.id, remoteId: known?.id ?? null, base: { ...localMaterial(record.content, record.due), done: false } })
      if (known)
        claimed.add(known.id)
      else
        fresh.add(record.id)
      dirty = true
    }
  }
  for (/** Unlinked phone-created task.
   * @type {RemoteTask}
   */ const task of remote.values()) {
    if (claimed.has(task.id))
      continue
    /** Reserve the local ID before a source write so import cannot duplicate it.
     * @type {string}
     */
    const localId = randomUUID()
    links.set(localId, { localId, remoteId: task.id, base: remoteMaterial(task), importing: true })
    dirty = true
  }
  if (dirty || scanStart !== scannedAt)
    await persist()
  /** In-place task edits.
   * @type {Edit[]}
   */
  const edits = []
  /** Insertions and date moves.
   * @type {Map<string|null,string[]>}
   */
  const additions = new Map()
  /** Whether the selected task was available to resolve.
   * @type {boolean}
   */
  let resolved = false
  dirty = false
  for (/** Link and shared comparison base.
   * @type {Link}
   */ const link of links.values()) {
    /** Current local source span, when active.
     * @type {LocalTask|undefined}
     */
    const item = active.get(link.localId)
    /** Local `todo` may already have processed a checked box.
     * @type {import('./shared.js').StoredRecord|undefined}
     */
    const stored = state.records[link.localId]
    if (!item && link.base.done && stored?.done && stored.archivePath && stored.archived && link.remoteId && !remote.has(link.remoteId))
      continue
    /** Indexed comparison material; only an archived item proves completion if absent.
     * @type {Material|undefined}
     */
    const indexed = stored && (item || (stored.done && stored.archivePath && stored.archived)) ? localMaterial(stored.content, stored.due) : undefined
    /** Current authored or positively completed task.
     * @type {Material|undefined}
     */
    const local = item?.material ?? indexed
    if (item && (item.material.done || !indexed || stored.archivePath || !stored.sourceAvailable || fields.some(/** Compare against the locally indexed material.
     * @param {keyof Material} key Synced field.
     * @returns {boolean} Whether edited.
     */ key => !sameField(item.material[key], indexed[key]))))
      processLocal = true
    try {
      if (!local && !link.importing)
        throw new Error('本地待办已不在清单中，未删除 Habitica 待办；要继续同步请恢复原条目及其标识')
      /** Linked tasks absent from the open list need an explicit lookup.
       * @type {RemoteTask|null}
       */
      let task = link.remoteId
        ? remote.get(link.remoteId) ?? await habitica.get(link.remoteId)
        : aliases.get(`lazynote-${link.localId}`) ?? (fresh.has(link.localId) ? null : await habitica.get(`lazynote-${link.localId}`))
      if (!task) {
        if (link.remoteId)
          throw new Error('Habitica 待办不存在，未删除本地记录，也未记为完成')
        if (!local)
          throw new Error('缺少要同步的本地待办')
        await guard()
        task = await habitica.create(`lazynote-${link.localId}`, local)
      }
      /** Remote version without provider-specific attributes.
       * @type {Material}
       */
      const distant = remoteMaterial(task)
      /** Apply a tie-break only to the selected identity.
       * @type {Resolution['prefer']|undefined}
       */
      const prefer = resolution?.id === link.localId ? resolution.prefer : undefined
      if (prefer)
        resolved = true
      /** Select the outcome before changing either side.
       * @type {ReturnType<typeof merge>}
       */
      const { material, conflicts } = local ? merge(link.base, local, distant, prefer) : { material: distant, conflicts: [] }
      if (conflicts.length)
        throw new Error(`两端改了同一字段（${conflicts.join('、')}）；检查两端后运行 lazynote todo --resolve ${link.localId} --prefer local 或 --prefer habitica`)
      /** Send only changed fields; scoring has its own endpoint.
       * @type {Partial<Omit<Material,'done'>>}
       */
      const updates = {}
      for (/** Editable field.
       * @type {keyof Material}
       */ const key of fields) {
        if (key !== 'done' && !sameField(material[key], distant[key]))
          Object.assign(updates, { [key]: material[key] })
      }
      /** Settle edits before contacting the remote.
       * @type {boolean}
       */
      const writeLocal = (!item && (!local || !material.done)) || (local && fields.some(/** Compare to the current Markdown or completion archive.
       * @param {keyof Material} key Shared field.
       * @returns {boolean} Whether changed.
       */ key => !sameField(material[key], local[key])))
      /** Prepared Markdown for an insertion or edit, validated before remote changes.
       * @type {string|null}
       */
      const text = writeLocal ? renderTask(material, item, link.localId, eol) : null
      if (Object.keys(updates).length || distant.done !== material.done) {
        /** Recheck before mutating to avoid overwriting an intervening phone edit.
         * @type {RemoteTask|null}
         */
        const latest = await habitica.get(task.id)
        /** The last remote version seen just before the write.
         * @type {Material|null}
         */
        const live = latest ? remoteMaterial(latest) : null
        if (!live || fields.some(/** Detect an intervening phone edit.
         * @param {keyof Material} key Shared field.
         * @returns {boolean} Whether edited.
         */ key => !sameField(live[key], distant[key])))
          throw new Error('Habitica 待办在同步期间被修改或删除，未覆盖；请重试')
        if (Object.keys(updates).length) {
          await guard()
          /** Confirm the provider applied exactly the intended task fields.
           * @type {Material}
           */
          const confirmed = remoteMaterial(await habitica.update(task.id, updates))
          if (fields.some(/** Validate the response and reject a concurrent change.
           * @param {keyof Material} key Synced field.
           * @returns {boolean} Whether the response disagrees.
           */ key => !sameField(confirmed[key], key === 'done' ? distant.done : material[key])))
            throw new Error('Habitica 未确认更新后的待办内容，保留本地记录；请重试')
        }
        if (distant.done !== material.done) {
          await guard()
          await habitica.score(task.id, material.done)
          if ((await habitica.get(task.id))?.done !== material.done)
            throw new Error('Habitica 未确认待办状态，已保留本地记录；请重试')
        }
      }
      if (text !== null) {
        if (item && item.due === material.due)
          edits.push({ start: item.start, end: item.end, text: `${text}${eol}${item.end < source.length ? eol : ''}` })
        else {
          if (item)
            edits.push({ start: item.start, end: item.end, text: '' })
          /** Pending insertions in this date group.
           * @type {string[]}
           */
          const tasks = additions.get(material.due) ?? []
          tasks.push(text)
          additions.set(material.due, tasks)
        }
        processLocal = true
      }
      if (link.remoteId !== task.id || link.importing || fields.some(/** Compare to the previous agreement.
       * @param {keyof Material} key Shared field.
       * @returns {boolean} Whether changed.
       */ key => !sameField(material[key], link.base[key]))) {
        links.set(link.localId, { localId: link.localId, remoteId: task.id, base: material })
        dirty = true
        report.processed++
      }
      else if (writeLocal)
        report.processed++
      else
        report.skipped++
    }
    catch (error) {
      blocked.add(link.localId)
      workspace.failure(report, link.localId, local?.title ?? link.base.title, error)
    }
  }
  if (resolution && !resolved)
    workspace.failure(report, resolution.id, resolution.id, new Error('未找到可处理的待办关联'))
  if (edits.length || additions.size) {
    /** Validate generated Markdown before replacing the authored revision.
     * @type {string}
     */
    const next = renderSource(source, edits, additions, eol)
    if (parseTodos(next).errors.length)
      throw new Error('同步结果不能安全写入 todos.md，已保留本地清单')
    await workspace.replaceSource('todos.md', expected, next)
  }
  else if (processLocal || dirty) {
    await guard()
  }
  if (dirty)
    await persist()
  return { report, processLocal, blocked }
}
