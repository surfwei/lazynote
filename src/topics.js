/** Only canonical metadata from the caller's visible collection participates in discovery.
 * @typedef {Pick<import('./shared.js').NoteRecord, 'id'|'kind'|'tags'> & {category?:string|null}} TopicRecord
 */

/** Keep the first occurrence of each identity in the caller's preferred order.
 * @template {TopicRecord} T
 * @param {Iterable<T>} records Visible collection, newest first for local reading.
 * @returns {Generator<T>} Iterator of distinct records.
 */
function* distinct(records) {
  /** A duplicate record cannot supply another vote for any topic.
   * @type {Set<string>} */
  const seen = new Set()
  for (/** Candidate record.
   * @type {T} */ const record of records) {
    if (!seen.has(record.id)) {
      seen.add(record.id)
      yield record
    }
  }
}

/** Count each topic once per record across all content kinds.
 * @param {TopicRecord[]} records Visible collection, independent of active filters.
 * @returns {{name:string,count:number}[]} Topics ordered by use, then name.
 */
export function frequentTopics(records) {
  /** Reference counts keyed by canonical tag.
   * @type {Map<string,number>} */
  const counts = new Map()
  for (/** One distinct identity.
   * @type {TopicRecord} */ const record of distinct(records)) {
    for (/** One vote for the topic.
     * @type {string} */ const tag of new Set(record.tags))
      counts.set(tag, (counts.get(tag) || 0) + 1)
  }
  return Array.from(counts, ([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
}

/** Preserve the caller's order within each content kind and skip empty sections.
 * @template {TopicRecord} T
 * @param {T[]} records Ordered records.
 * @returns {{kind:TopicRecord['kind'],records:T[]}[]} Sections in reading order.
 */
export function groupRecords(records) {
  /** Per-kind buckets, in the same order on a topic and in its recommendations.
   * @type {Record<TopicRecord['kind'],T[]>} */
  const buckets = { article: [], note: [], link: [] }
  for (/** One result.
   * @type {T} */ const record of records)
    buckets[record.kind].push(record)
  return Object.entries(buckets).filter(([, items]) => items.length)
    .map(([kind, items]) => ({ kind, records: items }))
}

/** Find a topic's exact matches and other topics connected by records or categories.
 * @template {TopicRecord} T
 * @param {T[]} records Only records visible in the current workspace or public collection.
 * @param {string} tag Canonical topic label.
 * @returns {{groups:ReturnType<typeof groupRecords<T>>,related:string[]}} Records by kind, and other topics in relevance order.
 */
export function topicArchive(records, tag) {
  /** Distinct records, in snapshot order.
   * @type {T[]} */
  const matches = []
  /** Missing categories do not establish a relationship.
   * @type {Set<string>} */
  const categories = new Set()
  for (/** Only exact labels count as topic members.
   * @type {T} */ const record of distinct(records)) {
    if (record.tags.includes(tag)) {
      matches.push(record)
      if (record.category)
        categories.add(record.category)
    }
  }
  if (!matches.length)
    return { groups: [], related: [] }

  /** A shared record outweighs even a very common category.
   * @type {Map<string,number>} */
  const scores = new Map()
  for (/** Less direct neighbors must share a real category.
   * @type {T} */ const record of distinct(records)) {
    /** One point per record in a shared category, plus a stronger co-occurrence vote.
     * @type {number} */
    const weight = Number(categories.has(record.category)) + (record.tags.includes(tag) ? records.length + 1 : 0)
    if (!weight)
      continue
    for (/** Omit the current topic and duplicate mentions.
     * @type {string} */ const name of new Set(record.tags)) {
      if (name !== tag)
        scores.set(name, (scores.get(name) || 0) + weight)
    }
  }
  return {
    groups: groupRecords(matches),
    related: [...scores.keys()].sort((a, b) => scores.get(b) - scores.get(a) || a.localeCompare(b, 'zh-CN')),
  }
}

/** Rank visible records by shared topics, then shared category, preserving input order on ties.
 * @template {TopicRecord} T
 * @param {T[]} records Only records visible to the reader.
 * @param {TopicRecord} current Open record.
 * @returns {ReturnType<typeof groupRecords<T>>} Recommendations grouped by kind.
 */
export function relatedRecords(records, current) {
  if (!current.category && !current.tags.length)
    return []
  /** Count each overlap once even if a label repeats on either record.
   * @type {Set<string>} */
  const tags = new Set(current.tags)
  /** Compute similarity once per candidate, outside the sort comparator.
   * @type {Map<T,number>} */
  const scores = new Map()
  for (/** Distinct candidate.
   * @type {T} */ const record of distinct(records)) {
    if (record.id === current.id)
      continue
    /** A shared category is weaker evidence than a shared topic.
     * @type {number} */
    let score = current.category && record.category === current.category ? 1 : 0
    for (/** One topic shared with the open record.
     * @type {string} */ const tag of tags) {
      if (record.tags.includes(tag))
        score += 2
    }
    if (score)
      scores.set(record, score)
  }
  return groupRecords([...scores.keys()].sort((a, b) => scores.get(b) - scores.get(a)))
}

/** Apply one 24-card window across all sections without flattening the collection.
 * @template {TopicRecord} T
 * @param {ReturnType<typeof groupRecords<T>>} sections Full topic groups.
 * @param {number} requested One-based page from the route.
 * @returns {{page:number,pageCount:number,total:number,groups:typeof sections}} Available page and its visible groups.
 */
export function topicPage(sections, requested) {
  /** Count before slicing so a kind boundary cannot shorten a page.
   * @type {number} */
  const total = sections.reduce((sum, section) => sum + section.records.length, 0)
  /** Even a missing topic has a first page.
   * @type {number} */
  const pageCount = Math.max(1, Math.ceil(total / 24))
  /** Refresh can shrink the archive while a record is being read.
   * @type {number} */
  const page = Number.isInteger(requested) ? Math.max(1, Math.min(pageCount, requested)) : 1
  if (pageCount === 1)
    return { page, pageCount, total, groups: sections }
  /** Only groups intersecting this page get a heading.
   * @type {typeof sections} */
  const groups = []
  /** Window start relative to the beginning of each successive group.
   * @type {number} */
  let start = (page - 1) * 24
  for (/** One ordered section.
   * @type {typeof sections[number]} */ const section of sections) {
    if (start < section.records.length)
      groups.push({ kind: section.kind, records: section.records.slice(Math.max(0, start), start + 24) })
    start -= section.records.length
    if (start <= -24)
      break
  }
  return { page, pageCount, total, groups }
}
