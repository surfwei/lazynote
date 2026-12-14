import { parseDocument } from 'yaml'
import { taxonomyIndex, termKey, validateTaxonomy } from './taxonomy.js'

/** @typedef {{name:string,status:'formal'|'pending'|'disabled',slug:string|null,aliases:string[],count:number,sources:string[],issues:string[]}} TagUsage */
/** @typedef {{threshold:number,tags:TagUsage[]}} TagReport */
/** @typedef {import('./shared.js').OperationReport & {promoted:string[],references:number}} PromotionReport */

/** Exclude control sequences and punctuation-only labels from the dictionary.
 * @param {string} name Authored topic.
 * @returns {boolean} Whether the topic can form a single-line entry and a readable address.
 */
export function validName(name) {
  return !/[\p{Cc}\p{Cf}]/u.test(name) && /[\p{L}\p{N}]/u.test(name)
}

/** Identify weak topics without filtering them out of the author's files or search.
 * @param {string} name Display spelling.
 * @returns {string[]} Suggestions for manual review.
 */
function qualityIssues(name) {
  if (!validName(name))
    return ['低质量：含控制符或缺少有效文字']
  if (/^(?:笔记|文章|教程|指南|个人记录|知识|技术|其他|其它|杂项|未分类)$/u.test(name))
    return ['低质量：主题过于宽泛']
  if (/^\d{4}[-/.年]\d{1,2}(?:[-/.月]\d{1,2}日?)?$/.test(name))
    return ['低质量：疑似日期']
  if (/[/\\]|\.md$/i.test(name))
    return ['低质量：疑似路径、网址或文件名']
  if (/^.{25}/u.test(name))
    return ['低质量：超过 24 个字符']
  return []
}

/** Count distinct live records, not occurrences in the front matter or earlier revisions.
 * @param {import('./shared.js').NoteRecord[]} records Current workspace snapshot, one record per identity.
 * @param {import('./taxonomy.js').Taxonomy} taxonomy Validated dictionary for this snapshot.
 * @returns {TagReport} Canonical terms including unused entries, candidates and disabled words in use.
 */
