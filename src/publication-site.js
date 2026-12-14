import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseHTML } from 'linkedom'
import { publicRecords } from './publication-records.js'
import { publicGroups } from './publication-groups.js'
import { termKey } from './taxonomy.js'
import { scopeSeo } from './seo.js'
import { relatedRecords, topicArchive } from './topics.js'

/** @typedef {import('./publication-records.js').PublicRecord} PublicRecord */
/** @typedef {import('./seo.js').Seo} Seo */
/** @typedef {{href:string,title:string,description?:string,index:boolean,cover?:string,html:string,article?:boolean,section:string}} Page */
/** @typedef {import('./publication-groups.js').Group} Group */

/** One section per primary navigation item.
 * @type {Record<string,string>} */
const sections = { '': '博客', 'notes/': '笔记', 'links/': '收藏', 'categories/': '分类', 'tags/': '标签', 'archives/': '年月归档', 'search/': '搜索' }
/** Mixed collections distinguish bookmarks that leave the site from local articles and notes.
 * @type {Record<PublicRecord['kind'],string>} */
const labels = { article: '博客', note: '笔记', link: '收藏' }

/** Escape both text nodes and double-quoted attributes, including XML locations.
 * @param {string} text Dynamic author or configuration text.
 * @returns {string} Text without active markup.
 */
