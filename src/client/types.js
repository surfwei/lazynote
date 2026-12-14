/** @typedef {import('../shared.js').RecordKind|'categories'|'tags'|'archives'} Navigation */
/** @typedef {import('../shared.js').RecordKind|''} KindFilter */
/** @typedef {{name:string,path:string,children:NoteEntry[],record?:never}|{name:string,path:string,record:import('../shared.js').NoteRecord,children?:never}} NoteEntry */
/** @typedef {'all' | 'draft' | 'archived'} BlogFilter */
/** @typedef {'' | import('../shared.js').ResourceType} ResourceFilter */
/** @typedef {'tree'|'cards'|'table'} ListView */
/** @typedef {'newest'|'oldest'|'updated'|'title-asc'|'title-desc'|'path'} ListSort */
/** @typedef {{start:string,end:string,period:string,category:string|null,kind:KindFilter,tags:string[],blog:BlogFilter,resource:ResourceFilter}} ListFilters */
/** @typedef {{query:string}} TagView */
/** @typedef {{name:string,count:number}} TagOption */
/** @typedef {{label: string, icon: string}} KindInfo */
/** @typedef {'article'|'link'|'refresh'|'close'|'search'|'arrow'|'check'|'circle'|'top'|'calendar'|'previous'|'next'|'home'|'recent'|'note'|'categories'|'tags'|'settings'|'menu'|'filter'|'table'|'cards'|'tree'|'list'|'toc'|'focus'|'more'|'back'|'collapse'|'expand'} IconName */
/**
 * Reuse the backend envelope rather than maintaining a second response shape.
 * @template T
 * @typedef {import('../shared.js').ApiResponse<T>} ApiEnvelope
 */
/**
 * Shared reactive state returned by the workspace setup store.
 * @typedef {object} WorkspaceRefs
 * @property {import('vue').Ref<import('../shared.js').WorkspaceSnapshot|null>} snapshot Last successful file snapshot; retained during refresh and errors.
 * @property {import('vue').Ref<boolean>} loading Whether the current request is active.
 * @property {import('vue').Ref<string>} error Actionable failure for the current view.
 * @property {import('vue').Ref<string>} toast Shared error-center notification.
 * @property {import('vue').Ref<string>} notice Explanation when a selected source disappears.
 * @property {import('vue').Ref<number>} elapsed Seconds spent waiting for the current request.
 * @property {import('vue').Ref<Navigation>} nav Active library section.
 * @property {import('vue').WritableComputedRef<KindFilter>} kindFilter Optional content type in a mixed list.
 * @property {import('vue').WritableComputedRef<string|null>} category Exact primary category; null selects uncategorized and empty string matches all.
 * @property {import('vue').WritableComputedRef<string>} period Selected year or month, empty matches all periods.
 * @property {import('vue').ComputedRef<string[]>} archivePeriods Available workspace-local years and months, newest first.
 * @property {import('vue').Ref<string>} query Case-insensitive full-text search.
 * @property {import('vue').ComputedRef<string[]>} selectedTags Exact topics combined with AND.
 * @property {import('vue').Ref<BlogFilter>} blogFilter Blog publication status.
 * @property {import('vue').Ref<ResourceFilter>} resourceFilter Bookmark-only destination-kind filter; empty matches all kinds.
 * @property {import('vue').Ref<string>} dateStart Inclusive start date.
 * @property {import('vue').Ref<string>} dateEnd Inclusive end date.
 * @property {import('vue').Ref<string>} selectedId Record currently open for reading.
 * @property {import('vue').ComputedRef<import('../shared.js').NoteRecord[]>} records All available file-backed records.
 * @property {import('vue').ComputedRef<string>} zone Persistent workspace time zone.
 * @property {import('vue').ComputedRef<string>} today Current calendar date in the workspace zone.
 * @property {import('vue').ComputedRef<import('../shared.js').NoteRecord|undefined>} selected Current readable record.
 * @property {import('vue').ComputedRef<import('../shared.js').NoteRecord[]>} filtered Complete matching records in reading order before pagination.
 * @property {import('vue').WritableComputedRef<ListView>} listView Presentation of the active section, independent of retrieval.
 * @property {import('vue').WritableComputedRef<ListSort>} sort Current section's ordering.
 * @property {import('vue').Ref<ListFilters|null>} filterDraft Pending choices, only while filtering.
 * @property {import('vue').ComputedRef<number>} previewCount Matches after applying pending choices.
 * @property {()=>void} beginFilters Start from active choices.
 * @property {()=>void} resetFilters Clear draft choices only.
 * @property {()=>void} cancelFilters Discard changes.
 * @property {()=>void} applyFilters Commit draft to this section.
 * @property {import('vue').ComputedRef<NoteEntry[]>} noteTree Current page grouped by source directory.
 * @property {import('vue').Ref<Set<string>>} closedFolders Collapsed directory paths retained across reader navigation.
 * @property {import('vue').ComputedRef<import('../shared.js').NoteRecord[]>} pagedRecords Current-page records in result order.
 * @property {import('vue').WritableComputedRef<number>} page One-based category-local page number.
 * @property {import('vue').ComputedRef<number>} pageCount Number of matching pages, at least one.
 * @property {import('vue').ComputedRef<TagView>} tagView Current draft or committed tag-name search.
 * @property {import('vue').ComputedRef<TagOption[]>} tagOptions Name-matched unselected topics ordered by prospective AND result count and name.
 * @property {import('vue').ComputedRef<number>} tagCandidateCount Viable unselected topics before the independent name search.
 * @property {()=>Promise<void>} refresh Deduplicated file refresh preserving existing context.
 * @property {()=>void} cancel Abort silently and immediately release the current request.
 * @property {()=>Promise<void>} retry Cancel then start a fresh read.
 * @property {()=>void} clearFilters Reset text, topic, date and active bookmark-kind filters.
 * @property {(value:string)=>void} applyTag Replace topic selection with one exact topic without mutating content.
 * @property {(value:string)=>void} toggleTag Add or remove a topic without changing other filters.
 * @property {()=>void} clearTags Clear only the current category's topic selection.
 * @property {()=>void} updateClock Refresh the local-day reference without a network request.
 */
export {}
