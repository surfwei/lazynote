#!/usr/bin/env bun

import process from 'node:process'
import { version } from './version.js'

/** Public commands keep source-specific processing explicit.
 * @type {string}
 */
const usage = `用法：lazynote <命令>

  init          补齐待办、收藏与 GitHub Pages 工作流，不覆盖已有内容
  todo          整理和归档待办；配置 Habitica 后双向同步
  todo --watch  立即同步，随后在前台每轮间隔 60 秒
  todo --resolve 本地UUID --prefer local|habitica  处理指定待办冲突
  link [--retry] 收藏资源；--retry 仅补全已收藏项的元数据、正文或标签
  link --refresh 文件.md  为指定已收藏文章重新获取正文，不调用 AI
  tag 文件.md   为指定原稿或已归档文章生成标签，不归档
  blog 文件.md  归档根目录博客，成功后移走原稿，不调用 AI
  archive       仅刷新已归档文章的本地正文和标签
  web           启动本机只读网页
  publish 仓库目录  仅导出明确选中的内容到单独的 Git 仓库，不推送
  update        按安装来源升级 LazyNote 自身
  -v            显示当前版本（也支持 --version）

在内容目录中执行；可使用 LAZYNOTE_ROOT 指定内容目录。
使用 lazynote --help 查看帮助。`

/** Load integrations while reporting invalid model settings at the per-input failure boundary.
 * @param {'tag'|'link'} command Selected operation and its configuration strictness.
 * @returns {Promise<import('./shared.js').Services>} Classifier and guarded public resource collector.
 * @throws {Error} Rejects invalid model settings only for the strict tag command.
 */
async function tagServices(command) {
  /** Read model configuration only for explicit enrichment operations.
   * @type {typeof import('./config.js')} */
  const { readModelConfig, modelConfigPath } = await import('./config.js')
  /** Invalid settings fail each attempted new bookmark without discarding its input.
   * @type {unknown} */
  let failure = null
  /** Public inspection may run, but a new bookmark still requires successful tagging.
   * @type {import('./shared.js').ModelConfig|null} */
  let model = null
  try {
    model = readModelConfig()
  }
  catch (error) {
    if (command === 'tag')
      throw error
    failure = error
  }
  /** These adapters remain unloaded for informational and local-only commands.
   * @type {[typeof import('./ai.js'), typeof import('./collector.js')]} */
  const [{ createTagger }, { collectPublicResource }] = await Promise.all([import('./ai.js'), import('./collector.js')])
  /** Classifier is required for new bookmarks; existing successful tags remain reusable.
   * @type {import('./shared.js').Tagger|undefined} */
  let tagger = model
    ? createTagger(model)
    : undefined
  if (failure) {
    /** Report the user-project configuration without exposing its secret values.
     * @returns {Promise<never>} Rejects tagging before any new bookmark is published.
     */
    tagger = async () => {
      /** Safe diagnostic text without configuration values.
       * @type {string} */
      const reason = failure instanceof Error
        ? failure.message
        : '配置不可用'
      throw new Error(`模型配置无效，请检查 ${modelConfigPath()}：${reason}`)
    }
  }
  return {
    tagger,
    collector: collectPublicResource,
  }
}

/** Print the result of one completed operation.
 * @param {string} label Workflow name.
 * @param {import('./shared.js').OperationReport} report Counts and per-record failures.
 * @returns {void} Writes the same result format for every workflow.
 */
function printReport(label, report) {
  console.log(`${label}完成 ${report.processed} 条，未变化 ${report.skipped} 条，未完成 ${report.failed} 条。`)
  for (/** Safe per-record failure details for the selected workflow.
   * @type {{id:string,title:string,message:string}}
   */ const error of report.errors) console.error(`✗ ${error.title}：${error.message}`)
}

