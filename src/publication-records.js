import { publicResourceLink } from './collector.js'
import { renderPublicContent } from './publication-html.js'
import { localReference } from './publication-references.js'
import { createReferences } from './references.js'
import { taxonomyFields, termKey } from './taxonomy.js'

/** @typedef {Awaited<ReturnType<typeof import('./publication.js').selectPublication>>} Selection */
/** @typedef {import('./taxonomy.js').Taxonomy} Taxonomy */
/** @typedef {import('./references.js').DocumentRecord} DocumentRecord */
/** @typedef {{kind:'article'|'note'|'link',id:string,title:string,category:string|null,tags:string[],date:string,href:string,html:string,description:string,cover:string,outgoing:string[]}} PublicRecord */

/** Only stable single-segment paths, independent of display names and checkout layout.
 * @param {Selection} selection Approved documents and summaries.
 * @returns {Map<string,string>} Canonical public folder by source identity.
 */
export function documentRoutes(selection) {
  /** One path per public identity, including documents without an authored slug.
   * @type {Map<string,string>} */
  const routes = new Map()
  /** Reject ambiguities on case-insensitive hosts before touching the checkout.
   * @type {Set<string>} */
  const reserved = new Set()
  for (/** Input paths are never used as output addresses.
   * @type {import('./publication.js').Article} */ const item of [...selection.articles, ...selection.notes]) {
    /** Stable UUID fallback, even when the title changes.
     * @type {string} */
    const slug = item.slug ?? item.id
    /** Separate namespaces avoid collisions between blogs and standalone notes.
     * @type {string} */
    const route = `${item.path.startsWith('blogs/') ? 'blogs' : 'notes'}/${slug}/`
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(slug) || reserved.has(termKey(route)))
      throw new Error(`${item.path} 的 slug 无效或与另一公开地址冲突`)
    reserved.add(termKey(route))
    routes.set(item.id, route)
  }
  return routes
}

/** Build a reader and discovery projection without originals, source paths, raw YAML or private references.
 * @param {Selection} selection Already permission-checked sources and asset bytes.
 * @param {Taxonomy} taxonomy Public name resolution, never serialized as a whole.
 * @returns {PublicRecord[]} Only published metadata, sanitized HTML and destination identities.
 */
export function publicRecords(selection, taxonomy) {
  /** All target routes must exist before resolving the first link.
   * @type {Map<string,string>} */
  const routes = documentRoutes(selection)
  /** Local paths exist only while resolving references, never in returned records.
   * @type {DocumentRecord[]} */
  const sources = []
  /** Visible public articles and notes only.
   * @type {import('./publication.js').Article[]} */
  const documents = [...selection.articles, ...selection.notes]
  for (/** Same authorized inputs as the source reviewer.
   * @type {import('./publication.js').Article} */ const item of documents)
    sources.push({ id: item.id, title: item.title, source: item.path, content: item.body })
  /** Lookup includes unique wiki titles and relative Markdown paths.
   * @type {ReturnType<typeof createReferences>} */
  const references = createReferences(sources)
  /** Only outgoing edges that actually appear in rendered HTML are public.
   * @type {PublicRecord[]} */
  const records = []
  for (/** Every document lives exactly two folders below the static root.
   * @type {[number,import('./publication.js').Article]} */ const [index, item] of documents.entries()) {
    /** Author-approved image mapped to a hashed public path, never fetched remotely.
     * @param {string} target Original image destination.
     * @returns {string} Safe root-relative asset name or no asset.
     */
    function asset(target) {
      if (!target || /^(?:#|[a-z][a-z\d+.-]*:)/i.test(target))
        return ''
      return selection.assets.get(localReference(item.path, target))?.path ?? ''
    }
    /** Deduplicate multiple links from the same document.
     * @type {Set<string>} */
    const outgoing = new Set()
    /** Resolve after parsing Markdown; neither comments nor code grant backlinks.
     * @type {string} */
    const html = renderPublicContent(item.body, {
      /** Use the same scanner for wiki aliases and Markdown references.
       * @param {string} target Original URL or wiki name.
       * @param {'wiki'|'markdown'} syntax Reference grammar.
       * @returns {string|null} Browser navigation or a suppressed destination.
       */
      link(target, syntax) {
        if (syntax === 'markdown') {
          if (/^https?:\/\//i.test(target))
            return publicResourceLink(target)
          if (target.startsWith('#'))
            return target
          if (!target || /^[a-z][a-z\d+.-]*:/i.test(target))
            return null
          /** Inline links to checked raster attachments may open the image itself.
           * @type {string} */
          const image = asset(target)
          if (image)
            return `../../${image}`
        }
        /** Normalize root-absolute Markdown targets to the public source tree, not the deployment host.
         * @type {string} */
        const name = target.split('#', 1)[0]
        /** A local absolute Markdown path is rooted at the workspace, like a qualified wiki path.
         * @type {import('./references.js').Resolution} */
        const match = syntax === 'markdown' && name.startsWith('/')
          ? references.resolve(sources[index], localReference(item.path, name), 'wiki')
          : references.resolve(sources[index], name, syntax)
        if (match.status !== 'resolved')
          return null
        if (match.record.id !== item.id)
          outgoing.add(match.record.id)
        return `../../${encodeURI(routes.get(match.record.id))}`
      },
      /** Markdown images must resolve to a checked local raster file.
       * @param {string} target Original source.
       * @returns {string|null} Relative image path or fallback to alternative text.
       */
      image(target) {
        /** Never inline arbitrary data URLs or remote tracking pixels.
         * @type {string} */
        const path = asset(target)
        return path ? `../../${path}` : null
      },
    })
    /** Aliases are folded before counting or generating links.
     * @type {ReturnType<typeof taxonomyFields>} */
    const { category, tags } = taxonomyFields(item, taxonomy)
    records.push({
      kind: item.path.startsWith('blogs/') ? 'article' : 'note', id: item.id,
      title: item.title, category, tags, date: item.date, href: routes.get(item.id), html,
      description: item.description ?? '', cover: asset(item.cover), outgoing: [...outgoing],
    })
  }
  for (/** A bookmark has no published archive date, capture, category or local identity.
   * @type {import('./publication.js').Bookmark} */ const item of selection.bookmarks) {
    records.push({
      kind: 'link', id: item.url, title: item.title, href: item.url, tags: taxonomyFields(item, taxonomy).tags,
      category: null, date: '', html: '', description: '', cover: '', outgoing: [],
    })
  }
  return records
}
