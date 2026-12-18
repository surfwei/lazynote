import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, posix, relative, resolve, sep } from 'node:path'
import lockfile from 'proper-lockfile'
import { publicResourceLink } from './collector.js'
import { documentPaths, noteDate } from './documents.js'
import { buildSite } from './publication-site.js'
import { documentRoutes } from './publication-records.js'
import { readTaxonomy, taxonomyFields } from './taxonomy.js'
import { isBookmarkPath } from './workspace-files.js'
import { parseSeo } from './seo.js'
import { ensurePagesWorkflow } from './publication-pages.js'
import { exclusionMatcher, publicationExclusions, publicationMapping } from './publication-rules.js'
import { legacyEntries, previousEntries, publicationDiff, sealPublication } from './publication-output.js'
import { checkPublicReferences } from './publication-references.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */
/** @typedef {{id:string,title:string,date:string,tags:string[],path:string,body:string,original:Buffer,slug?:string,description?:string,cover?:string}} PublicNote */
/** @typedef {{title:string,tags:string[],url:string}} Bookmark */
/** @typedef {{path:string,bytes:Buffer}} Asset */

/** Expected durable archive identity.
 * @type {RegExp}
 */
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
/** Declares exclusive ownership of the generated output folder, not the checkout.
 * @type {string}
 */
const marker = 'LazyNote publication v1\n'
/** Current generated-site ownership marker.
 * @type {string}
 */
const workspaceMarker = 'LazyNote publication v2\n'
/** Trusted filenames emitted by the application's frontend build.
 * @type {RegExp}
 */
const bundleAsset = /^[A-Za-z0-9_-]+-[a-z0-9]+\.(?:js|css|woff2)$/
/** Content-addressed raster output names.
 * @type {RegExp}
 */
const rasterAsset = /^[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif)$/
/** The only repository-root paths managed by the export.
 * @type {Set<string>}
 */
const managedRoot = new Set(['site', 'index.html', 'workspace.json', '.lazynote-site', 'assets', 'vendor', 'blogs', 'links', 'notes', 'LXGW-WenKai-GB-LICENSE.txt'])
/** Optional private metadata at the start of an authored document.
 * @type {RegExp}
 */
const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
/** Replacement characters in a rule or a privacy key could authorize the wrong file.
 * @type {TextDecoder} */
const utf8 = new TextDecoder('utf-8', { fatal: true })

/** Test containment without relying on a string prefix.
 * @param {string} parent Real root.
 * @param {string} child Real candidate.
 * @returns {boolean} Whether the child is inside or equal to the root.
 */
function within(parent, child) {
  /** Relative path, empty when both paths refer to the same root.
   * @type {string}
   */
  const path = relative(parent, child)
  return path !== '..' && !path.startsWith(`..${sep}`) && !path.startsWith(sep)
}

/** Verify a workspace path is an ordinary file before any bytes are read.
 * @param {Workspace} workspace Private content workspace.
 * @param {string} path Validated relative path.
 * @returns {Promise<string>} Checked filesystem path.
 */
export async function checkedFile(workspace, path) {
  /** Existing path checked for symlink ancestors by the workspace.
   * @type {string}
   */
  const file = await workspace.safePath(path)
  /** Metadata of the final path, without following a symlink.
   * @type {import('node:fs').Stats}
   */
  const info = await lstat(file)
  if (!info.isFile() || info.nlink !== 1)
    throw new Error('发布来源必须是普通文件，不能是符号链接或硬链接')
  return file
}

/** Read a complete optional metadata block before admitting any source bytes.
 * @param {string} text Decoded authored source.
 * @returns {{meta:Record<string,unknown>,body:string}|null} Null when private or unreliable.
 */
