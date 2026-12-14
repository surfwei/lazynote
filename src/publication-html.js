import MarkdownIt from 'markdown-it'

import { wikiLink } from './references.js'

/** @typedef {{link: (href:string, syntax:'markdown'|'wiki') => string|null, image:(href:string)=>string|null}} PublicationTargets */

/** Parse only Markdown, never executable source HTML.
 * @type {InstanceType<typeof MarkdownIt>}
 */
const parser = new MarkdownIt({ html: false })

parser.validateLink = acceptSourceDestination
parser.block.ruler.before('html_block', 'private_comment', skipBlockComment, { alt: ['paragraph', 'reference', 'blockquote'] })
parser.inline.ruler.before('html_inline', 'private_comment', skipInlineComment)
parser.inline.ruler.before('link', 'wiki_link', wikiLink)
parser.renderer.rules.table_open = openTable
parser.renderer.rules.table_close = closeTable
parser.renderer.rules.fence = renderCode
parser.renderer.rules.code_block = renderCode


/** Make every syntactically valid destination a token, including those we will reject.
 * @returns {boolean} Destination policy is enforced after parsing, never by rendering rejected syntax as text.
 */
function acceptSourceDestination() {
  return true
}

/** Find a comment's end, including the short empty forms in the inline grammar.
 * @param {string} source Markdown source.
 * @param {number} start Opening delimiter position.
 * @returns {number} Exclusive end, or -1 for no terminator.
 */
function commentEnd(source, start) {
  /** Start scanning after the opening delimiter.
   * @type {number}
   */
  const body = start + 4
  if (source.startsWith('>', body))
    return body + 1
  if (source.startsWith('->', body))
    return body + 2
  /** Start of the standard closing delimiter.
   * @type {number}
   */
  const close = source.indexOf('-->', body)
  return close < 0 ? -1 : close + 3
}

/** Consume leading HTML comments without enabling Markdown-it's other HTML rules.
 * @param {import('markdown-it').StateBlock} state Current Markdown block context.
 * @param {number} startLine Potential opening line.
 * @param {number} endLine Last line boundary of the active block.
 * @param {boolean} silent Whether to check for interruption without emitting tokens.
 * @returns {boolean} Whether a comment-only block begins here.
 */
function skipBlockComment(state, startLine, endLine, silent) {
  /** Respect indentation; indented or fenced code is handled before this rule.
   * @type {number}
   */
  const start = state.bMarks[startLine] + state.tShift[startLine]
  if (state.sCount[startLine] - state.blkIndent >= 4 || !state.src.startsWith('<!--', start))
    return false
  /** Closing marker ahead of the opening delimiter, if one exists.
   * @type {number}
   */
  const close = commentEnd(state.src, start)
  if (close >= 0 && close <= state.eMarks[startLine] && state.skipSpaces(close) < state.eMarks[startLine])
    return false
  if (silent)
    return true

  /** A multiline comment may end earlier at the boundary of a list or quote.
   * @type {number}
   */
  let line = startLine
  for (; line < endLine; line++) {
    if (line > startLine && state.sCount[line] < state.blkIndent && !state.isEmpty(line))
      break
    if (close < 0 || close > state.eMarks[line])
      continue
    /** Preserve non-comment text on the closing line through ordinary inline parsing.
     * @type {string}
     */
    const suffix = state.src.slice(close, state.eMarks[line]).trim()
    if (suffix) {
      state.push('paragraph_open', 'p', 1)
      /** The core inline rule will parse this remainder with HTML still disabled.
       * @type {import('markdown-it').Token}
       */
      const token = state.push('inline', '', 0)
      token.content = suffix
      token.children = []
      state.push('paragraph_close', 'p', -1)
    }
    line++
    break
  }
  state.line = line
  return true
}

/** Drop inline HTML comments without changing Markdown code spans or escaped comment openers.
 * @param {import('markdown-it').StateInline} state Current Markdown inline context.
 * @returns {boolean} Whether a complete comment was consumed.
 */
function skipInlineComment(state) {
  if (!state.src.startsWith('<!--', state.pos))
    return false
  /** End of a complete comment within this inline span.
   * @type {number}
   */
  const end = commentEnd(state.src, state.pos)
  if (end < 0 || end > state.posMax)
    return false
  state.pos = end
  return true
}

/** Give wide tables their own keyboard-accessible scrolling region.
 * @returns {string} Fixed wrapper and table opening tags.
 */
function openTable() {
  return '<div class="table-scroll" role="region" aria-label="表格" tabindex="0"><table>\n'
}

/** Close the Markdown table and its scrolling region.
 * @returns {string} Fixed closing tags.
 */
function closeTable() {
  return '</table></div>\n'
}

/** Render code as escaped text in its own keyboard-accessible scrolling block.
 * @param {import('markdown-it').Token[]} tokens Parsed Markdown token stream.
 * @param {number} index Fenced or indented code token position.
 * @returns {string} Inert code markup.
 */
function renderCode(tokens, index) {
  return `<pre tabindex="0" role="region" aria-label="代码"><code>${parser.utils.escapeHtml(tokens[index].content)}</code></pre>\n`
}

/** Accept generated local targets, never a scheme, protocol-relative URL or browser-normalized backslash.
 * @param {string|null} value Resolver output.
 * @returns {boolean} A nonempty same-origin target.
 */