export function escape(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/** Directory index links work regardless of the deployment mount point or canonical domain.
 * @param {string} current Current page path with trailing slash.
 * @param {string} target Generated route or validated bookmark URL.
 * @returns {string} Escaped attribute value.
 */
export function relativeHref(current, target) {
  if (/^https?:\/\//i.test(target))
    return escape(target)
  return '../'.repeat(current.split('/').length - 1) + encodeURI(target) || './'
}

/** Ship the Web reader, never the settings bundle or a workspace directory.
 * @param {string} site Staged static output.
 * @returns {Promise<void>} Browser-ready assets relative to the static root.
 */
async function writeAssets(site) {
  /** Bun embeds each compile.assets entry under its basename beside the executable.
   * @type {boolean} */
  const compiled = import.meta.url.startsWith('file:///$bunfs/')
  /** The native executable and npm both include the compiled reader under dist.
   * @type {URL} */
  const dist = new URL(compiled ? './dist/' : '../dist/', import.meta.url)
  /** Only the dedicated search page also supports a standalone search fallback.
   * @type {URL} */
  const client = new URL(compiled ? './' : './client/', import.meta.url)
  for (/** Standalone browser modules have no app or workspace dependencies.
   * @type {string} */ const script of ['publication-search.js', 'search.js'])
    await writeFile(join(site, script), await readFile(new URL(script, client)))
  /** Scope the static document styles away from the mounted application.
   * @type {string} */
  const reader = await readFile(new URL('publication/reader.css', dist), 'utf8')
  await writeFile(join(site, 'site.css'), reader + '\n' + await readFile(new URL('./publication.css', import.meta.url), 'utf8'))
  for (/** Fixed build outputs only; no directory traversal into settings or other tools.
   * @type {string} */ const name of ['reader.js', 'favicon.svg'])
    await writeFile(join(site, name), await readFile(new URL(`publication/${name}`, dist)))
  await mkdir(join(site, 'vendor'))
  await writeFile(join(site, 'vendor/CARBON-LICENSE'), await readFile(new URL('vendor/CARBON-LICENSE', dist)))
  for (/** Preserve the SIL Open Font License for each family.
   * @type {string} */ const license of ['IBM-Plex-LICENSE.txt', 'IBM-Plex-Mono-LICENSE.txt'])
    await writeFile(join(site, license), await readFile(new URL(license, dist)))
}

/** Embed only text a visitor can read. Escaping '<' keeps even code examples inside the JSON block.
 * @param {PublicRecord[]} records Already approved, rendered records.
 * @returns {string} Inert data without source files, internal paths, IDs or graph metadata.
 */
function searchIndex(records) {
  return JSON.stringify(records.map(/** Select fields explicitly, especially for bookmark summaries.
   * @param {PublicRecord} record Public display projection.
   * @returns {object} Searchable text and a link relative to the search page.
   */ ({ kind, title, tags, category, date, href, html, description }) => {
    if (kind === 'link')
      return { kind, title, tags, url: href, href }
    /** Decode entities and remove markup without re-reading the original Markdown.
     * @type {string} */
    const content = parseHTML(`<article>${html}</article>`).document.documentElement.textContent.replace(/\s+/g, ' ').trim()
    return { kind, title, tags, category, date, description, content, href: relativeHref('search/', href) }
  })).replaceAll('<', '\\u003c')
}

/** Readers and crawlers receive the same standalone HTML.
 * @param {string} site Staging directory.
 * @param {import('./publication-records.js').Selection} selection Approved sources only.
 * @param {import('./taxonomy.js').Taxonomy} taxonomy Dictionary for resolving terms used by public records.
 * @param {Seo} seo Validated publication settings.
 * @returns {Promise<void>} Writes the deployable directory, not originals or workspace data.
 */
export async function buildSite(site, selection, taxonomy, seo) {
  /** The sole input to all page listings and discovery products.
   * @type {PublicRecord[]} */
  const records = publicRecords(selection, taxonomy)
  /** Every group and its count is scoped to this exact public build.
   * @type {ReturnType<typeof publicGroups>} */
  const groups = publicGroups(records, taxonomy)
  /** Never derive permissions from just the visible subset of a dictionary.
   * @type {Record<string,import('./seo.js').TopicSeo>} */
  const { topics } = scopeSeo(seo, taxonomy)
  /** Invert only links actually rendered on public pages. No local backlink index is consulted.
   * @type {Map<string,PublicRecord[]>} */
  const incoming = new Map()
  for (/** Public names only, including a consistent spelling for pending tag variants.
   * @type {PublicRecord} */ const record of records) {
    for (/** Normalize variants before scoring, so they cannot suggest their own topic page.
     * @type {number} */ let i = 0; i < record.tags.length; i++)
      record.tags[i] = groups.tags.get(termKey(record.tags[i])).name
    for (/** Each outgoing ID occurs at most once in the rendered projection.
     * @type {string} */ const id of record.outgoing) {
      if (!incoming.has(id))
        incoming.set(id, [])
      incoming.get(id).push(record)
    }
  }
  /** Use only published destinations as identities. Never serialize local IDs, paths or the dictionary.
   * @type {Map<PublicRecord,number>} */
  const positions = new Map()
  for (/** Compact references into this build's approved result set.
   * @type {[number,PublicRecord]} */ const [index, record] of records.entries())
    positions.set(record, index)
  /** Project memberships, including parent categories, without copying any article bodies.
   * @type {Array<{name:string,href:string,members?:number[]}>} */
  const directories = []
  for (/** Only groups with at least one published member.
   * @type {Map<string,Group>} */ const section of [groups.tags, groups.categories, groups.archives]) {
    for (/** Tags already occur on their member records.
     * @type {Group} */ const group of section.values())
      directories.push({ name: group.name, href: group.href, members: section === groups.tags ? undefined : group.records.map(positions.get, positions) })
  }
  await mkdir(site, { recursive: true })
  await writeFile(join(site, 'library.json'), JSON.stringify({
    directories,
    records: records.map(/** Select only the fields visible in public articles or bookmarks.
     * @param {PublicRecord} record Approved public projection.
     * @returns {object} Browser-only reading and discovery data.
     */ ({ kind, title, tags, href, category, date, description, html, id }) => kind === 'link'
      ? { kind, title, tags, url: href }
      : { kind, title, tags, href, category, date, description, html, backlinks: incoming.get(id)?.map(positions.get, positions) }),
  }))
  /** Collect indexable canonical URLs at the same point as their HTML metadata.
   * @type {string[]} */
  const sitemap = []
  /** Always resolve beneath the deployment subpath, including when a trailing slash was omitted.
   * @type {string} */
  const base = seo.url && new URL(seo.url.replace(/\/?$/, '/')).href
  /** Emit every page's metadata and content together.
   * @param {Page} page Public directory route and pre-escaped body.
   * @returns {Promise<void>} An independently readable document.
   */
  async function writePage(page) {
    /** Page-specific text must not escape into active markup.
     * @type {string} */
    const title = escape(`${page.title} · ${seo.title}`)
    /** One source of truth for both search and share previews.
     * @type {string} */
    const description = escape(page.description || seo.description || page.title)
    /** Empty URL means there is no authoritative absolute address.
     * @type {string} */
    const canonical = base && escape(new URL(page.href, base).href)
    /** Low-value pages stay navigable but cannot enter search results or the sitemap.
     * @type {boolean} */
    const index = seo.index && page.index
    if (index)
      sitemap.push(`<url><loc>${canonical}</loc></url>`)
    /** Mark the exact page or its containing section for keyboard and screen reader users.
     * @type {string[]} */
    const menu = []
    for (/** A stable public navigation link.
     * @type {[string,string]} */ const [path, label] of Object.entries(sections)) {
      /** Detail pages identify their parent section without claiming it is the exact page.
       * @type {string} */
      const current = page.section === path ? ` aria-current="${path === page.href ? 'page' : 'location'}"` : ''
      menu.push(`<a href="${relativeHref(page.href, path)}"${current}>${label}</a>`)
    }
    /** Minimal CSP and ordinary anchors make navigation independent of scripts.
     * @type {string} */
    const html = `<!DOCTYPE html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'">
<link rel="icon" type="image/svg+xml" href="${relativeHref(page.href, 'favicon.svg')}">
<link rel="preload" as="fetch" crossorigin href="${relativeHref(page.href, 'library.json')}">
${page.href === 'search/' ? '<script type="module" src="../publication-search.js"></script>' : ''}
<script type="module" src="${relativeHref(page.href, 'reader.js')}"></script>
<title>${title}</title>
<link rel="stylesheet" href="${relativeHref(page.href, 'site.css')}">
<meta name="description" content="${description}">
<meta name="robots" content="${index ? 'index' : 'noindex'},follow">
<meta property="og:type" content="${page.article ? 'article' : 'website'}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:site_name" content="${escape(seo.title)}">
${canonical ? `<link rel="canonical" href="${canonical}"><meta property="og:url" content="${canonical}">` : ''}
${base && page.cover ? `<meta property="og:image" content="${escape(new URL(page.cover, base).href)}">` : ''}
</head><body><div id="app" data-public-root="${relativeHref(page.href, '')}"><div id="static-site">
<header><a class="skip" href="#content">跳到正文</a><a class="brand" href="${relativeHref(page.href, '')}">${escape(seo.title)}</a>
<nav aria-label="站点">${menu.join('')}</nav></header>
<main id="content"><h1>${escape(page.title)}</h1>${page.html}</main>
</div></div></body></html>\n`
    await mkdir(join(site, page.href), { recursive: true })
    await writeFile(join(site, page.href, 'index.html'), html, { flag: 'wx' })
  }
  /** All taxonomy links point at the same canonical routes as their directories.
   * @param {string} current Current page.
   * @param {PublicRecord} record Entry to describe.
   * @returns {string} Date and navigable topics.
   */
  function metadata(current, record) {
    /** Avoid displaying duplicate aliases even for pending terms.
     * @type {Set<Group>} */
    const topics = new Set()
    if (record.category)
      topics.add(groups.categories.get(termKey(record.category)))
    for (/** Names all come from this public projection.
     * @type {string} */ const tag of record.tags)
      topics.add(groups.tags.get(termKey(tag)))
    /** The public bookmark projection has no date.
     * @type {string} */
    let html = record.date ? `<time>${escape(record.date)}</time>` : ''
    for (/** Use the visible canonical spelling, never an alias list.
     * @type {Group} */ const topic of topics)
      html += `<a href="${relativeHref(current, topic.href)}">${escape(topic.name)}</a>`
    return html && `<div class="meta">${html}</div>`
  }
  /** Limit scoring to the union of relevant groups rather than rescanning all records per page.
   * @param {Set<Group>} selected Public groups whose members might be related.
   * @returns {PublicRecord[]} The shared rankers deduplicate identities across overlapping groups.
   */
  function candidates(selected) {
    if (selected.size === 1)
      return selected.values().next().value.records
    /** The union is needed only when records span multiple groups.
     * @type {PublicRecord[]} */
    const matches = []
    for (/** Adding an entire large category may be more expensive than scanning the collection.
     * @type {Group} */ const group of selected) {
      if (group.records.length + matches.length >= records.length)
        return records
      for (/** Append without exceeding spread argument limits.
       * @type {PublicRecord} */ const record of group.records)
        matches.push(record)
    }
    return matches
  }
  /** Render real links, including all incoming references but only a few suggestions per kind.
   * @param {PublicRecord} current The page being read.
   * @returns {string} Omit empty sections, especially when the only links came from private notes.
   */
  function connections(current) {
    /** Resolve mixed types and duplicate titles with the same display convention as search.
     * @param {PublicRecord} item A public destination.
     * @returns {string} One navigable row.
     */
    function row(item) {
      return `<li><a class="title" href="${relativeHref(current.href, item.href)}">${escape(item.title)}</a><span class="count">${labels[item.kind]}</span></li>`
    }
    /** Backlinks describe references, independently of similarity.
     * @type {PublicRecord[]|undefined} */
    const sources = incoming.get(current.id)
    /** Restrict recommendations to public peers sharing a domain or topic.
     * @type {Set<Group>} */
    const selected = new Set()
    if (current.category)
      selected.add(groups.categories.get(termKey(current.category)))
    for (/** Public display names, not dictionary-only aliases.
     * @type {string} */ const tag of current.tags)
      selected.add(groups.tags.get(termKey(tag)))
    /** Keep the strongest matches for each content kind.
     * @type {string} */
    let suggestions = ''
    for (/** Distinct records, excluding the current identity.
     * @type {{records:PublicRecord[]}} */ const group of relatedRecords(candidates(selected), current))
      suggestions += group.records.slice(0, 3).map(row).join('')
    return (sources ? `<nav aria-label="反向链接"><h2>反向链接</h2><ul class="directory">${sources.map(row).join('')}</ul></nav>` : '')
      + (suggestions ? `<nav aria-label="相关内容"><h2>相关内容</h2><ul class="directory">${suggestions}</ul></nav>` : '')
  }
  /** Follow co-occurring tags and other topics in a shared public category.
   * @param {Group} topic Current public topic.
   * @returns {Group[]} Nearby topic destinations in relevance order.
   */
  function neighboringTopics(topic) {
    /** Never consult a category unless at least one public topic member belongs to it.
     * @type {Set<Group>} */
    const selected = new Set([topic])
    for (/** Selected topic member.
     * @type {PublicRecord} */ const record of topic.records) {
      if (record.category)
        selected.add(groups.categories.get(termKey(record.category)))
    }
    return topicArchive(candidates(selected), topic.name).related.slice(0, 6).map(/** Link to an existing directory.
     * @param {string} name A tag used in the public collection.
     * @returns {Group} Canonical public group.
     */ name => groups.tags.get(termKey(name)))
  }
  /** Split long collections into independently addressable pages of 24 records.
   * @param {string} section Active navigation section.
   * @param {string} path First page of this group.
   * @param {string} name Group title.
   * @param {PublicRecord[]} list Public members only.
   * @param {boolean} index Whether the first page has explicit indexing permission.
   * @param {string} [description] Approved group description.
   * @param {Group[]} [neighbors] Related public topic pages.
   * @returns {Promise<void>} All list pages, including the empty main sections.
   */
  async function listing(section, path, name, list, index, description = '', neighbors = []) {
    /** Return to the canonical first page, not a duplicate page/1/ address.
     * @param {number} number One-based page.
     * @returns {string} Site-relative route.
     */
    function route(number) {
      return number === 1 ? path : `${path}page/${number}/`
    }
    /** The primary sections are always reachable, even before content has been added.
     * @type {number} */
    const pages = Math.max(1, Math.ceil(list.length / 24))
    for (/** Bound each page's DOM and keep archive links usable without JavaScript.
     * @type {number} */ let number = 1; number <= pages; number++) {
      /** Resolve every link from its actual current depth.
       * @type {string} */
      const href = route(number)
      /** Declare the whole collection size, not a local cache or page count.
       * @type {string} */
      let html = description ? `<p>${escape(description)}</p>` : ''
      if (list.length) {
        html += `<p class="count">${list.length} 条</p>`
        /** Topic pages separate content kinds without counting headings as results.
         * @type {number} */
        const start = (number - 1) * 24
        for (/** Only visible rows need markup.
         * @type {number} */ let i = start; i < Math.min(list.length, start + 24); i++) {
          /** A validated external bookmark or a real local directory index.
           * @type {PublicRecord} */
          const item = list[i]
          if (i === start || (section === 'tags/' && list[i - 1].kind !== item.kind)) {
            if (i !== start)
              html += '</ul>'
            if (section === 'tags/')
              html += `<h2>${labels[item.kind]}</h2>`
            html += '<ul class="records">'
          }
          html += `<li><a class="title" href="${relativeHref(href, item.href)}">${escape(item.title)}</a>${metadata(href, item)}</li>`
        }
        html += '</ul>'
      }
      else
        html += '<p>暂无公开内容。可从上方导航浏览其他栏目。</p>'
      if (pages > 1) {
        html += '<nav class="pager" aria-label="分页">'
        if (number > 1)
          html += `<a rel="prev" href="${relativeHref(href, route(number - 1))}">上一页</a>`
        html += `<span>${number} / ${pages}</span>`
        if (number < pages)
          html += `<a rel="next" href="${relativeHref(href, route(number + 1))}">下一页</a>`
        html += '</nav>'
      }
      if (neighbors.length) {
        html += '<nav aria-label="相关主题"><h2>相关主题</h2><div class="meta">'
        for (/** Rebase on each page, not just the topic's first page.
         * @type {Group} */ const topic of neighbors)
          html += `<a href="${relativeHref(href, topic.href)}">${escape(topic.name)}</a>`
        html += '</div></nav>'
      }
      await writePage({ href, section, title: number === 1 ? name : `${name} · 第 ${number} 页`, description, index: index && number === 1, html })
    }
  }
  await listing('', '', sections[''], groups.article, groups.article.length > 0, seo.description)
  await listing('notes/', 'notes/', sections['notes/'], groups.note, false)
  await listing('links/', 'links/', sections['links/'], groups.link, false)
  await writePage({
    href: 'search/', section: 'search/', title: '站内搜索', index: false,
    html: `<div class="meta"><a href="../">博客 ${groups.article.length}</a><a href="../notes/">笔记 ${groups.note.length}</a><a href="../links/">收藏 ${groups.link.length}</a></div>
<search hidden><label for="keyword">搜索标题、正文、分类、标签或网址</label>
<input type="search" id="keyword" autocomplete="off" maxlength="512" aria-keyshortcuts="Meta+K Control+K /"></search>
<p role="status">全文搜索需要 JavaScript，也可以从上方栏目浏览。</p>
<ul class="records" id="results"></ul>
<nav class="pager" aria-label="搜索分页" hidden><button type="button">上一页</button><span></span><button type="button">下一页</button></nav>
<script type="application/json" id="index">${searchIndex(records)}</script>`,
  })
  for (/** Bookmarks go directly to the approved original, never to an archive copy.
   * @type {PublicRecord} */ const record of records) {
    if (record.kind === 'link')
      continue
    await writePage({
      href: record.href, title: record.title, description: record.description, cover: record.cover,
      article: true, section: record.kind === 'article' ? '' : 'notes/', index: Boolean(record.html.trim()),
      html: `${metadata(record.href, record)}<article>${record.html}</article>${connections(record)}`,
    })
  }
  for (/** Never iterate dictionary or SEO entries to decide which pages exist.
   * @type {'categories'|'tags'|'archives'} */ const kind of ['categories', 'tags', 'archives']) {
    /** Archive links are ordered newest first.
     * @type {Group[]} */
    const entries = [...groups[kind].values()]
    if (kind === 'archives')
      entries.sort(/** Fixed zero-padded year/month addresses sort lexically.
       * @param {Group} a First month.
       * @param {Group} b Second month.
       * @returns {number} Descending month order.
       */ (a, b) => b.href.localeCompare(a.href))
    /** A stable directory per type of aggregation.
     * @type {string} */
    const section = `${kind}/`
    /** Only nonempty topics are discoverable.
     * @type {string[]} */
    const links = []
    for (/** Explicit opt-in cannot turn a candidate or thin page into an indexable destination.
     * @type {Group} */ const group of entries) {
      /** Renaming a topic does not change its canonical slug.
       * @type {import('./seo.js').TopicSeo|undefined} */
      const topic = group.slug ? topics[`${kind}/${group.slug}`] : undefined
      links.push(`<li><a class="title" href="${relativeHref(section, group.href)}">${escape(group.name)}</a><span class="count">${group.records.length} 条</span></li>`)
      await listing(section, group.href, topic?.title ?? group.name, group.records,
        Boolean(topic?.index && topic.description.trim() && group.records.length > 1), topic?.description,
        kind === 'tags' ? neighboringTopics(group) : undefined)
    }
    await writePage({ href: section, section, title: sections[section], index: false,
      html: links.length ? `<ul class="directory">${links.join('')}</ul>` : '<p>暂无公开内容。可从上方导航浏览其他栏目。</p>' })
  }
  await writeAssets(site)
  await writeFile(join(site, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sitemap.join('\n')}</urlset>\n`)
  if (selection.assets.size)
    await mkdir(join(site, 'assets'))
  for (/** Only selected, content-addressed raster assets are eligible.
   * @type {import('./publication.js').Asset} */ const asset of selection.assets.values()) {
    await writeFile(join(site, asset.path), asset.bytes)
  }
}