function publicSource(text) {
  /** A UTF-8 BOM must not hide a privacy flag.
   * @type {string} */
  const raw = text.replace(/^\uFEFF/, '')
  // A YAML document marker can carry a comment or inline data. Never treat it as headerless.
  if (!/^\s*---(?:\s|$)/.test(raw))
    return { meta: {}, body: raw }
  /** Require unequivocal opening and closing boundaries.
   * @type {RegExpExecArray|null} */
  const header = frontMatter.exec(raw)
  if (!header)
    return null
  /** Parse strictly, even for ordinary notes with optional headers.
   * @type {Record<string,unknown>|null} */
  const meta = publicationMapping(header[1])
  if (!meta || ('private' in meta && meta.private !== false))
    return null
  return { meta, body: raw.slice(header[0].length) }
}

/** Project only authored presentation fields, never arbitrary YAML objects.
 * @param {Record<string,unknown>} meta Privacy-checked header.
 * @returns {Partial<PublicNote>} Explicitly supported optional public fields.
 */
function publicMetadata(meta) {
  /** Preserve text only; avoid exposing private objects to derived products.
   * @type {Partial<PublicNote>} */
  const result = {}
  for (/** SEO, navigation and visual fields consumed by static pages.
   * @type {string} */ const field of ['slug', 'description', 'cover']) {
    if (typeof meta[field] === 'string' && meta[field].trim())
      result[field] = meta[field].trim()
  }
  if (result.cover?.startsWith('assets/'))
    result.cover = `/${result.cover}`
  return result
}

/** Select fresh notes only, never relying on a cached permission, tag or rendered body.
 * @param {Workspace} workspace Private workspace.
 * @param {import('./shared.js').NoteRecord[]} records Local identity candidates.
 * @param {Set<string>} ids Previously selected identities.
 * @param {string[]} warnings Locally visible exclusion reasons.
 * @param {(path:string)=>boolean} excluded Validated exclusion policy.
 * @returns {Promise<PublicNote[]>} Complete originals with safe, current projections.
 */
async function selectNotes(workspace, records, ids, warnings, excluded) {
  /** Only selected note records escape this scope.
   * @type {PublicNote[]} */
  const notes = []
  for (/** Use the reader's identity reconciliation without changing the private index.
   * @type {import('./shared.js').NoteRecord} */ const record of records) {
    /** Only ordinary, visible Markdown in notes/ can qualify.
     * @type {string} */
    const path = record.source
    if (record.kind !== 'note' || !/^notes\/(?!\.)(?!.*\/\.)[^\\\u0000-\u001f]+\.md$/iu.test(path) || excluded(path))
      continue
    /** Keep the exported bytes identical to the bytes checked here.
     * @type {Buffer} */
    const original = await readFile(await checkedFile(workspace, path))
    if (createHash('sha256').update(original).digest('hex') !== record.revision)
      throw new Error(`${path} 已修改，请重新预览`)
    /** Do not silently fall back to default-public on metadata errors.
     * @type {ReturnType<typeof publicSource>} */
    const source = publicSource(utf8.decode(original))
    if (!source) {
      warnings.push(`${path} 私有或文件头无效，未公开。`)
      continue
    }
    if (!uuid.test(record.id) || ids.has(record.id))
      throw new Error(`${path} 标识无效或重复`)
    ids.add(record.id)
    notes.push({
      id: record.id, title: record.title, tags: record.tags, date: noteDate(source.meta.created, record.date),
      path, original, body: source.body, ...publicMetadata(source.meta),
    })
  }
  return notes
}

/** Select a saved bookmark without reading private descriptions, errors or captures into the projection.
 * @param {string} raw Complete checked file, with or without captured body text.
 * @param {Set<string>} ids Identities already selected for publication.
 * @param {import('./taxonomy.js').Taxonomy} taxonomy Dictionary shared with the note scan.
 * @returns {Bookmark|null} Public fields only, or no projection for a private or ambiguous header.
 * @throws {Error} The file cannot be verified as a unique, owned bookmark with a public URL.
 */
