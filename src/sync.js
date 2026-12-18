import { promoteTags } from './candidates.js'

/** Keep authored paths, labels and errors on one terminal line.
 * @param {string} value Untrusted workspace string.
 * @returns {string} Printable text without terminal controls.
 */
function printable(value) {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, '�')
}

/** Count live files and outstanding work without consuming inbox entries or reading credentials.
 * @param {import('./workspace.js').Workspace} workspace Selected existing root.
 * @returns {Promise<string>} Local overview and common next steps.
 */
export async function overview(workspace) {
  /** Count each actionable line, including malformed entries that need repair.
   * @type {string} */
  const inbox = await workspace.read('links.md') ?? ''
  /** Match the line-oriented intake contract without retaining an array of URL strings.
   * @type {RegExp} */
  const line = /\S[^\n]*/g
  /** Bookmark retention, public extraction and tag freshness are independent.
   * @type {{pending:number,saved:number,notes:number,incomplete:number,outdated:number}} */
  const counts = { pending: 0, saved: 0, notes: 0, incomplete: 0, outdated: 0 }
  while (line.test(inbox))
    counts.pending++
  for (/** Read live manual edits without persisting refreshed material.
   * @type {import('./shared.js').NoteRecord} */ const record of (await workspace.liveRecords()).records) {
    if (record.kind === 'link') {
      counts.saved++
      if (record.metadataStatus !== 'saved' || (record.resourceType === 'article' && record.collectionStatus !== 'saved'))
        counts.incomplete++
    }
    else {
      counts.notes++
    }
    if (record.tagStatus !== 'tagged' && !record.tagsLocked)
      counts.outdated++
  }
  return [
    `懒记 · 工作区概览：${printable(workspace.root)}`,
    `待收藏 ${counts.pending} 条，已收藏 ${counts.saved} 条`,
    `笔记 ${counts.notes} 篇，收藏抓取不完整 ${counts.incomplete} 条，标签待更新 ${counts.outdated} 条`,
    '',
    'lazynote sync  统一整理（含增量 AI 打标签）    lazynote archive  离线按年月归档',
    'lazynote link  收藏 links.md 中的网址    lazynote tag 文件  重新生成标签',
    'lazynote web  只读浏览    lazynote --help  查看全部命令',
  ].join('\n')
}

/** Run independent stages, preserving every successful commit across partial failures.
 * @param {import('./workspace.js').Workspace} workspace Resolved root with lazy public intake services.
 * @returns {Promise<boolean>} Whether every requested stage completed successfully.
 */
export async function sync(workspace) {
  console.log(`懒记 · 统一整理：${printable(workspace.root)}`)
  /** No failure can be erased by a later success.
   * @type {boolean} */
  let success = true
  /** Each stage owns its lock and may fail before producing a per-record report.
   * @template {import('./shared.js').OperationReport} Report
   * @param {string} label Terminal label.
   * @param {Promise<Report>} operation One independent workflow.
   * @param {(report:Report)=>string} summary Stage-specific completed actions.
   * @param {string} recovery Correction before retry.
   * @returns {Promise<void>} Report the outcome without losing later stages.
   */
  async function stage(label, operation, summary, recovery) {
    /** Failure to start is distinct from individual item failures.
     * @type {Report} */
    let report
    try {
      report = await operation
    }
    catch (error) {
      success = false
      console.error(`✗ ${label}失败：${printable(error instanceof Error ? error.message : '操作失败')}`)
      console.error(`${recovery}；修复后运行 lazynote sync 重试。`)
      return
    }
    console.log(`${label}：${summary(report)}，跳过 ${report.skipped} 条，失败 ${report.failed} 条。`)
    if (!report.failed)
      return
    success = false
    for (/** Record path or source line with the reason it could not be processed.
     * @type {{id:string,title:string,message:string}} */ const error of report.errors)
      console.error(`✗ ${printable(error.title)}：${printable(error.message)}`)
    console.error(`${recovery}；修复后运行 lazynote sync 重试。`)
  }

  await stage('待收藏', workspace.link(), report => `新增 ${report.processed} 条`, '检查 links.md 中的待收藏网址')
  await stage('增量打标签', workspace.autoTag(), report => `更新 ${report.processed} 条`, '检查模型配置和文件，可用 lazynote tag 文件 单独重新生成')
  await stage('年月归档', workspace.archive(), report => `处理 ${report.processed} 条`, '检查笔记、收藏和归档目录，可用 lazynote archive 单独归档')
  // Count live sources first so the document index captures the final, promoted dictionary.
  await stage('标签引用', promoteTags(workspace), report =>
    `${report.references} 次，转正 ${report.processed} 个${report.promoted.length ? `：${report.promoted.join('、')}` : ''}`, '检查 config/taxonomy.yml 和记录来源')
  /** Distinguish new records and removals from moves and in-place updates.
   * @type {{added:number,removed:number}} */
  const changes = { added: 0, removed: 0 }
  await stage('索引更新', workspace.syncDocuments(changes), report =>
    `新增 ${changes.added} 条，更新 ${report.processed - changes.added - changes.removed} 条，移除 ${changes.removed} 条`, '检查笔记和收藏的来源文件与标识')
  return success
}
