import { createHash } from 'node:crypto'
import { hasTagText } from './workspace.js'

/** @typedef {'--drafts'|'--missing'|'--outdated'} TagScope */
/** @typedef {{path:string,id:string,revision:string}} TagTarget */

/** Preview live Markdown, then classify only the explicitly confirmed revisions.
 * @param {import('./workspace.js').Workspace} workspace Selected local root.
 * @param {TagScope} scope One explicit group of documents.
 * @param {boolean} apply Whether to confirm the most recent preview of this scope.
 * @returns {Promise<import('./shared.js').OperationReport|null>} Per-file results, or a preview only.
 * @throws {Error} Refuses any scope that no longer matches its preview.
 */
export async function batchTag(workspace, scope, apply) {
  /** Keep no prose or model credentials in the review list.
   * @type {TagTarget[]} */
  const targets = []
  for (/** The archive, not its former draft, owns archived metadata.
   * @type {import('./shared.js').NoteRecord} */ const record of (await workspace.liveRecords()).records) {
    if (!record.sourceAvailable || (record.tagStatus === 'tagged' && (record.tags.length || record.tagsLocked)))
      continue
    if (scope === '--drafts') {
      if (record.archivePath || !record.source.startsWith('drafts/') || (record.tagsLocked && record.categoryLocked))
        continue
    }
    else if (record.tagsLocked || (scope === '--missing' ? record.tags.length : !record.tags.length)) {
      continue
    }
    if (!hasTagText(record))
      continue
    /** A previously indexed legacy root draft must not be resolved as a shorthand.
     * @type {string} */
    const path = record.archivePath ?? record.source
    targets.push({ path: path.includes('/') ? path : `./${path}`, id: record.id, revision: record.revision })
  }
  targets.sort(/** Stable order even for never-indexed documents whose timestamps change on every scan.
   * @param {TagTarget} a First document.
   * @param {TagTarget} b Second document.
   * @returns {number} Exact path ordering, independent of locale.
   */ (a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  /** Retain only a private fingerprint between commands, not document paths or content.
   * @type {string} */
  const receipt = `.lazynote/tag${scope}.sha256`
  /** Confirm identity as well as exact file revision and scope, not just a target count.
   * @type {string} */
  const digest = createHash('sha256').update(JSON.stringify([scope, targets])).digest('hex')
  // An empty review supersedes a previous nonempty one, but never initializes an empty directory.
  if (targets.length || await workspace.read(receipt) !== null) {
    await workspace.lock('write', /** Serialize confirmation and consume the preview before charging for any requests.
     * @returns {Promise<void>} At most one apply can use this review.
     */ async () => {
        if (!apply)
          return workspace.atomic(receipt, digest)
        if (await workspace.read(receipt) !== digest)
          throw new Error(`未预览或目标已变化，未发送。请运行 lazynote tag ${scope} 重新预览。`)
        await workspace.replaceSource(receipt, digest, null)
      })
  }
  for (/** List each path without disclosing its prose.
   * @type {TagTarget} */ const target of targets)
    console.log(`目标：${JSON.stringify(target.path)}`)
  console.log(`共 ${targets.length} 个文件，预计调用模型 ${targets.length} 次。`)
  if (!apply) {
    console.log(`仅预览，未发送。确认向默认模型发送并可能计费，请运行 lazynote tag ${scope} --apply。`)
    return null
  }
  /** Every successful file commits independently using the existing classifier and locks.
   * @type {import('./shared.js').OperationReport} */
  const report = workspace.report()
  for (/** Only the reviewed files may be classified.
   * @type {TagTarget} */ const target of targets) {
    /** Selection and locking may fail before the single-file workflow has a report.
     * @type {string} */
    let reason
    try {
      /** The single-file workflow owns history, source and index writes.
       * @type {import('./shared.js').OperationReport} */
      const result = await workspace.tag(target.path, target)
      if (!result.failed) {
        report.processed += result.processed
        report.skipped += result.skipped
        continue
      }
      reason = result.errors[0].message
    }
    catch (error) {
      reason = error instanceof Error ? error.message : '打标签失败'
    }
    /** Paths may contain spaces, quotes or shell substitutions derived from untrusted titles.
     * @type {string} */
    const quoted = `'${target.path.replaceAll('\'', '\'\\\'\'')}'`
    report.failed++
    report.errors.push({ id: target.id, title: JSON.stringify(target.path), message: `${reason}；单独重试：lazynote tag ${quoted}` })
  }
  return report
}