function publicBookmark(raw, ids, taxonomy) {
  /** Reject arbitrary Markdown and read privacy from disk, not a possibly stale index.
   * @type {ReturnType<typeof publicSource>} */
  const source = publicSource(raw)
  if (!source)
    return null
  /** Metadata, capture and tagging failures never authorize any additional fields.
   * @type {Record<string,unknown>} */
  const { meta } = source
  if (meta.lazynote_generated !== true || typeof meta.lazynote_id !== 'string' || !uuid.test(meta.lazynote_id) || ids.has(meta.lazynote_id))
    throw new Error('收藏缺少有效而唯一的 LazyNote 标识')
  /** Check the owned boundaries, not the contents of the captured block.
   * @type {(RegExpMatchArray|undefined)[]} */
  const [open, close, duplicate] = source.body.matchAll(/^<!-- lazynote:(body|end) -->\r?$/gm)
  if (open?.[1] !== 'body' || close?.[1] !== 'end' || duplicate)
    throw new Error('收藏正文边界无效或已编辑，请先整理收藏')
  if (typeof meta.url !== 'string')
    throw new Error('收藏缺少原文网址')
  if ((meta.title != null && typeof meta.title !== 'string') || (meta.tags !== undefined
    && (!Array.isArray(meta.tags) || meta.tags.some(/** Never serialize non-text fields.
     * @param {unknown} tag Authored tag.
     * @returns {boolean} Whether invalid.
     */ tag => typeof tag !== 'string'))))
    throw new Error('收藏标题或标签无效')
  /** A URL-only save is still a bookmark. Never infer a title from its filename or capture.
   * @type {string} */
  const url = publicResourceLink(meta.url)
  ids.add(meta.lazynote_id)
  return { title: meta.title?.trim() || url, tags: taxonomyFields(meta, taxonomy).tags, url }
}

/** Build a closed public set. Keep diagnostics and private lookup records out of renderer inputs.
 * @param {Workspace} workspace Private content workspace.
 * @param {import('./seo.js').Seo} seo The same metadata checked here must be used to render pages.
 * @param {string[]} [warnings] Local notices for the operator, never published.
 * @param {import('./taxonomy.js').Taxonomy} [dictionary] Same dictionary used for tag addresses during export.
 * @returns {Promise<{notes:PublicNote[],bookmarks:Bookmark[],assets:Map<string,Asset>}>} Selected sources, public summaries and required asset bytes.
 */
export async function selectPublication(workspace, seo, warnings = [], dictionary) {
  warnings.push('新增笔记和收藏可能公开。请审查笔记的整份原文、元数据、注释、引用和附件；收藏仅公开标题、标签与原网址。')
  // An old empty blacklist applied only to notes. Never silently widen that consent.
  if (await lstat(join(workspace.root, 'publish.txt'), { throwIfNoEntry: false }))
    throw new Error('发现旧版 publish.txt。请将不公开的归档加入 config/publish.yml 的 exclude，备份并移走旧清单后再预览。')
  /** One policy for previews, exported sources and their dependencies.
   * @type {(path:string)=>boolean} */
  let excluded
  try {
    excluded = exclusionMatcher(publicationExclusions(utf8.decode(await readFile(await checkedFile(workspace, 'config/publish.yml')))))
  }
  catch {
    warnings.push('config/publish.yml 缺失或无效，所有内容均不公开；请检查 exclude 列表。')
    return { notes: [], bookmarks: [], assets: new Map() }
  }
  /** Current files and private names for reference disambiguation; no model configuration needed.
   * @type {Awaited<ReturnType<Workspace['liveRecords']>>} */
  const { records, taxonomy } = await workspace.liveRecords({ taxonomy: dictionary, strict: true })
  /** No two approved sources may claim the same identity.
   * @type {Set<string>} */
  const ids = new Set()
  /** Apply the same rules before deriving references or search data.
   * @type {PublicNote[]} */
  const notes = await selectNotes(workspace, records, ids, warnings, excluded)
  /** Only the public summary can leave the workspace, not the link file itself.
   * @type {Bookmark[]} */
  const bookmarks = []
  if (!excluded('links')) {
    /** Walk unindexed files too, including newly saved bookmarks not yet moved into year/month folders.
     * @type {import('./shared.js').OperationReport} */
    const report = workspace.report()
    for await (/** Only the two supported bookmark layouts are eligible.
     * @type {string} */ const path of documentPaths(workspace, 'links', report)) {
      if (!isBookmarkPath(path) || excluded(path))
        continue
      try {
        /** No cached permissions, title, tags or URL can override the file being published.
         * @type {Bookmark|null} */
        const item = publicBookmark(utf8.decode(await readFile(await checkedFile(workspace, path))), ids, taxonomy)
        if (item)
          bookmarks.push(item)
        else
          warnings.push(`${path} 私有或文件头无效，未公开。`)
      }
      catch (error) {
        throw new Error(`${path} ${error?.code === 'ENOENT' ? '选中的收藏文件不存在' : error.message}`)
      }
    }
    if (report.failed)
      throw new Error('无法安全读取收藏目录，请检查访问权限和符号链接。')
  }
  /** Unique dependencies from visible sources, not comments or bookmark captures.
   * @type {Map<string,string>} */
  const required = checkPublicReferences(notes, bookmarks, records, seo)
  /** Store the validated bytes so a replacement between preview and staging is not read through.
   * @type {Map<string,Asset>} */
  const assets = new Map()
  for (/** A public source that would disclose this dependency if copied unchanged.
   * @type {[string,string]} */ const [source, owner] of required) {
    if (excluded(source) || source.includes('/.') || !/\.(?:png|jpe?g|gif|webp|avif)$/i.test(source))
      throw new Error(`${owner} 引用了排除或不支持的附件，请检查 config/publish.yml 和图片路径`)
    /** Only ordinary files under the guarded asset root are admissible.
     * @type {Buffer} */
    let bytes
    try {
      bytes = await readFile(await checkedFile(workspace, source))
    }
    catch {
      throw new Error(`${owner} 引用了缺失或不安全的附件，请检查图片路径`)
    }
    /** Do not rely on an author-provided filename for the public content type.
     * @type {string|null} */
    const ext = rasterExtension(bytes)
    if (!ext)
      throw new Error(`${owner} 引用的图片不是受支持的栅格格式`)
    assets.set(source, { path: `assets/${createHash('sha256').update(bytes).digest('hex')}.${ext}`, bytes })
  }
  return { notes, bookmarks, assets }
}

