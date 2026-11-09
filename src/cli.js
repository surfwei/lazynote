#!/usr/bin/env bun

import process from 'node:process'
import { version } from './version.js'

/** Discoverable commands never run a stage implicitly or combine side effects.
 * @type {string}
 */
const usage = `用法：lazynote <命令>

  init     初始化内容目录，不覆盖已有文件
  web      启动本机只读网页
  tag      获取所需公开正文并生成主题标签
  archive  仅使用本地内容按日期归档
  update   按安装来源升级 LazyNote 自身
  -v       显示当前版本（也支持 --version）

在内容目录中执行；可使用 LAZYNOTE_ROOT 指定内容目录。
使用 lazynote --help 查看帮助。`

/** Load network integrations only when the user explicitly requests tagging.
 * @returns {Promise<import('./shared.js').Services>} Optional classifier and guarded public-article collector.
 * @throws {Error} Rejects invalid model settings for tagging, never for archival.
 */
async function tagServices() {
  /** Model settings are loaded only by the explicit tag command.
   * @type {typeof import('./config.js')}
   */
  const { readModelConfig } = await import('./config.js')
  /** Complete model settings are deliberately never read by the archive command.
   * @type {import('./shared.js').ModelConfig|null}
   */
  const model = readModelConfig()
  /** Network adapters are not imported by informational or self-update commands.
   * @type {[typeof import('./ai.js'), typeof import('./collector.js')]}
   */
  const [{ createTagger }, { collectPublicArticle }] = await Promise.all([import('./ai.js'), import('./collector.js')])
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
  /** Explicit user-selected command; an empty invocation shows help without initializing files.
   * @type {string|undefined}
   */
  const command = process.argv[2]
  if (process.argv.length === 2 || (process.argv.length === 3 && (command === '--help' || command === '-h'))) {
    console.log(usage)
    return
  }
  if (process.argv.length === 3 && (command === '-v' || command === '--version')) {
    console.log(version)
    return
  }
  if (process.argv.length === 3 && command === 'update') {
    /** Keep installation updates isolated from content and model integrations.
     * @type {typeof import('./updater.js')}
     */
    const { update } = await import('./updater.js')
    await update()
    return
  }
  if (process.argv.length !== 3 || (command !== 'init' && command !== 'web' && command !== 'tag' && command !== 'archive'))
    throw new Error(usage)
  if (command === 'web') {
    /** Load frontend tooling only for web, leaving tag and archive independent from the web server.
     * @type {typeof import('./server.js')}
     */
    const { start } = await import('./server.js')
    await start()
    return
  }
  /** File operations initialize only after an explicit content operation was selected.
   * @type {[typeof import('./config.js'), typeof import('./workspace.js')]}
   */
  const [{ workspaceRoot }, { Workspace }] = await Promise.all([import('./config.js'), import('./workspace.js')])
  /** Archival receives no network services and does not require valid model configuration.
   * @type {Workspace}
   */
  const workspace = new Workspace(workspaceRoot(), command === 'tag'
    ? await tagServices()
    : {})
  if (command === 'init') {
    await workspace.initialize()
    console.log(`初始化完成：${workspace.root}`)
    console.log('入口：inbox.md、tasks.md、articles/inbox/')
    return
  }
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
