import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { publicRecords } from './publication-records.js'
import { publicGroups } from './publication-groups.js'
import { termKey } from './taxonomy.js'

/** @typedef {import('./publication-records.js').PublicRecord} PublicRecord */
/** @typedef {import('./seo.js').Seo} Seo */
/** @typedef {{href:string,title:string,description?:string,index:boolean,cover?:string,html:string,article?:boolean,section:string}} Page */
/** @typedef {import('./publication-groups.js').Group} Group */

/** One section per primary navigation item.
 * @type {Record<string,string>} */
const sections = { '': '博客', 'notes/': '笔记', 'links/': '收藏', 'categories/': '分类', 'tags/': '标签', 'archives/': '年月归档' }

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

/** Copy only the installation's Carbon foundations, local fonts and licenses, never the app shell.
 * @param {string} site Staged static output.
 * @returns {Promise<void>} Browser-ready assets relative to the static root.
 */
async function writeStyles(site) {
  /** Bun embeds each compile.assets entry under its basename beside the executable.
   * @type {boolean} */
  const compiled = import.meta.url.startsWith('file:///$bunfs/')
  /** npm retains the source hierarchy; embedded fonts and carbon.css share a virtual root.
   * @type {URL} */
  const client = new URL(compiled ? './' : './client/', import.meta.url)
  /** Share the reader's exact palette, typography and system-theme rules.
   * @type {string} */
  const carbon = await readFile(new URL('carbon.css', client), 'utf8')
  await writeFile(join(site, 'site.css'), carbon + '\n' + await readFile(new URL('./publication.css', import.meta.url), 'utf8'))
  await mkdir(join(site, 'fonts'))
  for (/** Latin subsets shipped with the reader.
   * @type {string} */ const face of ['sans-latin-400', 'sans-latin-600', 'mono-latin-400']) {
    /** Same filename as the stylesheet's relative reference.
     * @type {string} */
    const path = `fonts/ibm-plex-${face}-normal.woff2`
    await writeFile(join(site, path), await readFile(new URL(path, client)))
  }
  for (/** Preserve the SIL Open Font License for each family.
   * @type {string} */ const license of ['IBM-Plex-LICENSE.txt', 'IBM-Plex-Mono-LICENSE.txt'])
    await writeFile(join(site, license), await readFile(new URL(compiled ? license : `../public/${license}`, import.meta.url)))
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
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'">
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
</head><body>
<header><a class="skip" href="#content">跳到正文</a><a class="brand" href="${relativeHref(page.href, '')}">${escape(seo.title)}</a>
<nav aria-label="站点">${menu.join('')}</nav></header>
<main id="content"><h1>${escape(page.title)}</h1>${page.html}</main>
</body></html>\n`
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
  /** Split long collections into independently addressable pages of 24 records.
   * @param {string} section Active navigation section.
   * @param {string} path First page of this group.
   * @param {string} name Group title.
   * @param {PublicRecord[]} list Public members only.
   * @param {boolean} index Whether the first page has explicit indexing permission.
   * @param {string} [description] Approved group description.
   * @returns {Promise<void>} All list pages, including the empty main sections.
   */
  async function listing(section, path, name, list, index, description = '') {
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
        html += `<p class="count">${list.length} 条</p><ul class="records">`
        for (/** Only visible rows need markup.
         * @type {number} */ let i = (number - 1) * 24; i < Math.min(list.length, number * 24); i++) {
          /** A validated external bookmark or a real local directory index.
           * @type {PublicRecord} */
          const item = list[i]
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
      await writePage({ href, section, title: number === 1 ? name : `${name} · 第 ${number} 页`, description, index: index && number === 1, html })
    }
  }
  await listing('', '', sections[''], groups.article, groups.article.length > 0, seo.description)
  await listing('notes/', 'notes/', sections['notes/'], groups.note, false)
  await listing('links/', 'links/', sections['links/'], groups.link, false)
  for (/** Bookmarks go directly to the approved original, never to an archive copy.
   * @type {PublicRecord} */ const record of records) {
    if (record.kind === 'link')
      continue
    await writePage({
      href: record.href, title: record.title, description: record.description, cover: record.cover,
      article: true, section: record.kind === 'article' ? '' : 'notes/', index: Boolean(record.html.trim()),
      html: `${metadata(record.href, record)}<article>${record.html}</article>`,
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
      const topic = group.slug ? seo.topics[group.slug] : undefined
      links.push(`<li><a class="title" href="${relativeHref(section, group.href)}">${escape(group.name)}</a><span class="count">${group.records.length} 条</span></li>`)
      await listing(section, group.href, topic?.title ?? group.name, group.records,
        Boolean(topic?.index && topic.description.trim() && group.records.length > 1), topic?.description)
    }
    await writePage({ href: section, section, title: sections[section], index: false,
      html: links.length ? `<ul class="directory">${links.join('')}</ul>` : '<p>暂无公开内容。可从上方导航浏览其他栏目。</p>' })
  }
  await writeStyles(site)
  await writeFile(join(site, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sitemap.join('\n')}</urlset>\n`)
  if (selection.assets.size)
    await mkdir(join(site, 'assets'))
  for (/** Only selected, content-addressed raster assets are eligible.
   * @type {import('./publication.js').Asset} */ const asset of selection.assets.values()) {
    await writeFile(join(site, asset.path), asset.bytes)
  }
}
