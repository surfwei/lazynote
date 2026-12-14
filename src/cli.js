#!/usr/bin/env bun

import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import process from 'node:process'
import { version } from './version.js'

/** Public commands keep source-specific processing explicit.
 * @type {string}
 */
const usage = `用法：lazynote <命令>

  init [--template] 补齐工作区；--template 为新词典添加基础分类，不覆盖已有配置
  sync          从最近工作区整理待收藏网址、归档、笔记、草稿及标签引用
  migrate [--apply] 预览旧草稿与配置；仅 --apply 备份后迁移
  add [url] [--now]  记录网址，省略网址时读取剪贴板；--now 仅立即整理此条
  link [--retry] 收藏资源；--retry 仅补全已收藏项的元数据、正文或标签
  link --refresh 文件  为指定已收藏文章重新获取正文，不调用 AI
  tag 文件      为指定笔记、草稿或已归档文章生成标签，不归档
  tag --drafts|--missing|--outdated [--apply]  预览草稿、缺失或过期标签；确认后加 --apply 执行
  blog 文件 [--tag]  归档草稿或复制笔记；仅 --tag 先打标签，成功后才移走草稿
  archive       仅刷新已归档文章的本地正文和标签
  check         只读检查分类、标签、重复内容、附件和索引
  taxonomy      查看主分类、规范标签、别名与转正门槛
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
使用 lazynote --help 查看帮助。`

/** Read the system clipboard only for an explicit URL-less add command.
 * @returns {string} Plain text to validate as a single URL.
 * @throws {Error} Offers direct entry without printing clipboard bytes or subprocess output.
 */
function clipboardText() {
  /** Invoke the system reader directly, without passing any input through a shell.
   * @type {string[]} */
  const [reader, ...args] = process.platform === 'darwin'
    ? ['pbpaste']
    : process.platform === 'win32'
      ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Clipboard -Raw']
      : process.env.WAYLAND_DISPLAY
        ? ['wl-paste', '--no-newline']
        : ['xclip', '-selection', 'clipboard', '-out']
  /** Bound clipboard size and waiting time if the desktop session is inaccessible.
   * @type {import('node:child_process').SpawnSyncReturns<string>} */
  const result = spawnSync(reader, args, { encoding: 'utf8', timeout: 3000, maxBuffer: 64 * 1024 })
  if (result.error || result.status !== 0 || !result.stdout.trim())
    throw new Error(`剪贴板为空或无法读取（${reader}），请直接使用 lazynote add <url>`)
  return result.stdout
}

/** Resolve model settings only when an eligible file or resource needs generation.
 * @param {'tag'|'link'} command Whether public collection is also permitted.
 * @param {string} [root] Resolved sync root when invoked from a nested directory.
 * @returns {Promise<import('./shared.js').Services>} Lazy provider, plus the collector for intake only.
 */
