import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'
import { defineStore } from 'pinia'
import { computed, ref, toRef, watch } from 'vue'
import XEUtils from 'xe-utils'
import { readWorkspace } from '../api/modules/workspace.api.js'
import { formatDay } from '../locale.js'
import { preferences } from '../preferences.js'
import { publication } from '../publication.js'
import { titleOf } from '../titles.js'
import { useErrors } from './errors.js'
import { useLocalView } from './local-view.js'

dayjs.extend(utc)
dayjs.extend(timezone)

/** Shared file-reading and filter state; no actions write content.
 * @type {import('pinia').SetupStoreDefinition<'workspace', import('../types.js').WorkspaceRefs>}
 */
const useWorkspace = defineStore('workspace', createWorkspace)

/** A filter reset never changes the live keyword, sort or view.
 * @returns {import('../types.js').ListFilters} Unrestricted drawer fields.
 */
function emptyFilters() {
  return { start: '', end: '', category: '', kind: '', period: '', tags: [], blog: 'all', resource: '' }
}

/** Each list owns its retrieval and pagination state across navigation.
 * @returns {{query:string,applied:import('../types.js').ListFilters,page:number,tagView:import('../types.js').TagView}} Initial list state.
 */
function listState() {
  return { query: '', applied: emptyFilters(), page: 1, tagView: { query: '' } }
}

/** Order by the complete slash-separated path so a directory stays contiguous.
 * @param {import('../../shared.js').NoteRecord} left First note.
 * @param {import('../../shared.js').NoteRecord} right Second note.
 * @returns {number} Case-sensitive path order, independent of authored titles.
 */
