import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** @typedef {Awaited<ReturnType<typeof import('./publication.js').selectPublication>>} Selection */
/** @typedef {{version:3,files:Record<string,string>,entries:Record<string,string>}} Manifest */

/** Compare only approved bytes, never timestamps, private revisions or unselected metadata.
 * @param {Buffer|string} bytes Approved content.
 * @returns {string} Exact SHA-256 fingerprint.
 */
function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Enumerate a known public subtree without following symlinks or allowing nested repositories.
 * @param {string} root Staging directory or existing checkout.
 * @param {import('node:fs').Dirent[]} children Entries inside the generated namespace only.
 * @param {Record<string,string>} files Accumulated fingerprints.
 * @param {string} [prefix] Slash-separated generated path prefix.
 * @returns {Promise<void>} Populates files or refuses an unsafe tree.
 */
async function fingerprint(root, children, files, prefix = '') {
  for (/** Node actually found on disk; never read a path supplied by an untrusted manifest.
   * @type {import('node:fs').Dirent} */ const child of children) {
    /** Keep ownership metadata out of its own digest.
     * @type {string} */
    const path = prefix + child.name
    if (path === '.lazynote-site')
      continue
    if (child.isDirectory() && !child.name.startsWith('.')) {
      /** Empty directories are not emitted, so do not claim them on a later export.
       * @type {import('node:fs').Dirent[]} */
      const entries = await readdir(join(root, path), { withFileTypes: true })
      if (!entries.length)
        throw new Error(`非生成目录，未覆盖：${path}`)
      await fingerprint(root, entries, files, `${path}/`)
    }
    else if (child.isFile())
      files[path] = digest(await readFile(join(root, path)))
    else
      throw new Error(`不安全的发布路径，未覆盖：${path}`)
  }
}

/** Reconstruct scope for an already shape-checked v2 export, before source fingerprints existed.
 * @param {string} root Verified checkout.
 * @param {import('node:fs').Dirent[]} children Existing managed roots.
 * @returns {Promise<Record<string,string>>} Previous raw blog files and public bookmark projections.
 */
export async function legacyEntries(root, children) {
  /** Read only verified directories; never follow a path from a JSON index.
   * @type {Record<string,string>} */
  const result = Object.create(null)
  for (/** v2 already validated the year/month layout and ruled out symlinks.
   * @type {import('node:fs').Dirent} */ const child of children) {
    if (!['blogs', 'links'].includes(child.name))
      continue
    /** Known archive subtree.
     * @type {string} */
    const directory = join(root, child.name)
    for (/** Directory, monthly index or archived Markdown.
     * @type {string} */ const path of await readdir(directory, { recursive: true })) {
      if (child.name === 'blogs' && path.endsWith('.md'))
        result[`blogs/${path.replaceAll('\\', '/')}`] = digest(await readFile(join(directory, path)))
      else if (child.name === 'links' && path.endsWith('index.json')) {
        for (/** Use exactly the fields in today's public summary.
         * @type {import('./publication.js').Bookmark} */ const item of JSON.parse(await readFile(join(directory, path), 'utf8')))
          result[item.url] = digest(JSON.stringify([item.title, item.tags, item.url]))
      }
    }
  }
  return result
}

/** Match every file about to be removed with the previous successful export.
 * @param {string} root Independent checkout.
 * @param {import('node:fs').Dirent[]} children Only managed roots, including the ownership marker.
 * @param {string} marker Previously generated marker contents.
 * @returns {Promise<Record<string,string>>} Prior public entries for diffing.
 */
export async function previousEntries(root, children, marker) {
  /** Reject stale or forged paths; no path in this file is used to open a file.
   * @type {Manifest} */
  const previous = JSON.parse(marker)
  if (previous?.version !== 3 || !previous.files || !previous.entries)
    throw new Error('发布清单损坏，未覆盖')
  /** Fingerprints of actual files beneath the managed roots.
   * @type {Record<string,string>} */
  const actual = Object.create(null)
  await fingerprint(root, children, actual)
  for (/** Never discard an unrelated or hand-edited file, even with a valid extension.
   * @type {string} */ const name of Object.keys(actual)) {
    if (actual[name] !== previous.files[name])
      throw new Error(`非生成文件或内容已修改，未覆盖：${name}`)
  }
  return previous.entries
}

/** Show exactly what leaves the workspace, using only approved bookmark fields as identifiers.
 * @param {Selection} selection Validated public records.
 * @param {Record<string,string>} previous Digest per previously selected item.
 * @param {string[]} warnings Local notices for operator review only.
 * @returns {{entries:Record<string,string>,report:{articles:number,notes:number,bookmarks:number,selected:string[],added:string[],changed:string[],removed:string[],warnings:string[]}}} Local report plus safe manifest entries.
 */
export function publicationDiff(selection, previous, warnings) {
  /** Public paths and bookmark URLs only; no private source path or omission reason is persisted.
   * @type {Record<string,string>} */
  const entries = Object.create(null)
  for (/** Original bytes include metadata, comments and provenance.
   * @type {import('./publication.js').Article} */ const item of [...selection.articles, ...selection.notes])
    entries[item.path] = digest(item.original)
  for (/** No source filename, archive date or captured text.
   * @type {import('./publication.js').Bookmark} */ const item of selection.bookmarks)
    entries[item.url] = digest(JSON.stringify([item.title, item.tags, item.url]))
  for (/** The original authored reference already appears in the approved source bytes.
   * @type {[string,import('./publication.js').Asset]} */ const [source, asset] of selection.assets)
    entries[source] = asset.path
  /** Stable order across readdir implementations.
   * @type {string[]} */
  const selected = Object.keys(entries).sort()
  /** Separate changed bytes from newly added entries.
   * @type {string[]} */
  const added = [], changed = [], removed = []
  for (/** Current item.
   * @type {string} */ const name of selected) {
    if (!Object.hasOwn(previous, name))
      added.push(name)
    else if (entries[name] !== previous[name])
      changed.push(name)
  }
  for (/** Withdrawn originals and bookmarks.
   * @type {string} */ const name of Object.keys(previous)) {
    if (!Object.hasOwn(entries, name))
      removed.push(name)
  }
  return { entries, report: {
    articles: selection.articles.length, notes: selection.notes.length, bookmarks: selection.bookmarks.length,
    selected, added, changed, removed, warnings,
  } }
}

/** Seal all staged artifacts, including downstream pages, before replacing any output.
 * @param {string} stage Generated staging directory.
 * @param {Record<string,string>} entries Public source fingerprints.
 * @returns {Promise<void>} Writes the generated-file inventory only in staging.
 */
export async function sealPublication(stage, entries) {
  /** Include approved files only, not surrounding checkout contents.
   * @type {Record<string,string>} */
  const files = Object.create(null)
  await fingerprint(stage, await readdir(stage, { withFileTypes: true }), files)
  await writeFile(join(stage, '.lazynote-site'), `${JSON.stringify({ version: 3, files, entries })}\n`, { flag: 'wx' })
}
