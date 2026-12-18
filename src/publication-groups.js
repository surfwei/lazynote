import { createHash } from 'node:crypto'
import { taxonomyIndex, termKey } from './taxonomy.js'

/** @typedef {import('./publication-records.js').PublicRecord} PublicRecord */
/** @typedef {{name:string,href:string,records:PublicRecord[],slug?:string}} Group */
/** @typedef {Map<string, Group>} Groups */

/** Build navigable collections strictly from the public projection, never a dictionary dump.
 * @param {PublicRecord[]} records Approved reader entries.
 * @param {import('./taxonomy.js').Taxonomy} taxonomy Validated canonical names and addresses.
 * @returns {{tags:Groups,archives:Groups,note:PublicRecord[],link:PublicRecord[]}} Visible groups only.
 */
export function publicGroups(records, taxonomy) {
  /** Lookups are used only for terms that appear in the published set.
   * @type {import('./taxonomy.js').TaxonomyIndex} */
  const index = taxonomyIndex(taxonomy)
  /** Preserve a single copy of each reader entry across lists.
   * @type {{tags:Groups,archives:Groups,note:PublicRecord[],link:PublicRecord[]}} */
  const groups = { tags: new Map(), archives: new Map(), note: [], link: [] }
  /** Candidate names cannot claim canonical paths or SEO settings.
   * @param {string} name Canonical display name or authored candidate.
   * @param {PublicRecord} record Approved member.
   * @returns {void} Records exactly one membership per public entry.
   */
  function addTag(name, record) {
    /** Case variants of a candidate belong together.
     * @type {string} */
    const key = termKey(name)
    if (!groups.tags.has(key)) {
      /** Only explicit formal addresses can receive a topic override.
       * @type {string|undefined} */
      const slug = index.tags.get(key)?.slug
      /** A separate namespace avoids collisions even if a future slug matches the hash.
       * @type {string} */
      const segment = slug ?? `pending/${createHash('sha256').update(key).digest('hex')}`
      groups.tags.set(key, { name, slug, href: `tags/${segment}/`, records: [] })
    }
    /** Repeated aliases or candidate spellings do not inflate public counts.
     * @type {PublicRecord[]} */
    const list = groups.tags.get(key).records
    if (list.at(-1) !== record)
      list.push(record)
  }
  for (/** No draft, bookmark body or private record participates in this pass.
   * @type {PublicRecord} */ const record of records) {
    groups[record.kind].push(record)
    for (/** Only authored or resolved terms used by this record.
     * @type {string} */ const tag of record.tags)
      addTag(tag, record)
    /** Bookmarks intentionally have no archive date.
     * @type {RegExpMatchArray|null} */
    const date = record.date.match(/^(\d{4})-(0[1-9]|1[0-2])-\d{2}$/)
    if (date) {
      /** Use existing local date fields, not timezone conversions or file modification times.
       * @type {string} */
      const month = `${date[1]}/${date[2]}`
      if (!groups.archives.has(month))
        groups.archives.set(month, { name: `${date[1]} 年 ${date[2]} 月`, href: `archives/${month}/`, records: [] })
      groups.archives.get(month).records.push(record)
    }
  }
  return groups
}
