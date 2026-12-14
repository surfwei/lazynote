import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseHTML } from 'linkedom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { searchRecords, searchSnippet } from '../src/client/search.js'
import { publishSite } from '../src/publication.js'
import { Workspace } from '../src/workspace.js'

/** Private workspace and separate disposable checkout.
 * @type {string} */
let base, checkout
/** Isolated publisher, without any network access.
 * @type {Workspace} */
let workspace
/** Non-root hosting checks navigation independent of canonical origin.
 * @type {string} */
const mount = 'https://example.org/notebook/'

beforeEach(/** Mix a public note and bookmark with private, same-titled material.
 * @returns {Promise<void>} Populated local fixture.
 */ async () => {
  base = await mkdtemp(join(tmpdir(), 'public-discovery-'))
  checkout = join(base, 'out')
  await mkdir(join(checkout, '.git'), { recursive: true })
  workspace = new Workspace(join(base, 'private'))
  await workspace.initialize()
  await workspace.atomic('config/seo.yml', `title: 笔记本\nurl: ${mount}\nindex: true\ntopics:\n  web: {description: 开发, index: true}\n`)
  await workspace.atomic('config/taxonomy.yml', `categories: [{name: 开发, slug: web}]
tags: [{name: 规范, slug: spec}, {name: 工具, slug: tools}, {name: SECRET_TAG, slug: secret-tag}]
`)
  await workspace.atomic('notes/reference.md', `---
title: 手册
category: 开发
slug: guide
tags: [规范]
---
从 **Web** 平台检索 &amp; 阅读。\n\n\`</script><b>示例</b>\`\n<!-- editorial -->`)
  await workspace.atomic('notes/SECRET_NOTE.md', `---
title: 手册
category: 开发
private: true
tags: [规范, SECRET_TAG]
---
[SECRET_LABEL](reference.md) ![](../assets/SECRET_IMAGE.png)`)
  await writeFile(join(workspace.root, 'assets/SECRET_IMAGE.png'), 'SECRET_BYTES')
  await workspace.atomic('drafts/SECRET_DRAFT.md', 'SECRET_DRAFT')
  await mkdir(join(workspace.root, 'links/2026/07'), { recursive: true })
  await workspace.atomic('links/2026/07/SECRET_ARCHIVE.md', `---
lazynote_generated: true
lazynote_id: aabbccdd-1111-2222-3333-000000000004
title: 查询工具
tags: [规范, 工具]
resource_type: article
category: SECRET_CATEGORY
url: https://example.org/reference?q=js&lang=zh
---
<!-- lazynote:body -->
SECRET_CAPTURE
<!-- lazynote:end -->\n`)
  await workspace.atomic('publish.txt', 'links/2026/07/SECRET_ARCHIVE.md\n')
})
afterEach(/** Keep generated content out of the repository.
 * @returns {Promise<void>} Removes this fixture only.
 */ async () => rm(base, { recursive: true, force: true }))

/** Load an independently addressable public page as delivered, before hydration.
 * @param {string} path Route relative to the deployment mount point.
 * @returns {Promise<Document>} Parsed static HTML.
 */ async function page(path) {
  return parseHTML(await readFile(join(checkout, 'site', path, 'index.html'), 'utf8')).document
}

/** Check all current checkout paths and bytes, not just visible text.
 * @param {RegExp} forbidden Private or withdrawn markers.
 * @returns {Promise<void>} No publication artifact reveals the excluded inputs.
 */ async function excludes(forbidden) {
  for (/** Include generated metadata, originals, images, search data and deployment files.
   * @type {import('node:fs').Dirent} */ const entry of await readdir(checkout, { recursive: true, withFileTypes: true })) {
    expect(entry.name).not.toMatch(forbidden)
    if (entry.isFile())
      expect((await readFile(join(entry.parentPath, entry.name), 'utf8')).match(forbidden)).toBeNull()
  }
}

