import process from 'node:process'
import { createTagger } from './ai.js'
import { collectPublicArticle } from './collector.js'
import { readModelConfig, workspaceRoot } from './config.js'
import { Workspace } from './workspace.js'

/** Load network integrations only when the user explicitly requests tagging.
 * @returns {import('./shared.js').Services} Optional classifier and guarded public-article collector.
 * @throws {Error} Rejects invalid model settings for tagging, never for archival.
 */
function tagServices() {
  /** Complete model settings are deliberately never read by the archive command.
   * @type {import('./shared.js').ModelConfig|null}
   */
  const model = readModelConfig()
  return {
    tagger: model
      ? createTagger(model)
      : undefined,
    collector: collectPublicArticle,
  }
}

/** Execute exactly one requested operation without silently chaining tagging and archival.
 * @returns {Promise<void>} Reports progress and marks partial failures through the exit status.
 * @throws {Error} Rejects unsupported commands or operation startup failures.
 */
async function main() {
  /** Explicit operation from the package script, with no combined default command.
   * @type {string|undefined}
   */
  const command = process.argv[2]
  if (command !== 'tag' && command !== 'archive')
    throw new Error('用法：pnpm tag 或 pnpm archive')
  /** Archival receives no network services and does not require valid model configuration.
   * @type {Workspace}
   */
  const workspace = new Workspace(workspaceRoot(), command === 'tag'
    ? tagServices()
    : {})
  /** Human-readable operation name without implying completion of the other stage.
   * @type {string}
   */
  const label = command === 'tag'
    ? '打标签'
    : '归档'
  console.log(`懒记 · 开始${label}（仅处理需要更新的记录）`)
  /** Independent per-operation result; partial failures never masquerade as full success.
   * @type {import('./shared.js').OperationReport}
   */
  const report = command === 'tag'
    ? await workspace.tag()
    : await workspace.archive()
  console.log(`${label}完成 ${report.processed} 条，未变化 ${report.skipped} 条，未完成 ${report.failed} 条。`)
  for (/** Safe per-record failure details for the operation the user actually selected.
   * @type {{id:string,title:string,message:string}}
   */ const error of report.errors) console.error(`✗ ${error.title}：${error.message}`)
  if (report.failed)
    process.exitCode = 1
}

main().catch(/** Report command startup failures without exposing credentials.
 * @param {unknown} error Uncaught configuration or filesystem failure.
 * @returns {void} Writes the safe error and sets a failing exit status.
 */ (error) => {
    console.error(error instanceof Error
      ? error.message
      : '命令执行失败')
    process.exitCode = 1
  },
)
