import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'

dayjs.extend(utc)
dayjs.extend(timezone)

/** The shared, editable fields of a To-Do. Dates are calendar days and notes use LF.
 * @typedef {{title: string, due: string | null, notes: string, tags: string[], done: boolean}} TaskMaterial */
/** A personal Habitica To-Do with its server identity and optional short name.
 * @typedef {TaskMaterial & {id: string, alias: string | null}} HabiticaTask */
/** Fields that can be changed without scoring the task.
 * @typedef {Partial<Omit<TaskMaterial, 'done'>>} TaskPatch */
/** The operations used to synchronize personal Habitica To-Dos.
 * @typedef {object} HabiticaClient
 * @property {string} userId Account identity used to scope saved sync state.
 * @property {() => Promise<HabiticaTask[]>} list List personal open To-Dos.
 * @property {(since: string) => Promise<{tasks:HabiticaTask[],possiblyTruncated:boolean}>} listCompleted Read recent completed personal tasks at or after an ISO instant.
 * @property {(idOrAlias: string) => Promise<HabiticaTask | null>} get Read a personal To-Do, or return null on HTTP 404.
 * @property {(alias: string, material: TaskMaterial) => Promise<HabiticaTask>} create Create an open personal To-Do with a stable alias.
 * @property {(id: string, changes: TaskPatch) => Promise<HabiticaTask>} update Write only supplied material fields, without scoring.
 * @property {(id: string, done: boolean) => Promise<void>} score Complete or reopen a To-Do by its confirmed ID.
 */
/** The two directions of the account's tag directory.
 * @typedef {{names: Map<string, string>, ids: Map<string, string>}} TagDirectory */

/** The sole origin and API version allowed to receive Habitica credentials.
 * @type {string} */
const API = 'https://habitica.com/api/v3'
/** Wall-clock limit for each fetch and response-body read.
 * @type {number} */
const TIMEOUT_MS = 15_000
/** Both Habitica UUIDs and short names fit in one unreserved URL segment.
 * @type {RegExp} */
const TASK_IDENTIFIER = /^[a-zA-Z0-9_-]+$/
/** The calendar-day representation used in the workspace.
 * @type {RegExp} */
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/
/** Require a UTC designator or an explicit offset on a Habitica timestamp.
 * @type {RegExp} */
const DATED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

/** Recognize JSON objects without treating arrays as records.
 * @param {unknown} value The JSON value to inspect.
 * @returns {value is Record<string, unknown>} Whether it is a JSON object.
 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Recognize real calendar dates without allowing Date parsing to roll invalid days forward.
 * @param {string} day The prospective ISO calendar day.
 * @returns {boolean} Whether it is a valid literal calendar day.
 */
function isCalendarDay(day) {
  return CALENDAR_DAY.test(day) && dayjs.utc(day).format('YYYY-MM-DD') === day
}

/** Build a path using only Habitica's UUID and short-name alphabet.
 * @param {string} identifier The task UUID or alias.
 * @returns {string} The task endpoint relative to the fixed API prefix.
 */
function taskPath(identifier) {
  if (!TASK_IDENTIFIER.test(identifier))
    throw new Error('Habitica 待办标识无效')
  return `/tasks/${identifier}`
}

/** Create a Habitica client with no configuration reads and no destructive operations.
 * @param {{userId: string, apiToken: string, timeZone: string, fetch?: typeof globalThis.fetch}} options Account credentials, calendar timezone, and optional fetch injection.
 * @returns {HabiticaClient} A client scoped to the supplied account.
 */
