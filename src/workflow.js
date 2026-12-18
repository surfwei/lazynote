import MarkdownIt from 'markdown-it'
import { isScalar, parseDocument } from 'yaml'
import { frontMatter, startsFrontMatter } from './front-matter.js'

/** Markdown structure is used only to locate code and verify relocated references.
 * @type {InstanceType<typeof MarkdownIt>}
 */
const markdown = new MarkdownIt({ html: true })

/** Normalize a strict single public HTTP(S) URL without changing its fragment or query.
 * @param {string} line Trimmed input line.
 * @returns {string} Standard URL serialization.
 * @throws {Error} Rejects non-URL text, credentials, and non-HTTP protocols.
 */
export function normalizeLink(line) {
  if (!/^https?:\/\/\S+$/i.test(line))
    throw new Error('每行必须只有一个 HTTP(S) 链接')
  /** Current url value.
 * @type {URL}
 */
  const url = new URL(line)
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password)
    throw new Error('链接必须是无账号密码的 HTTP(S) 地址')
  return url.href
}

/** Rewrite local Markdown/HTML attachments and cover paths without rewriting prose.
 * @param {string} text Authored Markdown.
 * @param {string} source Current workspace-relative file path.
 * @param {string} destination New file path, or the current path for backlink edits.
 * @param {Set<string>} paths Collect decoded local targets for filesystem symlink validation.
 * @param {Map<string,string>} moves Current file moves keyed by workspace path (including extensionless names).
 * @returns {string} Markdown whose relative references retain the same targets.
 * @throws {Error} Rejects ambiguous local reference syntax before destructive changes.
 */