function comparePaths(left, right) {
  return left.source < right.source ? -1 : left.source > right.source ? 1 : 0
}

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
  const nav = ref('link')
  /** Only view and ordering preferences survive a browser reload.
   * @type {ReturnType<typeof useLocalView>} */
  const local = useLocalView()
  /** Category-local retrieval fields survive switching tabs.
   * @type {import('vue').Ref<Record<import('../types.js').Navigation,ReturnType<typeof listState>>>}
   */
  const filters = ref({
    link: listState(), article: listState(), note: listState(),
    categories: listState(), tags: listState(), archives: listState(),
  })
  /** Live keyword belongs to the list, not the drawer transaction.
   * @type {import('vue').WritableComputedRef<string>} */
  const query = computed({
    /** Read the active list's text search.
     * @returns {string} Current keyword.
     */
    get() {
      return filters.value[nav.value].query
    },
    /** Restart pagination only for an actual text change.
     * @param {string} value New keyword.
     * @returns {void}
     */
    set(value) {
      if (query.value !== value) {
        filters.value[nav.value].page = 1
        filters.value[nav.value].query = value
      }
    },
  })
  /** Exact topics combined with AND.
   * @type {import('vue').ComputedRef<string[]>} */
  const selectedTags = computed(getSelectedTags)
  /** Bookmark-only destination kind, even while another section is active.
   * @type {import('vue').WritableComputedRef<import('../types.js').ResourceFilter>} */
  const resourceFilter = categoryFilter('resource', 'link')
  /** Unapplied conditions cannot affect the list or reader.
   * @type {import('vue').Ref<import('../types.js').ListFilters|null>} */
  const filterDraft = ref(null)
  /** Name search narrows available tags but never the preview or committed results.
   * @type {import('vue').Ref<import('../types.js').TagView|null>} */
  const draftTagView = ref(null)
  /** An empty category covers every domain, including uncategorized records.
   * @type {import('vue').WritableComputedRef<string|null>} */
  const category = categoryFilter('category')
  /** Mixed lists can be narrowed to one record kind without inheriting another list's filters.
   * @type {import('vue').WritableComputedRef<import('../types.js').KindFilter>} */
  const kindFilter = categoryFilter('kind')
  /** Unlike retrieval changes, switching views must not reset the page.
   * @type {import('vue').WritableComputedRef<import('../types.js').ListView>} */
  const listView = computed({
    /** Read the active list's presentation.
     * @returns {import('../types.js').ListView} Current view.
     */
    get() {
      return local.views[nav.value] ?? (nav.value === 'note' ? 'tree' : nav.value === 'article' ? 'cards' : 'table')
    },
    /** Retain the choice through reader and category navigation.
     * @param {import('../types.js').ListView} view Selected presentation.
     * @returns {void}
     */
    set(view) {
      if (view === 'tree') {
        if (nav.value !== 'note')
          return
        local.sorts.note = 'path'
      }
      local.views[nav.value] = view
    },
  })
  /** Cards, tables and reader navigation share one order before pagination.
   * @type {import('vue').WritableComputedRef<import('../types.js').ListSort>} */
  const sort = computed({
    /** Directory traversal always requires contiguous paths.
     * @returns {import('../types.js').ListSort} Current ordering.
     */
    get() {
      if (listView.value === 'tree')
        return 'path'
      return local.sorts[nav.value] ?? (nav.value === 'note' ? 'path' : publication && nav.value === 'link' ? 'title-asc' : 'newest')
    },
    /** Leave the directory when a different order would split folders.
     * @param {import('../types.js').ListSort} value Selected order.
     * @returns {void}
     */
    set(value) {
      if (sort.value === value || (value === 'path' && nav.value !== 'note'))
        return
      filters.value[nav.value].page = 1
      if (listView.value === 'tree')
        listView.value = 'cards'
      local.sorts[nav.value] = value
    },
  })
  /** Keep explicit disclosure choices when the routed list remounts.
   * @type {import('vue').Ref<Set<string>>} */
  const closedFolders = ref(new Set())
  /** Inclusive category-local calendar boundaries.
   * @type {import('vue').WritableComputedRef<string>}
   */
  const dateStart = categoryFilter('start')
  /** Inclusive ending calendar boundary.
   * @type {import('vue').WritableComputedRef<string>}
   */
  const dateEnd = categoryFilter('end')
  /** Year and month prefixes intersect with any narrower date range.
   * @type {import('vue').WritableComputedRef<string>} */
  const period = categoryFilter('period')
  /** Blogs include all local drafts and archived material.
   * @type {import('vue').Ref<import('../types.js').BlogFilter>}
   */
  const blogFilter = categoryFilter('blog', 'article')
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
      return Math.min(filters.value[nav.value].page, pageCount.value)
    },
    /** Select only an available integer page.
     * @param {number} value Requested page.
     * @returns {void}
     */
    set(value) {
      if (Number.isFinite(value))
        filters.value[nav.value].page = Math.max(1, Math.min(Math.trunc(value), pageCount.value))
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
  /** Resolve calendar days once per snapshot, not for each date or tag change.
   * @type {import('vue').ComputedRef<Map<string,string>>} */
  const archiveDays = computed(indexDays)
  /** Browse existing years and months before applying the active constraints.
   * @type {import('vue').ComputedRef<string[]>} */
  const archivePeriods = computed(listPeriods)
  /** Live local calendar day for the date picker.
   * @type {import('vue').ComputedRef<string>}
   */
  const today = computed(getToday)
  /** Resolve selection against refreshed data instead of retaining a stale record object.
   * @type {import('vue').ComputedRef<import('../../shared.js').NoteRecord|undefined>}
   */
  const selected = computed(getSelected)
  /** Combined category, topic, date and text retrieval.
   * @type {import('vue').ComputedRef<import('../../shared.js').NoteRecord[]>}
   */
  const filtered = computed(filterRecords)
  /** Only the current page of the ordered result.
   * @type {import('vue').ComputedRef<import('../../shared.js').NoteRecord[]>}
   */
  const pagedRecords = computed(getPagedRecords)
  /** Only group the visible page; folder headings do not consume result slots.
   * @type {import('vue').ComputedRef<import('../types.js').NoteEntry[]>} */
  const noteTree = computed(groupNotes)
  /** Filter presentation survives list unmounts without browser persistence.
   * @type {import('vue').ComputedRef<import('../types.js').TagView>}
   */
  const tagView = computed(getTagView)
  /** Share unsorted draft matches between preview and candidate counts.
   * @type {import('vue').ComputedRef<import('../../shared.js').NoteRecord[]>} */
  const preview = computed(/** Evaluate only while the drawer is in use.
   * @returns {import('../../shared.js').NoteRecord[]} Matching documents before pagination.
   */ () => filterDraft.value ? matchingRecords(filterDraft.value) : filtered.value)
  /** Match count includes every page and the current live keyword.
   * @type {import('vue').ComputedRef<number>} */
  const previewCount = computed(/** Read the same set used for prospective tag counts.
   * @returns {number} Number of matching records.
   */ () => preview.value.length)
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
  watch(nav, cancelFilters, { flush: 'sync' })
  watch(pageCount, clampPage, { flush: 'sync' })

  /** Copy only drawer fields; in-place tag changes stay isolated until Apply.
   * @returns {void}
   */
  function beginFilters() {
    /** Current section's committed conditions.
     * @type {ReturnType<typeof listState>} */
    const list = filters.value[nav.value]
    filterDraft.value = { ...list.applied, tags: [...list.applied.tags] }
    draftTagView.value = { ...list.tagView }
  }
  /** Reset the draft, leaving the underlying page intact.
   * @returns {void}
   */
  function resetFilters() {
    filterDraft.value = emptyFilters()
    draftTagView.value = { query: '' }
  }
  /** Discard all uncommitted changes, including tag-name search.
   * @returns {void}
   */
  function cancelFilters() {
    filterDraft.value = null
    draftTagView.value = null
  }
  /** Commit every field together so pagination never sees an intermediate result.
   * @returns {void}
   */
  function applyFilters() {
    if (!filterDraft.value)
      return
    /** Only an actual change to retrieval criteria restarts pagination.
     * @type {ReturnType<typeof listState>} */
    const list = filters.value[nav.value]
    if (!XEUtils.isEqual(list.applied, filterDraft.value)) {
      list.page = 1
      list.applied = filterDraft.value
    }
    list.tagView = draftTagView.value
    cancelFilters()
  }
  /** Commit a shortened result range without resetting valid page context.
   * @returns {void}
   */
  function clampPage() {
    filters.value[nav.value].page = page.value
  }
  /** Count bounded result pages after applying all filters.
   * @returns {number} At least one page, even when no records match.
   */
  function countPages() {
    return Math.max(1, Math.ceil(filtered.value.length / pageSize))
  }
  /** Keep the same record order across page boundaries.
   * @returns {import('../../shared.js').NoteRecord[]} Records on the active page.
   */
  function getPagedRecords() {
    /** Zero-based offset into the ordered results.
     * @type {number}
     */
    const start = (page.value - 1) * pageSize
    return filtered.value.length <= pageSize ? filtered.value : filtered.value.slice(start, start + pageSize)
  }

  /** Group adjacent paths without using folder names as object keys.
   * @returns {import('../types.js').NoteEntry[]} Nested entries in the same order as the reader.
   */
  function groupNotes() {
    /** Top level is the contents of notes/, not a redundant root disclosure.
     * @type {import('../types.js').NoteEntry[]} */
    const entries = []
    for (/** Paths are sorted and already restricted to this page.
     * @type {import('../../shared.js').NoteRecord} */ const record of pagedRecords.value) {
      /** Preserve the filename even if the user assigned a different title.
       * @type {string[]} */
      const parts = record.source.split('/')
      /** Current folder's list of direct descendants.
       * @type {import('../types.js').NoteEntry[]} */
      let level = entries
      /** Distinguish identically named folders in different subtrees.
       * @type {string} */
      let path = parts[0]
      for (/** Skip the root and stop before the filename.
       * @type {number} */ let i = 1; i < parts.length - 1; i++) {
        path += `/${parts[i]}`
        if (level.at(-1)?.path !== path)
          level.push({ name: parts[i], path, children: [] })
        level = level.at(-1).children
      }
      level.push({ name: parts.at(-1), path: record.source, record })
    }
    return entries
  }

  /** Bind a retrieval field to its active category without leaking between tabs.
   * @template {keyof import('../types.js').ListFilters} K
   * @param {K} field Category-local field.
   * @param {import('../types.js').Navigation} [section] Section for type-specific constraints.
   * @returns {import('vue').WritableComputedRef<import('../types.js').ListFilters[K]>} Active filter binding.
   */
  function categoryFilter(field, section) {
    return computed({
      /** Read only the active category's saved value.
       * @returns {import('../types.js').ListFilters[K]} Current constraint.
       */
      get() {
        return filters.value[section ?? nav.value].applied[field]
      },
      /** Preserve each category's retrieval context independently.
       * @param {import('../types.js').ListFilters[K]} value New constraint.
       * @returns {void}
       */
      set(value) {
        /** Scope a type-specific filter to its own page.
         * @type {ReturnType<typeof listState>} */
        const list = filters.value[section ?? nav.value]
        if (list.applied[field] === value)
          return
        list.page = 1
        list.applied[field] = value
      },
    })
  }

  /** Resolve exact topics for the current category independently of the reader.
   * @returns {string[]} Current topic intersection.
   */
  function getSelectedTags() {
    return filters.value[nav.value].applied.tags
  }
  /** Replace topic selection atomically and reset only its category's page.
   * @param {string[]} values Exact topic names.
   * @returns {void}
   */
  function setTags(values) {
    if (values.length === selectedTags.value.length && values.every((value, index) => value === selectedTags.value[index]))
      return
    filters.value[nav.value].page = 1
    filters.value[nav.value].applied.tags = values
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
  /** Notes use their own calendar day; drafts and pending links have no archival date.
   * @returns {Map<string,string>} Local ISO days by record identity.
   */
  function indexDays() {
    /** Undated records must not match a year or date range.
     * @type {Map<string,string>} */
    const days = new Map()
    for (/** Current note or archived item.
     * @type {import('../../shared.js').NoteRecord} */ const record of records.value) {
      /** Preserve authored calendar days and convert instants in the workspace's zone.
       * @type {string} */
      const date = record.archivedAt || (record.kind === 'note' || record.archivePath ? record.date : '')
      if (date) {
        /** A malformed instant has no usable period.
         * @type {string} */
        const day = localDay(date, zone.value)
        if (day)
          days.set(record.id, day)
      }
    }
    return days
  }
  /** Group the newest months under a selectable whole-year entry.
   * @returns {string[]} Ordered ISO date prefixes.
   */
  function listPeriods() {
    /** Multiple documents in a month share one choice.
     * @type {Set<string>} */
    const months = new Set()
    for (/** Workspace-local day.
     * @type {string} */ const day of archiveDays.value.values())
      months.add(day.slice(0, 7))
    /** Place the whole year before its newest month.
     * @type {string[]} */
    const periods = []
    for (/** Descending ISO month.
     * @type {string} */ const month of [...months].sort().reverse()) {
      /** Prefix compared independently of the user's locale.
       * @type {string} */
      const year = month.slice(0, 4)
      if (!periods.at(-1)?.startsWith(year))
        periods.push(year)
      periods.push(month)
    }
    return periods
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
  /** Order before paginating so view switches and reader navigation agree.
   * @returns {import('../../shared.js').NoteRecord[]} Matching records in the selected list order.
   */
  function filterRecords() {
    /** Matching records are a fresh array; sorting never changes the snapshot.
     * @type {import('../../shared.js').NoteRecord[]} */
    const results = matchingRecords(filters.value[nav.value].applied)
    if (results.length < 2)
      return results
    if (sort.value === 'path')
      return results.sort(comparePaths)
    if (sort.value === 'title-asc' || sort.value === 'title-desc') {
      /** Natural ordering for numbered titles in the user's language.
       * @type {Intl.Collator} */
      const collator = new Intl.Collator(preferences.value?.language ?? 'zh-CN', { numeric: true })
      /** Keep records with identical titles in snapshot order.
       * @type {number} */
      const direction = sort.value === 'title-asc' ? 1 : -1
      return results.sort(/** Use the same display title as the card, table and reader.
       * @param {import('../../shared.js').NoteRecord} left First record.
       * @param {import('../../shared.js').NoteRecord} right Second record.
       * @returns {number} Locale-aware display order.
       */ (left, right) => direction * collator.compare(titleOf(left), titleOf(right)))
    }
    /** Explicit date sorts keep ties in snapshot order.
     * @type {number} */
    const direction = sort.value === 'oldest' ? 1 : -1
    /** Modification time is independent of first collection and archival.
     * @type {boolean} */
    const updated = sort.value === 'updated'
    /** Fall back to retained dates for records lacking a first-seen instant.
     * @param {import('../../shared.js').NoteRecord} record Matching record.
     * @returns {string} ISO instant or calendar date.
     */
    function recordDate(record) {
      return (updated && record.updatedAt) || record.createdAt || record.archivedAt || record.date || ''
    }
    return results.sort(/** Compare the selected ISO dates without mutating the snapshot.
     * @param {import('../../shared.js').NoteRecord} left First record.
     * @param {import('../../shared.js').NoteRecord} right Second record.
     * @returns {number} Date order in the selected direction.
     */ (left, right) => {
      /** First item's date in the selected column.
       * @type {string} */
      const a = recordDate(left)
      /** Second item's date in the selected column.
       * @type {string} */
      const b = recordDate(right)
      return a === b ? 0 : a < b ? -direction : direction
    })
  }
  /** Use identical retrieval semantics for the drawer preview and applied list.
   * @param {import('../types.js').ListFilters} conditions Committed or proposed constraints.
   * @returns {import('../../shared.js').NoteRecord[]} Complete matching set before sorting.
   */
  function matchingRecords(conditions) {
    /** Normalize the search once, not for every candidate.
     * @type {string}
     */
    const keyword = query.value.trim().toLocaleLowerCase()
    /** A direct list fixes its type; other sections default to all three.
     * @type {import('../types.js').KindFilter} */
    const kind = nav.value === 'article' || nav.value === 'link' || nav.value === 'note' ? nav.value : conditions.kind
    return records.value.filter(/** Apply the active retrieval constraints.
     * @param {import('../../shared.js').NoteRecord} record Candidate record.
     * @returns {boolean} Whether every active filter matches.
     */ record => (!kind || record.kind === kind) && matches(record, keyword, conditions))
  }
  /** Match metadata before reading source and collected text.
   * @param {import('../../shared.js').NoteRecord} record Candidate record.
   * @param {string} keyword Normalized keyword.
   * @param {import('../types.js').ListFilters} conditions Committed or proposed constraints.
   * @returns {boolean} Whether every active filter matches.
   */
  function matches(record, keyword, conditions) {
    if (conditions.category !== '' && (record.category ?? null) !== conditions.category)
      return false
    for (/** Exact matches combine with AND.
     * @type {string} */ const tag of conditions.tags) {
      if (!record.tags.includes(tag))
        return false
    }
    if (nav.value === 'article' && conditions.blog !== 'all' && conditions.blog !== (record.archivePath ? 'archived' : 'draft'))
      return false
    if (nav.value === 'link' && conditions.resource && (record.resourceType || 'unknown') !== conditions.resource)
      return false
    if (nav.value === 'archives' || conditions.start || conditions.end) {
      /** Both the calendar and the archive use the same workspace-local day.
       * @type {string|undefined} */
      const day = archiveDays.value.get(record.id)
      if (!day || !day.startsWith(conditions.period))
        return false
      if ((conditions.start && day < conditions.start) || (conditions.end && day > conditions.end))
        return false
    }
    if (!keyword)
      return true
    /** Searchable source text includes retained article content and topic tags.
     * @type {string}
     */
    const text
      = `${record.title}\n${record.content}\n${record.collectedTitle || ''}\n${record.collectedContent || ''}\n${record.description || ''}\n${record.siteName || ''}\n${record.author || ''}\n${record.url || ''}\n${record.resolvedUrl || ''}\n${record.tags.join(' ')}`.toLocaleLowerCase()
    return text.includes(keyword)
  }
  /** Order tied topics using the workspace language.
   * @param {string} left First topic.
   * @param {string} right Second topic.
   * @returns {number} Locale ordering.
   */
  function compareTags(left, right) {
    return left.localeCompare(right, preferences.value?.language ?? 'zh-CN')
  }
  /** Read the active category's filter presentation without changing article constraints.
   * @returns {import('../types.js').TagView} In-memory disclosure and tag-name search.
   */
  function getTagView() {
    return draftTagView.value ?? filters.value[nav.value].tagView
  }
  /** Count viable next topics under every active article constraint.
   * @returns {import('../types.js').TagOption[]} Unselected topics ordered by prospective count and name.
   */
  function countTags() {
    /** Duplicate source labels must not count a record twice.
     * @type {Map<string,number>} */
    const counts = new Map()
    /** Selected names are displayed separately from prospective additions.
     * @type {string[]} */
    const selected = filterDraft.value?.tags ?? selectedTags.value
    for (/** Matching record already satisfies all current filters, including selected topics.
     * @type {import('../../shared.js').NoteRecord} */ const record of preview.value) {
      for (/** Unique topic within this record.
       * @type {string} */ const name of new Set(record.tags)) {
        if (!selected.includes(name))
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
    if (!query)
      return candidateTags.value
    return candidateTags.value.filter(/** Match only the topic name, never article text.
     * @param {import('../types.js').TagOption} option Counted topic.
     * @returns {boolean} Whether its name contains the search text.
     */ option => option.name.toLocaleLowerCase().includes(query))
  }
  /** Share the current read and preserve existing data while a replacement loads.
   * @returns {Promise<void>} Completion of this read or the already active read.
   */
  function refresh() {
    // The exported snapshot is immutable and already present before the first route mounts.
    if (publication)
      return Promise.resolve()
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
    filters.value[nav.value] = listState()
  }
  /** Select an exact topic without changing any source content.
   * @param {string} value Existing record tag.
   * @returns {void}
   */
  function applyTag(value) {
    setTags(value ? [value] : [])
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
    category,
    kindFilter,
    selectedTags,
    blogFilter,
    resourceFilter,
    dateStart,
    dateEnd,
    period,
    archivePeriods,
    selectedId,
    records,
    zone,
    today,
    selected,
    filtered,
    pagedRecords,
    noteTree,
    listView,
    sort,
    closedFolders,
    page,
    pageCount,
    tagView,
    tagOptions,
    tagCandidateCount,
    filterDraft,
    previewCount,
    beginFilters,
    resetFilters,
    applyFilters,
    cancelFilters,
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
  /** Convert instants before formatting; explicit calendar days must not shift.
   * @type {string} */
  const day = localDay(value, zone)
  return day ? formatDay(day) : '日期未知'
}
export { useWorkspace }
