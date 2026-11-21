import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'
import { defineStore } from 'pinia'
import { computed, ref, toRef, watch } from 'vue'
import XEUtils from 'xe-utils'
import { readWorkspace } from '../api/modules/workspace.api.js'
import { isPublic } from '../public-mode.js'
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
  const nav = ref(isPublic ? 'article' : 'task')
  /** Full-text keyword, retained across file refreshes.
   * @type {import('vue').Ref<string>}
   */
  const query = categoryFilter('query')
  /** Exact topics combined with AND; task controls still select one topic.
   * @type {import('vue').ComputedRef<string[]>}
   */
  const selectedTags = computed(getSelectedTags)
  /** Exact relative source path, empty for all files.
   * @type {import('vue').Ref<string>}
   */
  const source = categoryFilter('source')
  /** Readonly completion filter; it never toggles a task.
   * @type {import('vue').Ref<import('../types.js').TaskFilter>}
   */
  const taskFilter = ref('open')
  /** Bookmark-only destination kind; ignored by task and blog categories.
   * @type {import('vue').Ref<import('../types.js').ResourceFilter>}
   */
  const resourceFilter = ref('')
  /** Category-local retrieval fields survive switching tabs.
   * @type {import('vue').Ref<Record<import('../types.js').Navigation,{query:string,source:string,start:string,end:string,tags:string[]}>>}
   */
  const filters = ref({
    task: {
      query: '',
      source: '',
      start: '',
      end: '',
      tags: [],
    },
    link: {
      query: '',
      source: '',
      start: '',
      end: '',
      tags: [],
    },
    article: {
      query: '',
      source: '',
      start: '',
      end: '',
      tags: [],
    },
  })
  /** Inclusive category-local calendar boundaries.
   * @type {import('vue').WritableComputedRef<string>}
   */
  const dateStart = categoryFilter('start')
  /** Inclusive ending calendar boundary.
   * @type {import('vue').WritableComputedRef<string>}
   */
  const dateEnd = categoryFilter('end')
  /** Blogs include tagged drafts and archived material.
   * @type {import('vue').Ref<import('../types.js').BlogFilter>}
   */
  const blogFilter = ref('all')
  /** Remember page numbers independently without persisting private navigation.
   * @type {import('vue').Ref<Record<import('../types.js').Navigation,number>>}
   */
  const pages = ref({ task: 1, link: 1, article: 1 })
  /** Bound rendered cards while leaving search and topic choices workspace-wide.
   * @type {number}
   */
  const pageSize = 24
  /** Total pages for the active category, including its empty first page.
   * @type {import('vue').ComputedRef<number>}
   */
  const pageCount = computed(countPages)
  /** Clamp retained page numbers when refreshed content becomes shorter.
   * @type {import('vue').WritableComputedRef<number>}
   */
  const page = computed({
    /** Resolve the active category's available page.
     * @returns {number} One-based page number.
     */
    get() {
      return Math.min(pages.value[nav.value], pageCount.value)
    },
    /** Select only an available integer page.
     * @param {number} value Requested page.
     * @returns {void}
     */
    set(value) {
      if (Number.isFinite(value))
        pages.value[nav.value] = Math.max(1, Math.min(Math.trunc(value), pageCount.value))
    },
  })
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
  /** All semantic groups define task ordering before pagination.
   * @type {import('vue').ComputedRef<import('../types.js').RecordGroup[]>}
   */
  const groups = computed(groupRecords)
  /** Slice across group boundaries so no page exceeds the card limit.
   * @type {import('vue').ComputedRef<import('../types.js').RecordGroup[]>}
   */
  const pagedGroups = computed(pageGroups)
  /** Source choices remain discoverable independently of other active filters.
   * @type {import('vue').ComputedRef<string[]>}
   */
  const sources = computed(getSources)
  /** Topic choices stay local to the active category, independently of other filters.
   * @type {import('vue').ComputedRef<string[]>}
   */
  const tags = computed(getTags)
  /** Narrow-screen filter disclosure and tag-name search are category-local, not result constraints.
   * @type {import('vue').Ref<Record<import('../types.js').Navigation,import('../types.js').TagView>>}
   */
  const tagViews = ref({
    task: { expanded: false, query: '' },
    link: { expanded: false, query: '' },
    article: { expanded: false, query: '' },
  })
  /** Filter presentation survives list unmounts without browser persistence.
   * @type {import('vue').ComputedRef<import('../types.js').TagView>}
   */
  const tagView = computed(getTagView)
  /** Count unselected topics over the complete matching result, never just its page.
   * @type {import('vue').ComputedRef<import('../types.js').TagOption[]>}
   */
  const candidateTags = computed(countTags)
  /** Unsearched candidate count distinguishes exhausted combinations from a name-search miss.
   * @type {import('vue').ComputedRef<number>}
   */
  const tagCandidateCount = computed(countCandidates)
  /** Name search narrows only the displayed candidate options.
   * @type {import('vue').ComputedRef<import('../types.js').TagOption[]>}
   */
  const tagOptions = computed(searchTags)
  watch(taskFilter, resetTaskPage, { flush: 'sync' })
  watch(blogFilter, resetBlogPage, { flush: 'sync' })
  watch(resourceFilter, resetLinkPage, { flush: 'sync' })
  watch(pageCount, clampPage, { flush: 'sync' })

  /** Return changed task filters to their first result.
   * @returns {void}
   */
  function resetTaskPage() {
    pages.value.task = 1
  }
  /** Return changed publication filters to their first result.
   * @returns {void}
   */
  function resetBlogPage() {
    pages.value.article = 1
  }
  /** Return changed resource filters to their first result.
   * @returns {void}
   */
  function resetLinkPage() {
    pages.value.link = 1
  }
  /** Commit a shortened result range without resetting valid page context.
   * @returns {void}
   */
  function clampPage() {
    pages.value[nav.value] = page.value
  }
  /** Count bounded result pages after applying all filters.
   * @returns {number} At least one page, even when no records match.
   */
  function countPages() {
    return Math.max(1, Math.ceil(filtered.value.length / pageSize))
  }
  /** Preserve semantic task order when one page crosses several headings.
   * @returns {import('../types.js').RecordGroup[]} Nonempty groups on this page.
   */
  function pageGroups() {
    /** Remaining offset across the ordered groups.
     * @type {number}
     */
    let skip = (page.value - 1) * pageSize
    /** Remaining capacity is shared by every heading on this page.
     * @type {number}
     */
    let remaining = pageSize
    /** Only current-page cards are copied into the rendered groups.
     * @type {import('../types.js').RecordGroup[]}
     */
    const result = []
    for (/** One ordered due-date group or the unnamed article group.
     * @type {import('../types.js').RecordGroup}
     */ const group of groups.value) {
      if (skip >= group.records.length) {
        skip -= group.records.length
        continue
      }
      /** Slice only the cards that fit on the current page.
       * @type {import('../../shared.js').NoteRecord[]}
       */
      const records = group.records.slice(skip, skip + remaining)
      result.push({ name: group.name, records })
      remaining -= records.length
      skip = 0
      if (!remaining)
        break
    }
    return result
  }

  /** Bind a retrieval field to its active category without leaking between tabs.
   * @param {'query'|'source'|'start'|'end'} field Category-local field.
   * @returns {import('vue').WritableComputedRef<string>} Active filter binding.
   */
  function categoryFilter(field) {
    return computed({
      /** Read only the active category's saved value.
       * @returns {string} Current filter text.
       */
      get() {
        return filters.value[nav.value][field]
      },
      /** Preserve each category's retrieval context independently.
       * @param {string} value New filter text.
       * @returns {void}
       */
      set(value) {
        if (filters.value[nav.value][field] === value)
          return
        pages.value[nav.value] = 1
        filters.value[nav.value][field] = value
      },
    })
  }

  /** Resolve exact topics for the current category independently of the reader.
   * @returns {string[]} Current topic intersection.
   */
  function getSelectedTags() {
    return filters.value[nav.value].tags
  }
  /** Replace topic selection atomically and reset only its category's page.
   * @param {string[]} values Exact topic names.
   * @returns {void}
   */
  function setTags(values) {
    if (values.length === selectedTags.value.length && values.every((value, index) => value === selectedTags.value[index]))
      return
    pages.value[nav.value] = 1
    filters.value[nav.value].tags = values
  }
  /** Add or remove one topic without changing other retrieval constraints.
   * @param {string} value Existing topic.
   * @returns {void}
   */
  function toggleTag(value) {
    setTags(selectedTags.value.includes(value)
      ? selectedTags.value.filter(tag => tag !== value)
      : [...selectedTags.value, value])
  }
  /** Clear only the current category's topic selection.
   * @returns {void}
   */
  function clearTags() {
    setTags([])
  }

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
      [
        record => record.kind === 'task'
          ? (record.done
              ? record.completedAt || ''
              : record.due || '')
          : record.archivedAt || record.date,
        'desc',
      ],
      ['createdAt', 'desc'],
    ])
  }
  /** Search source and collected text while keeping task completion readonly.
   * @param {import('../../shared.js').NoteRecord} record Candidate record.
   * @returns {boolean} Whether every active filter matches.
   */
  function matches(record) {
    /** Searchable source text includes retained article content and topic tags.
     * @type {string}
     */
    const text
      = `${record.title}\n${record.content}\n${record.collectedTitle || ''}\n${record.collectedContent || ''}\n${record.description || ''}\n${record.siteName || ''}\n${record.author || ''}\n${record.url || ''}\n${record.resolvedUrl || ''}\n${record.tags.join(' ')}`.toLocaleLowerCase()
    /** Filter tasks by due/completion day, never by their discovery date.
     * @type {string}
     */
    const date = record.kind === 'task'
      ? (record.done
          ? record.completedAt || ''
          : record.due || '')
      : record.archivedAt || (isPublic || record.archivePath ? record.date : '')
    /** Snapshot includes eligible drafts; later edits retain their previous successful tags.
     * @type {boolean}
     */
    const draft = !record.archivePath
    return (
      inCategory(record)
      && selectedTags.value.every(tag => record.tags.includes(tag))
      && (nav.value !== 'article' || (blogFilter.value === 'all' || draft === (blogFilter.value === 'draft')))
      && (nav.value !== 'link' || !resourceFilter.value || (record.resourceType || 'unknown') === resourceFilter.value)
      && (!source.value || source.value === record.source)
      && (!dateStart.value || (!!date && localDay(date, zone.value) >= dateStart.value))
      && (!dateEnd.value || (!!date && localDay(date, zone.value) <= dateEnd.value))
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
    return XEUtils.uniq(records.value.filter(inCategory).map(recordSource)).sort()
  }
  /** Keep available topics discoverable across task states without mixing categories.
   * @returns {string[]} Unique category topics sorted with workspace collation.
   */
  function getTags() {
    return XEUtils.uniq(records.value.filter(inCategory).flatMap(recordTags))
      .sort(compareTags)
  }
  /** Extract existing tags without changing the public record.
   * @param {import('../../shared.js').NoteRecord} record File-backed record.
   * @returns {string[]} Source or model-assigned topics.
   */
  function recordTags(record) {
    return record.tags
  }
  /** Match the snapshot's Chinese topic ordering.
   * @param {string} left First topic.
   * @param {string} right Second topic.
   * @returns {number} Locale ordering.
   */
  function compareTags(left, right) {
    return left.localeCompare(right, 'zh-CN')
  }
  /** Read the active category's filter presentation without changing article constraints.
   * @returns {import('../types.js').TagView} In-memory disclosure and tag-name search.
   */
  function getTagView() {
    return tagViews.value[nav.value]
  }
  /** Count viable next topics under every active article constraint.
   * @returns {import('../types.js').TagOption[]} Unselected topics ordered by prospective count and name.
   */
  function countTags() {
    /** Duplicate source labels must not count a record twice.
     * @type {Map<string,number>} */
    const counts = new Map()
    for (/** Matching record already satisfies all current filters, including selected topics.
     * @type {import('../../shared.js').NoteRecord} */ const record of filtered.value) {
      for (/** Unique topic within this record.
       * @type {string} */ const name of new Set(record.tags)) {
        if (!selectedTags.value.includes(name))
          counts.set(name, (counts.get(name) || 0) + 1)
      }
    }
    return Array.from(counts, /** Present counted topics without modifying source tags.
     * @param {[string,number]} entry Topic name and record count.
     * @returns {import('../types.js').TagOption} Display option.
     */ ([name, count]) => ({ name, count })).sort(compareTagOptions)
  }
  /** Read candidate availability without applying the independent tag-name search.
   * @returns {number} Number of viable unselected topics.
   */
  function countCandidates() {
    return candidateTags.value.length
  }
  /** Break frequency ties with the same collation as other topic controls.
   * @param {import('../types.js').TagOption} left First topic.
   * @param {import('../types.js').TagOption} right Second topic.
   * @returns {number} Frequency-descending, name-ascending ordering.
   */
  function compareTagOptions(left, right) {
    return right.count - left.count || compareTags(left.name, right.name)
  }
  /** Search topic names without changing selected topics or the result page.
   * @returns {import('../types.js').TagOption[]} Matching candidate options.
   */
  function searchTags() {
    /** Case-insensitive substring shared by all displayed options.
     * @type {string} */
    const query = tagView.value.query.trim().toLocaleLowerCase()
    return candidateTags.value.filter(/** Match only the topic name, never article text.
     * @param {import('../types.js').TagOption} option Counted topic.
     * @returns {boolean} Whether its name contains the search text.
     */ option => option.name.toLocaleLowerCase().includes(query))
  }
  /** Keep source choices local to the active content category.
   * @param {import('../../shared.js').NoteRecord} record Candidate source record.
   * @returns {boolean} Whether this record belongs to the active category.
   */
  function inCategory(record) {
    return record.kind === nav.value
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
    /** Stable semantic task order, preserved across page boundaries.
     * @type {import('../types.js').RecordGroup[]}
     */
    const result = ['已逾期', '今天', '接下来', '待安排', '已完成'].map(emptyGroup)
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
    clearTags()
    source.value = ''
    dateStart.value = ''
    dateEnd.value = ''
    if (nav.value === 'link')
      resourceFilter.value = ''
  }
  /** Select an exact topic without changing any source content.
   * @param {string} value Existing record tag.
   * @returns {void}
   */
  function applyTag(value) {
    setTags(value ? [value] : [])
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
    selectedTags,
    source,
    taskFilter,
    blogFilter,
    resourceFilter,
    dateStart,
    dateEnd,
    selectedId,
    records,
    zone,
    today,
    selected,
    filtered,
    groups,
    pagedGroups,
    page,
    pageCount,
    sources,
    tags,
    tagView,
    tagOptions,
    tagCandidateCount,
    refresh,
    cancel,
    retry,
    clearFilters,
    applyTag,
    toggleTag,
    clearTags,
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