export function relocateReferences(text, source, destination, paths, moves) {
  /** Relative route back to the workspace root.
   * @type {string} */
  const prefix = '../'.repeat(destination.split('/').length - 1)
  /** Source directory names are filesystem text, not yet URL encoded.
   * @type {string[]} */
  const directory = source.split('/').slice(0, -1).map(encodeURIComponent)
  /** Relocate one reference, leaving explicit protocols and fragment links alone.
   * @param {string} target Original target.
   * @returns {string} Relocated target.
   */
  function move(target) {
    if (!target || /^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(target))
      return target
    /** Preserve query and fragment bytes outside the filesystem path.
     * @type {string} */
    const path = target.split(/[?#]/, 1)[0]
    if (!path)
      return target
    if (path.includes('//'))
      throw new Error('附件引用包含不明确的空路径段')
    /** Resolve parent segments only as far as the workspace root.
     * @type {string[]} */
    const parts = [...directory]
    for (/** Keep the original encoding of non-navigation segments.
     * @type {string} */ const part of path.split('/')) {
      /** Reject encoded separators and ambiguous navigation before rewriting.
       * @type {string} */
      let decoded
      try { decoded = decodeURIComponent(part) }
      catch { throw new Error('附件引用编码无效，请先修正引用') }
      if (/[\/\\\0]/.test(decoded) || (decoded.startsWith('.') && part !== '.' && part !== '..'))
        throw new Error('附件引用包含不安全或不明确的路径')
      if (part === '..') {
        if (!parts.length)
          throw new Error('附件引用包含不安全的上级路径，请先改为工作区内路径')
        paths.add(decodeURIComponent(parts.join('/')))
        parts.pop()
      }
      else if (part !== '.')
        parts.push(part)
    }
    /** Reuse normalized paths for both output and filesystem checks.
     * @type {string} */
    const relative = parts.join('/')
    /** A link can point at a document being moved in the same operation.
     * @type {string} */
    const decoded = decodeURIComponent(relative)
    /** Preserve unrelated references verbatim during an incoming-link edit.
     * @type {string|undefined} */
    const redirected = moves.get(decoded)
    if (!redirected && source === destination)
      return target
    if (decoded)
      paths.add(decoded)
    /** Escape path segments individually, never directory separators.
     * @type {string} */
    const next = redirected ? redirected.split('/').map(encodeURIComponent).join('/').replaceAll('(', '%28').replaceAll(')', '%29') : relative
    return prefix + next + target.slice(path.length)
  }
  /** Literal code and metadata regions that must remain byte-identical.
   * @type {{start: number; end: number}[]} */
  const protectedRanges = []
  /** Current front value.
 * @type {RegExpMatchArray | null}
 */
  const front = text.match(frontMatter)
  if (!front && startsFrontMatter.test(text))
    throw new Error('文章 YAML 头部未闭合，无法安全重定位附件')
  if (front)
    protectedRanges.push({ start: 0, end: front[0].length })
  /** YAML contents must not alter the Markdown parser's block structure.
   * @type {string} */
  const body = text.slice(front?.[0].length ?? 0)
  /** Map line numbers in the body to offsets in the complete source.
   * @type {number[]} */
  const offsets = [text.length - body.length]
  for (/** Each following line starts after the newline.
   * @type {RegExpExecArray} */ const match of body.matchAll(/\n/g))
    offsets.push(offsets[0] + match.index + 1)
  for (/** Fenced and indented examples remain literal, even in a downloaded article.
   * @type {import('markdown-it').Token} */ const token of markdown.parse(body, {})) {
    if (['fence', 'code_block'].includes(token.type) && token.map)
      protectedRanges.push({ start: offsets[token.map[0]], end: offsets[token.map[1]] ?? text.length })
  }
  for (/** Current match value.
 * @type {RegExpExecArray}
 */
    const match of text.matchAll(/<!--[\s\S]*?-->/g))
    protectedRanges.push({ start: match.index, end: match.index + match[0].length })
  for (/** HTML code samples are authored literals, not live attachment targets.
   * @type {RegExpExecArray}
   */
    const match of text.matchAll(/<(pre|code)\b[^>]*>[\s\S]*?<\/\1\s*>/gi))
    protectedRanges.push({ start: match.index, end: match.index + match[0].length })
  /** Nonoverlapping replacements applied from right to left.
   * @type {{start: number; end: number; value: string}[]} */
  const changes = []
  if (front) {
    /** Only the cover scalar is relocated; leave comments, dates and custom metadata alone.
     * @type {number} */
    const offset = text.indexOf('\n', text.indexOf('---')) + 1
    /** Parse exactly the YAML, with ranges relative to its first line.
     * @type {import('yaml').Document} */
    const metadata = parseDocument(front[1])
    if (metadata.errors.length)
      throw new Error('文章 YAML 头部无效，无法安全重定位附件')
    /** Alias or composite covers cannot be changed without potentially changing other fields.
     * @type {unknown} */
    const cover = metadata.get('cover', true)
    if (cover !== undefined) {
      if (!isScalar(cover) || !cover.range || (cover.value !== null && typeof cover.value !== 'string') || cover.anchor)
        throw new Error('封面附件引用不明确，请指定单个路径')
      if (cover.value) {
        /** Replace exactly one scalar, retaining its original inline comment.
         * @type {string} */
        const next = move(cover.value)
        if (next !== cover.value) {
          changes.push({
            start: offset + cover.range[0],
            end: offset + cover.range[1],
            value: cover.type === 'PLAIN' ? next : JSON.stringify(next),
          })
        }
      }
    }
  }
  /** Identify literal source offsets that must not be rewritten.
   * @param {number} position Source offset.
   * @returns {boolean} Whether rewriting is forbidden.
   */
  function protectedAt(position) {
    return protectedRanges.some(/** Test membership in an immutable source range.
     * @param {{start:number,end:number}} range Literal region.
     * @returns {boolean} Whether the offset belongs to this region.
     */ range => position >= range.start && position < range.end,
    )
  }
  // Backtick runs must match exactly; literal code is never rewritten.
  for (/** Current match value.
 * @type {RegExpExecArray}
 */
    const match of text.matchAll(/`+/g)) {
    if (protectedAt(match.index))
      continue
    /** Current end pattern value.
 * @type {RegExp}
 */
    const endPattern = new RegExp(`(?<!\`)${match[0]}(?!\`)`, 'g')
    endPattern.lastIndex = match.index + match[0].length
    /** Current end value.
 * @type {RegExpExecArray | null}
 */
    const end = endPattern.exec(text)
    if (end)
      protectedRanges.push({ start: match.index, end: end.index + end[0].length })
  }
  /** Relocate a parsed destination while retaining escapes, titles and whitespace.
   * @param {number} start First destination offset.
   * @returns {void} Records a safe replacement or rejects ambiguous syntax.
   */
  function replaceDestination(start) {
    if (protectedAt(start))
      return
      /** Current parsed value.
 * @type {{ ok: boolean; pos: number; str: string; }}
 */
    const parsed = markdown.helpers.parseLinkDestination(text, start, text.length)
    if (!parsed.ok)
      throw new Error('附件引用语法不明确，请先修正 Markdown 链接')
      /** Current angle value.
 * @type {boolean}
 */
    const angle = text[start] === '<'
    /** Current begin value.
 * @type {number}
 */
    const begin = start + (angle ? 1 : 0)
    /** Current end value.
 * @type {number}
 */
    const end = parsed.pos - (angle ? 1 : 0)
    /** Current raw value.
 * @type {string}
 */
    const raw = text.slice(begin, end)
    /** Current next value.
 * @type {string}
 */
    const next = move(raw)
    if (next !== raw)
      changes.push({ start: begin, end, value: next })
  }
  for (/** Current match value.
 * @type {RegExpExecArray}
 */
    const match of text.matchAll(/!?\[[^\]\n]*\]\(\s*/g)) {
    /** Count escape prefixes without copying the preceding document.
     * @type {number} */
    let start = match.index
    while (text[start - 1] === '\\')
      start--
    if (!protectedAt(match.index) && (match.index - start) % 2 === 0)
      replaceDestination(match.index + match[0].length)
  }
  for (/** Current match value.
 * @type {RegExpExecArray}
 */
    const match of text.matchAll(/^ {0,3}\[[^\]\n]+\]:[ \t]*/gm)) {
    if (!protectedAt(match.index))
      replaceDestination(match.index + match[0].length)
  }
  for (/** Bare wiki names are independent of directories; only explicit paths can move.
   * @type {RegExpExecArray} */ const match of text.matchAll(/\[\[([^\[\]|\r\n]+)(?:\|[^\[\]\r\n]*)?\]\]/g)) {
    if (protectedAt(match.index) || text[match.index - 1] === '\\')
      continue
    /** Wiki paths are literal, never URL-decoded.
     * @type {string} */
    const name = match[1].trim()
    if (!name.includes('/'))
      continue
    /** A non-relative wiki path already starts at the workspace root.
     * @type {boolean} */
    const relative = /^\.\.?\//.test(name)
    /** Resolve parents explicitly rather than clamping path traversal to the root.
     * @type {string[]} */
    const parts = relative ? source.split('/').slice(0, -1) : []
    for (/** Only literal path separators delimit wiki names.
     * @type {string} */ const segment of name.split('/')) {
      if (segment === '..') {
        if (!parts.pop())
          throw new Error('笔记引用超出工作区')
      }
      else if (segment !== '.')
        parts.push(segment)
    }
    /** Preserve the alias and surrounding whitespace.
     * @type {string} */
    const path = parts.join('/')
    /** Keep workspace-root links stable except when the target is itself moving.
     * @type {string} */
    const next = moves.get(path) ?? (relative && source !== destination ? path : name)
    if (next !== name) {
      paths.add(path)
      /** Only replace the matched target, not the display label.
       * @type {number} */
      const start = match.index + match[0].indexOf(name)
      changes.push({ start, end: start + name.length, value: next })
    }
  }
  for (/** Limit attribute rewriting to real HTML tags, not prose containing src="...".
   * @type {RegExpExecArray}
   */
    const tag of text.matchAll(/<[a-z][^>]*>/gi)) {
    if (protectedAt(tag.index))
      continue
    if (/\b(?:srcset|poster|data)\s*=|\bstyle\s*=\s*["'][^"']*url\s*\(/i.test(tag[0]))
      throw new Error('HTML 多目标或样式附件引用无法无损重定位，请先改用明确的 Markdown 链接')
    if (/\b(?:src|href)\s*=\s*[^"'\s]/i.test(tag[0]))
      throw new Error('HTML 附件引用必须使用引号，请先修正后归档')
    for (/** Quoted single-target HTML attachment.
     * @type {RegExpExecArray}
     */
      const match of tag[0].matchAll(/\b(?:src|href)\s*=\s*(["'])([^"']+)\1/gi)) {
      /** Exact attribute-value offset in the original body.
       * @type {number} */
      const start = tag.index + match.index + match[0].indexOf(match[1]) + 1
      /** Safely relocated target.
       * @type {string} */
      const next = move(match[2])
      if (next !== match[2])
        changes.push({ start, end: start + match[2].length, value: next })
    }
  }
  /** Current output value.
 * @type {string}
 */
  let output = text
  /** Current boundary value.
 * @type {number}
 */
  let boundary = text.length
  for (/** Current change value.
 * @type {{ start: number; end: number; value: string; }}
 */
    const change of changes.sort(/** Handle the selected workflow values.
 * @param {{ start: number; end: number; value: string; }} a Selected a value.
 * @param {{ start: number; end: number; value: string; }} b Selected b value.
 * @returns {number} Operation result.
 */
      (a, b) => b.start - a.start,
    )) {
    if (change.end > boundary)
      throw new Error('附件引用语法重叠，请先简化后归档')
    output = output.slice(0, change.start) + change.value + output.slice(change.end)
    boundary = change.start
  }
  /** Extract actual attachment targets to verify relocation preserved semantics.
   * @param {string} source Markdown body.
   * @returns {string[]} Parsed attachment and link destinations.
   */
  function targets(source) {
    /** Actual links and images in document order.
     * @type {string[]} */
    const result = []
    /** Visit nested inline tokens, ignoring code and prose.
     * @param {import('markdown-it/lib/token.mjs').default[]} tokens Parsed Markdown.
     * @returns {void} Appends actual targets to the result.
     */
    function walk(tokens) {
      for (/** Current token value.
 * @type {import('markdown-it/lib/token.mjs').default}
 */
        const token of tokens) {
        if (token.type === 'image' || token.type === 'link_open') {
          result.push(token.attrGet(token.type === 'image'
            ? 'src'
            : 'href') || '')
        }
        if (token.children)
          walk(token.children)
      }
    }
    walk(markdown.parse(source.replace(frontMatter, ''), {}))
    return result
  }
  if (JSON.stringify(targets(text).map(move).map(markdown.normalizeLink)) !== JSON.stringify(targets(output)))
    throw new Error('附件引用无法无损重定位；请先改用明确的 Markdown 或 HTML 引用')
  return output
}