/** Synchronize on demand or in a single foreground loop, independent of AI.
 * @param {import('./workspace.js').Workspace} workspace Selected content workspace.
 * @param {boolean} watch Whether to wait for subsequent passes.
 * @param {{id:string,prefer:'local'|'habitica'}} [resolution] Conflict decision for a single task.
 * @returns {Promise<void>} Reports each pass and exits on interrupt or after one pass.
 * @throws {Error} Rejects missing credentials and single-pass startup failures.
 */
async function sync(workspace, watch, resolution) {
  /** Account ID from the environment or the invocation-directory dotenv configuration.
   * @type {string|undefined}
   */
  const userId = process.env.HABITICA_USER_ID?.trim()
  /** API token from the same configuration source as the other CLI settings.
   * @type {string|undefined}
   */
  const apiToken = process.env.HABITICA_API_TOKEN?.trim()
  if (!userId && !apiToken && !watch && !resolution) {
    console.log('懒记 · 开始待办整理')
    /** Offline archive results use the same reporting as the other commands.
     * @type {import('./shared.js').OperationReport}
     */
    const report = await workspace.todo()
    printReport('待办整理', report)
    if (report.failed)
      process.exitCode = 1
    return
  }
  if (!userId || !apiToken)
    throw new Error('Habitica 同步需要 HABITICA_USER_ID 和 HABITICA_API_TOKEN（环境变量或调用目录 .env）')

  /** Load the adapter only for explicit synchronization.
   * @type {typeof import('./habitica.js')}
   */
  const { createHabiticaClient } = await import('./habitica.js')
  /** The promise timer can be interrupted without leaving an active handle.
   * @type {typeof import('node:timers/promises')}
   */
  const { setTimeout: delay } = await import('node:timers/promises')
  /** Stop waiting immediately, but allow active synchronization to release its lock.
   * @type {AbortController}
   */
  const stop = new AbortController()
  /** Handle the first Ctrl+C gracefully; a second uses the default signal action.
   * @returns {void} Stops scheduling passes and sets the conventional interrupt status.
   */
  function interrupt() {
    stop.abort()
    process.exitCode = 130
  }
  if (watch)
    process.once('SIGINT', interrupt)
  try {
    while (!stop.signal.aborted) {
      console.log('懒记 · 开始Habitica 同步')
      try {
        /** Use the workspace timezone, reread for every pass.
         * @type {import('./shared.js').State}
         */
        const { timeZone } = await workspace.state()
        /** A pass runs to completion before the next delay is scheduled.
         * @type {import('./shared.js').OperationReport}
         */
        const report = await workspace.syncTodos(createHabiticaClient({ userId, apiToken, timeZone }), resolution)
        printReport('Habitica 同步', report)
        if (!watch && report.failed)
          process.exitCode = 1
      }
      catch (error) {
        if (!watch)
          throw error
        console.error(error instanceof Error ? error.message : 'Habitica 同步失败')
      }
      if (!watch || stop.signal.aborted)
        break
      try {
        await delay(60_000, undefined, { signal: stop.signal })
      }
      catch (error) {
        if (!stop.signal.aborted)
          throw error
      }
    }
  }
  finally {
    if (watch)
      process.off('SIGINT', interrupt)
  }
}