test('visitor search highlights rendered text and opens only public destinations under a subpath', /** Exercise the exported search data using the shared browser matcher.
 * @returns {Promise<void>} Bookmark captures, private homonyms and raw markup stay out of results.
 */ async () => {
  await publishSite(workspace, checkout)
  /** Public site search must be reachable from a deep link.
   * @type {HTMLAnchorElement} */
  const link = (await page('notes/guide')).querySelector('nav a[href$="search/"]')
  expect(link?.textContent).toBe('搜索')
  /** Follow the delivered link as a visitor would.
   * @type {URL} */
  const url = new URL(link.getAttribute('href'), `${mount}notes/guide/`)
  expect(url.href).toBe(`${mount}search/`)
  /** Reading the JSON data block also detects unsafe script end tags.
   * @type {Document} */
  const search = await page('search')
  expect(search.querySelector('meta[name="robots"]').content).toContain('noindex')
  expect(search.querySelector('input[type="search"]')).not.toBeNull()
  /** No local workspace object is passed to search.
   * @type {object[]} */
  const index = JSON.parse(search.querySelector('script[type="application/json"]').textContent)
  /** Inline Markdown emphasis does not split a phrase.
   * @type {ReturnType<typeof searchRecords>} */
  const hits = searchRecords(index, 'web 平台')
  expect(hits).toHaveLength(1)
  expect(searchSnippet(hits[0])).toMatchObject({ before: '从 ', match: 'Web 平台', after: expect.stringContaining('检索 & 阅读') })
  expect(new URL(hits[0].record.href, url).href).toBe(`${mount}notes/guide/`)
  expect(searchRecords(index, '手册')).toHaveLength(1)
  expect(searchRecords(index, '规范')).toHaveLength(2)
  expect(searchRecords(index, '查询工具')[0].record.href).toBe('https://example.org/reference?q=js&lang=zh')
  expect(searchRecords(index, 'editorial')).toEqual([])
  expect(searchRecords(index, '</script>')).toHaveLength(1)
  await excludes(/SECRET_|secret-tag|aabbccdd-1111-2222-3333-000000000004/)
})

test('visitors page through real search results and follow safely highlighted matches', /** Run the exported browser modules against the actual standalone DOM.
 * @returns {Promise<void>} The visible results, page size and links agree with public browsing.
 */ async () => {
  for (/** The existing guide and bookmark bring this topic to 25 entries.
   * @type {number} */ let i = 0; i < 23; i++)
    await workspace.atomic(`notes/extra-${i}.md`, `---\ntitle: 补充 ${i}\ntags: [规范]\n---\n公开内容`)
  await publishSite(workspace, checkout)
  /** Resolve the deployed entry under the search page, not the workspace UI bundle.
   * @type {Document} */
  const document = await page('search')
  /** The app must work with no API and no local history.
   * @type {URL} */
  const script = new URL(document.querySelector('script[type="module"]').getAttribute('src'), pathToFileURL(join(checkout, 'site/search/index.html')))
  vi.stubGlobal('document', document)
  try {
    await import(script.href)
    /** Native input events update search, not the browser URL.
     * @type {HTMLInputElement} */
    const field = document.querySelector('search input')
    /** Exercise different queries on the same page.
     * @param {string} text Keyword typed by the visitor.
     * @returns {void} Triggers the real input listener.
     */
    function type(text) {
      field.value = text
      field.dispatchEvent(new document.defaultView.Event('input'))
    }
    type('规范')
    expect(document.querySelectorAll('main li')).toHaveLength(24)
    document.querySelector('main button:last-child').click()
    expect(document.querySelectorAll('main li')).toHaveLength(1)
    expect(document.querySelector('main li a').getAttribute('href')).toBe('https://example.org/reference?q=js&lang=zh')
    type('<b>示例</b>')
    expect(document.querySelector('mark').textContent).toBe('<b>示例</b>')
    expect(document.querySelector('mark b')).toBeNull()
    expect(document.querySelector('main li a').getAttribute('href')).toBe('../notes/guide/')
    type('SECRET_CAPTURE')
    expect(document.querySelector('main li')).toBeNull()
    expect(document.querySelector('[role="status"]').textContent).toContain('没有匹配')
  }
  finally {
    vi.unstubAllGlobals()
  }
  expect((await page('tags/spec')).querySelectorAll('main li')).toHaveLength(24)
  expect((await page('tags/spec/page/2')).querySelectorAll('main li')).toHaveLength(1)
})

