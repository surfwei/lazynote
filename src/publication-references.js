import { posix } from 'node:path'
import MarkdownIt from 'markdown-it'
import { publicResourceLink } from './collector.js'
import { createReferences } from './references.js'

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

/** Validate every exported byte stream before rendering or opening the checkout for writes.
 * @param {Article[]} documents Authorized full sources.
 * @param {Bookmark[]} bookmarks Authorized bookmark summaries only.
 * @param {NoteRecord[]} records Local names used only for disambiguation.
 * @param {import('./seo.js').Seo} seo Site and topic metadata destined for the same build.
 * @returns {Map<string,string>} Necessary assets mapped to the public source authorizing them.
 */
export function checkPublicReferences(documents, bookmarks, records, seo) {
  /** Only approved full sources can be a target of a path exposed in Markdown.
   * @type {Set<string>} */
  const selected = new Set()
  /** A path in a private comment, unused reference definition or example cannot grant permission.
   * @type {Map<string,string>} */
  const needed = new Map()
  for (/** A link to a bookmark's private archive path is not a link to its public URL.
   * @type {Article} */ const item of documents)
    selected.add(item.path)
  /** Resolve against private names too, so a public homonym cannot mask a private target.
   * @type {Map<string,import('./references.js').DocumentRecord>} */
  const candidates = new Map()
  for (/** Never use archived provenance as a document path.
   * @type {NoteRecord} */ const record of records)
    candidates.set(record.archivePath || record.source, record)
  for (/** Include allowlisted archives even before the first index sync.
   * @type {Article} */ const item of documents)
    candidates.set(item.path, { id: item.id, source: item.path, title: item.title, content: item.body })
  /** This index checks visibility only; it never becomes the public backlink graph.
   * @type {ReturnType<typeof createReferences>} */
  const references = createReferences([...candidates.values()])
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
      if (!needed.has(target) && !selected.has(target))
        checkTarget(href, 'markdown')
    }
    /** Resolve using the reader's grammar, then require an approved full source.
     * @param {string} target Authored wiki name or Markdown link.
     * @param {'wiki'|'markdown'} syntax Resolution rules.
     * @returns {void} Ambiguity, missing files and private targets are all blocking.
     */
    function checkTarget(target, syntax) {
      /** A bookmark summary has no public local path.
       * @type {import('./references.js').DocumentRecord|undefined} */
      const origin = candidates.get(path)
      if (!origin)
        throw new Error('收藏摘要不能公开内部引用')
      /** Reuse extensionless paths, title aliases and ambiguity rules.
       * @type {import('./references.js').Resolution} */
      const match = references.resolve(origin, target, syntax)
      if (match.status !== 'resolved' || !selected.has(match.record.archivePath || match.record.source))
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
        /** Only a unique, visible target is safe in raw source.
         * @type {string} */
        const key = target.split(/[|#]/, 1)[0].trim()
        if (key)
          checkTarget(key, 'wiki')
      }
      for (/** Even unused reference definitions and HTML attributes remain in the original file.
       * @type {RegExpExecArray} */ const match of text.matchAll(/(?:\]\(\s*|^\s*\[[^\]\n]+\]:\s*|\b(?:src|href)\s*=\s*["']?)(?:<([^>\n]+)>|([^\s)"'<>]+))/gim))
        check(match[1] || match[2])
      /** Normalize separators before recognizing paths; keep escaped spaces inside tokens.
       * Comment delimiters are not part of a bare filename.
       * @type {string} */
      const raw = text.replace(/%(?:2e|2f|5c)/gi, decodeURIComponent).replaceAll('\\', '/').replaceAll('<!--', ' ')
      if (/(?<![\w/])(?:\.{0,2}\/)*(?:(?:drafts|config|\.lazynote)\/|\.env\b|publish\.txt\b|links\.md\b)/i.test(raw))
        throw new Error('含私有工作区路径')
      for (/** Do not leave unapproved asset paths in comments or metadata.
       * @type {RegExpExecArray} */ const [, target] of raw.matchAll(/(?<![\w/])(?:\.{0,2}\/)*(assets\/[^\s"'`<>?#)]+)/gi)) {
        if (!needed.has(decodeURIComponent(target)))
          throw new Error('含未公开附件路径')
      }
      for (/** Explicit workspace paths and dot-relative references can include spaces.
       * @type {RegExpExecArray} */ const [literal] of raw.matchAll(/(?<![\w/])(?:\/?(?:notes|blogs|links)\/|\.\.?\/)[^\r\n"'`<>()\[\]]*?\.md\b/gi)) {
        /** Decode the matched filename, never the rest of the surrounding prose.
         * @type {string} */
        const target = decodeURIComponent(literal)
        /** Resolve relative references from this document, not from the checkout root.
         * @type {string} */
        const resolved = target.startsWith('.') ? posix.join(posix.dirname(path), target) : posix.normalize(target.replace(/^\//, ''))
        if (!selected.has(resolved))
          throw new Error('含未公开路径')
      }
      for (/** Bare filenames may also be plain prose or old archive provenance. Reject a
       * local sibling or subdirectory path when it actually identifies private material.
       * @type {RegExpExecArray} */ const [target] of raw.matchAll(/(?<![\p{L}\p{M}\p{N}_./%-])[\p{L}\p{M}\p{N}_./%-]+\.md\b/giu)) {
        /** Use the same live snapshot that disambiguates WikiLinks.
         * @type {string} */
        const resolved = posix.join(posix.dirname(path), decodeURIComponent(target))
        if (candidates.has(resolved) && !selected.has(resolved))
          throw new Error('含未公开路径')
      }
    }
    catch {
      throw new Error(`${path} 含未公开、缺失、重名或不安全的引用，请检查原文、文件头和注释后重新预览`)
    }
  }
  for (/** Include the exact blog or note bytes, not just the displayed body.
   * @type {Article} */ const document of documents) {
    inspect(document.path, document.original.toString('utf8'), document)
    // YAML escapes can produce a private reference that is not literal in the original.
    inspect(document.path, [document.title, document.description, document.category, ...document.tags].join('\n'))
  }
  inspect('config/seo.yml', `${seo.title}\n${seo.description}`)
  for (/** The renderer may publish topic titles and descriptions, not just site-wide fields.
   * @type {import('./seo.js').TopicSeo} */ const topic of Object.values(seo.topics))
    inspect('config/seo.yml', `${topic.title ?? ''}\n${topic.description}`)
  for (/** Never inspect captured text or use it to authorize attachments.
   * @type {Bookmark} */ const item of bookmarks)
    inspect('publish.txt 收藏标题或标签', [item.title, ...item.tags].join('\n'))
  return needed
}
