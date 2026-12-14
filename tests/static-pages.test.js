import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { promisify } from 'node:util'
import { parse } from 'yaml'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseHTML } from 'linkedom'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Workspace } from '../src/workspace.js'
import { previewPublication, publishSite } from '../src/publication.js'

/** Disposable workspace and its separate export checkout.
 * @type {string} */
let base, checkout, site
/** Local private owner; never a user's workspace.
 * @type {Workspace} */
let workspace
/** Public base URL, including a repository mount point.
 * @type {string} */
const mount = 'https://example.org/journal/'

beforeEach(/** A blog with internal references, a note, a raster cover and hostile source markup.
 * @returns {Promise<void>} Starts each export from real Markdown and YAML.
 */ async () => {
  base = await mkdtemp(join(tmpdir(), 'static-pages-'))
  checkout = join(base, 'checkout')
  site = join(checkout, 'site')
  await mkdir(join(checkout, '.git'), { recursive: true })
  workspace = new Workspace(join(base, 'private'))
  await workspace.initialize()
  await mkdir(join(workspace.root, 'blogs/2026/04'), { recursive: true })
  await writeFile(join(workspace.root, 'assets/a.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
  await workspace.atomic('config/seo.yml', 'title: Field Notes\nurl: https://example.org/journal\nindex: true\n')
  await workspace.atomic('notes/field.md', '---\ntitle: Notes\nslug: field\ntags: [JS]\n---\n[[Report|read report]]')
  await workspace.atomic('blogs/2026/04/report.md', `---
lazynote_generated: true
lazynote_id: 5ca5a12a-baaa-4444-aaaa-123412341234
title: Report
slug: report
description: 'A & B "edition"'
category: Tech
tags: [JS, JavaScript, Maybe]
date: 2026-04-06
cover: /assets/a.png
---
<!-- lazynote:body -->
Read [my notes](../../../notes/field.md), **then** go outside.

![image](../../../assets/a.png)
<!-- EDITOR -->
<script>alert(1)</script>
<!-- lazynote:end -->\n`)
  await workspace.atomic('publish.txt', 'blogs/2026/04/report.md\n')
})
afterEach(/** Remove only this test's fixture.
 * @returns {Promise<void>} Deletes all generated artifacts.
 */ async () => rm(base, { recursive: true, force: true }))

/** Follow a URL the way a directory-index host mounted under /journal/ would, without scripts.
 * @param {string} path Page address relative to the published base.
 * @returns {Promise<Document>} The delivered HTML, not a hydrated DOM.
 */
async function page(path) {
  return parseHTML(await readFile(join(site, path, 'index.html'), 'utf8')).document
}

/** Get the absolute URL to which an actual rendered link leads.
 * @param {Document} document Static output.
 * @param {string} current Address relative to the mounted site.
 * @param {string} label Reader-visible link text.
 * @returns {string} Absolute browser navigation target.
 */
function follow(document, current, label) {
  for (/** One ordinary hyperlink.
   * @type {HTMLAnchorElement} */ const anchor of document.querySelectorAll('a[href]')) {
    if (anchor.textContent.trim() === label)
      return new URL(anchor.getAttribute('href'), mount + current).href
  }
  throw new Error(`Missing link: ${label}`)
}

test('blog, note and image links work beneath a repository subpath without client rendering', /** The deployable directory must not contain review sources.
 * @returns {Promise<void>} Real files can be opened directly and reloaded.
 */ async () => {
  await publishSite(workspace, checkout)
  expect(follow(await page(''), '', 'Report')).toBe(`${mount}blogs/report/`)
  /** The entire article must be readable even if scripts never load.
   * @type {Document} */
  const article = await page('blogs/report')
  expect(article.querySelector('article strong').textContent).toBe('then')
  expect(article.querySelector('article script')).toBeNull()
  expect(article.toString()).not.toMatch(/EDITOR|lazynote_generated|\.md\b|#\/record/)
  expect(follow(article, 'blogs/report/', 'my notes')).toBe(`${mount}notes/field/`)
  expect(follow(await page('notes/field'), 'notes/field/', 'read report')).toBe(`${mount}blogs/report/`)
  /** Images, including OG covers, must resolve to the same reviewed bytes.
   * @type {URL} */
  const image = new URL(article.querySelector('article img').getAttribute('src'), `${mount}blogs/report/`)
  expect(image.href).toMatch(/^https:\/\/example\.org\/journal\/assets\/[a-f0-9]{64}\.png$/)
  expect(await readFile(join(site, image.href.slice(mount.length)))).toEqual(Buffer.from('89504e470d0a1a0a', 'hex'))
  expect(article.querySelector('meta[property="og:image"]').content).toBe(image.href)
  expect(article.querySelector('meta[property="og:description"]').content).toBe('A & B "edition"')
  expect(article.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(`${mount}blogs/report/`)
  expect(article.querySelector('meta[property="og:url"]').content).toBe(`${mount}blogs/report/`)
  expect((await readdir(site, { recursive: true })).join('\n')).not.toMatch(/\.md\b|workspace\.json|setting/)
})

test('canonical topic and archive links only index explicitly opted-in, substantive aggregates', /** Exercise aliases, missing rules, unused entries and retraction.
 * @returns {Promise<void>} Sitemap membership follows the HTML policy even after a withdrawal.
 */ async () => {
  await workspace.atomic('config/taxonomy.yml', `categories:
  - {name: Software, slug: software, children: [{name: Development, aliases: [Tech], slug: dev}]}
tags:
  - {name: JavaScript, slug: js, aliases: [JS]}
  - {name: HIDDEN, slug: hidden}
`)
  await workspace.atomic('config/seo.yml', `title: Field Notes
url: ${mount}
index: true
topics:
  js: {title: The language, description: 'Guides & samples', index: true}
  dev: {description: Solo, index: true}
  hidden: {description: HIDDEN, index: true}
  Maybe: {description: Unreviewed, index: true}
`)
  await publishSite(workspace, checkout)
  /** Reach every aggregation from ordinary text links.
   * @type {Document} */
  const home = await page('')
  expect(follow(home, '', '标签')).toBe(`${mount}tags/`)
  expect(follow(home, '', '年月归档')).toBe(`${mount}archives/`)
  expect(follow(await page('archives'), 'archives/', '2026 年 04 月')).toBe(`${mount}archives/2026/04/`)
  expect(follow(await page('archives/2026/04'), 'archives/2026/04/', 'Report')).toBe(`${mount}blogs/report/`)
  expect(follow(await page('categories/software'), 'categories/software/', 'Report')).toBe(`${mount}blogs/report/`)
  expect(follow(await page('blogs/report'), 'blogs/report/', 'Development')).toBe(`${mount}categories/dev/`)
  expect(follow(await page('blogs/report'), 'blogs/report/', 'JavaScript')).toBe(`${mount}tags/js/`)
  /** Per-topic SEO applies to the canonical concept, not alternate names.
   * @type {Document} */
  const topic = await page('tags/js')
  expect(topic.title).toContain('The language')
  expect(topic.querySelector('meta[name="description"]').content).toBe('Guides & samples')
  expect(topic.querySelector('main').textContent).toContain('Guides & samples')
  expect(topic.querySelector('meta[name="robots"]').content).not.toContain('noindex')
  expect(follow(topic, 'tags/js/', 'Notes')).toBe(`${mount}notes/field/`)
  expect(topic.querySelectorAll('a[href$="blogs/report/"]')).toHaveLength(1)
  expect((await page('categories/dev')).querySelector('meta[name="robots"]').content).toContain('noindex')
  expect((await page('archives/2026/04')).querySelector('meta[name="robots"]').content).toContain('noindex')
  expect((await page('tags')).toString()).not.toMatch(/HIDDEN|tags\/JS\//)
  /** Only indexable URLs belong in the sitemap.
   * @type {string} */
  const sitemap = await readFile(join(site, 'sitemap.xml'), 'utf8')
  expect(sitemap).toContain(`<loc>${mount}tags/js/</loc>`)
  expect(sitemap).toContain(`<loc>${mount}blogs/report/</loc>`)
  expect(sitemap).toContain(`<loc>${mount}notes/field/</loc>`)
  expect(sitemap).not.toMatch(/hidden|Maybe|archives|categories|tags\/JS\//)
  await workspace.atomic('publish.txt', '')
  await workspace.atomic('notes/field.md', '---\ntitle: Notes\nslug: field\ntags: [JS]\n---\nNow alone.')
  await publishSite(workspace, checkout)
  expect((await page('tags/js')).querySelector('meta[name="robots"]').content).toContain('noindex')
  expect(await readFile(join(site, 'sitemap.xml'), 'utf8')).not.toMatch(/tags\/js|report/)
  expect(await readdir(site)).not.toContain('blogs')
})

test('a legacy slug shared by a child category and tag authorizes neither topic, even if only one is public', /** Resolve legacy permissions against the whole dictionary.
 * @returns {Promise<void>} A hidden homonym cannot transfer its SEO fields or index permission.
 */ async () => {
  await workspace.atomic('config/taxonomy.yml', `categories:
  - {name: Software, slug: software, children: [{name: Development, slug: shared}]}
tags: [{name: JavaScript, slug: shared, aliases: [JS]}]
`)
  await workspace.atomic('config/seo.yml', `url: ${mount}
index: true
topics:
  shared: {title: Unassigned, description: HIDDEN_DESCRIPTION, index: true}
`)
  await publishSite(workspace, checkout)
  /** The two public tag records alone do not establish which address was granted.
   * @type {Document} */
  const tag = await page('tags/shared')
  expect(tag.querySelector('meta[name="robots"]').content).toContain('noindex')
  expect(tag.toString()).not.toMatch(/Unassigned|HIDDEN_DESCRIPTION/)
  expect(await readFile(join(site, 'sitemap.xml'), 'utf8')).not.toContain('/shared/')
})

test('category and tag sharing a slug use independent canonical SEO fields and sitemap permissions', /** Both pages have enough substantive records for indexing.
 * @returns {Promise<void>} Only the opted-in category enters the sitemap.
 */ async () => {
  await workspace.atomic('notes/field.md', '---\ncategory: Tech\ntags: [JS]\n---\nField notes')
  await workspace.atomic('config/taxonomy.yml', `categories: [{name: Tech, slug: shared}]
tags: [{name: JavaScript, slug: shared, aliases: [JS]}]
`)
  await workspace.atomic('config/seo.yml', `url: ${mount}
index: true
topics:
  categories/shared: {title: Domain, description: Category description, index: true}
  tags/shared: {title: Language, description: Tag description, index: false}
`)
  await publishSite(workspace, checkout)
  /** Same slug, different permission and description.
   * @type {Document} */
  const category = await page('categories/shared')
  expect(category.title).toContain('Domain')
  expect(category.querySelector('meta[property="og:description"]').content).toBe('Category description')
  expect(category.querySelector('meta[name="robots"]').content).not.toContain('noindex')
  /** Neither the title nor description inherits the category override.
   * @type {Document} */
  const tag = await page('tags/shared')
  expect(tag.title).toContain('Language')
  expect(tag.querySelector('meta[property="og:description"]').content).toBe('Tag description')
  expect(tag.querySelector('meta[name="robots"]').content).toContain('noindex')
  /** Same canonical decision as the HTML.
   * @type {string} */
  const sitemap = await readFile(join(site, 'sitemap.xml'), 'utf8')
  expect(sitemap).toContain(`${mount}categories/shared/`)
  expect(sitemap).not.toContain(`${mount}tags/shared/`)
})

test('Pages assembles a sealed, self-contained site without deploying originals, untracked files or symbolic links', /** Run the workflow assembly in an isolated checkout, not on GitHub.
 * @returns {Promise<void>} A working local artifact and fail-closed tamper detection.
 */ async () => {
  await publishSite(workspace, checkout)
  /** Local equivalent of the fresh runner staging directory.
   * @type {string} */
  const runner = join(base, 'runner')
  await mkdir(runner)
  /** Process only YAML generated by this test's isolated publication.
   * @type {object[]} */
  const steps = parse(await readFile(join(checkout, '.github/workflows/pages.yml'), 'utf8')).jobs.upload.steps
  /** No third-party renderer, network or package installation is needed.
   * @type {object} */
  const assemble = steps.find(/** Execute just the assembler.
   * @param {object} step Workflow step.
   * @returns {boolean} Whether it creates the artifact.
   */ step => step.name === 'Assemble Pages artifact')
  /** Honor the runner's output location and the upload action's actual input.
   * @type {string} */
  const output = steps.find(/** Select the artifact input.
   * @param {object} step Workflow step.
   * @returns {boolean} Whether an artifact upload.
   */ step => step.uses?.startsWith('actions/upload-pages-artifact@')).with.path.replace('${{ runner.temp }}', runner)
  /** Exercise local, offline runner behavior.
   * @returns {Promise<object>} Diagnostics or rejection.
   */
  function run() {
    return promisify(execFile)('bash', ['-e', '-c', assemble.run], {
      cwd: join(checkout, assemble['working-directory'] || '.'), env: { ...process.env, RUNNER_TEMP: runner },
    })
  }
  await writeFile(join(checkout, 'PRIVATE'), 'not generated')
  await run()
  expect(await readFile(join(output, 'blogs/report/index.html'), 'utf8')).toContain('<strong>then</strong>')
  expect((await readdir(output, { recursive: true })).join('\n')).not.toMatch(/\.md\b|PRIVATE|\.lazynote-site|\.github/)
  /** Check actual linked styles and packaged font files under the deployed subpath.
   * @type {Document} */
  const note = await page('notes/field')
  /** The stylesheet URL must not rely on a server-root alias.
   * @type {URL} */
  const style = new URL(note.querySelector('link[rel="stylesheet"]').getAttribute('href'), `${mount}notes/field/`)
  expect(style.href.startsWith(mount)).toBe(true)
  /** Every embedded font must be present in the upload, not just the checkout.
   * @type {string} */
  const css = await readFile(join(output, style.href.slice(mount.length)), 'utf8')
  expect(css).toContain('IBM Plex Sans')
  for (/** Resolve font URLs in the same way as a browser.
   * @type {RegExpMatchArray} */ const match of css.matchAll(/url\(['"]?([^'")]+\.woff2)/g)) {
    expect((await readFile(join(output, new URL(match[1], style).href.slice(mount.length)))).toString('ascii', 0, 4)).toBe('wOF2')
  }
  await rm(output, { recursive: true })
  await symlink(join(checkout, 'PRIVATE'), join(site, 'untrusted.html'))
  await expect(run()).rejects.toThrow()
  await rm(join(site, 'untrusted.html'))
  await rm(output, { force: true, recursive: true })
  await writeFile(join(site, 'index.html'), 'tampered')
  await expect(run()).rejects.toThrow()
  await expect(publishSite(workspace, checkout)).rejects.toThrow(/未覆盖/)
  expect(await readFile(join(site, 'index.html'), 'utf8')).toBe('tampered')
})

test('preview and export reject unsafe and colliding slugs before changing existing pages', /** A static directory must not escape staging or shadow another note.
 * @returns {Promise<void>} Both public entry points reject dangerous paths.
 */ async () => {
  await rm(join(workspace.root, 'config/seo.yml'))
  await publishSite(workspace, checkout)
  /** Default SEO has no public origin and no search-engine consent.
   * @type {Document} */
  const note = await page('notes/field')
  expect(note.querySelector('link[rel="canonical"]')).toBeNull()
  expect(note.querySelector('meta[property="og:url"]')).toBeNull()
  expect(note.querySelector('meta[name="robots"]').content).toContain('noindex')
  expect(await readFile(join(site, 'sitemap.xml'), 'utf8')).not.toContain('<loc>')
  for (/** Reject case-folding collisions even on case-sensitive filesystems.
   * @type {string} */ const slug of ['FIELD', '../unsafe', 'bad%2Fpath']) {
    await workspace.atomic('notes/second.md', `---\nslug: ${slug}\n---\nSecond`)
    await expect(previewPublication(workspace, checkout)).rejects.toThrow(/slug/)
    await expect(publishSite(workspace, checkout)).rejects.toThrow(/slug/)
  }
  expect((await page('notes/field')).toString()).toBe(note.toString())
})
