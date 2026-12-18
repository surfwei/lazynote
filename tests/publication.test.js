import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Workspace } from '../src/workspace.js'
import { previewPublication } from '../src/publication.js'

/** Disposable workspace and independent publication checkout.
 * @type {string} */
let base, root, checkout
/** Real executable with the fixture as its working directory.
 * @type {typeof execFile.__promisify__} */
const execute = promisify(execFile)

beforeEach(/** Start with the normal opt-in empty exclusion list.
 * @returns {Promise<void>} Creates no personal data or network dependency.
 */ async () => {
  base = await mkdtemp(join(tmpdir(), 'lazynote-publication-'))
  root = join(base, 'private')
  checkout = join(base, 'checkout')
  await new Workspace(root).initialize()
  await mkdir(join(checkout, '.git'), { recursive: true })
  await writeFile(join(checkout, 'CNAME'), 'public.example')
})
afterEach(/** Dispose only this test's tree.
 * @returns {Promise<void>} Removes fixtures on success or failure.
 */ async () => rm(base, { recursive: true, force: true }))

/** Exercise the public publish command with a dedicated checkout.
 * @param {...string} options Trailing command flags.
 * @returns {Promise<{stdout:string,stderr:string}>} CLI output, rejecting nonzero exits.
 */
function publish(...options) {
  return execute(fileURLToPath(new URL('../src/cli.js', import.meta.url)), ['publish', checkout, ...options], {
    cwd: root, env: { ...process.env, LAZYNOTE_ROOT: root }, encoding: 'utf8',
  })
}

/** Include filenames, Markdown, metadata, assets and generated pages in leakage checks.
 * @param {string} directory Fixture directory to inspect.
 * @returns {Promise<string>} Directory contents including nested names.
 */
async function contents(directory) {
  /** Concatenate in filesystem listing order; assertions do not depend on ordering.
   * @type {string} */
  let text = ''
  for (/** Every exported file, including dotfiles.
   * @type {import('node:fs').Dirent} */ const entry of await readdir(directory, { withFileTypes: true })) {
    /** Absolute fixture path.
     * @type {string} */
    const path = join(directory, entry.name)
    text += `${entry.name}\n${entry.isDirectory() ? await contents(path) : await readFile(path, 'utf8')}\n`
  }
  return text
}

test('only eligible notes leave the workspace; malformed privacy metadata and drafts fail closed', /** Exercise a nested, unsynced tree.
 * @returns {Promise<void>} Rules apply to original bytes, not a stale index.
 */ async () => {
  await mkdir(join(root, 'notes/book'))
  await mkdir(join(root, 'notes/vault'))
  await writeFile(join(root, 'config/publish.yml'), 'exclude: [vault/, "notes/book/*-local.md"]\n')
  await writeFile(join(root, 'notes/book/read.md'), '# Read me\r\n')
  await writeFile(join(root, 'notes/vault/hidden.md'), 'FORBIDDEN')
  await writeFile(join(root, 'notes/book/daily-local.md'), 'FORBIDDEN')
  await writeFile(join(root, 'notes/private.md'), '\ufeff---\nprivate: true\n---\nFORBIDDEN')
  await writeFile(join(root, 'notes/commented.md'), '--- # metadata\nprivate: true\n---\nFORBIDDEN')
  await writeFile(join(root, 'notes/bad.md'), '---\nprivate: [\n---\nFORBIDDEN')
  await writeFile(join(root, 'notes/open.md'), '---\nprivate: true\nFORBIDDEN')
  await writeFile(join(root, 'notes/string.md'), '---\nprivate: "false"\n---\nFORBIDDEN')
  await mkdir(join(root, 'drafts'), { recursive: true })
  await writeFile(join(root, 'drafts/new.md'), 'FORBIDDEN')
  /** No index, model or revision writes in the source tree.
   * @type {string} */
  const before = await contents(root)
  expect((await previewPublication(new Workspace(root))).selected).toEqual(['notes/book/read.md'])
  await publish()
  expect(await readFile(join(checkout, 'notes/book/read.md'), 'utf8')).toBe('# Read me\r\n')
  expect(await contents(checkout)).not.toContain('FORBIDDEN')
  expect(await contents(root)).toBe(before)
})