/** Execute one explicit workflow with source removal owned by its successful archive.
 * @returns {Promise<void>} Reports progress and marks partial failures through the exit status.
 * @throws {Error} Rejects invalid arguments or operation startup failures.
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
  /** Single path or option for commands accepting arguments.
   * @type {string|undefined}
   */
  const file = process.argv[3]
  /** Explicit network-only body upgrade, independent from tag model configuration.
   * @type {boolean} */
  const refresh = command === 'link' && file === '--refresh'
  /** The refresh flag accepts exactly one non-option Markdown archive path.
   * @type {string|undefined} */
  const refreshFile = refresh ? process.argv[4] : undefined
  /** Watch is valid only as the sole sync option.
   * @type {boolean}
   */
  const watch = command === 'todo' && process.argv.length === 4 && file === '--watch'
  /** Explicit conflict resolution, scoped to one local task UUID.
   * @type {{id:string,prefer:'local'|'habitica'}|undefined}
   */
  let resolution
  if (command === 'tag' || command === 'blog') {
    if (process.argv.length !== 4 || !file || file.startsWith('-') || !/\.md$/i.test(file))
      throw new Error(usage)
  }
  else if (command === 'publish') {
    if (process.argv.length !== 4 || !file || file.startsWith('-'))
      throw new Error(usage)
  }
  else if (command === 'link') {
    if (refresh) {
      if (process.argv.length !== 5 || !refreshFile || refreshFile.startsWith('-') || !/\.md$/i.test(refreshFile))
        throw new Error(usage)
    }
    else if (process.argv.length !== 3 && !(process.argv.length === 4 && file === '--retry')) {
      throw new Error(usage)
    }
  }
  else if (command === 'todo') {
    if (process.argv.length !== 3 && !watch) {
      /** The only accepted remaining form is --resolve UUID --prefer SIDE.
       * @type {string[]}
       */
      const [, id, preferFlag, prefer] = process.argv.slice(3)
      if (process.argv.length !== 7 || file !== '--resolve'
        || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id ?? '')
        || preferFlag !== '--prefer' || (prefer !== 'local' && prefer !== 'habitica')) {
        throw new Error(usage)
      }
      resolution = { id: id.toLowerCase(), prefer }
    }
  }
  else if (process.argv.length !== 3 || ![
    'init',
    'link',
    'archive',
    'web',
  ].includes(command || '')) {
    throw new Error(usage)
  }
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
  /** Load only the public collector for body refetch; never import AI or read model settings.
   * @type {import('./shared.js').Services} */
  const services = refresh
    ? { collector: (await import('./collector.js')).collectPublicResource }
    : command === 'tag' || command === 'link'
      ? await tagServices(command)
      : {}
  /** Archival receives no network services and does not require valid model configuration.
   * @type {Workspace}
   */
  const workspace = new Workspace(workspaceRoot(), services)
  if (command === 'publish' && file) {
    /** Load the static exporter only for the explicitly selected publication command.
     * @type {typeof import('./publication.js')}
     */
    const { publishSite } = await import('./publication.js')
    /** Counts reflect the local export only; nothing has been pushed or deployed.
     * @type {{articles:number,bookmarks:number,directory:string}}
     */
    const result = await publishSite(workspace, file)
    console.log(`已导出到 ${result.directory}：${result.articles} 篇博客、${result.bookmarks} 条收藏。请预览并审查后自行提交与推送。`)
    return
  }
  if (command === 'todo') {
    await sync(workspace, watch, resolution)
    return
  }
  if (command === 'init') {
    /** Initialization reports each existing or newly created entry without replacing it.
     * @type {{created:string[],existing:string[]}}
     */
    const result = await workspace.initialize()
    for (/** Newly created template or internal directory.
     * @type {string} */ const path of result.created)
      console.log(`已创建：${path}`)
    for (/** Existing template or internal directory left untouched.
     * @type {string} */ const path of result.existing)
      console.log(`已存在，未覆盖：${path}`)
    return
  }
  /** Human-readable workflow names do not imply unrelated processing.
   * @type {Record<string,string>}
   */
  const labels = {
    link: '链接收藏',
    tag: '打标签',
    blog: '博客归档',
    archive: '归档刷新',
  }
  /** Selected workflow label after argument validation.
   * @type {string}
   */
  const label = refresh ? '正文重新获取' : labels[command]
  console.log(`懒记 · 开始${label}`)
  /** Per-record failures yield a nonzero status while preserving failed sources.
   * @type {import('./shared.js').OperationReport}
   */
  let report
  switch (command) {
    case 'link':
      report = refresh
        ? await workspace.refreshLink(refreshFile)
        : await workspace.link({ retry: file === '--retry' })
      break
    case 'tag':
      report = await workspace.tag(file)
      break
    case 'blog':
      report = await workspace.blog(file)
      break
    default:
      report = await workspace.archive()
  }
  printReport(label, report)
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
