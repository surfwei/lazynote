import MarkdownIt from 'markdown-it'

/** Markdown structure is used only to locate code and verify relocated references.
 * @type {InstanceType<typeof MarkdownIt>}
 */
const markdown = new MarkdownIt({ html: true })

/** A bare task label retains the original Markdown spelling.
 * @type {RegExp}
 */
const bareTaskTag = /^[\p{L}\p{N}_][\p{L}\p{N}_.+-]*$/u
/** Task label tokens, with JSON-quoted names for labels containing whitespace or punctuation.
 * @type {RegExp}
 */
const taskTagToken = /#([\p{L}\p{N}_][\p{L}\p{N}_.+-]*|"(?:[^"\\\u0000-\u001F]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*")/gu
/** Only whole tokens in a contiguous line-end suffix are labels.
 * @type {RegExp}
 */
const taskTagSuffix = new RegExp(`(?:[ \\t]+${taskTagToken.source})+[ \\t]*$`, 'u')

/** Render a tag without changing its name when it is imported from another task list.
 * @param {string} tag Exact nonempty tag name.
 * @returns {string} Markdown suffix token.
 */
export function taskTag(tag) {
  return `#${bareTaskTag.test(tag) ? tag : JSON.stringify(tag)}`
}

/** Separate only a first-line, whitespace-delimited suffix of literal task tags.
 * @param {string} raw Authored task span, including any notes and identity.
 * @returns {{content: string; tags: string[]}} Display material without changing source bytes.
 */
export function taskMaterial(raw) {
  /** First-line boundary; supplementary notes are never parsed for tags.
   * @type {number} */
  const end = raw.search(/[\r\n]/)
  /** Exact first task line, excluding its original line ending.
   * @type {string} */
  const first = end < 0
    ? raw
    : raw.slice(0, end)
  /** Contiguous literal suffix tokens, including their separator whitespace.
   * @type {RegExpMatchArray|null} */
  const suffix = first.match(taskTagSuffix)
  if (!suffix)
    return { content: raw, tags: [] }
  /** Source-ordered unique tags; case remains authored.
   * @type {string[]} */
  const tags = [
    ...new Set(Array.from(suffix[0].matchAll(taskTagToken), /** Decode an exact bare or quoted label.
     * @param {RegExpMatchArray} token Matched source token.
     * @returns {string} Authored tag name.
     */ token => token[1].startsWith('"') ? JSON.parse(token[1]) : token[1])),
  ]
  return { content: first.slice(0, suffix.index) + raw.slice(first.length), tags }
}

/** Recover task UUIDs from reference definitions and existing identity comments.
 * @param {string} raw Task span or generated daily archive.
 * @returns {string[]} Every identity in source order, including duplicates.
 */