function isLocalTarget(value) {
  return Boolean(value && !/^(?:[a-z][a-z\d+.-]*:|\/\/)|[\\\u0000-\u0020\u007f]/i.test(value))
}

/** Allow only absolute HTTP(S) navigation without credentials.
 * @param {string} value The original bookmark URL or the link resolver output.
 * @returns {boolean} A valid web URL.
 */
function isExternalLink(value) {
  if (!/^https?:\/\//i.test(value) || /[\\\s\u0000-\u001f\u007f]/.test(value))
    return false
  try {
    /** Parse only to validate, preserving the supplied URL on output.
     * @type {URL}
     */
    const url = new URL(value)
    return !url.username && !url.password
  } catch {
    return false
  }
}

/** Avoid revealing destinations when a generated or explicit label repeats the rejected path.
 * @param {string} label Plain text from the inline token label.
 * @param {string} destination Original Markdown destination.
 * @returns {boolean} Whether the label exposes the destination.
 */
function labelExposesDestination(label, destination) {
  return destination !== '' && (label.includes(destination) || label.includes(parser.normalizeLinkText(destination)))
}

/** Remove both link tags, keeping normal labels but not labels that expose the raw destination.
 * @param {import('markdown-it').Token[]} tokens Inline tokens, possibly containing formatted labels.
 * @param {number} start Rejected opening anchor position.
 * @param {string} destination The original target, used only to recognize path labels.
 * @returns {void}
 */
function suppressLink(tokens, start, destination) {
  /** The opening token and its closing token are at the same nesting level.
   * @type {import('markdown-it').Token}
   */
  const open = tokens[start]
  open.attrs = null
  open.hidden = true
  /** Cursor for finding the closing token, skipping nested label markup.
   * @type {number}
   */
  let end = start + 1
  while (end < tokens.length && (tokens[end].type !== 'link_close' || tokens[end].level !== open.level))
    end++
  if (end === tokens.length)
    return
  tokens[end].hidden = true
  if (open.info === 'auto' || labelExposesDestination(parser.renderer.renderInlineAsText(tokens.slice(start + 1, end), parser.options, undefined), destination)) {
    open.type = 'text'
    open.hidden = false
    open.content = '［链接不可用］'
    tokens.splice(start + 1, end - start - 1)
  }
}

/** Apply public URL policy to parsed tokens, including reference destinations and nested inline tokens.
 * @param {import('markdown-it').Token[]} tokens Current token stream.
 * @param {PublicationTargets} targets Resolvers restricted to the public export.
 * @returns {void} No unreviewed destination can reach the renderer.
 */
function rewriteTokens(tokens, targets) {
  /** The stream may shrink when a rejected link used its raw destination as its label.
   * @type {number}
   */
  let index = 0
  for (; index < tokens.length; index++) {
    /** One token in the Markdown tree.
     * @type {import('markdown-it').Token}
     */
    const token = tokens[index]
    if (token.children)
      rewriteTokens(token.children, targets)
    if (token.type === 'link_open') {
      /** Markdown-it uses string attributes for link destinations.
       * @type {string}
       */
      const source = token.meta?.wiki ?? String(token.attrGet('href') ?? '')
      /** Only the resolver maps input routes to output routes.
       * @type {string|null}
       */
      const href = targets.link(source, token.meta?.wiki ? 'wiki' : 'markdown')
      if (href !== null && (isLocalTarget(href) || isExternalLink(href)))
        token.attrSet('href', href)
      else
        suppressLink(tokens, index, source)
    } else if (token.type === 'image') {
      /** The original image reference is never rendered directly.
       * @type {string}
       */
      const source = String(token.attrGet('src') ?? '')
      /** The resolver copies only approved attachments and returns their local URL.
       * @type {string|null}
       */
      const src = targets.image(source)
      if (src !== null && isLocalTarget(src)) {
        token.attrSet('src', src)
        token.attrSet('decoding', 'async')
      } else {
        /** Flatten formatted alt text without exposing the rejected destination in the fallback.
         * @type {string}
         */
        const alt = parser.renderer.renderInlineAsText(token.children ?? [], parser.options, undefined)
        token.type = 'text'
        token.content = alt && !labelExposesDestination(alt, source) ? alt : '［图片不可用］'
        token.attrs = null
        token.children = null
      }
    } else if (token.type === 'th_open' || token.type === 'td_open') {
      /** Markdown-it emits inline style for table alignment; use CSP-compatible classes.
       * @type {string|number|null}
       */
      const style = token.attrGet('style')
      if (style === 'text-align:left' || style === 'text-align:center' || style === 'text-align:right')
        token.attrs = [['class', `align-${style.slice('text-align:'.length)}`]]
    } else if (token.type === 'heading_open' || token.type === 'heading_close') {
      token.tag = `h${Math.min(Number(token.tag.slice(1)) + 1, 6)}`
    }
  }
}

/** Render checked public Markdown as a fragment for the shared reader.
 * @param {string} markdown Selected article body without archive metadata.
 * @param {PublicationTargets} targets Link and attachment policy for this article.
 * @returns {string} Public HTML fragment.
 */
export function renderPublicContent(markdown, targets) {
  /** Resolve reference definitions into the same tokens as inline links.
   * @type {import('markdown-it').Token[]}
   */
  const tokens = parser.parse(markdown, {})
  rewriteTokens(tokens, targets)
  return parser.renderer.render(tokens, parser.options)
}
