/** Searchable fields, never arbitrary object contents such as diagnostics or revisions.
 * @type {(keyof import('../shared.js').NoteRecord)[]}
 */
const fields = [
  'title', 'collectedTitle', 'category', 'tags', 'description', 'author', 'siteName',
  'url', 'resolvedUrl', 'resourceType', 'date', 'content', 'collectedContent', 'source',
]

/** One literal occurrence, retaining original case and offsets for highlighting.
 * @typedef {{text:string,index:number,match:string}} SearchMatch
 */

/** Search only caller-supplied projections, once per record in snapshot order. Static sites
 * must pass their published collection, not the local workspace. No DOM or storage access.
 * @template {Partial<import('../shared.js').NoteRecord>} T
 * @param {T[]} records Records available in the current view.
 * @param {string} query Literal keyword or phrase.
 * @returns {Array<SearchMatch & {record:T}>} First hit per matching record.
 */
export function searchRecords(records, query) {
  /** Trim the input, not the source text whose indices we return.
   * @type {string} */
  const keyword = query.trim()
  if (!keyword)
    return []
  /** A literal Unicode match avoids shifting offsets when case folding expands a character.
   * @type {RegExp} */
  const pattern = new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  /** Preserve input order without allocating copies of whole articles.
   * @type {Array<SearchMatch & {record:T}>} */
  const hits = []
  for (/** Visible local or published record.
   * @type {T} */ const record of records) {
    for (/** Allowed searchable property.
     * @type {keyof import('../shared.js').NoteRecord} */ const field of fields) {
      /** Render assigned topics together, leaving other metadata untouched.
       * @type {string|null|undefined} */
      const text = field === 'tags' ? record.tags?.join(' ') : record[field]
      if (!text)
        continue
      /** First exact span in the original source, not HTML.
       * @type {RegExpExecArray|null} */
      const found = pattern.exec(text)
      if (found) {
        hits.push({ record, text, index: found.index, match: found[0] })
        break
      }
    }
  }
  return hits
}

/** Extract bounded text nodes for a highlighted span. Insert as text, never innerHTML.
 * @param {SearchMatch} hit Literal occurrence returned by searchRecords.
 * @param {number} [context] Code units to show on either side, extended for surrogate pairs.
 * @returns {{before:string,match:string,after:string}} Original text around the occurrence.
 */
export function searchSnippet({ text, index, match }, context = 48) {
  /** Exclusive end of the matched span.
   * @type {number} */
  const end = index + match.length
  /** Avoid beginning on the low surrogate of an astral character.
   * @type {number} */
  let left = Math.max(0, index - context)
  /** Avoid ending between the two halves of an astral character.
   * @type {number} */
  let right = Math.min(text.length, end + context)
  if (left && /[\uDC00-\uDFFF]/.test(text[left]))
    left--
  if (right < text.length && /[\uDC00-\uDFFF]/.test(text[right]))
    right++
  return {
    before: (left ? '…' : '') + text.slice(left, index),
    match,
    after: text.slice(end, right) + (right < text.length ? '…' : ''),
  }
}