export function createHabiticaClient({ userId, apiToken, timeZone, fetch: fetchRequest = globalThis.fetch }) {
  if (!userId || !apiToken)
    throw new Error('缺少 Habitica 用户 ID 或 API 令牌')

  /** Formatter for the account's configured calendar, never the host's timezone.
   * @type {Intl.DateTimeFormat} */
  let calendar
  try {
    if (!timeZone)
      throw new Error()
    calendar = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  }
  catch {
    throw new Error('Habitica 同步时区无效')
  }

  /** Credentials and client identity included only in calls to the fixed Habitica API.
   * @type {Record<string, string>} */
  const headers = {
    'accept': 'application/json',
    'x-api-user': userId,
    'x-api-key': apiToken,
    'x-client': `${userId}-LazyNote`,
  }
  /** Tag directory, loaded only when task tags are read or written.
   * @type {Promise<TagDirectory> | undefined} */
  let tagDirectory

  /** Call a fixed API route, keeping response content and underlying exceptions out of diagnostics.
   * @param {'GET' | 'POST' | 'PUT'} method The HTTP verb.
   * @param {string} path The internally constructed API route.
   * @param {Record<string, unknown>} [body] The JSON request body, when present.
   * @param {boolean} [allowMissing] Whether HTTP 404 can be handled by the caller.
   * @returns {Promise<unknown>} The API data, or undefined for an allowed 404.
   */
  async function request(method, path, body, allowMissing = false) {
    /** Abort signal that also covers body consumption.
     * @type {AbortSignal} */
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    /** Response from the fixed API origin.
     * @type {Response} */
    let response
    try {
      response = await fetchRequest(`${API}${path}`, {
        method,
        headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal,
      })
    }
    catch {
      throw new Error(signal.aborted ? 'Habitica 请求超时' : 'Habitica 请求无法连接或发生重定向')
    }
    if (allowMissing && response.status === 404)
      return undefined
    if (!response.ok)
      throw new Error(`Habitica 请求失败（HTTP ${response.status}）`)

    /** Untrusted API envelope, validated before accessing data.
     * @type {unknown} */
    let payload
    try {
      payload = await response.json()
    }
    catch {
      throw new Error(signal.aborted ? 'Habitica 请求超时' : 'Habitica 返回的响应不是有效 JSON')
    }
    if (!isRecord(payload) || payload.success !== true || !('data' in payload))
      throw new Error('Habitica 返回的响应格式无效')
    return payload.data
  }

  /** Decode the stored due instant using the same timezone as the workspace.
   * @param {unknown} value The server Date, or a missing due date.
   * @returns {string | null} The workspace calendar day.
   */
  function decodeDue(value) {
    if (value === null || value === undefined)
      return null
    if (typeof value === 'string' && isCalendarDay(value))
      return value
    if (typeof value !== 'string' || !DATED_INSTANT.test(value) || !isCalendarDay(value.slice(0, 10)))
      throw new Error('Habitica 返回的待办日期无效')
    /** Stored instant, parsed without relying on the host's timezone.
     * @type {Date} */
    const instant = new Date(value)
    if (!Number.isFinite(instant.getTime()))
      throw new Error('Habitica 返回的待办日期无效')
    /** Calendar pieces from the explicitly configured timezone.
     * @type {Record<string, string>} */
    const parts = {}
    for (/** One localized date component.
     * @type {Intl.DateTimeFormatPart} */ const part of calendar.formatToParts(instant))
      parts[part.type] = part.value
    return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`
  }

  /** Match Habitica's date picker: save local midnight as an instant, or null to clear it.
   * @param {string | null} day The workspace due date or an explicit clear.
   * @returns {string | null} The UTC ISO instant to send to Habitica.
   */
  function encodeDue(day) {
    if (day === null)
      return null
    if (!isCalendarDay(day))
      throw new Error('待同步的 Habitica 截止日期无效')
    /** Wall-clock midnight in the configured timezone, adjusted across DST as needed.
     * @type {import('dayjs').Dayjs} */
    const midnight = dayjs.tz(`${day}T00:00:00`, timeZone)
    if (midnight.format('YYYY-MM-DD') !== day)
      throw new Error('待同步的 Habitica 截止日期在指定时区不存在')
    return midnight.toISOString()
  }

  /** Add a validated Habitica tag to both lookup directions.
   * @param {TagDirectory} directory Account tag lookups being populated.
   * @param {unknown} tag One untrusted Habitica tag object.
   * @returns {string} The tag's Habitica ID.
   */
  function rememberTag(directory, tag) {
    if (!isRecord(tag) || typeof tag.id !== 'string' || !tag.id || typeof tag.name !== 'string' || !tag.name)
      throw new Error('Habitica 返回的标签格式无效')
    directory.names.set(tag.id, tag.name)
    if (!directory.ids.has(tag.name))
      directory.ids.set(tag.name, tag.id)
    return tag.id
  }

  /** Read the user's tag directory without exposing its names or IDs in errors.
   * @returns {Promise<TagDirectory>} The populated tag lookup maps.
   */
  async function readTags() {
    /** Tag objects returned by Habitica before validation.
     * @type {unknown} */
    const tags = await request('GET', '/tags')
    if (!Array.isArray(tags))
      throw new Error('Habitica 返回的标签列表格式无效')
    /** The account tag directory.
     * @type {TagDirectory} */
    const directory = { names: new Map(), ids: new Map() }
    for (/** One untrusted tag record.
     * @type {unknown} */ const tag of tags)
      rememberTag(directory, tag)
    return directory
  }

  /** Share one successful tag lookup across calls in the current list snapshot.
   * @returns {Promise<TagDirectory>} The current tag lookup maps.
   */
  async function getTags() {
    tagDirectory ??= readTags()
    /** The lookup used by this call; a later list may start a new one.
     * @type {Promise<TagDirectory>} */
    const pending = tagDirectory
    try {
      return await pending
    }
    catch (error) {
      if (tagDirectory === pending)
        tagDirectory = undefined
      throw error
    }
  }

  /** Translate task tag IDs without silently discarding an unmapped tag.
   * @param {unknown} ids The server tag IDs.
   * @returns {Promise<string[]>} The distinct corresponding tag names.
   */
  async function decodeTags(ids) {
    if (ids === undefined)
      return []
    if (!Array.isArray(ids))
      throw new Error('Habitica 返回的待办标签格式无效')
    if (!ids.length)
      return []
    /** Name lookup for server IDs.
     * @type {Map<string, string>} */
    const { names } = await getTags()
    /** Task tag names with duplicate names folded into one material tag.
     * @type {Set<string>} */
    const result = new Set()
    for (/** Untrusted server tag ID.
     * @type {unknown} */ const id of ids) {
      /** The name corresponding to this task's tag ID.
       * @type {string | undefined} */
      const name = typeof id === 'string' ? names.get(id) : undefined
      if (name === undefined)
        throw new Error('Habitica 待办包含无法解析的标签')
      result.add(name)
    }
    return [...result]
  }

  /** Resolve existing tag IDs and create only names absent from the account.
   * @param {string[]} tags Workspace tag names.
   * @returns {Promise<string[]>} The tag UUIDs to put on the task.
   */
  async function encodeTags(tags) {
    if (!tags.length)
      return []
    /** Account tags, updated when a new name is created.
     * @type {TagDirectory} */
    const directory = await getTags()
    /** Resolved UUIDs in workspace tag order.
     * @type {Set<string>} */
    const result = new Set()
    for (/** Requested tag name.
     * @type {string} */ const name of tags)
      result.add(directory.ids.get(name) ?? rememberTag(directory, await request('POST', '/tags', { name })))
    return [...result]
  }

  /** Identify account-owned To-Dos, even if Habitica includes linked tasks in the user endpoint.
   * @param {Record<string, unknown>} task A candidate server task.
   * @returns {boolean} Whether the task is a personal To-Do.
   */
  function isPersonalTodo(task) {
    return task.type === 'todo'
      && (task.userId === undefined || task.userId === userId)
      && !isLinked(task.challenge)
      && !isLinked(task.group)
  }

  /** Recognize group/challenge associations without excluding Habitica's empty subdocuments.
   * @param {unknown} link A group or challenge subdocument.
   * @returns {boolean} Whether the subdocument indicates a linked task.
   */
  function isLinked(link) {
    return isRecord(link) ? Boolean(link.id || link.taskId || link.broken) : Boolean(link)
  }

  /** Convert only the supported material of a personal To-Do.
   * @param {unknown} task One server task record.
   * @returns {Promise<HabiticaTask>} Editable material and identities for synchronization.
   */
  async function decodeTask(task) {
    if (!isRecord(task))
      throw new Error('Habitica 返回的待办格式无效')
    if (!isPersonalTodo(task))
      throw new Error('Habitica 待办不属于个人同步范围')
    if (typeof task.id !== 'string' || !TASK_IDENTIFIER.test(task.id) || typeof task.text !== 'string'
      || (task.alias != null && typeof task.alias !== 'string') || (task.notes != null && typeof task.notes !== 'string')
      || (task.completed !== undefined && typeof task.completed !== 'boolean')) {
      throw new Error('Habitica 返回的待办字段无效')
    }
    return {
      id: task.id,
      alias: task.alias || null,
      title: task.text,
      due: decodeDue(task.date),
      notes: (task.notes ?? '').replace(/\r\n?/g, '\n'),
      tags: await decodeTags(task.tags),
      done: task.completed === true,
    }
  }

  /** Construct a patch using only supported fields; completion is never assigned directly.
   * @param {TaskPatch} changes The editable fields to send.
   * @returns {Promise<Record<string, unknown>>} The corresponding Habitica task fields.
   */
  async function encodePatch(changes) {
    /** The fields present in this write, including explicit clears.
     * @type {Record<string, unknown>} */
    const body = {}
    if (changes.title !== undefined)
      body.text = changes.title
    if (changes.due !== undefined)
      body.date = encodeDue(changes.due)
    if (changes.notes !== undefined)
      body.notes = changes.notes.replace(/\r\n?/g, '\n')
    if (changes.tags !== undefined)
      body.tags = await encodeTags(changes.tags)
    return body
  }

  /** Read one known task, including a completed personal To-Do.
   * @param {string} idOrAlias The task UUID or stable alias.
   * @returns {Promise<HabiticaTask | null>} The requested task, or null only on HTTP 404.
   */
  async function get(idOrAlias) {
    /** The server task or the HTTP 404 sentinel.
     * @type {unknown} */
    const task = await request('GET', taskPath(idOrAlias), undefined, true)
    return task === undefined ? null : decodeTask(task)
  }

  return {
    userId,
    get,
    /** List personal open To-Dos; linked or completed items are excluded, not renamed.
     * @returns {Promise<HabiticaTask[]>} The currently open To-Dos in the account's personal scope.
     */
    async list() {
      /** List data from Habitica before validation.
       * @type {unknown} */
      const data = await request('GET', '/tasks/user?type=todos')
      if (!Array.isArray(data))
        throw new Error('Habitica 返回的待办列表格式无效')
      // Names are editable in Habitica, so each open-list scan starts a fresh tag snapshot.
      tagDirectory = undefined
      /** The personal open To-Dos in the server's order.
       * @type {HabiticaTask[]} */
      const tasks = []
      for (/** One candidate list item.
       * @type {unknown} */ const task of data) {
        if (!isRecord(task))
          throw new Error('Habitica 返回的待办格式无效')
        if (isPersonalTodo(task) && task.completed !== true)
          tasks.push(await decodeTask(task))
      }
      return tasks
    },
    /** Read completions that may have both been created and finished between sync passes.
     * @param {string} since Inclusive UTC cutoff from the previous local pass.
     * @returns {Promise<{tasks:HabiticaTask[],possiblyTruncated:boolean}>} Visible newer tasks and a possible public API cap warning.
     */
    async listCompleted(since) {
      /** Server results use descending dateCompleted order.
       * @type {unknown}
       */
      const data = await request('GET', '/tasks/user?type=completedTodos')
      if (!Array.isArray(data))
        throw new Error('Habitica 返回的已完成待办列表格式无效')
      /** Date cutoff in milliseconds.
       * @type {number}
       */
      const cutoff = Date.parse(since)
      /** Only recent tasks in the sync's personal scope.
       * @type {HabiticaTask[]}
       */
      const tasks = []
      /** Oldest timestamp before filtering private scope.
       * @type {number}
       */
      let oldest = Infinity
      for (/** Untrusted response item.
       * @type {unknown}
       */ const task of data) {
        if (!isRecord(task))
          throw new Error('Habitica 返回的已完成待办格式无效')
        if (task.dateCompleted == null)
          continue
        /** Date of the recorded completion on the server.
         * @type {number}
         */
        const completed = typeof task.dateCompleted === 'string' ? Date.parse(task.dateCompleted) : NaN
        if (!Number.isFinite(completed))
          throw new Error('Habitica 返回的待办完成时间无效')
        oldest = Math.min(oldest, completed)
        if (completed >= cutoff && isPersonalTodo(task) && task.completed === true)
          tasks.push(await decodeTask(task))
      }
      return { tasks, possiblyTruncated: data.length === 30 && Number.isFinite(oldest) && oldest >= cutoff }
    },
    /** Create a To-Do with the caller's recoverable alias and leave it open.
     * @param {string} alias The stable workspace alias.
     * @param {TaskMaterial} material Material to write without scoring.
     * @returns {Promise<HabiticaTask>} The new task and its persisted identity.
     */
    async create(alias, material) {
      if (!TASK_IDENTIFIER.test(alias))
        throw new Error('Habitica 待办别名无效')
      /** Supported material, encoded for the Habitica task API.
       * @type {Record<string, unknown>} */
      const body = await encodePatch(material)
      /** The new server task whose alias must support subsequent recovery.
       * @type {HabiticaTask} */
      const created = await decodeTask(await request('POST', '/tasks/user', { ...body, type: 'todo', alias }))
      if (created.alias !== alias || created.done)
        throw new Error('Habitica 未确认新建的待办别名或未完成状态')
      return created
    },
    /** Patch supported fields of a previously confirmed personal To-Do.
     * @param {string} id The confirmed Habitica task UUID.
     * @param {TaskPatch} changes The material fields that changed.
     * @returns {Promise<HabiticaTask>} The resulting personal To-Do.
     */
    async update(id, changes) {
      /** Route to the task already confirmed by the caller.
       * @type {string} */
      const path = taskPath(id)
      /** Encoded material without unchanged fields.
       * @type {Record<string, unknown>} */
      const body = await encodePatch(changes)
      if (Object.keys(body).length)
        return decodeTask(await request('PUT', path, body))
      /** Current personal task when no changes were requested.
       * @type {HabiticaTask | null} */
      const task = await get(id)
      if (!task)
        throw new Error('Habitica 待办不存在')
      return task
    },
    /** Complete or reopen a previously confirmed personal To-Do through scoring.
     * @param {string} id The confirmed Habitica task UUID.
     * @param {boolean} done The desired completion state.
     * @returns {Promise<void>} Resolves once Habitica acknowledges the score.
     */
    async score(id, done) {
      await request('POST', `${taskPath(id)}/score/${done ? 'up' : 'down'}`)
    },
  }
}