async function tagServices(command, root) {
  /** Bind the provider to this command's workspace without touching unrelated content.
   * @type {[typeof import('./workspace.js'),typeof import('./config.js')]} */
  const [{ Workspace }, { workspaceRoot }] = await Promise.all([import('./workspace.js'), import('./config.js')])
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
    const config = await readModelConfig(new Workspace(root ?? workspaceRoot()))
    if (!config)
      throw new Error('模型 API 未配置，请检查工作区 config/models.yml 和 .env 中的密钥与模型名称')
    return createTagger(config)
  }
  return {
    tagger: /** Forward only the selected text and its classification policy.
     * @param {import('./shared.js').TagInput} input Selected source.
     * @param {import('./shared.js').ClassificationOptions} [options] Dictionary and protections.
     * @returns {ReturnType<import('./shared.js').Tagger>} Validated result.
     */ async (input, options) => {
        selected ??= select()
        return (await selected)(input, options)
      },
    collector: command === 'link'
      ? /** Only an actual public fetch needs the extraction stack.
         * @param {string} url New entry or selected incomplete bookmark.
         * @param {Parameters<import('./shared.js').Collector>[1]} options Resource overrides.
         * @returns {ReturnType<import('./shared.js').Collector>} Public material.
         */ async (url, options) => (await import('./collector.js')).collectPublicResource(url, options)
      : undefined,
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
     * @type {[typeof import('./config.js'),typeof import('./workspace.js')]} */
    const [{ existingRoot }, { Workspace }] = await Promise.all([import('./config.js'), import('./workspace.js')])
    /** The root of the nearest workspace also owns its model configuration.
     * @type {string|null} */
    const root = await existingRoot(true)
    if (!root)
      throw new Error('未找到工作区，请检查 LAZYNOTE_ROOT 或在目标目录运行 lazynote init。')
    /** Bind both intake and model selection to the resolved workspace.
     * @type {typeof import('./sync.js')} */
    const { sync } = await import('./sync.js')
    if (!await sync(new Workspace(root, await tagServices('link', root))))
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
  /** Explicit network-only body upgrade, independent from tag model configuration.
   * @type {boolean} */
  const refresh = command === 'link' && file === '--refresh'
  /** The refresh flag accepts exactly one non-option Markdown archive path.
   * @type {string|undefined} */
  const refreshFile = refresh ? process.argv[4] : undefined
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
  if (command === 'add') {
    /** Immediate collection is opt-in, with or without a URL argument.
     * @type {boolean} */
    const now = process.argv.at(-1) === '--now'
    /** Exclude the optional trailing flag before deciding whether to access the clipboard.
     * @type {number} */
    const positional = process.argv.length - (now ? 4 : 3)
    if (positional > 1 || (positional === 1 && file.startsWith('-')))
      throw new Error(usage)
    /** Ordinary capture does not require model settings.
     * @type {[typeof import('./config.js'), typeof import('./workspace.js')]} */
    const [{ workspaceRoot }, { Workspace }] = await Promise.all([import('./config.js'), import('./workspace.js')])
    /** The explicit content root is also the destination reported to callers.
     * @type {Workspace} */
    const workspace = new Workspace(workspaceRoot(), now ? await tagServices('link') : {})
    /** The source stays pending by default; immediate collection reports its own outcome.
     * @type {import('./shared.js').OperationReport|null} */
    const report = await workspace.add(positional ? file : clipboardText(), { now })
    if (!report) {
      console.log(`已记录到 ${join(workspace.root, 'links.md')}；运行 lazynote link 整理。`)
      return
    }
    printReport(`${workspace.root} · 链接收藏`, report)
    if (report.failed) {
      console.error('请检查 links.md 中的待收藏网址，排除原因后运行 lazynote link 重试。')
      process.exitCode = 1
    }
    return
  }
  if (command === 'tag' && (file === '--drafts' || file === '--missing' || file === '--outdated')) {
    /** Only a single trailing confirmation flag may send a batch.
     * @type {boolean} */
    const apply = process.argv[4] === '--apply'
    if (process.argv.length !== (apply ? 5 : 4))
      throw new Error(usage)
    /** Batch work never loads a collector or reads URLs from documents.
     * @type {[typeof import('./config.js'),typeof import('./workspace.js'),typeof import('./batch-tag.js')]} */
    const [{ workspaceRoot }, { Workspace }, { batchTag }] = await Promise.all([
      import('./config.js'), import('./workspace.js'), import('./batch-tag.js'),
    ])
    /** A preview has no provider and returns no execution report.
     * @type {import('./shared.js').OperationReport|null} */
    const report = await batchTag(new Workspace(workspaceRoot(), apply ? await tagServices('tag') : {}), file, apply)
    if (report) {
      printReport('批量打标签', report)
      if (report.failed)
        process.exitCode = 1
    }
    return
  }
  /** Classification on archive is opt-in and must follow the selected source.
   * @type {boolean} */
  const tagBlog = command === 'blog' && process.argv[4] === '--tag'
  if (command === 'tag' || command === 'blog') {
    if (process.argv.length !== (tagBlog ? 5 : 4) || !file || file.startsWith('-'))
      throw new Error(usage)
  }
  else if (command === 'publish') {
    if (!file || file.startsWith('-') || !(process.argv.length === 4 || (process.argv.length === 5 && process.argv[4] === '--preview')))
      throw new Error(usage)
  }
  else if (command === 'link') {
    if (refresh) {
      if (process.argv.length !== 5 || !refreshFile || refreshFile.startsWith('-'))
        throw new Error(usage)
    }
    else if (process.argv.length !== 3 && !(process.argv.length === 4 && file === '--retry')) {
      throw new Error(usage)
    }
  }
  else if (command === 'init') {
    if (process.argv.length !== 3 && !(process.argv.length === 4 && file === '--template'))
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
  else if (command !== 'archive' || process.argv.length !== 3) {
    throw new Error(usage)
  }
  /** File operations initialize only after an explicit content operation was selected.
   * @type {[typeof import('./config.js'), typeof import('./workspace.js')]}
   */
  const [{ workspaceRoot }, { Workspace }] = await Promise.all([import('./config.js'), import('./workspace.js')])
  /** Load only the public collector for body refetch; never import AI or read model settings.
   * @type {import('./shared.js').Services} */
  const services = refresh
    ? { collector: (await import('./collector.js')).collectPublicResource }
    : command === 'tag' || command === 'link' || tagBlog
      ? await tagServices(tagBlog ? 'tag' : command)
      : {}
  /** Ordinary archival receives no network services and needs no model configuration.
   * @type {Workspace}
   */
  const workspace = new Workspace(workspaceRoot(), services)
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
    console.log(`${preview ? '仅预览，未写入' : '已导出到'} ${file}：${result.notes} 篇笔记、${result.articles} 篇博客、${result.bookmarks} 条收藏。未提交或推送。`)
    return
  }
  if (command === 'init') {
    /** Initialization reports each existing or newly created entry without replacing it.
     * @type {{created:string[],existing:string[]}}
     */
    const result = await workspace.initialize({ template: file === '--template' })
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
      report = await workspace.blog(file, { tag: tagBlog })
      break
    default:
      report = await workspace.archive()
  }
  printReport(label, report)
  if (refresh && report.processed)
    console.log('正文已更新，已有标签保留。可运行 lazynote tag 文件 更新标签。')
  if (report.failed) {
    if (refresh)
      console.error('检查单篇文章的归档路径和网址后运行 lazynote link --refresh 文件 重试。')
    else if (command === 'link' && file === '--retry')
      console.error('保留已有收藏，修复后运行 lazynote link --retry 继续补全。')
    else if (command === 'link')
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