/** Accept browser-rendered raster formats only; extensions do not establish file type.
 * @param {Buffer} bytes File contents.
 * @returns {string|null} Canonical extension for supported image signatures.
 */
function rasterExtension(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'jpg'
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6)))
    return 'gif'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return 'webp'
  if (bytes.toString('ascii', 4, 8) === 'ftyp' && /^(?:avif|avis)$/.test(bytes.toString('ascii', 8, 12)))
    return 'avif'
  return null
}

/** Check the shape of a generated subtree before replacing it.
 * @param {string} directory Current output directory.
 * @param {RegExp[]} levels Allowed names by depth.
 * @returns {Promise<void>} Rejects unexpected files or links.
 */
async function checkTree(directory, levels) {
  for (/** Existing generated entry.
   * @type {import('node:fs').Dirent}
   */ const entry of await readdir(directory, { withFileTypes: true })) {
    if (!levels[0].test(entry.name) || (levels.length > 1 ? !entry.isDirectory() : !entry.isFile()))
      throw new Error('发布目录中有非 LazyNote 生成文件，不覆盖')
    if (levels.length > 1)
      await checkTree(join(directory, entry.name), levels.slice(1))
  }
}

/** Reject unrelated content in the managed public directory.
 * @param {string} site Previously generated site.
 * @param {import('node:fs').Dirent[]} entries Immediate children.
 * @param {boolean} [blogSources] Allow exported Markdown only in the current checkout layout.
 * @returns {Promise<void>} Only permits the public tree.
 */
