/** @typedef {'all' | import('../shared.js').RecordKind} Navigation */
/** @typedef {'open' | 'done' | 'all'} TaskFilter */
/** @typedef {{name: string, records: import('../shared.js').NoteRecord[]}} RecordGroup */
/** @typedef {{name: string, records: import('../shared.js').NoteRecord[], heading: boolean}} CardRow */
/** @typedef {{label: string, icon: string}} KindInfo */
/** @typedef {'note'|'article'|'link'|'task'|'refresh'|'close'|'search'|'folder'|'arrow'|'check'|'circle'|'top'} IconName */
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
 * @property {import('vue').Ref<Navigation>} nav Active content type.
 * @property {import('vue').Ref<string>} query Case-insensitive full-text search.
 * @property {import('vue').Ref<string>} tag Exact topic filter.
 * @property {import('vue').Ref<string>} source Exact source path filter.
 * @property {import('vue').Ref<TaskFilter>} taskFilter Task completion filter, never a content mutation.
 * @property {import('vue').Ref<string>} selectedId Record currently open for reading.
 * @property {import('vue').ComputedRef<import('../shared.js').NoteRecord[]>} records All available file-backed records.
 * @property {import('vue').ComputedRef<string>} zone Persistent workspace time zone.
 * @property {import('vue').ComputedRef<string>} today Current calendar date in the workspace zone.
 * @property {import('vue').ComputedRef<import('../shared.js').NoteRecord|undefined>} selected Current readable record.
 * @property {import('vue').ComputedRef<import('../shared.js').NoteRecord[]>} filtered Matching records, newest first.
 * @property {import('vue').ComputedRef<RecordGroup[]>} groups Task-aware card groups.
 * @property {import('vue').ComputedRef<string[]>} sources Sorted available source paths.
 * @property {()=>Promise<void>} refresh Deduplicated file refresh preserving existing context.
 * @property {()=>void} cancel Abort silently and immediately release the current request.
 * @property {()=>Promise<void>} retry Cancel then start a fresh read.
 * @property {()=>void} clearFilters Reset text, topic and source filters.
 * @property {(value:string)=>void} applyTag Close reading and filter by topic.
 * @property {()=>void} updateClock Refresh the local-day reference without a network request.
 */
export {}