export function countTags(records, taxonomy) {
  /** Resolve explicit aliases without guessing at similar words.
   * @type {Map<string,import('./taxonomy.js').Term>} */
  const names = taxonomyIndex(taxonomy).tags
  /** Blocked topics are still visible in reports, never in pending lists.
   * @type {Set<string>} */
  const disabled = new Set(taxonomy.disabled.map(termKey))
  /** One counter per normalized concept.
   * @type {Map<string,TagUsage>} */
  const usage = new Map()
  for (/** Include configured tags even before their first reference.
   * @type {import('./taxonomy.js').Term} */ const term of taxonomy.tags)
    usage.set(termKey(term.name), { ...term, status: 'formal', count: 0, sources: [], issues: qualityIssues(term.name) })
  for (/** Ignore unavailable archives retained only in the local index.
   * @type {import('./shared.js').NoteRecord} */ const record of records) {
    if (!record.sourceAvailable)
      continue
    /** A single record can spell one topic in several ways.
     * @type {Set<string>} */
    const seen = new Set()
    for (/** An authored tag or its canonical spelling.
     * @type {string} */ const name of record.tags) {
      /** Only aliases declared in the dictionary can change a term's identity.
       * @type {string} */
      const key = termKey(names.get(termKey(name))?.name ?? name)
      if (seen.has(key))
        continue
      seen.add(key)
      /** Keep the first observed spelling of an unregistered term.
       * @type {TagUsage|undefined} */
      let row = usage.get(key)
      if (!row) {
        row = { name, status: disabled.has(key) ? 'disabled' : 'pending', slug: null, aliases: [], count: 0, sources: [], issues: qualityIssues(name) }
        if (row.status === 'disabled')
          row.issues.push('禁用词')
        usage.set(key, row)
      }
      row.count++
      row.sources.push(record.archivePath ?? record.source)
    }
  }
  for (/** Highlight unused terms without demoting them.
   * @type {TagUsage} */ const row of usage.values()) {
    if (!row.count)
      row.issues.push('未使用')
  }
  return {
    threshold: taxonomy.threshold,
    tags: [...usage.values()].sort(/** Put the most common topics first.
     * @param {TagUsage} a Left topic.
     * @param {TagUsage} b Right topic.
     * @returns {number} Descending count, then display name.
     */ (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN')),
  }
}

/** Read the same report for the CLI and settings without writing a cache.
 * @param {import('./workspace.js').Workspace} workspace Selected local workspace.
 * @returns {Promise<TagReport>} Live usage of each term.
 */
export async function readTagReport(workspace) {
  /** Counts and alias resolution must use the same taxonomy revision.
   * @type {Awaited<ReturnType<import('./workspace.js').Workspace['liveRecords']>>} */
  const { records, taxonomy } = await workspace.liveRecords()
  return countTags(records, taxonomy)
}

/** Reserve a path once, disambiguating technical names such as C, C++ and C#.
 * @param {string} name New canonical name.
 * @param {Set<string>} reserved Slugs of existing entries and earlier promotions.
 * @returns {string} New stable slug.
 */
export function reserveSlug(name, reserved) {
  /** Use only letter and number runs, including non-Latin scripts.
   * @type {string} */
  const base = termKey(name).match(/[\p{L}\p{N}]+/gu).join('-')
  /** Suffix collisions rather than overwriting a different term.
   * @type {string} */
  let slug = base
  for (/** The unsuffixed name represents the first spelling.
   * @type {number} */ let i = 2; reserved.has(slug); i++)
    slug = `${base}-${i}`
  reserved.add(slug)
  return slug
}

/** Promote eligible concepts as one revision of the dictionary, never rewriting a source.
 * @param {import('./workspace.js').Workspace} workspace Local workspace, not already locked.
 * @returns {Promise<PromotionReport>} Newly registered names and sync counters.
 */
export async function promoteTags(workspace) {
  return workspace.lock('write', /** Recount under the same lock as the dictionary update.
   * @returns {Promise<PromotionReport>} Completed promotion stage.
   */ async () => {
    /** Capture the revision before scanning so an editor's concurrent change takes precedence.
     * @type {string} */
    const path = 'config/taxonomy.yml'
    /** Before migration the dictionary can be absent.
     * @type {string|null} */
    const original = await workspace.read(path)
    /** Recount current records rather than incrementing a persistent counter.
     * @type {TagReport} */
    const { tags, threshold } = await readTagReport(workspace)
    /** Include the promoted names for the sync summary.
     * @type {PromotionReport} */
    const report = { ...workspace.report(), promoted: [], references: 0 }
    /** The configured namespace and newly assigned slugs must remain disjoint.
     * @type {Set<string>} */
    const reserved = new Set()
    for (/** Neither disabled spellings nor existing entries can be promoted.
     * @type {TagUsage} */ const tag of tags) {
      report.references += tag.count
      if (tag.slug)
        reserved.add(termKey(tag.slug))
      if (tag.status === 'pending' && tag.count >= threshold && validName(tag.name))
        report.promoted.push(tag.name)
      else
        report.skipped++
    }
    if (!report.promoted.length)
      return report
    /** Preserve comments, descriptions, category order and explicit aliases.
     * @type {import('yaml').Document} */
    const document = parseDocument(original ?? '{}')
    if (!document.has('tags'))
      document.set('tags', document.createNode([]))
    for (/** New entries start with no inferred synonyms.
     * @type {string} */ const name of report.promoted)
      document.addIn(['tags'], document.createNode({ name, slug: reserveSlug(name, reserved), aliases: [] }))
    validateTaxonomy(document.toJS({ maxAliasCount: 0 }))
    if (original === null)
      await workspace.exclusive(path, document.toString())
    else {
      await workspace.preserve('taxonomy', original)
      await workspace.replaceSource(path, original, document.toString())
    }
    report.processed = report.promoted.length
    return report
  })
}

/** Show counts without promoting anything during inspection.
 * @param {TagReport} report Current usage and threshold.
 * @param {string} [mode] Optional subcommand.
 * @returns {string} Plain text for the terminal.
 */
export function tagSummary(report, mode) {
  /** Dictionary state is independent of the current number of references.
   * @type {Record<TagUsage['status'],string>} */
  const labels = { formal: '正式', pending: '候选', disabled: '禁用' }
  /** Show the active policy even if no terms are in use.
   * @type {string[]} */
  const lines = [mode === 'check' ? '标签质量检查' : `${mode === 'pending' ? '候选标签' : '标签引用'} · 转正门槛：${report.threshold} 条不同记录`]
  for (/** One canonical concept per line.
   * @type {TagUsage} */ const tag of report.tags) {
    if (mode === 'check') {
      if (tag.issues.length)
        lines.push(`${tag.name}：${tag.issues.join('、')} · ${tag.sources.join('、') || 'config/taxonomy.yml'}`)
      continue
    }
    if (mode === 'pending' && tag.status !== 'pending')
      continue
    lines.push(`${labels[tag.status]} · ${tag.name}：${tag.count} 条${tag.aliases.length ? ` · 别名：${tag.aliases.join('、')}` : ''}`)
  }
  if (lines.length === 1)
    lines.push(mode === 'check' ? '未发现标签质量问题。' : '暂无标签。')
  return lines.map(/** Never execute terminal controls from an authored label or source path.
   * @param {string} line One complete report row.
   * @returns {string} Plain printable text.
   */ line => line.replace(/[\p{Cc}\p{Cf}]/gu, '�')).join('\n')
}
