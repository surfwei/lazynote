import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'
import { defineStore } from 'pinia'
import { computed, ref, toRef } from 'vue'
import XEUtils from 'xe-utils'
import { readWorkspace } from '../api/modules/workspace.api.js'
import { useErrors } from './errors.js'

dayjs.extend(utc)
dayjs.extend(timezone)

/** Shared file-reading and filter state; no actions write content.
 * @type {import('pinia').SetupStoreDefinition<'workspace', import('../types.js').WorkspaceRefs>}
 */
const useWorkspace = defineStore('workspace', createWorkspace)

/** Create the single workspace state machine used by layout and reading views.
 * @returns {import('../types.js').WorkspaceRefs} Reactive state, derived records and readonly actions.
 */
function createWorkspace() {
  /** Last successful snapshot, retained on every failed or pending refresh.
   * @type {import('vue').Ref<import('../../shared.js').WorkspaceSnapshot|null>}
   */
  const snapshot = ref(null)
  /** Current request state, not a second copy in each component.
   * @type {import('vue').Ref<boolean>}
   */
  const loading = ref(false)
  /** Read failure displayed beside retained content.
   * @type {import('vue').Ref<string>}
   */
  const error = ref('')
  /** Reuse transport notifications without duplicate logging or messages.
   * @type {import('vue').Ref<string>}
   */
  const toast = toRef(useErrors(), 'toast')
  /** Explain disappearance of an open record without discarding filters.
   * @type {import('vue').Ref<string>}
   */
  const notice = ref('')
  /** Seconds spent on this request, used by slow-request recovery controls.
   * @type {import('vue').Ref<number>}
   */
  const elapsed = ref(0)
  /** Selected content category, independent of source-file contents.
   * @type {import('vue').Ref<import('../types.js').Navigation>}
   */
  const nav = ref('all')
  /** Full-text keyword, retained across file refreshes.
   * @type {import('vue').Ref<string>}
   */
  const query = ref('')
  /** Exact Chinese topic filter, empty for all topics.
   * @type {import('vue').Ref<string>}
   */
  const tag = ref('')
  /** Exact relative source path, empty for all files.
   * @type {import('vue').Ref<string>}
   */
  const source = ref('')
  /** Readonly completion filter; it never toggles a task.
   * @type {import('vue').Ref<import('../types.js').TaskFilter>}
   */
  const taskFilter = ref('open')
  /** Stable identifier of the record open in the independent reader.
   * @type {import('vue').Ref<string>}
   */
  const selectedId = ref('')
  /** Current instant, updated by the page-owned minute hook and on refresh.
   * @type {import('vue').Ref<import('dayjs').Dayjs>}
   */
  const clock = ref(dayjs())
  /** Identity of the active read, preventing aborted reads from changing newer state.
   * @type {AbortController|null}
   */
  let controller = null
  /** Shared request completion for repeated callers.
   * @type {Promise<void>|null}
   */
  let request = null
  /** One request-owned waiting timer, released on cancel and completion.
   * @type {ReturnType<typeof setInterval>|null}
   */
  let timer = null
  /** All records from the last successful snapshot.
   * @type {import('vue').ComputedRef<import('../../shared.js').NoteRecord[]>}
   */
  const records = computed(getRecords)
  /** Workspace time zone, falling back only before the first response.
   * @type {import('vue').ComputedRef<string>}
   */
  const zone = computed(getZone)
  /** Live local calendar day for due-date comparisons.
   * @type {import('vue').ComputedRef<string>}
   */
  const today = computed(getToday)
  /** Resolve selection against refreshed data instead of retaining a stale record object.
   * @type {import('vue').ComputedRef<import('../../shared.js').NoteRecord|undefined>}
   */
  const selected = computed(getSelected)
  /** Combined source, category, topic, completion and text retrieval.
   * @type {import('vue').ComputedRef<import('../../shared.js').NoteRecord[]>}
   */
  const filtered = computed(filterRecords)
  /** Task headings share the same records as normal and virtual card layouts.
   * @type {import('vue').ComputedRef<import('../types.js').RecordGroup[]>}
   */
  const groups = computed(groupRecords)
  /** Source choices remain discoverable independently of other active filters.
   * @type {import('vue').ComputedRef<string[]>}
   */
  const sources = computed(getSources)

  /** Expose retained records without manufacturing placeholder content.
   * @returns {import('../../shared.js').NoteRecord[]} Current records or an empty collection.
   */
  function getRecords() {
    return snapshot.value?.records ?? []
  }
  /** Read the fixed content-workspace time zone.
   * @returns {string} IANA zone name.
   */
  function getZone() {
    return snapshot.value?.timeZone || dayjs.tz.guess()
  }
  /** Derive the current day from a reactive instant and workspace zone.
   * @returns {string} ISO calendar date.
   */
  function getToday() {
    return clock.value.tz(zone.value).format('YYYY-MM-DD')
  }
  /** Refresh date-dependent presentation without calling the model or API.
   * @returns {void}
   */
  function updateClock() {
    clock.value = dayjs()
  }
  /** Resolve the open stable identifier after each snapshot.
   * @returns {import('../../shared.js').NoteRecord|undefined} Available selection.
   */
  function getSelected() {
    return records.value.find(matchesSelection)
  }
  /** Locate the selected stable identity.
   * @param {import('../../shared.js').NoteRecord} record Candidate from the current snapshot.
   * @returns {boolean} Whether it is the open record.
   */
  function matchesSelection(record) {
    return record.id === selectedId.value
  }
  /** Apply all retrieval constraints then order by recorded date and first-seen time.
   * @returns {import('../../shared.js').NoteRecord[]} Matching records, newest first.
   */
  function filterRecords() {
    return XEUtils.orderBy(records.value.filter(matches), [
      ['date', 'desc'],
      ['createdAt', 'desc'],
    ])
  }
  /** Search source and collected text while keeping task completion readonly.
   * @param {import('../../shared.js').NoteRecord} record Candidate record.
   * @returns {boolean} Whether every active filter matches.
   */
  function matches(record) {
    /** Searchable source text includes retained article content and model tags.
     * @type {string}
     */
    const text
      = `${record.title}\n${record.content}\n${record.collectedTitle || ''}\n${record.collectedContent || ''}\n${record.url || ''}\n${record.tags.join(' ')}`.toLocaleLowerCase()
    return (
      (nav.value === 'all' || nav.value === record.kind)
      && (!tag.value || record.tags.includes(tag.value))
      && (!source.value || source.value === record.source)
      && text.includes(query.value.trim().toLocaleLowerCase())
      && (nav.value !== 'task'
        || taskFilter.value === 'all'
        || record.done === (taskFilter.value === 'done'))
    )
  }
  /** Build available source choices without changing record order.
   * @returns {string[]} Unique sorted relative paths.
   */
  function getSources() {
    return XEUtils.uniq(records.value.map(recordSource)).sort()
  }
  /** Extract a source path for deduplication.
   * @param {import('../../shared.js').NoteRecord} record File-backed record.
   * @returns {string} Relative source path.
   */
  function recordSource(record) {
    return record.source
  }
  /** Partition tasks by actual calendar dates; normal browsing has one unnamed group.
   * @returns {import('../types.js').RecordGroup[]} Nonempty card groups.
   */
  function groupRecords() {
    if (nav.value !== 'task') {
      return [
        { name: '', records: filtered.value },
      ]
    }
    /** Stable semantic task order, shared by the virtual and normal layouts.
     * @type {import('../types.js').RecordGroup[]}
     */
    const result = ['已逾期', '今天', '接下来', '无截止日期', '已完成'].map(emptyGroup)
    for (/** Candidate task assigned to exactly one due-date group.
     * @type {import('../../shared.js').NoteRecord}
     */ const record of filtered.value) {
      /** Parse explicit dates in UTC so device-zone offsets cannot move a calendar day.
       * @type {import('dayjs').Dayjs|null}
       */
      const due = record.due
        ? dayjs.utc(`${record.due}T00:00:00Z`)
        : null
      /** Calendar reference in the same comparison zone, not an instant in the device zone.
       * @type {import('dayjs').Dayjs}
       */
      const date = dayjs.utc(`${today.value}T00:00:00Z`)
      /** Completed tasks take precedence over due-date grouping.
       * @type {number}
       */
      const index = record.done
        ? 4
        : !due
            ? 3
            : due.isBefore(date, 'day')
              ? 0
              : due.isSame(date, 'day')
                ? 1
                : 2
      result[index].records.push(record)
    }
    return result.filter(nonemptyGroup)
  }
  /** Create one named task bucket.
   * @param {string} name Visible due-date grouping label.
   * @returns {import('../types.js').RecordGroup} Empty task group.
   */
  function emptyGroup(name) {
    return { name, records: [] }
  }
  /** Hide empty headings without hiding any records.
   * @param {import('../types.js').RecordGroup} group Task bucket.
   * @returns {boolean} Whether the group contains tasks.
   */
  function nonemptyGroup(group) {
    return group.records.length > 0
  }
  /** Share the current read and preserve existing data while a replacement loads.
   * @returns {Promise<void>} Completion of this read or the already active read.
   */
  function refresh() {
    if (request)
      return request
    controller = new AbortController()
    loading.value = true
    error.value = ''
    toast.value = ''
    elapsed.value = 0
    updateClock()
    timer = setInterval(tick, 1000)
    request = load(controller)
    return request
  }
  /** Commit only the still-active request; canceled responses cannot overwrite newer data.
   * @param {AbortController} active Identity and cancellation signal for this read.
   * @returns {Promise<void>} Settles after success, visible failure or silent cancellation.
   */
  async function load(active) {
    try {
      /** Incoming snapshot is not exposed until cancellation and request identity are checked.
       * @type {import('../../shared.js').WorkspaceSnapshot}
       */
      const data = await readWorkspace(active.signal)
      if (active.signal.aborted || controller !== active)
        return
      snapshot.value = data
      if (selectedId.value && !selected.value) {
        selectedId.value = ''
        notice.value = '记录已移除，筛选已保留。'
      }
    }
    catch (failure) {
      if (!active.signal.aborted && controller === active) {
        error.value = failure instanceof Error
          ? failure.message
          : '读取失败，请重试。'
      }
    }
    finally {
      if (controller === active)
        release()
    }
  }
  /** Advance only the active request's wait indicator.
   * @returns {void}
   */
  function tick() {
    elapsed.value += 1
  }
  /** Release request state without touching content, selection or scroll position.
   * @returns {void}
   */
  function release() {
    loading.value = false
    clearInterval(timer)
    timer = null
    controller = null
    request = null
  }
  /** Cancel silently and make immediate retry possible before the old promise settles.
   * @returns {void}
   */
  function cancel() {
    controller?.abort()
    release()
  }
  /** Explicitly abandon the current read and retry with a fresh signal.
   * @returns {Promise<void>} Completion of the new read.
   */
  function retry() {
    cancel()
    return refresh()
  }
  /** Clear retrieval fields without changing the active category or source files.
   * @returns {void}
   */
  function clearFilters() {
    query.value = ''
    tag.value = ''
    source.value = ''
  }
  /** Close reading and select an exact topic without navigating away from the grid.
   * @param {string} value Existing record tag.
   * @returns {void}
   */
  function applyTag(value) {
    tag.value = value
    selectedId.value = ''
  }
  return {
    snapshot,
    loading,
    error,
    toast,
    notice,
    elapsed,
    nav,
    query,
    tag,
    source,
    taskFilter,
    selectedId,
    records,
    zone,
    today,
    selected,
    filtered,
    groups,
    sources,
    refresh,
    cancel,
    retry,
    clearFilters,
    applyTag,
    updateClock,
  }
}

/** Normalize instants using the content workspace's zone while preserving explicit calendar dates.
 * @param {string} value ISO instant or calendar date.
 * @param {string} zone IANA workspace time zone.
 * @returns {string} ISO calendar day, empty for invalid instants.
 */
export function localDay(value, zone) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? value
    : dayjs(value).isValid()
      ? dayjs(value).tz(zone).format('YYYY-MM-DD')
      : ''
}
/** Present the same calendar date without changing its zone semantics.
 * @param {string} value ISO instant or date.
 * @param {string} zone IANA workspace zone.
 * @returns {string} Compact local display date.
 */
export function displayDate(value, zone) {
  return localDay(value, zone).replaceAll('-', '.') || value
}
export { useWorkspace }
