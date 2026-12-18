import MarkdownIt from 'markdown-it'
import { isMap, parseDocument } from 'yaml'
import { frontMatter } from './front-matter.js'

/** @typedef {Pick<import('./shared.js').NoteRecord, 'id'|'source'|'title'|'content'> & Partial<Pick<import('./shared.js').NoteRecord, 'archivePath'|'kind'|'collectedContent'|'resourceType'>>} DocumentRecord */
/** @typedef {{status:'resolved', record:DocumentRecord}|{status:'missing'|'ambiguous'}} Resolution */
/** @typedef {{references: ReturnType<typeof createReferences>, record: DocumentRecord, href: (record:DocumentRecord)=>string}} ReferenceContext */

/** Hide valid leading YAML metadata in both rendered Markdown and backlink discovery.
 * @param {string} content Original Markdown, optionally beginning with a metadata mapping.
 * @returns {string} Authored body; malformed headers and ordinary thematic rules remain visible.
 */
export function articleBody(content) {
  /** Only a document-leading, closed metadata block can be removed.
   * @type {RegExpMatchArray|null} */
  const front = content.match(frontMatter)
  if (!front)
    return content
  /** Inspect the YAML node without resolving aliases or constructing arbitrary application objects.
   * @type {import('yaml').Document} */
  const document = parseDocument(front[1])
  return !document.errors.length && isMap(document.contents)
    ? content.slice(front[0].length)
    : content
}

/** A duplicate remains ambiguous, even when several aliases for one record coincide.
 * @param {Map<string,DocumentRecord|null>} index File paths or bare names.
 * @param {string} key Exact spelling of one alias.
 * @param {DocumentRecord} record Document claiming the alias.
 * @returns {void}
 */
function indexName(index, key, record) {
  if (key)
    index.set(key, index.has(key) && index.get(key)?.id !== record.id ? null : record)
}

/** Walk decoded path segments without letting a URL parser silently clamp excess parents.
 * @param {string} base Workspace root or the document path.
 * @param {string} target Decoded file reference.
 * @returns {string} Workspace path or an empty key for an invalid destination.
 */
function documentPath(base, target) {
  if (!target || /^(?:\/|[a-z][a-z\d+.-]*:)|[\\\u0000-\u001f\u007f]/i.test(target))
    return ''
  /** Start at the referring directory, not the application URL.
   * @type {string[]} */
  const parts = base.split('/')
  parts.pop()
  for (/** One directory or file segment.
   * @type {string} */ const part of target.split('/')) {
    if (part === '..') {
      if (!parts.pop())
        return ''
    }
    else if (part !== '.')
      parts.push(part)
  }
  return parts.join('/')
}

/** Only managed paths can contribute targets or backlink evidence.
 * @param {DocumentRecord} record Snapshot member.
 * @returns {boolean} Whether this record lives in either managed tree.
 */
function managed(record) {
  return /^(?:notes|links)\/.+\.md$/i.test(record.archivePath || record.source)
}

/** Resolve only against the caller's current snapshot, never the local filesystem.
 * @param {DocumentRecord[]} records Records visible to this reader or publication.
 * @returns {{resolve:(record:DocumentRecord, target:string, syntax:'markdown'|'wiki')=>Resolution, backlinks:(record:DocumentRecord)=>DocumentRecord[]}} Snapshot-bound lookup.
 */
