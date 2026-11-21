import DOMPurify from 'dompurify'
import MarkdownIt from 'markdown-it'
import { isMap, parseDocument } from 'yaml'
import { highlightCode } from './highlight.js'
import { icons } from './icons.js'
import { isPublic } from './public-mode.js'
import './syntax.css'

/** Record labels and icons contain no layout instructions or promotional descriptions.
 * @type {Record<import('../shared.js').RecordKind,import('./types.js').KindInfo>}
 */
const kinds = {
  article: { label: '博客', icon: icons.article },
  link: { label: '收藏', icon: icons.link },
  task: { label: '待办', icon: icons.task },
}
/** Canonical list-page names shared by category navigation and reader return actions.
 * @type {Record<import('./types.js').Navigation,'todos'|'links'|'blogs'>}
 */
const categoryRoutes = {
  task: 'todos',
  link: 'links',
  article: 'blogs',
}
/** Resource kinds describe bookmarked destinations independently of topic tags.
 * @type {Record<import('../shared.js').ResourceType,string>}
 */
const resourceTypes = {
  article: '文章',
  course: '教程体系',
  tool: '工具',
  video: '视频',
  unknown: '待识别',
}
/** Source HTML is inert; task states and links are rendered through constrained rules.
 * @type {InstanceType<typeof MarkdownIt>}
 */
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true })
markdown.renderer.rules.image = renderImage
markdown.renderer.rules.link_open = renderLink
markdown.renderer.rules.text = renderText
markdown.renderer.rules.fence = renderCode
markdown.renderer.rules.code_block = renderCode
markdown.renderer.rules.table_open = openTable
markdown.renderer.rules.table_close = closeTable
/** Render explicit code languages and mark Mermaid fences for asynchronous diagram rendering.
 * @param {import('markdown-it/lib/token.mjs').default[]} tokens Parsed source blocks.
 * @param {number} index Code-block position.
 * @returns {string} Keyboard-accessible local code scrolling section.
 */
function renderCode(tokens, index) {
  /** Fence metadata is untrusted text, never HTML attributes or runnable code.
   * @type {string} */
  const language = tokens[index].info.trim().split(/\s+/)[0].toLowerCase()
  /** Preserve the exact fence contents in both code and diagram-source views.
   * @type {string} */
  const source = tokens[index].content
  if (language === 'mermaid') {
    return `<figure class="mermaid-block"><figcaption class="code-heading">Mermaid<span class="mermaid-status" role="status">正在绘制图表…</span></figcaption><div class="mermaid-diagram scroll-section" tabindex="0" aria-label="Mermaid 图表" aria-busy="true"></div><details class="mermaid-source" open><summary>图表源码</summary><pre class="scroll-section" tabindex="0"><code>${markdown.utils.escapeHtml(source)}</code></pre></details></figure>`
  }
  /** Highlighted spans are generated only by locally registered grammars.
   * @type {{html:string,language:string}} */
  const highlighted = highlightCode(source, language)
  return `<figure class="code-block"><figcaption class="code-heading"><span class="code-language">${markdown.utils.escapeHtml(highlighted.language)}</span></figcaption><pre class="scroll-section" tabindex="0"><code class="hljs">${highlighted.html}</code></pre></figure>`
}
/** Keep wide Markdown tables within their own horizontal scrolling region.
 * @returns {string} Bounded table wrapper and opening table tag.
 */
function openTable() {
  return '<div class="scroll-section markdown-table" tabindex="0" aria-label="表格"><table>'
}
/** Close the table's local scroll boundary.
 * @returns {string} Balanced closing markup.
 */
function closeTable() {
  return '</table></div>'
}
/** Show image references instead of fetching arbitrary images or introducing image layout shifts.
 * @param {import('markdown-it/lib/token.mjs').default[]} tokens Parsed inline tokens.
 * @param {number} index Image-token index.
 * @returns {string} Escaped reference with no external image request.
 */
function renderImage(tokens, index) {
  return `<span class="image-reference">[图片：${markdown.utils.escapeHtml(tokens[index].content)}]</span>`
}
/** Keep external links isolated from the local workspace.
 * @param {import('markdown-it/lib/token.mjs').default[]} tokens Parsed link tokens.
 * @param {number} index Opening-link index.
 * @returns {string} Constrained link opening markup.
 */
