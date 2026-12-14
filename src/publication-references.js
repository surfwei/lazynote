import { posix } from 'node:path'
import MarkdownIt from 'markdown-it'
import { publicResourceLink } from './collector.js'

/** @typedef {import('./publication.js').Article} Article */
/** @typedef {import('./publication.js').Bookmark} Bookmark */
/** @typedef {import('./shared.js').NoteRecord} NoteRecord */

/** Use the real Markdown grammar, including nested images and reference-style destinations.
 * @type {InstanceType<typeof MarkdownIt>} */
const parser = new MarkdownIt({ html: false })
/** Ignore comments, raw HTML and code when determining whether a file is actually needed.
 * @type {InstanceType<typeof MarkdownIt>} */
const visible = new MarkdownIt({ html: true })

/** Decode URL paths once. Never let encoded separators, schemes or absolute OS paths bypass selection.
 * @param {string} path Current source path.
 * @param {string} href Markdown destination.
 * @returns {string} Normalized workspace-relative path.
 */
export function localReference(path, href) {
  /** Ignore anchors and query strings when identifying a file.
   * @type {string} */
  const target = decodeURIComponent(href.split(/[?#]/, 1)[0])
  if (!target || target.startsWith('//') || /[\\:\u0000-\u001f]/.test(target))
    throw new Error('本地路径无效')
  return posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(path), target))
}

/** Visit links and nested images, without converting any markup into HTML.
 * @param {import('markdown-it').Token[]} tokens Parsed source tokens.
 * @param {(href:string)=>void} check Destination policy.
 * @returns {void} Throws on the first unsafe destination.
 */
function checkTokens(tokens, check) {
  for (/** Check even child tokens of a formatted label.
   * @type {import('markdown-it').Token} */ const token of tokens) {
    if (token.type === 'image' || token.type === 'link_open')
      check(token.attrGet(token.type === 'image' ? 'src' : 'href'))
    if (token.children)
      checkTokens(token.children, check)
  }
}

/** Include private candidates in ambiguity checks only; a same-name public article is not permission.
 * @param {Article[]} documents Selected articles and notes.
 * @param {NoteRecord[]} records Live local records, including unselected drafts and archives.
 * @returns {Map<string,string|null>} Unique local path or an ambiguous target.
 */
function wikiNames(documents, records) {
  /** Qualified names and unqualified titles share one disambiguation table.
   * @type {Map<string,string|null>} */
  const names = new Map()
  /** Add each path once, even when the title is also the filename.
   * @param {string} path Actual document path.
   * @param {string} title Human-readable title or alias.
   * @returns {void} Conflicting paths remain ambiguous.
   */
  function index(path, title) {
    for (/** A WikiLink may use a qualified name, filename, stem or explicit title.
     * @type {string} */ const name of [path, path.replace(/\.md$/i, ''), posix.basename(path), posix.basename(path).replace(/\.md$/i, ''), title]) {
      if (name)
        names.set(name, names.has(name) && names.get(name) !== path ? null : path)
    }
  }
  for (/** Consult current names, never copying a private record into a public artifact.
   * @type {NoteRecord} */ const item of records)
    index(item.archivePath || item.source, item.title)
  for (/** Also include selected archives not yet synchronized into the local index.
   * @type {Article} */ const item of documents)
    index(item.path, item.title)
  return names
}

/** Validate every exported byte stream before rendering or opening the checkout for writes.
 * @param {Article[]} documents Authorized full sources.
 * @param {Bookmark[]} bookmarks Authorized bookmark summaries only.
 * @param {NoteRecord[]} records Local names used only for disambiguation.
 * @returns {Map<string,string>} Necessary assets mapped to the public source authorizing them.
 */
export function checkPublicReferences(documents, bookmarks, records) {
  /** Only approved full sources can be a target of a path exposed in Markdown.
   * @type {Set<string>} */
  const selected = new Set()
  /** A path in a private comment, unused reference definition or example cannot grant permission.
   * @type {Map<string,string>} */
  const needed = new Map()
  for (/** A link to a bookmark's private archive path is not a link to its public URL.
   * @type {Article} */ const item of documents)
    selected.add(item.path)
  /** Lazy because most workspaces have no WikiLinks.
   * @type {Map<string,string|null>|undefined} */
  let names
  /** Evaluate the original, not just the fragment that will reach an HTML renderer.
   * @param {string} path Source owning this text.
   * @param {string} text Complete exported text, including metadata and comments.
   * @param {Article} [document] Only full documents may authorize required assets.
   * @returns {void} Throws with the offending public source but no private target bytes.
   */
  function inspect(path, text, document) {
    /** Check external links offline, and resolve only local references into the selected set.
     * @param {string} href Untrusted Markdown destination.
     * @returns {void} Unsafe links stop the whole export.
     */
    function check(href) {
      if (!href || href.startsWith('#') || /^mailto:/i.test(href))
        return
      if (/^https?:\/\//i.test(href)) {
        publicResourceLink(href)
        return
      }
      /** Resolve exactly one selected target, never a fallback filesystem lookup.
       * @type {string} */
      const target = localReference(path, href)
      if (!selected.has(target) && !needed.has(target))
        throw new Error('仅允许指向已公开的来源')
    }
    try {
      if (document) {
        /** Only parsed body destinations and a declared cover qualify as attached media.
         * @param {string} href Untrusted authored link or image.
         * @returns {void} Records local dependencies, not arbitrary files named in comments.
         */
        function requireAsset(href) {
          if (!href || /^(?:#|https?:\/\/|mailto:)/i.test(href))
            return
          /** The rest of the workspace is never an attachment namespace.
           * @type {string} */
          const target = localReference(path, href)
          if (target.startsWith('assets/'))
            needed.set(target, path)
        }
        checkTokens(visible.parse(document.body, {}), requireAsset)
        if (document.cover) {
          requireAsset(document.cover)
          check(document.cover)
        }
      }
      checkTokens(parser.parse(text, {}), check)
      for (/** Include aliases, comments, code examples and metadata containing WikiLinks.
       * @type {RegExpExecArray} */ const [, target] of text.matchAll(/\[\[([^\]\r\n]+)\]\]/g)) {
        names ??= wikiNames(documents, records)
        /** Only a unique, visible target is safe in raw source.
         * @type {string} */
        const key = target.split(/[|#]/, 1)[0].trim()
        if (key && !selected.has(names.get(key)))
          throw new Error('双链未公开、缺失或重名')
      }
      for (/** Even unused reference definitions and HTML attributes remain in the original file.
       * @type {RegExpExecArray} */ const match of text.matchAll(/(?:\]\(\s*|^\s*\[[^\]\n]+\]:\s*|\b(?:src|href)\s*=\s*["']?)(?:<([^>\n]+)>|([^\s)"'<>]+))/gim))
        check(match[1] || match[2])
      if (/(?:^|[\s"'`(<=])(?:\.{0,2}[\\/])*(?:(?:drafts|config|\.lazynote)[\\/]|\.env\b|publish\.txt\b|links\.md\b)/im.test(text))
        throw new Error('含私有工作区路径')
      for (/** Do not leave unapproved asset paths in comments or metadata.
       * @type {RegExpExecArray} */ const [, target] of text.matchAll(/(?:^|[\s"'`(<=])(?:\.{0,2}\/)*(assets\/[^\s"'`<>?#)]+)/gim)) {
        if (!needed.has(decodeURIComponent(target)))
          throw new Error('含未公开附件路径')
      }
      for (/** A literal path in a comment or custom field can reveal a private file, too.
       * @type {RegExpExecArray} */ const [, target] of text.matchAll(/(?:^|[\s"'`(<=])(?:\.{0,2}\/)*((?:notes|blogs|links)\/[^\n"'`<>]*?\.md)\b/gim)) {
        if (!selected.has(decodeURIComponent(target)))
          throw new Error('含未公开路径')
      }
    }
    catch {
      throw new Error(`${path} 含未公开、缺失、重名或不安全的引用，请检查原文、文件头和注释后重新预览`)
    }
  }
  for (/** Include the exact blog or note bytes, not just the displayed body.
   * @type {Article} */ const document of documents)
    inspect(document.path, document.original.toString('utf8'), document)
  for (/** Never inspect captured text or use it to authorize attachments.
   * @type {Bookmark} */ const item of bookmarks)
    inspect(item.path, [item.title, ...item.tags].join('\n'))
  return needed
}