async function checkWorkspaceSite(site, entries, blogSources = false) {
  for (/** Existing output child.
   * @type {import('node:fs').Dirent}
   */ const entry of entries) {
    if (entry.isFile() && ['index.html', 'workspace.json', '.lazynote-site', 'LXGW-WenKai-GB-LICENSE.txt'].includes(entry.name))
      continue
    if (!entry.isDirectory())
      throw new Error('site/ 中有非 LazyNote 生成文件，不覆盖')
    /** Selected path or asset validation rules.
     * @type {RegExp[]}
     */
    const levels = entry.name === 'assets' ? [new RegExp(`${bundleAsset.source}|${rasterAsset.source}`)]
      : entry.name === 'vendor' ? [/^CARBON-LICENSE$/]
        : ['blogs', 'links'].includes(entry.name) ? [
            /^\d{4}$/,
            /^(?:0[1-9]|1[0-2])$/,
            blogSources && entry.name === 'blogs' ? /^(?:index\.json|[^/\\\u0000-\u001f]+\.md)$/u : /^index\.json$/,
          ] : []
    if (!levels.length)
      throw new Error('site/ 中有非 LazyNote 生成文件，不覆盖')
    await checkTree(join(site, entry.name), levels)
  }
}

/** Validate an old output before any replacement or cleanup. Unowned files are never removed.
 * @param {string} site Generated directory under the publishing checkout.
 * @returns {Promise<boolean>} Whether a prior, owned site exists.
 */
async function ownedSite(site) {
  try {
    if (!(await lstat(site)).isDirectory())
      throw new Error('site/ 不是 LazyNote 生成目录，不覆盖')
  }
  catch (error) {
    if (error?.code === 'ENOENT')
      return false
    throw error
  }
  /** Entries of the known generated root.
   * @type {import('node:fs').Dirent[]}
   */
  const entries = await readdir(site, { withFileTypes: true })
  if (!entries.some(/** Require the ownership marker to be a regular file.
   * @param {import('node:fs').Dirent} entry Generated or unrelated file.
   * @returns {boolean} Whether this can be an ownership marker.
   */ entry => entry.name === '.lazynote-site' && entry.isFile()))
    throw new Error('site/ 已存在且不是 LazyNote 生成目录，不覆盖')
  /** Existing generator version; keep the v1 migration narrow.
   * @type {string}
   */
  const version = await readFile(join(site, '.lazynote-site'), 'utf8')
  if (version === workspaceMarker) {
    await checkWorkspaceSite(site, entries)
    return true
  }
  if (version !== marker)
    throw new Error('site/ 已存在且不是 LazyNote 生成目录，不覆盖')
  for (/** Content about to be replaced.
   * @type {import('node:fs').Dirent}
   */ const entry of entries) {
    if (entry.isFile() && ['index.html', 'style.css', '.lazynote-site'].includes(entry.name))
      continue
    if (!entry.isDirectory() || !['articles', 'assets'].includes(entry.name))
      throw new Error('site/ 中有非 LazyNote 生成文件，不覆盖')
    /** A valid artifact name contains only a stable ID or a digest.
     * @type {RegExp}
     */
    const pattern = entry.name === 'articles' ? /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.html$/ : /^[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif)$/
    for (/** Previous output child, not a symlink or nested directory.
     * @type {import('node:fs').Dirent}
     */ const child of await readdir(join(site, entry.name), { withFileTypes: true })) {
      if (!child.isFile() || !pattern.test(child.name))
        throw new Error('site/ 中有非 LazyNote 生成文件，不覆盖')
    }
  }
  return true
}

/** Identify generated files that can be replaced safely, including older nested exports.
 * @param {string} destination Dedicated publication checkout.
 * @returns {Promise<{names:string[],entries:Record<string,string>}>} Verified prior output and selected public entries.
 */
