import DOMPurify from 'dompurify'
import MarkdownIt from 'markdown-it'
/** Static Carbon mappings are scanned by UnoCSS; icon names are never concatenated at runtime.
 * @type {Record<import('./types.js').IconName,string>}
 */
const icons = {
  note: 'i-carbon-document',
  article: 'i-carbon-book',
  link: 'i-carbon-link',
  task: 'i-carbon-task',
  refresh: 'i-carbon-renew',
  close: 'i-carbon-close',
  search: 'i-carbon-search',
  folder: 'i-carbon-folder',
  arrow: 'i-carbon-arrow-up-right',
  check: 'i-carbon-checkmark-outline',
  circle: 'i-carbon-circle-outline',
  top: 'i-carbon-arrow-up',
}
/** Record labels and icons contain no layout instructions or promotional descriptions.
 * @type {Record<import('../shared.js').RecordKind,import('./types.js').KindInfo>}
 */
const kinds = {
  note: { label: '随手记', icon: icons.note },
  article: { label: '文章', icon: icons.article },
  link: { label: '收藏', icon: icons.link },
  task: { label: '待办', icon: icons.task },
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
/** Bound code scrolling and preserve literal source rather than interpreting HTML.
 * @param {import('markdown-it/lib/token.mjs').default[]} tokens Parsed source blocks.
 * @param {number} index Code-block position.
 * @returns {string} Keyboard-accessible local code scrolling section.
 */
function renderCode(tokens, index) {
  return `<pre class="scroll-section" tabindex="0"><code>${markdown.utils.escapeHtml(tokens[index].content)}</code></pre>`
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
  return `<span class="markdown-task-state"><i aria-hidden="true" class="inline-block text-sm ${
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
/** Sanitize the generated HTML independently of Markdown's raw-HTML prohibition.
 * @param {string} content Exact source or retained article Markdown.
 * @returns {string} Readonly sanitized HTML with no form controls or executable source tags.
 */
export function renderMarkdown(content) {
  return DOMPurify.sanitize(markdown.render(content), {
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
  return value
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
  return (
    record.title.trim()
    || record.collectedTitle?.trim()
    || plainText(record.content).slice(0, 60)
    || record.url
    || '无标题记录'
  )
}
/** Prefer original text, falling back to collected text only when needed.
 * @param {import('../shared.js').NoteRecord} record File-backed record.
 * @returns {string} Bounded preview; full content remains available in the reader.
 */
export function excerpt(record) {
  /** Source preview text, separate from the untouched original Markdown.
   * @type {string}
   */
  const content = plainText(record.content)
  /** Avoid repeating a title-only link when retained article text is available.
   * @type {string}
   */
  const body
    = content === titleOf(record) && record.collectedContent
      ? plainText(record.collectedContent)
      : content
  return (
    body.slice(0, 180) || plainText(record.collectedContent || '').slice(0, 180) || record.url || ''
  )
}
export { icons, kinds }