function renderLink(tokens, index) {
  return `<a href="${markdown.utils.escapeHtml(safeUrl(tokens[index].attrGet('href') || ''))}" target="_blank" rel="noopener noreferrer">`
}
/** Escape source text before replacing task markers with inert Carbon states.
 * @param {import('markdown-it/lib/token.mjs').default[]} tokens Inline source tokens.
 * @param {number} index Text-token index.
 * @returns {string} Escaped text with optional static task presentation.
 */
function renderText(tokens, index) {
  return markdown.utils
    .escapeHtml(tokens[index].content)
    .replace(/^\[([ x])\]\s+/i, renderTaskState)
}
/** Render task state as accessible text and a decorative CSS icon, never an input.
 * @param {string} match Matched Markdown checkbox prefix.
 * @param {string} state Space or completion marker from the original text.
 * @returns {string} Inert task-state markup.
 */
function renderTaskState(match, state) {
  return `<span class="markdown-task-state"><i aria-hidden="true" class="task-state-icon ${
    state.toLowerCase() === 'x'
      ? icons.check
      : icons.circle
  }"></i>${state.toLowerCase() === 'x'
    ? '已完成'
    : '未完成'}</span> `
}
/** Allow only explicit web and mail links, not script, file or data protocols.
 * @param {string} value Source URL.
 * @returns {string} Permitted URL or an empty href.
 */
export function safeUrl(value) {
  return /^(?:https?:\/\/|mailto:)/i.test(value)
    ? value
    : ''
}
/** Hide valid leading YAML metadata in previews and reading without changing stored Markdown.
 * @param {string} content Original Markdown, optionally beginning with a metadata mapping.
 * @returns {string} Authored body; malformed headers and ordinary thematic rules remain visible.
 */
function articleBody(content) {
  /** Only a document-leading, closed metadata block can be removed.
   * @type {RegExpMatchArray|null} */
  const front = content.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!front)
    return content
  /** Inspect the YAML node without resolving aliases or constructing arbitrary application objects.
   * @type {import('yaml').Document} */
  const document = parseDocument(front[1])
  return !document.errors.length && isMap(document.contents)
    ? content.slice(front[0].length)
    : content
}
/** Sanitize the generated HTML independently of Markdown's raw-HTML prohibition.
 * @param {string} content Exact source or retained article Markdown.
 * @returns {string} Readonly sanitized HTML with no form controls or executable source tags.
 */
export function renderMarkdown(content) {
  return DOMPurify.sanitize(markdown.render(articleBody(content)), {
    ADD_ATTR: ['target', 'rel'],
    FORBID_TAGS: [
      'input',
      'button',
      'style',
      'iframe',
      'form',
    ],
  })
}
/** Reduce source formatting only for card previews; original Markdown remains untouched.
 * @param {string} value Source Markdown.
 * @returns {string} Compact plain-text excerpt input.
 */
