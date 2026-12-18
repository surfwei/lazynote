#!/usr/bin/env bun

import process from 'node:process'
import { version } from './version.js'

/** Public commands keep source-specific processing explicit.
 * @type {string}
 */
const usage = `用法：lazynote <命令>

  init          补齐工作区，不覆盖已有配置
  sync          收藏网址、增量打标签、按年月归档并更新索引
  migrate [--apply] 预览旧版根目录文稿与配置；仅 --apply 备份后迁移
  link          保存 links.md 中的网址到 links/，尝试抓取公开信息和文章正文，不调用 AI
  tag 文件      为指定笔记或收藏重新生成标签，不归档
  archive       将笔记按创建日期、收藏按收藏日期移入各自的年月目录，不联网
  check         只读检查标签、重复内容、附件和索引
  taxonomy      查看规范标签、别名与转正门槛
  tags [pending|check]  查看标签引用与别名；pending 看候选，check 定位质量问题
  tags normalize [--apply [修订]]  预览确定别名与近义建议；仅应用确定别名
  tags rename 原词 新词 [--apply [修订]]  预览改名，保留原地址
  tags merge 原词 目标词 [--apply [修订]]  预览合并，保留目标地址及双方别名
  web [--port 端口] [--open]  启动或复用本机只读网页，默认从 4310 开始；--open 打开浏览器
  setting [--port 端口] [--open]  单独启动设置中心，默认从 4320 开始；请勿分享授权地址
  publish 仓库目录  按 config/publish.yml 排除私有内容后导出到独立 Git 仓库，不推送
  publish 仓库目录 --preview  只读预览新增、变更和撤下范围
  update        按安装来源升级 LazyNote 自身
  -v            显示当前版本（也支持 --version）

在内容目录中执行；可使用 LAZYNOTE_ROOT 指定内容目录。
文件可指定相对路径或唯一文件名，可省略 .md；重名时请指定路径。
sync 会将新增或正文变化的内容发送给模型。private: true 只禁止公开；ai: false 禁止 AI 处理。
使用 lazynote --help 查看帮助。`

/** Enable only the integrations that belong to an explicitly selected workflow.
 * @param {string} root Resolved content directory, including parent discovery for sync.
 * @param {string} command Validated command name.
 * @returns {Promise<import('./workspace.js').Workspace>} Workspace with lazy provider and collector as needed.
 */
