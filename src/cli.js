import process from 'node:process'
import { createTagger } from './ai.js'
import { collectPublicArticle } from './collector.js'
import { readModelConfig, workspaceRoot } from './config.js'
import { Workspace } from './workspace.js'

/** Run the explicit organize command and report failures.
 * @returns {Promise<void>} Resolves after reporting the organize outcome and setting a failure exit status when needed.
 * @throws {Error} Rejects unsupported commands or configuration and workspace failures.
 */
async function main() {
  if (process.argv[2] !== 'organize')
    throw new Error('用法：pnpm organize')
  /** Complete model settings, or null so the explicit organize pass can report missing classification configuration.
 * @type {import('./shared.js').ModelConfig | null} */
  const model = readModelConfig()
  /** Content workspace wired with the configured classifier and guarded public-article collector.
 * @type {import('./workspace.js').Workspace} */
  const workspace = new Workspace(workspaceRoot(), {
    tagger: model
      ? createTagger(model)
      : undefined,
    collector: collectPublicArticle,
  })
  console.log('懒记 · 开始整理（仅处理新增或已修改的内容）')
  /** Completed organize counters and per-record failures printed by the explicit command.
 * @type {import('./shared.js').OrganizeReport} */
  const report = await workspace.organize()
  console.log(`已整理 ${report.organized} 条，未变化 ${report.skipped} 条，未完成 ${report.failed} 条。`)
  for (/** One failed record whose display title and safe message are reported to the terminal.
 * @type {{ id: string; title: string; message: string; }} */
    const error of report.errors) console.error(`✗ ${error.title}：${error.message}`)
  if (report.failed)
    process.exitCode = 1
}

main().catch(/** Report a top-level organize failure and mark the command unsuccessful.
 * @param {unknown} error Uncaught configuration, collection, or workspace failure.
 * @returns {void} Writes a safe terminal error and sets exitCode to one.
 */
  (error) => {
    console.error(error instanceof Error
      ? error.message
      : '整理失败')
    process.exitCode = 1
  },
)