test('references, recommendations, topic navigation, counts and sitemap shrink together on withdrawal', /** Rebuild the same checkout, not a fresh target.
 * @returns {Promise<void>} No stale search text, incoming edges, assets, originals or indexable aggregates.
 */ async () => {
  await mkdir(join(workspace.root, 'blogs/2026/07'), { recursive: true })
  await writeFile(join(workspace.root, 'assets/withdrawn.png'), Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('WITHDRAWN_BYTES')]))
  await workspace.atomic('blogs/2026/07/withdrawn.md', `---
lazynote_generated: true
lazynote_id: aabbccdd-1111-2222-3333-000000000005
title: WITHDRAWN_TITLE
slug: withdrawn
category: 开发
tags: [WITHDRAWN_TOPIC]
date: 2026-07-08
---
<!-- lazynote:body -->
[说明](../../../notes/reference.md) [[notes/reference|再读]]
![封面](../../../assets/withdrawn.png)
<!-- lazynote:end -->\n`)
  await workspace.atomic('publish.txt', 'links/2026/07/SECRET_ARCHIVE.md\nblogs/2026/07/withdrawn.md\n')
  await publishSite(workspace, checkout)
  /** Explicit paths resolve even with a private namesake. Two links from one article yield one backlink.
   * @type {Document} */
  const guide = await page('notes/guide')
  expect(guide.querySelectorAll('[aria-label="反向链接"] a')).toHaveLength(1)
  expect(guide.querySelector('[aria-label="反向链接"] a').getAttribute('href')).toBe('../../blogs/withdrawn/')
  expect(guide.querySelector('[aria-label="相关内容"] a[href$="blogs/withdrawn/"]').textContent).toBe('WITHDRAWN_TITLE')
  expect(guide.querySelector('[aria-label="相关内容"] a[href^="https://"]').textContent).toBe('查询工具')
  expect(guide.querySelector('[aria-label="相关内容"] a[href$="notes/guide/"]')).toBeNull()
  /** The article shares a category but no tags, the bookmark only a tag.
   * @type {Document} */
  const topic = await page('tags/spec')
  expect(topic.querySelector('[aria-label="相关主题"] a[href$="tags/tools/"]').textContent).toBe('工具')
  expect(topic.querySelector('[aria-label="相关主题"]').textContent).toContain('WITHDRAWN_TOPIC')
  expect((await page('categories')).querySelector('main').textContent).toContain('开发2 条')
  expect((await page('search')).querySelector('main').textContent).toContain('WITHDRAWN_TITLE')
  expect(await readFile(join(checkout, 'site/sitemap.xml'), 'utf8')).toContain(`${mount}categories/web/`)
  await excludes(/SECRET_|secret-tag/)

  await workspace.atomic('publish.txt', 'links/2026/07/SECRET_ARCHIVE.md\n')
  await publishSite(workspace, checkout)
  expect((await page('notes/guide')).querySelector('[aria-label="反向链接"]')).toBeNull()
  expect((await page('categories')).querySelector('main').textContent).toContain('开发1 条')
  expect((await page('search')).querySelector('.meta').textContent).toContain('博客 0')
  expect(await readFile(join(checkout, 'site/sitemap.xml'), 'utf8')).not.toMatch(/categories\/web\/|search\//)
  await excludes(/SECRET_|secret-tag|withdrawn|aabbccdd-1111-2222-3333-000000000005/i)
})

test('private and ambiguous WikiLinks cannot overwrite prior public search data', /** Preflight checks all names before a public-only graph is built.
 * @returns {Promise<void>} A conflicting link leaves the previous public site intact.
 */ async () => {
  await publishSite(workspace, checkout)
  for (/** One private destination and one homonym of a public note.
   * @type {string} */ const target of ['SECRET_NOTE', '手册']) {
    await workspace.atomic('notes/unsafe.md', `SECRET_PREFIX [[${target}|说明]]`)
    await expect(publishSite(workspace, checkout)).rejects.toThrow(/引用/)
    expect((await page('search')).querySelector('main').textContent).toContain('Web 平台')
    await excludes(/SECRET_|secret-tag/)
  }
})