async function previousOutput(destination) {
  /** Current checkout entries, never traversing unrelated files.
   * @type {import('node:fs').Dirent[]}
   */
  const entries = await readdir(destination, { withFileTypes: true })
  /** Root marker for previously generated content.
   * @type {import('node:fs').Dirent|undefined}
   */
  const owner = entries.find(/** Locate the generator marker only.
   * @param {import('node:fs').Dirent} entry Existing entry.
   * @returns {boolean} Whether this is the marker.
   */ entry => entry.name === '.lazynote-site')
  /** Only trust explicitly owned output; old exports predate per-file inventories.
   * @type {string} */
  const ownership = owner?.isFile() ? await readFile(join(destination, owner.name), 'utf8') : ''
  /** Check legacy sites against their own markers, current ones against the root inventory.
   * @type {boolean} */
  const legacy = !ownership.startsWith('{') && await ownedSite(join(destination, 'site'))
  /** A legacy nested site is checked separately and included in the backup only once.
   * @type {import('node:fs').Dirent[]} */
  const old = entries.filter(/** Only manage known roots, never arbitrary checkout files.
   * @param {import('node:fs').Dirent} entry Candidate output.
   * @returns {boolean} Whether included in the root inventory.
   */ entry => managedRoot.has(entry.name) && !(legacy && entry.name === 'site'))
  /** Previous selected items, if this checkout records them.
   * @type {Record<string,string>} */
  let prior = {}
  if (ownership.startsWith('{'))
    prior = await previousEntries(destination, old, ownership)
  else if (ownership === workspaceMarker) {
    await checkWorkspaceSite(destination, old, true)
    prior = await legacyEntries(destination, old)
  }
  else if (old.length && !(legacy && old.length === 1 && old[0].name === 'index.html' && old[0].isFile()
    && (await readFile(join(destination, 'index.html'), 'utf8')).includes('<meta name="lazynote-content" content="site">'))) {
    throw new Error('发布仓库根目录已有非 LazyNote 生成的文件，未覆盖')
  }
  /** Only known input files have been validated for backup.
   * @type {string[]}
   */
  const names = old.map(/** Collect a validated entry name.
   * @param {import('node:fs').Dirent} entry Known previous output.
   * @returns {string} Top-level output name.
   */ entry => entry.name)
  if (legacy)
    names.push('site')
  return { names, entries: prior }
}

/** Require a real checkout outside the source tree, also for read-only comparison.
 * @param {Workspace} workspace Private source workspace.
 * @param {string} checkout Existing separate publication Git checkout.
 * @returns {Promise<string>} Canonical output root.
 */
async function publicationRoot(workspace, checkout) {
  /** Physical paths prevent aliasing the private workspace through symlinks.
   * @type {string}
   */
  const root = await realpath(workspace.root)
  /** Publication root must already be a separate checkout.
   * @type {string}
   */
  const destination = await realpath(resolve(checkout))
  if (within(root, destination) || within(destination, root))
    throw new Error('请选择独立的公开发布仓库；不能使用内容目录、其子目录或上级目录')
  /** Recognize a normal clone or Git worktree, but never a symlinked Git marker.
   * @type {import('node:fs').Stats|null}
   */
  const git = await lstat(join(destination, '.git')).catch(/** Treat only a missing marker as no repository.
   * @param {NodeJS.ErrnoException} error Filesystem failure.
   * @returns {null} Missing repository marker.
   */ (error) => {
    if (error.code === 'ENOENT')
      return null
    throw error
  })
  if (!git || (!git.isDirectory() && !git.isFile()))
    throw new Error('发布目标必须是独立 Git 仓库的根目录，请先克隆仓库')
  return destination
}

/** Show selected public scope without taking a lock, creating temporary files or installing workflows.
 * @param {Workspace} workspace Private source workspace.
 * @param {string} [checkout] Existing checkout for CLI comparison; settings can request just the current selection.
 * @returns {Promise<ReturnType<typeof publicationDiff>['report']>} Human-reviewable paths, counts and warnings.
 */
export async function previewPublication(workspace, checkout) {
  /** Never require a checkout for local settings.
   * @type {Record<string,string>} */
  const previous = checkout ? (await previousOutput(await publicationRoot(workspace, checkout))).entries : {}
  /** Keep private exclusion reasons out of the selected set.
   * @type {string[]} */
  const warnings = []
  /** Catch unsafe or ambiguous public addresses and malformed SEO before any export.
   * @type {Awaited<ReturnType<typeof selectPublication>>} */
  const selection = await selectPublication(workspace, parseSeo(await workspace.read('config/seo.yml')), warnings)
  documentRoutes(selection)
  return publicationDiff(selection, previous, warnings).report
}