export function taskIdentities(raw) {
  return Array.from(raw.matchAll(/<!-- lazynote:([a-f0-9-]{36}) -->|^\[ln:([a-f0-9-]{36})\]: #\r?$/gm), /** Read either supported spelling without changing the UUID.
   * @param {RegExpExecArray} match Identity marker.
   * @returns {string} Stable task UUID.
   */ match => match[1] || match[2])
}

/** Strictly parse grouped tasks before any persistence is attempted.
 * @param {string} text Complete todos.md bytes.
 * @returns {{items: (import('./shared.js').Segment & {due: string | null; line: number})[]; errors: {line: number; message: string}[]}} Task spans and all line diagnostics.
 */
export function parseTodos(text) {
  /** Complete source spans for tasks and indented notes.
   * @type {(import('./shared.js').Segment & {due: string | null; line: number})[]} */
  const items = []
  /** Accumulated line diagnostics; callers must abort writes if nonempty.
   * @type {{line: number; message: string}[]} */
  const errors = []
  /** Headings already encountered in this source.
   * @type {Set<string>} */
  const headings = new Set()
  /** Stable task identities already encountered.
   * @type {Set<string>} */
  const identities = new Set()
  /** Current deadline; undefined means no valid group has begun.
   * @type {string | null | undefined} */
  let due
  /** Task span currently receiving supplementary lines.
   * @type {(typeof items)[number] | undefined} */
  let current
  /** Current offset value.
 * @type {number}
 */
  let offset = 0
  /** Current number value.
 * @type {number}
 */
  let number = 0
  for (/** Current raw value.
 * @type {string}
 */
    const raw of text.match(/[^\n]*(?:\n|$)/g) || []) {
    if (!raw)
      continue
    number++
    /** Current line value.
 * @type {string}
 */
    const line = raw.replace(/\r?\n$/, '')
    /** Current heading value.
 * @type {RegExpMatchArray | null}
 */
    const heading = line.match(/^## (.+)$/)
    if (heading) {
      current = undefined
      /** Current value value.
 * @type {string}
 */
      const value = heading[1].trimEnd()
      /** Current instant value.
 * @type {Date | null}
 */
      const instant = /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? new Date(`${value}T12:00:00Z`)
        : null
      if (value !== '待安排' && (!instant || Number.isNaN(instant.getTime()) || instant.toISOString().slice(0, 10) !== value))
        errors.push({ line: number, message: '日期分组必须是真实 YYYY-MM-DD 或 待安排' })
      if (headings.has(value))
        errors.push({ line: number, message: '重复日期分组' })
      headings.add(value)
      due = value === '待安排'
        ? null
        : value
    }
    else if (/^- \[[ x]\] \S/i.test(line)) {
      if (due === undefined)
        errors.push({ line: number, message: '任务必须位于日期或待安排分组下' })
      if (!taskMaterial(line).content.replace(/^- \[[ x]\][ \t]*/i, '').trim())
        errors.push({ line: number, message: '任务不能只有标签，必须包含任务内容' })
      current = {
        start: offset,
        end: offset + raw.length,
        raw,
        due: due || null,
        line: number,
      }
      items.push(current)
    }
    else if (line.trim() && !/^# [^#]/.test(line)) {
      if (current && (/^[ \t]+\S/.test(line) || /^<!-- lazynote:[a-f0-9-]{36} -->$/.test(line) || /^\[ln:[a-f0-9-]{36}\]: #$/.test(line))) {
        current.end = offset + raw.length
        current.raw = text.slice(current.start, current.end)
      }
      else {
        errors.push({ line: number, message: '只允许分组标题、任务和缩进补充说明' })
      }
    }
    else if (current && !line.trim()) {
      current.end = offset + raw.length
      current.raw = text.slice(current.start, current.end)
    }
    offset += raw.length
  }
  for (/** Current item value.
 * @type {import('./shared.js').Segment & { due: string | null; line: number; }}
 */
    const item of items) {
    /** Stable identities in either source spelling.
     * @type {string[]} */
    const markers = taskIdentities(item.raw)
    for (/** Current task identity.
     * @type {string} */
      const marker of markers) {
      if (identities.has(marker) || markers.length > 1)
        errors.push({ line: item.line, message: '重复任务标识' })
      identities.add(marker)
    }
  }
  return { items, errors }
}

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

/** Rewrite local Markdown/HTML attachment targets for a root-to-monthly move.
 * @param {string} text Authored Markdown.
 * @param {string} prefix Relative route back to the content root.
 * @returns {string} Markdown whose relative references retain the same targets.
 * @throws {Error} Rejects ambiguous local reference syntax before destructive changes.
 */
export function relocateReferences(text, prefix) {
  /** Relocate one reference, leaving explicit protocols and fragment links alone.
   * @param {string} target Original target.
   * @returns {string} Relocated target.
   */
  function move(target) {
    if (!target || /^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(target))
      return target
      /** Current decoded value.
 * @type {string}
 */
    let decoded
    try {
      decoded = decodeURIComponent(target)
    }
    catch { throw new Error('附件引用编码无效，请先修正引用') }
    if (decoded.includes('\\') || /(?:^|\/)\.\.(?:\/|$)/.test(decoded) || decoded.includes('\0'))
      throw new Error('附件引用包含不安全的上级路径，请先改为工作区内路径')
    return prefix + target.replace(/^\.\//, '')
  }
  /** Current offsets value.
 * @type {number[]}
 */
  const offsets = [0]
  for (/** Current match value.
 * @type {RegExpExecArray}
 */
    const match of text.matchAll(/\n/g))
    offsets.push(match.index + 1)
  /** Literal code and metadata regions that must remain byte-identical.
   * @type {{start: number; end: number}[]} */
  const protectedRanges = []
  /** Current front value.
 * @type {RegExpMatchArray | null}
 */
  const front = text.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)
  if (front)
    protectedRanges.push({ start: 0, end: front[0].length })
  for (/** Current token value.
 * @type {import('markdown-it').Token}
 */
    const token of markdown.parse(text, {})) {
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
  function destination(start) {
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
      destination(match.index + match[0].length)
  }
  for (/** Current match value.
 * @type {RegExpExecArray}
 */
    const match of text.matchAll(/^ {0,3}\[[^\]\n]+\]:[ \t]*/gm)) {
    if (!protectedAt(match.index))
      destination(match.index + match[0].length)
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
    walk(markdown.parse(source, {}))
    return result
  }
  if (JSON.stringify(targets(text).map(move)) !== JSON.stringify(targets(output)))
    throw new Error('附件引用无法无损重定位；请先改用明确的 Markdown 或 HTML 引用')
  return output
}