export function plainText(value) {
  return articleBody(value)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
/** Choose a readable title without creating or rewriting source content.
 * @param {import('../shared.js').NoteRecord} record File-backed record.
 * @returns {string} Nonempty display title.
 */
export function titleOf(record) {
  if (isPublic)
    return record.title.trim() || record.url || '无标题记录'
  if (record.kind === 'link')
    return record.collectedTitle?.trim() || record.url || record.resolvedUrl || '网址未提供'
  return (
    record.title.trim()
    || record.collectedTitle?.trim()
    || plainText(record.content).slice(0, 60)
    || record.url
    || '无标题记录'
  )
}

/** Calendar/task lifecycle metadata shared by cards and the full reader.
 * @param {import('../shared.js').NoteRecord} record File-backed record.
 * @param {string} zone Workspace time zone.
 * @param {string} today Current workspace-local calendar day, refreshed by the page clock.
 * @returns {string[]} Readonly lifecycle labels.
 */
export function recordMetadata(record, zone, today) {
  /** Format a retained date without shifting explicit calendar days.
   * @param {string|null|undefined} value Recorded calendar day or instant.
   * @returns {string} Local readable date or an explicit unknown label.
   */
  function date(value) {
    if (!value)
      return ''
    if (/^\d{4}-\d{2}-\d{2}$/.test(value))
      return value.replaceAll('-', '.')
    /** Parsed retained instant; invalid values remain visibly unknown.
     * @type {Date}
     */
    const instant = new Date(value)
    return Number.isFinite(instant.getTime())
      ? new Intl.DateTimeFormat('zh-CN', {
          timeZone: zone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(instant)
      : '日期未知'
  }
  if (record.kind === 'task') {
    /** Lifecycle labels for this static task card.
     * @type {string[]}
     */
    const labels = [
      record.done ? '已完成' : '未完成',
      record.due
        ? `截止 ${record.due}`
        : '待安排',
    ]
    if (record.done) {
      labels.push(record.completedAt
        ? `完成 ${date(record.completedAt)}`
        : '完成时间未知')
      if (record.completionKnown === false) {
        labels.push('首次发现时已完成 · 周期未知')
      }
      else if (record.completedAt && record.completionKnown === true) {
        /** Recorded cycle duration, never actual work hours.
         * @type {number}
         */
        const elapsed = new Date(record.completedAt).getTime() - new Date(record.createdAt).getTime()
        if (Number.isFinite(elapsed) && elapsed >= 0) {
          labels.push(elapsed < 86400000
            ? '完成周期不足 1 天'
            : `完成周期 ${Math.floor(elapsed / 86400000)} 天`)
        }
      }
    }
    else {
      /** Earliest known intake instant, not file modification time.
       * @type {Date}
       */
      const intake = new Date(record.createdAt)
      if (Number.isFinite(intake.getTime())) {
        /** Intake calendar day normalized to the workspace zone.
         * @type {string}
         */
        const intakeDay = new Intl.DateTimeFormat('en-CA', {
          timeZone: zone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(intake)
        /** Calendar-day age, independent of daylight-saving offsets.
         * @type {number}
         */
        const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${intakeDay}T00:00:00Z`)) / 86400000)
        if (Number.isFinite(days) && days >= 0)
          labels.push(`已收录 ${days} 天`)
      }
    }
    return labels
  }
  if (record.kind === 'link') {
    /** Source hostname shown without URL credentials or paths.
     * @type {string}
     */
    let hostname = ''
    try {
      hostname = new URL(record.url || '').hostname
    }
    catch { /* Invalid source metadata must not prevent reading the retained body. */ }
    if (isPublic)
      return hostname ? [hostname] : []
    return [
      record.archivePath ? '收藏已保存' : '待收藏',
      record.metadataStatus !== 'saved'
        ? '元信息未获取'
        : !record.collectedTitle?.trim()
            ? '标题未获取 · 使用网址显示'
            : '',
      resourceBodyStatus(record),
      [
        hostname,
        record.archivePath
          ? `归档 ${date(record.archivedAt || record.date)}`
          : '尚未归档',
      ].filter(Boolean).join(' · '),
    ].filter(Boolean)
  }
  if (isPublic)
    return record.date ? [date(record.date)] : []
  return record.archivePath
    ? [`归档 ${date(record.archivedAt || record.date)}`]
    : ['草稿 · 尚未归档']
}

/** Explain intentional metadata-only storage separately from incomplete article downloads.
 * @param {import('../shared.js').NoteRecord} record Bookmark with independently persisted stages.
 * @returns {string} Truthful public-body lifecycle label.
 */
function resourceBodyStatus(record) {
  if (record.resourceType === 'article') {
    return record.collectionStatus === 'saved' && record.collectedContent?.trim()
      ? '文章正文已保存'
      : record.collectionStatus === 'error'
        ? '已收藏，正文未保存 · 获取失败'
        : record.archivePath ? '已收藏，正文未保存' : '文章正文待获取'
  }
  if (record.resourceType === 'course')
    return '仅保存链接 · 不遍历目录'
  if (record.resourceType === 'video')
    return '仅保存链接 · 不下载视频或转录'
  if (record.resourceType === 'tool')
    return '仅保存链接 · 不下载正文'
  return '仅保存链接 · 类型待识别'
}

/** Choose the real workflow command without implying that reading writes files.
 * @param {import('../shared.js').NoteRecord} record File-backed record.
 * @returns {string} Shell-readable command hint.
 */
export function archiveCommand(record) {
  if (record.kind === 'task')
    return 'lazynote todo'
  if (record.kind === 'link')
    return record.archivePath ? 'lazynote archive' : 'lazynote link'
  return record.archivePath
    ? 'lazynote archive'
    : `lazynote blog '${record.source.replaceAll('\'', '\'\\\'\'')}'`
}
export { categoryRoutes, kinds, resourceTypes }