test('an empty exclusion list never publishes a nested workspace or its attachments', /** A child has its own publication permissions.
 * @returns {Promise<void>} The outer checkout contains only the parent note, even without a prior sync.
 */ async () => {
  /** Real nested workspace markers, not a directory naming convention.
   * @type {Workspace} */
  const child = new Workspace(join(root, 'notes/other'))
  await child.initialize()
  await child.atomic('drafts/unfinished.md', 'NESTED_SENTINEL')
  await child.atomic('notes/local.md', 'NESTED_SENTINEL')
  await writeFile(join(root, 'notes/parent.md'), 'Parent only')
  expect((await previewPublication(new Workspace(root))).selected).toEqual(['notes/parent.md'])
  await publish()
  expect(await contents(checkout)).not.toMatch(/NESTED_SENTINEL|unfinished\.md|local\.md/)
  /** Even an explicit image link cannot borrow a child workspace's assets.
   * @type {Workspace} */
  const media = new Workspace(join(root, 'assets/other'))
  await media.initialize()
  await writeFile(join(media.root, 'assets/private.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
  await writeFile(join(root, 'notes/parent.md'), '![](../assets/other/assets/private.png)')
  await expect(publish()).rejects.toMatchObject({ stderr: expect.stringContaining('notes/parent.md') })
  expect(await readFile(join(checkout, 'notes/parent.md'), 'utf8')).toBe('Parent only')
})

/** Create an owned bookmark with an optional capture and no implicit permission.
 * @param {number} index Fixture identity.
 * @param {string} fields Additional metadata.
 * @param {string} [body] Captured text.
 * @returns {string} Saved file bytes with surrounding comments.
 */
function bookmark(index, fields, body = '') {
  return `---\nlazynote_generated: true\nlazynote_id: aabbccdd-1111-2222-3333-00000000000${index}\ndate: 2026-06-01\n${fields}\n---\n<!-- editorial -->\n<!-- lazynote:body -->\n${body}\n<!-- lazynote:end -->\n`
}

test('notes and bookmark summaries obey privacy and exclusions before and after archiving', /** Metadata and tag success are not required for a saved URL.
 * @returns {Promise<void>} No bookmark capture, local path or internal metadata enters a public artifact.
 */ async () => {
  await mkdir(join(root, 'blogs/2026/06'), { recursive: true })
  await mkdir(join(root, 'notes/2026/06'), { recursive: true })
  await mkdir(join(root, 'links/2026/06'), { recursive: true })
  /** A public note may opt out of AI independently.
   * @type {string} */
  const note = '---\nprivate: false\nai: false\n---\nHello\n'
  await writeFile(join(root, 'notes/2026/06/public.md'), note)
  await writeFile(join(root, 'notes/2026/06/closed.md'), '---\nprivate: true\nai: true\n---\nFORBIDDEN')
  await writeFile(join(root, 'notes/2026/06/local.md'), 'FORBIDDEN')
  await writeFile(join(root, 'blogs/2026/06/legacy.md'), 'FORBIDDEN')
  await writeFile(join(root, 'links/2026/06/FORBIDDEN.md'), bookmark(1, 'title: Entry 1\ntags: [Topic]\nresource_type: article\nurl: https://example.com/book\nauthor: FORBIDDEN', 'FORBIDDEN [[private]]'))
  await writeFile(join(root, 'links/FORBIDDEN.md'), bookmark(2, 'title: null\nmetadata_status: error\nmetadata_error: FORBIDDEN\nai: false\nurl: https://example.com/url-only'))
  await writeFile(join(root, 'links/tags.md'), bookmark(3, 'url: https://example.com/tagged\ntags: [Guide]'))
  await writeFile(join(root, 'links/private.md'), bookmark(4, 'private: true\nurl: https://example.com/FORBIDDEN'))
  await writeFile(join(root, 'links/2026/06/private.md'), bookmark(5, 'private: true\nurl: https://example.com/FORBIDDEN'))
  await writeFile(join(root, 'links/2026/06/other.md'), bookmark(6, 'url: https://example.com/FORBIDDEN'))
  await writeFile(join(root, 'links/other.md'), bookmark(7, 'url: https://example.com/FORBIDDEN'))
  await writeFile(join(root, 'links/ambiguous.md'), bookmark(8, 'private: "false"\nurl: https://example.com/FORBIDDEN'))
  await writeFile(join(root, 'config/publish.yml'), 'exclude: ["notes/**/local.md", links/2026/06/other.md, links/other.md]\n')
  expect((await previewPublication(new Workspace(root))).selected).toEqual([
    'https://example.com/book', 'https://example.com/tagged', 'https://example.com/url-only', 'notes/2026/06/public.md',
  ])
  await publish()
  expect(await readFile(join(checkout, 'notes/2026/06/public.md'), 'utf8')).toBe(note)
  expect(JSON.parse(await readFile(join(checkout, 'links/index.json'), 'utf8'))).toEqual(expect.arrayContaining([
    { title: 'Entry 1', tags: ['Topic'], url: 'https://example.com/book' },
    { title: 'https://example.com/url-only', tags: [], url: 'https://example.com/url-only' },
    { title: 'https://example.com/tagged', tags: ['Guide'], url: 'https://example.com/tagged' },
  ]))
  expect(await contents(checkout)).not.toMatch(/FORBIDDEN|aabbccdd-1111-2222-3333/)
})

test('unsafe bookmark URLs, summary references and invalid ownership block publication', /** Local bookmark files are never public reference targets.
 * @returns {Promise<void>} No missing title, unsafe destination or private content is inferred from an archive.
 */ async () => {
  /** Selection checks saved files even without a private index.
   * @type {Workspace} */
  const workspace = new Workspace(root)
  await workspace.atomic('notes/private.md', '---\nprivate: true\n---\nFORBIDDEN')
  for (/** A summary must be safe on its own, regardless of successful capture.
   * @type {string} */ const text of [
    bookmark(1, 'url: http://127.0.0.1/'),
    bookmark(1, 'url: https://example.com/\ntitle: "[[private]]"'),
    bookmark(1, 'url: https://example.com/\ntags: [drafts/secret.md]'),
    bookmark(1, 'url: https://example.com/').replace('<!-- lazynote:end -->', ''),
    '---\nurl: https://example.com/\n---\nNot an owned bookmark',
  ]) {
    await workspace.atomic('links/new.md', text)
    await expect(previewPublication(workspace)).rejects.toThrow(/收藏|links\/new\.md/)
  }
  await workspace.atomic('links/new.md', bookmark(1, 'url: https://example.com/'))
  await workspace.atomic('notes/public.md', '[internal](../links/new.md)')
  await expect(previewPublication(workspace)).rejects.toThrow('notes/public.md')
})

test('even an empty legacy publish.txt blocks replacement until the owner migrates and removes it', /** An empty former allowlist was a deliberate denial.
 * @returns {Promise<void>} Neither the previous checkout nor the old policy is overwritten.
 */ async () => {
  await writeFile(join(root, 'notes/read.md'), 'Previous version')
  await publish()
  /** Last successful checkout before introducing the old policy.
   * @type {string} */
  const before = await contents(checkout)
  await writeFile(join(root, 'notes/read.md'), 'New version')
  await writeFile(join(root, 'links/local.md'), bookmark(1, 'url: https://example.com/FORBIDDEN'))
  /** Owner-managed legacy file.
   * @type {string} */
  const legacy = join(root, 'publish.txt')
  await writeFile(legacy, '')
  await expect(publish()).rejects.toMatchObject({ stderr: expect.stringContaining('publish.txt') })
  expect(await contents(checkout)).toBe(before)
  expect(await readFile(legacy, 'utf8')).toBe('')
  await writeFile(join(root, 'config/publish.yml'), 'exclude: [links/]\n')
  await rm(legacy)
  await publish()
  expect(await readFile(join(checkout, 'notes/read.md'), 'utf8')).toBe('New version')
  expect(await contents(checkout)).not.toContain('FORBIDDEN')
})

test('preview diffs full sources without writing; missing and damaged rules retract notes but preserve unrelated files', /** Compare against the previously exported checkout, never a private cache.
 * @returns {Promise<void>} Retractions survive repeated exports.
 */ async () => {
  await writeFile(join(root, 'notes/read.md'), 'NOTE_VERSION_ONE')
  await writeFile(join(root, 'notes/gone.md'), 'RETRACTED')
  await publish()
  await writeFile(join(root, 'notes/read.md'), 'NOTE_VERSION_ONE\n<!-- NOTE_VERSION_TWO -->')
  await writeFile(join(root, 'notes/gone.md'), '---\nprivate: true\n---\nRETRACTED')
  await writeFile(join(root, 'notes/new.md'), 'NOTE_VERSION_THREE')
  /** Preview must not update any public file or the private index.
   * @type {string} */
  const before = await contents(base)
  /** Diff includes the source risks, not just a count or a page title.
   * @type {{stdout:string}} */
  const { stdout } = await publish('--preview')
  expect(stdout).toMatch(/新增.*notes\/new.md/)
  expect(stdout).toMatch(/变更.*notes\/read.md/)
  expect(stdout).toMatch(/撤下.*notes\/gone.md/)
  expect(stdout).toMatch(/整份原文.*元数据.*注释.*附件/)
  expect(await contents(base)).toBe(before)
  await publish()
  expect(await contents(checkout)).not.toContain('RETRACTED')
  await mkdir(join(root, 'notes/2026/06'), { recursive: true })
  await mkdir(join(root, 'links/2026/06'), { recursive: true })
  await writeFile(join(root, 'notes/2026/06/report.md'), 'NOTE_VERSION_ARCHIVED')
  await writeFile(join(root, 'links/2026/06/link.md'), bookmark(2, 'title: Entry 2\nresource_type: article\nurl: https://example.com/book', 'Body'))
  await publish()
  /** All eligible archives must be present before withdrawal.
   * @type {string} */
  const exported = await contents(checkout)
  expect(exported).toContain('NOTE_VERSION_ARCHIVED')
  expect(exported).toContain('https://example.com/book')
  await rm(join(root, 'config/publish.yml'))
  expect((await publish()).stdout).toContain('config/publish.yml')
  expect(await contents(checkout)).not.toMatch(/NOTE_VERSION_|example\.com\/book|Entry 2/)
  for (/** Invalid path, syntax, value and missing key.
   * @type {string} */ const rules of ['exclude: ["../bad", 42]', 'exclude: [', 'exclude: null', 'other: []']) {
    await writeFile(join(root, 'config/publish.yml'), rules)
    /** Empty previews must explain why the scope changed.
     * @type {Awaited<ReturnType<typeof previewPublication>>} */
    const preview = await previewPublication(new Workspace(root))
    expect(preview.selected).toEqual([])
    expect(preview.warnings.join('\n')).toContain('config/publish.yml')
  }
  expect((await publish()).stdout).toContain('config/publish.yml')
  expect(await contents(checkout)).not.toMatch(/NOTE_VERSION_|example\.com\/book|Entry 2/)
  expect(await readFile(join(checkout, 'CNAME'), 'utf8')).toBe('public.example')
})

test('unsafe references in original bytes stop preview and export without replacing the previous checkout', /** Rendered HTML alone cannot protect comments, links and raw Markdown.
 * @returns {Promise<void>} The conflict names the public source and no private target is copied.
 */ async () => {
  await writeFile(join(root, 'notes/guide.md'), '# Previously safe')
  await writeFile(join(root, 'notes/secret.md'), '---\nprivate: true\ntitle: FORBIDDEN\n---\nPrivate body')
  await publish()
  /** Existing public content must survive an unsafe replacement.
   * @type {string} */
  const before = await contents(checkout)
  for (/** Both Markdown syntax and raw source references are public in the checkout.
   * @type {string} */ const source of [
    '[[FORBIDDEN|innocent label]]',
    '[link](%73ecret.md#top)',
    '<!-- [[secret]] -->',
    '---\ndescription: \"[go](secret.md)\"\n---\n# Head',
    '---\nsource: drafts/private.md\n---\n# Head',
    '[ref]: secret.md',
    '<a href=\"secret.md\">also in raw HTML</a>',
    '![image](../drafts/FORBIDDEN.png)',
  ]) {
    await writeFile(join(root, 'notes/guide.md'), source)
    await expect(publish('--preview')).rejects.toMatchObject({ stderr: expect.stringContaining('notes/guide.md') })
  }
  await expect(publish()).rejects.toMatchObject({ stderr: expect.stringContaining('notes/guide.md') })
  expect(await contents(checkout)).toBe(before)
})

test('raw paths in comments and metadata cannot disclose private documents or attachments', /** Check literal paths even outside Markdown syntax.
 * @returns {Promise<void>} Block both preview and export, without printing the private path.
 */ async () => {
  await mkdir(join(root, 'notes/book'))
  await writeFile(join(root, 'notes/private.md'), '---\nprivate: true\n---\nHidden')
  await writeFile(join(root, 'notes/book/secret.md'), '---\nprivate: true\n---\nHidden sibling')
  await writeFile(join(root, 'notes/book/public.md'), 'Safe')
  await writeFile(join(root, 'notes/book/guide.md'), '<!--参考：./public.md-->')
  await publish()
  /** Keep the last safe export intact for every kind of rejected source.
   * @type {string} */
  const before = await contents(checkout)
  for (/** Raw fields, comments and punctuation are part of exported source.
   * @type {string} */ const source of [
    '<!--来源：notes/private.md-->',
    '<!-- 参见 ./secret.md -->',
    '---\nsource: “../private.md”\n---\nGuide',
    '---\ndescription: 参见：secret.md\n---\nGuide',
    '<!--来源：drafts/private.md-->',
    '<!--附件：assets/secret.png-->',
    '<!--来源：./%73ecret.md-->',
  ]) {
    await writeFile(join(root, 'notes/book/guide.md'), source)
    await expect(publish('--preview')).rejects.toMatchObject({ stderr: expect.stringContaining('notes/book/guide.md') })
  }
  await expect(publish()).rejects.toMatchObject({ stderr: expect.not.stringMatching(/private\.md|secret\.md/) })
  expect(await contents(checkout)).toBe(before)
})

test('publication checks interpreted presentation fields and compact comments but allows public URLs and encoded assets', /** Quoted YAML escapes must not bypass the source check.
 * @returns {Promise<void>} Only real public destinations and necessary assets survive.
 */ async () => {
  /** A private sibling and a public image with a space in its name.
   * @type {Workspace} */
  const workspace = new Workspace(root)
  await workspace.atomic('notes/secret.md', '---\nprivate: true\n---\nHidden')
  await writeFile(join(root, 'assets/site icon.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
  await workspace.atomic('notes/guide.md', '[Docs](https://example.org/config/docs) ![icon](../assets/site%20icon.png)')
  await publish()
  for (/** Compact syntax and interpreted fields leak the same private address.
   * @type {string} */ const source of [
    '<!--secret.md-->',
    '---\ndescription: "详情：./secret.\\u006dd"\n---\nGuide',
  ]) {
    await workspace.atomic('notes/guide.md', source)
    await expect(previewPublication(workspace)).rejects.toThrow('notes/guide.md')
  }
  await workspace.atomic('notes/guide.md', 'Guide')
  await workspace.atomic('config/seo.yml', 'description: 来源：notes/secret.md\n')
  await expect(previewPublication(workspace)).rejects.toThrow('config/seo.yml')
  await expect(publish()).rejects.toMatchObject({ stderr: expect.stringContaining('config/seo.yml') })
  expect(await contents(checkout)).not.toContain('secret.md')
})

test('public links and raster attachments are closed over the selected notes; excluded assets and private homonyms block publication', /** Review file and wiki targets, covers and changed image bytes together.
 * @returns {Promise<void>} Only a currently required approved image survives a replacement.
 */ async () => {
  /** A checked PNG signature with readable fixture payload.
   * @type {Buffer} */
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  await writeFile(join(root, 'assets/image.png'), Buffer.concat([png, Buffer.from('IMAGE_ONE')]))
  await writeFile(join(root, 'assets/cover.png'), Buffer.concat([png, Buffer.from('COVER')]))
  await writeFile(join(root, 'assets/secret.png'), Buffer.concat([png, Buffer.from('FORBIDDEN')]))
  await writeFile(join(root, 'notes/target.md'), 'Useful')
  await writeFile(join(root, 'notes/guide.md'), '---\ncover: ../assets/cover.png\n---\n[[target|here]] [go](target.md)\n\n![here](../assets/image.png)')
  await publish()
  /** Both a cover and an actually used image have to be included.
   * @type {string} */
  const first = await contents(checkout)
  expect(first).toContain('IMAGE_ONE')
  expect(first).toContain('COVER')
  expect(first).not.toContain('FORBIDDEN')
  await writeFile(join(root, 'assets/image.png'), Buffer.concat([png, Buffer.from('IMAGE_TWO')]))
  expect((await publish('--preview')).stdout).toMatch(/变更.*assets\/image.png/)
  await writeFile(join(root, 'config/publish.yml'), 'exclude: [assets/image.png]')
  await expect(publish()).rejects.toMatchObject({ stderr: expect.stringContaining('notes/guide.md') })
  await writeFile(join(root, 'config/publish.yml'), 'exclude: []')
  await mkdir(join(root, 'notes/vault'))
  await writeFile(join(root, 'notes/vault/target.md'), '---\nprivate: true\n---\nFORBIDDEN')
  await expect(publish()).rejects.toMatchObject({ stderr: expect.stringContaining('notes/guide.md') })
  await writeFile(join(root, 'notes/guide.md'), '[unambiguous](target) [[./target|same folder]]')
  await publish()
  expect(await contents(checkout)).not.toMatch(/IMAGE_ONE|IMAGE_TWO|FORBIDDEN|COVER/)
})

test('existing public-checkout users can review withdrawals from their older export before replacement', /** Legacy metadata predates the per-file review inventory.
 * @returns {Promise<void>} Previously selected paths and URLs are visible and retractable.
 */ async () => {
  await writeFile(join(checkout, '.lazynote-site'), 'LazyNote publication v2\n')
  await mkdir(join(checkout, 'blogs/2024/02'), { recursive: true })
  await mkdir(join(checkout, 'links/2024/02'), { recursive: true })
  await writeFile(join(checkout, 'blogs/2024/02/former.md'), 'RETRACTED')
  await writeFile(join(checkout, 'blogs/2024/02/index.json'), '[{\"kind\":\"article\",\"title\":\"Former\"}]')
  await writeFile(join(checkout, 'links/2024/02/index.json'), '[{\"kind\":\"link\",\"title\":\"Old\",\"url\":\"https://example.com/old\",\"tags\":[]}]')
  /** No previous version's path should disappear silently from the review.
   * @type {{stdout:string}} */
  const { stdout } = await publish('--preview')
  expect(stdout).toMatch(/撤下.*blogs\/2024\/02\/former.md/)
  expect(stdout).toMatch(/撤下.*https:\/\/example.com\/old/)
  await publish()
  expect(await contents(checkout)).not.toMatch(/RETRACTED|example.com\/old/)
})

test('settings can preview exactly the command scope without a checkout or a writable workspace', /** A no-checkout preview must not create a checkout, touch the index or execute a workflow.
 * @returns {Promise<void>} The settings consumer can review both scope and source risks.
 */ async () => {
  await writeFile(join(root, 'notes/new.md'), '# Latest')
  await writeFile(join(root, 'notes/old.md'), '---\nprivate: true\n---\nFORBIDDEN')
  /** Independently inspect all files before the read-only operation.
   * @type {string} */
  const before = await contents(base)
  /** Public settings contract with no external path.
   * @type {Awaited<ReturnType<typeof previewPublication>>} */
  const preview = await previewPublication(new Workspace(root))
  expect(preview.selected).toEqual(['notes/new.md'])
  expect(preview.warnings.join('\n')).toMatch(/整份原文.*元数据.*注释.*附件/)
  expect(await contents(base)).toBe(before)
  expect((await publish('--preview')).stdout).toContain('新增：notes/new.md')
})

test('invalid UTF-8 in an exclusion path cannot silently make a matching note public', /** Decoding corruption must not become a different, valid glob.
 * @returns {Promise<void>} Only a valid empty list opts in every eligible note.
 */ async () => {
  await writeFile(join(root, 'notes/secret.md'), 'FORBIDDEN')
  await writeFile(join(root, 'config/publish.yml'), Buffer.concat([Buffer.from('exclude: [sec'), Buffer.from([0xff]), Buffer.from('ret.md]')]))
  await publish()
  expect(await contents(checkout)).not.toContain('FORBIDDEN')
})