/** Export the filtered public set into a separate Git checkout without pushing data.
 * @param {Workspace} workspace Private source workspace, never a GitHub workspace.
 * @param {string} checkout Existing separate publication Git checkout.
 * @returns {Promise<ReturnType<typeof publicationDiff>['report'] & {directory:string}>} Diff and generated site directory.
 */
export async function publishSite(workspace, checkout) {
  /** Verify separation before locking.
   * @type {string} */
  const destination = await publicationRoot(workspace, checkout)
  /** Serialize publishes into this checkout across processes.
   * @type {() => Promise<void>}
   */
  const release = await lockfile.lock(destination, { lockfilePath: join(destination, '.lazynote-publication.lock'), retries: 0 })
  try {
    /** Verified old output names in the publishing checkout.
     * @type {Awaited<ReturnType<typeof previousOutput>>} */
    const previous = await previousOutput(destination)
    /** Local exclusion reasons are not public data.
     * @type {string[]} */
    const warnings = []
    /** Hold the verified metadata through staging, without rereading a changed file.
     * @type {import('./seo.js').Seo} */
    const seo = parseSeo(await workspace.read('config/seo.yml'))
    /** Resolve tags and their stable public addresses against one immutable view.
     * @type {import('./taxonomy.js').Taxonomy} */
    const taxonomy = await readTaxonomy(workspace)
    /** Content safe for the renderer.
     * @type {Awaited<ReturnType<typeof selectPublication>>} */
    const selection = await selectPublication(workspace, seo, warnings, taxonomy)
    /** Match the review against the exact bytes going into staging.
     * @type {ReturnType<typeof publicationDiff>} */
    const { report, entries } = publicationDiff(selection, previous.entries, warnings)
    /** Selected records by permission type.
     * @type {typeof selection} */
    const { notes, bookmarks } = selection
    /** No output is published in place; validation and rendering happen off to the side.
     * @type {string}
     */
    const temp = await mkdtemp(join(destination, '.lazynote-publication-'))
    /** Temporary staging and backup directories on the same volume.
     * @type {string}
     */
    const next = join(temp, 'next')
    /** Last generated site held for rollback.
     * @type {string}
     */
    const backup = join(temp, 'previous')
    /** Preserve recovery data if a swap cannot be rolled back.
     * @type {boolean}
     */
    let recover = false
    try {
      await mkdir(next)
      if (bookmarks.length) {
        await mkdir(join(next, 'links'))
        await writeFile(join(next, 'links/index.json'), `${JSON.stringify(bookmarks)}\n`)
      }
      for (/** Complete review originals stay outside the deployable directory.
       * @type {PublicNote}
       */ const { path, original } of notes) {
        await mkdir(join(next, posix.dirname(path)), { recursive: true })
        await writeFile(join(next, path), original, { flag: 'wx' })
      }
      await buildSite(join(next, 'site'), selection, taxonomy, seo)
      await sealPublication(next, entries)
      await ensurePagesWorkflow(destination)
      await mkdir(backup)
      /** Preserve the previous output if any rename fails.
       * @type {string[]}
       */
      const saved = []
      /** Newly installed generated entries, for rollback in reverse.
       * @type {string[]}
       */
      const installed = []
      try {
        for (/** Validated old output name.
         * @type {string}
         */ const name of previous.names) {
          await rename(join(destination, name), join(backup, name))
          saved.push(name)
        }
        for (/** Entry generated in isolated staging.
         * @type {string}
         */ const name of await readdir(next)) {
          await rename(join(next, name), join(destination, name))
          installed.push(name)
        }
      }
      catch (error) {
        recover = true
        try {
          for (/** Newly installed entry.
           * @type {string}
           */ const name of installed.reverse())
            await rename(join(destination, name), join(next, name))
          for (/** Backed-up entry.
           * @type {string}
           */ const name of saved.reverse())
            await rename(join(backup, name), join(destination, name))
          recover = false
        }
        catch {
          throw new Error(`无法恢复旧发布文件，请检查 ${backup}`)
        }
        throw error
      }
      return { ...report, directory: destination }
    }
    finally {
      if (!recover)
        await rm(temp, { recursive: true, force: true })
    }
  }
  finally {
    await release()
  }
}