export function createReferences(records) {
  /** Index the actual location, not a bookmark's URL inbox path.
   * @type {Map<string, DocumentRecord|null>} */
  const paths = new Map()
  /** Bare wiki names must be unique across titles and filenames.
   * @type {Map<string, DocumentRecord|null>} */
  const names = new Map()
  for (/** One visible file.
   * @type {DocumentRecord} */ const record of records) {
    /** Only a live or archived document can be a file target.
     * @type {string} */
    const path = record.archivePath || record.source
    if (!managed(record))
      continue
    /** The explicit extension distinguishes the complete file name from an authored title.
     * @type {string} */
    const name = path.slice(path.lastIndexOf('/') + 1)
    indexName(paths, path, record)
    if (!/\.md\.md$/i.test(path))
      indexName(paths, path.slice(0, -3), record)
    indexName(names, name, record)
    indexName(names, name.slice(0, -3), record)
    indexName(names, record.title, record)
  }

  /** Interpret Markdown against the current directory and wiki names against the snapshot.
   * @param {DocumentRecord} record File containing the link.
   * @param {string} target Markdown href or wiki name without display text.
   * @param {'wiki'|'markdown'} syntax Authored reference syntax.
   * @returns {Resolution} Matching record, never an arbitrary URL.
   */
  function resolve(record, target, syntax) {
    /** A wiki name is literal text; only Markdown destinations are URL encoded.
     * @type {string} */
    let name = target
    if (syntax === 'markdown') {
      try {
        name = decodeURIComponent(target.split(/[?#]/, 1)[0])
      }
      catch {
        return { status: 'missing' }
      }
    }
    /** Wiki paths start at the workspace root unless explicitly relative.
     * @type {string} */
    const base = syntax === 'wiki' && !/^\.\.?\//.test(name) ? '' : record.archivePath || record.source
    /** Never fall back to a basename after an explicit path failed.
     * @type {DocumentRecord|null|undefined} */
    const match = syntax === 'wiki' && !name.includes('/')
      ? names.get(name)
      : paths.get(documentPath(base, name))
    if (match === null)
      return { status: 'ambiguous' }
    return match ? { status: 'resolved', record: match } : { status: 'missing' }
  }

  /** Build only if a reader asks for backlinks, once per snapshot.
   * @type {Map<string, DocumentRecord[]>|undefined} */
  let incoming
  /** Collect referring documents, excluding repeated and self references.
   * @param {DocumentRecord} record Current reading destination.
   * @returns {DocumentRecord[]} Other documents in snapshot order.
   */
  function backlinks(record) {
    if (!incoming) {
      incoming = new Map()
      for (/** Source document, processed in one contiguous pass.
       * @type {DocumentRecord} */ const source of records) {
        /** Only visible prose can link to another document.
         * @type {string} */
        const body = source.kind === 'link'
          ? source.resourceType === 'article' ? source.collectedContent : ''
          : source.content
        if (!managed(source) || !body?.includes('['))
          continue
        for (/** A Markdown paragraph, heading or table cell with inline text.
         * @type {import('markdown-it').Token} */ const block of scanner.parse(articleBody(body), {})) {
          if (block.type !== 'inline')
            continue
          for (/** Ignore image alternatives, code and formatted text.
           * @type {import('markdown-it').Token} */ const token of block.children) {
            /** Same resolution as the clickable anchor.
             * @type {Resolution|null} */
            const target = resolveLink(token, source, resolve)
            if (target?.status !== 'resolved' || target.record.id === source.id)
              continue
            /** Each source can contribute at most one row to a given destination.
             * @type {DocumentRecord[]|undefined} */
            const list = incoming.get(target.record.id)
            if (!list)
              incoming.set(target.record.id, [source])
            else if (list.at(-1) !== source)
              list.push(source)
          }
        }
      }
    }
    return incoming.get(record.id) || []
  }
  return { resolve, backlinks }
}

/** Parse wiki aliases as literal labels inside the Markdown inline grammar, not in code blocks.
 * @param {import('markdown-it').StateInline} state Current inline input.
 * @param {boolean} silent Whether Markdown is just scanning a surrounding label.
 * @returns {boolean} Whether one complete wiki reference was consumed.
 */
export function wikiLink(state, silent) {
  if (state.linkLevel || !state.src.startsWith('[[', state.pos))
    return false
  /** Keep aliases within one line and don't swallow another opening bracket.
   * @type {RegExpMatchArray|null} */
  const match = state.src.slice(state.pos, state.posMax).match(/^\[\[([^\[\]|\n]+)(?:\|([^\[\]\n]*))?\]\]/)
  if (!match || !match[1].trim())
    return false
  if (!silent) {
    /** No raw wiki destination is ever placed into an href attribute.
     * @type {import('markdown-it').Token} */
    const open = state.push('link_open', 'a', 1)
    open.meta = { wiki: match[1].trim() }
    state.push('text', '', 0).content = match[2]?.trim() || open.meta.wiki
    state.push('link_close', 'a', -1)
  }
  state.pos += match[0].length
  return true
}

/** Backlink discovery needs no renderer, highlighting or external URL auto-detection.
 * @type {InstanceType<typeof MarkdownIt>} */
const scanner = new MarkdownIt({ html: false })
scanner.inline.ruler.before('link', 'wiki_link', wikiLink)

/** Share the exact destination policy across backlinks and rendering.
 * @param {import('markdown-it').Token} token Inline Markdown token.
 * @param {DocumentRecord} record Referring document.
 * @param {ReturnType<typeof createReferences>['resolve']} resolve Current lookup.
 * @returns {Resolution|null} Internal reference result, or null for other inline content.
 */
function resolveLink(token, record, resolve) {
  if (token.type !== 'link_open')
    return null
  if (token.meta?.wiki)
    return resolve(record, token.meta.wiki, 'wiki')
  /** MarkdownIt normalizes ordinary URLs, unlike literal wiki names.
   * @type {string} */
  const target = token.attrGet('href') || ''
  return /^(?:https?:\/\/|mailto:)/i.test(target) ? null : resolve(record, target, 'markdown')
}

/** Rewrite internal links after MarkdownIt has resolved reference definitions and automatic URLs.
 * @param {import('markdown-it').StateCore} state Full parsed document and per-render context.
 * @returns {void}
 */
function rewriteReferences(state) {
  /** The caller supplies navigation for its own authorized record set.
   * @type {ReferenceContext} */
  const { references, record, href } = state.env
  for (/** Inline text is separate from code blocks and diagram source.
   * @type {import('markdown-it').Token} */ const block of state.tokens) {
    if (block.type !== 'inline')
      continue
    /** Links cannot nest; label markup between these tokens remains intact.
     * @type {string} */
    let warning = ''
    for (/** Inline token outside image alternative text.
     * @type {import('markdown-it').Token} */ const token of block.children) {
      if (token.type === 'link_close' && warning) {
        token.type = 'reference_warning'
        token.content = warning
        warning = ''
      }
      /** Only caller-generated links may use the default MarkdownIt anchor renderer.
       * @type {Resolution|null} */
      const result = resolveLink(token, record, references.resolve)
      if (!result)
        continue
      token.attrs = null
      token.type = 'reference_open'
      if (result.status === 'resolved')
        token.attrSet('href', href(result.record))
      else {
        token.tag = 'span'
        token.attrSet('class', 'reference-problem')
        warning = result.status === 'ambiguous' ? '（目标重名，请指定路径）' : '（未找到目标）'
      }
    }
  }
}

/** Install once on a MarkdownIt reader; pass a ReferenceContext to each render.
 * @param {InstanceType<typeof MarkdownIt>} parser MarkdownIt instance with source HTML disabled.
 * @returns {void}
 */
export function referenceLinks(parser) {
  parser.core.ruler.before('block', 'article_body', /** Exclude valid metadata only.
   * @param {import('markdown-it').StateCore} state Normalized Markdown.
   * @returns {void}
   */ state => { state.src = articleBody(state.src) })
  parser.inline.ruler.before('link', 'wiki_link', wikiLink)
  parser.core.ruler.after('linkify', 'workspace_references', rewriteReferences)
  parser.renderer.rules.reference_warning = /** Close an inert label with a visible diagnosis.
   * @param {import('markdown-it').Token[]} tokens Parsed label tokens.
   * @param {number} index Warning position.
   * @returns {string} Escaped feedback without a link.
   */ (tokens, index) => `${parser.utils.escapeHtml(tokens[index].content)}</span>`
}