async function commandWorkspace(root, command) {
  /** Load file handling only after argument validation.
   * @type {typeof import('./workspace.js')} */
  const { Workspace } = await import('./workspace.js')
  /** Resolve once, so a failed provider cannot silently change during a batch.
   * @type {Promise<import('./shared.js').Tagger>|undefined} */
  let selected
  /** Only an actual classification loads the provider adapter.
   * @returns {Promise<import('./shared.js').Tagger>} One configured classifier.
   */
  async function select() {
    /** Private credentials never appear in model diagnostics.
     * @type {[typeof import('./models.js'),typeof import('./ai.js')]} */
    const [{ readModelConfig }, { createTagger }] = await Promise.all([import('./models.js'), import('./ai.js')])
    /** Configuration is always relative to the workspace, not the CLI installation.
     * @type {import('./shared.js').ModelConfig|null} */
    const config = await readModelConfig(workspace)
    if (!config)
      throw new Error('模型 API 未配置，请检查工作区 config/models.yml 和 .env 中的密钥与模型名称')
    return createTagger(config)
  }
  /** Resolve the provider after permission and freshness checks, never during collection.
   * @param {import('./shared.js').TagInput} input Selected source.
   * @param {import('./shared.js').ClassificationOptions} [options] Dictionary and protections.
   * @returns {ReturnType<import('./shared.js').Tagger>} Validated result.
   */
  async function tagger(input, options) {
    selected ??= select()
    return (await selected)(input, options)
  }
  /** Only an actual public fetch needs the extraction stack.
   * @param {string} url New entry.
   * @param {Parameters<import('./shared.js').Collector>[1]} options Resource overrides.
   * @returns {ReturnType<import('./shared.js').Collector>} Public material.
   */
  async function collector(url, options) {
    return (await import('./collector.js')).collectPublicResource(url, options)
  }
  /** Use the same guarded file reader for the provider and content.
   * @type {import('./workspace.js').Workspace} */
  const workspace = new Workspace(root, {
    tagger: command === 'tag' || command === 'sync' ? tagger : undefined,
    collector: command === 'link' || command === 'sync' ? collector : undefined,
  })
  return workspace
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

/** Execute one explicit workflow with source removal owned by its successful archive.
 * @returns {Promise<void>} Reports progress and marks partial failures through the exit status.
 * @throws {Error} Rejects invalid arguments or operation startup failures.
 */
async function main() {
  /** Explicit user-selected command; an empty invocation inspects only the selected directory.
   * @type {string|undefined}
   */
  const command = process.argv[2]
  if (process.argv.length === 2) {
    /** Only sync may inspect parent directories.
     * @type {typeof import('./config.js')} */
    const { existingRoot } = await import('./config.js')
    /** A missing workspace is informational, never an implicit initialization request.
     * @type {string|null} */
    const root = await existingRoot()
    if (!root) {
      console.log('当前目录未找到工作区，请在目标目录运行 lazynote init，或使用 LAZYNOTE_ROOT 指定工作区。')
      console.log(usage)
      return
    }
    /** The overview neither configures services nor acquires write locks.
     * @type {[typeof import('./workspace.js'),typeof import('./sync.js')]} */
    const [{ Workspace }, { overview }] = await Promise.all([import('./workspace.js'), import('./sync.js')])
    console.log(await overview(new Workspace(root)))
    return
  }
  if (process.argv.length === 3 && (command === '--help' || command === '-h')) {
    console.log(usage)
    return
  }
  if (process.argv.length === 3 && (command === '-v' || command === '--version')) {
    console.log(version)
    return
  }
  if (command === 'sync') {
    if (process.argv.length !== 3)
      throw new Error(usage)
    /** No content command may run until an existing workspace has been selected.
     * @type {typeof import('./config.js')} */
    const { existingRoot } = await import('./config.js')
    /** The root of the nearest workspace also owns its model configuration.
     * @type {string|null} */
    const root = await existingRoot(true)
    if (!root)
      throw new Error('未找到工作区，请检查 LAZYNOTE_ROOT 或在目标目录运行 lazynote init。')
    /** Bind both intake and model selection to the resolved workspace.
     * @type {typeof import('./sync.js')} */
    const { sync } = await import('./sync.js')
    if (!await sync(await commandWorkspace(root, command)))
      process.exitCode = 1
    return
  }
  if (command === 'migrate') {
    if (process.argv.length !== 3 && !(process.argv.length === 4 && process.argv[3] === '--apply'))
      throw new Error(usage)
    /** No network or classification services participate in migration.
     * @type {[typeof import('./config.js'), typeof import('./workspace.js'), typeof import('./migration.js')]} */
    const [{ workspaceRoot }, { Workspace }, { migrate }] = await Promise.all([
      import('./config.js'), import('./workspace.js'), import('./migration.js'),
    ])
    console.log(await migrate(new Workspace(workspaceRoot()), process.argv[3] === '--apply'))
    return
  }
  if (command === 'check') {
    if (process.argv.length !== 3)
      throw new Error(usage)
    /** Check only the current workspace; no initialization, model or repair.
     * @type {[typeof import('./config.js'),typeof import('./workspace.js'),typeof import('./health.js')]} */
    const [{ workspaceRoot }, { Workspace }, { checkHealth }] = await Promise.all([
      import('./config.js'), import('./workspace.js'), import('./health.js'),
    ])
    /** Display evidence, never document bodies.
     * @type {Awaited<ReturnType<typeof checkHealth>>} */
    const { checked, issues } = await checkHealth(new Workspace(workspaceRoot()))
    for (/** Escape terminal control characters in user-authored paths and terms.
     * @type {import('./health.js').Issue} */ const issue of issues)
      console.log(`${issue.kind}：${JSON.stringify(issue.path)}　${JSON.stringify(issue.detail)}`)
    console.log(`已只读检查 ${checked} 条记录，发现 ${issues.length} 个问题。可在 lazynote setting 的“健康与历史”中预览索引修复。`)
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
  if (command === 'taxonomy') {
    if (process.argv.length !== 3)
      throw new Error(usage)
    /** No model or network integrations are needed to inspect the dictionary.
     * @type {[typeof import('./config.js'), typeof import('./workspace.js'), typeof import('./taxonomy.js')]} */
    const [{ workspaceRoot }, { Workspace }, { readTaxonomy, taxonomySummary }] = await Promise.all([
      import('./config.js'), import('./workspace.js'), import('./taxonomy.js'),
    ])
    console.log(taxonomySummary(await readTaxonomy(new Workspace(workspaceRoot()))))
    return
  }
  if (command === 'tags' && (file === 'normalize' || file === 'rename' || file === 'merge')) {
    /** Only dictionary edits take two explicit terms.
     * @type {number} */
    const end = file === 'normalize' ? 4 : 6
    /** Direct confirmation previews the current scope, or checks a previous revision.
     * @type {boolean} */
    const apply = process.argv[end] === '--apply'
    if (process.argv.length !== end && !(apply && (process.argv.length === end + 1 || process.argv.length === end + 2)))
      throw new Error(usage)
    if (end === 6 && (process.argv[4].startsWith('-') || process.argv[5].startsWith('-')))
      throw new Error(usage)
    /** Never pass options or additional operands as part of the target name.
     * @type {import('./tag-governance.js').TagRequest} */
    const request = file === 'normalize' ? { action: file } : { action: file, from: process.argv[4], to: process.argv[5] }
    /** Governance never initializes a workspace or contacts a model.
     * @type {[typeof import('./config.js'),typeof import('./workspace.js'),typeof import('./tag-governance.js')]} */
    const [{ workspaceRoot }, { Workspace }, { previewTagChanges, applyTagChanges, governanceSummary }] = await Promise.all([
      import('./config.js'), import('./workspace.js'), import('./tag-governance.js'),
    ])
    /** All reads and writes target only this explicitly selected workspace.
     * @type {Workspace} */
    const workspace = new Workspace(workspaceRoot())
    /** Match a supplied revision or bind explicit confirmation to a fresh preview.
     * @type {string|undefined} */
    let revision = process.argv[end + 1]
    if (revision === undefined) {
      /** Show the complete current scope before writing.
       * @type {import('./tag-governance.js').TagPreview} */
      const preview = await previewTagChanges(workspace, request)
      console.log(governanceSummary(preview))
      revision = preview.revision
    }
    if (apply)
      console.log(governanceSummary(await applyTagChanges(workspace, request, revision), true))
    return
  }
  if (command === 'tags') {
    if (process.argv.length !== 3 && !(process.argv.length === 4 && (file === 'pending' || file === 'check')))
      throw new Error(usage)
    /** Read the live workspace without running any collection or promotion workflow.
     * @type {[typeof import('./config.js'),typeof import('./workspace.js'),typeof import('./candidates.js')]} */
    const [{ workspaceRoot }, { Workspace }, { readTagReport, tagSummary }] = await Promise.all([
      import('./config.js'), import('./workspace.js'), import('./candidates.js'),
    ])
    console.log(tagSummary(await readTagReport(new Workspace(workspaceRoot())), file))
    return
  }
  if (command === 'tag') {
    if (process.argv.length !== 4 || !file || file.startsWith('-'))
      throw new Error(usage)
  }
  else if (command === 'publish') {
    if (!file || file.startsWith('-') || !(process.argv.length === 4 || (process.argv.length === 5 && process.argv[4] === '--preview')))
      throw new Error(usage)
  }
  else if (command === 'web' || command === 'setting') {
    /** Load frontend tooling only for the explicitly selected local service.
     * @type {typeof import('./server.js')}
     */
    const { start } = await import('./server.js')
    await start(command, process.argv.slice(3))
    return
  }
  else if (!['init', 'link', 'archive'].includes(command) || process.argv.length !== 3) {
    throw new Error(usage)
  }
  /** File operations use only the explicitly selected content root.
   * @type {typeof import('./config.js')} */
  const { workspaceRoot } = await import('./config.js')
  /** No provider or collector is enabled for local operations.
   * @type {import('./workspace.js').Workspace} */
  const workspace = await commandWorkspace(workspaceRoot(), command)
  if (command === 'publish' && file) {
    /** Load the static exporter only for the explicitly selected publication command.
     * @type {typeof import('./publication.js')}
     */
    const { publishSite, previewPublication } = await import('./publication.js')
    /** Read-only comparison never installs files or a workflow.
     * @type {boolean} */
    const preview = process.argv[4] === '--preview'
    /** Only the approved set and its diff are listed, never source bytes.
     * @type {Awaited<ReturnType<typeof previewPublication>>} */
    const result = await (preview ? previewPublication : publishSite)(workspace, file)
    for (/** Local privacy and permission notices.
     * @type {string} */ const warning of result.warnings)
      console.log(warning)
    for (/** Diff grouping for manual review.
     * @type {[string,string[]]} */ const [label, paths] of [['新增', result.added], ['变更', result.changed], ['撤下', result.removed]]) {
      for (/** An approved or formerly approved public entry.
       * @type {string} */ const path of paths)
        console.log(`${label}：${path}`)
    }
    console.log(`${preview ? '仅预览，未写入' : '已导出到'} ${file}：${result.notes} 篇笔记、${result.bookmarks} 条收藏。未提交或推送。`)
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
    archive: '年月归档',
  }
  /** Selected workflow label after argument validation.
   * @type {string}
   */
  const label = labels[command]
  console.log(`懒记 · 开始${label}`)
  /** Per-record failures yield a nonzero status while preserving failed sources.
   * @type {import('./shared.js').OperationReport}
   */
  let report
  switch (command) {
    case 'link':
      report = await workspace.link()
      break
    case 'tag':
      report = await workspace.tag(file)
      break
    default:
      report = await workspace.archive()
  }
  printReport(label, report)
  if (report.failed) {
    if (command === 'link')
      console.error('检查 links.md 中的待收藏网址，修复后运行 lazynote link 重试。')
    else if (command === 'archive')
      console.error('检查归档文件和标识，修复后运行 lazynote archive 重试。')
    process.exitCode = 1
  }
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
