import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, posix, relative, resolve, sep } from 'node:path'
import lockfile from 'proper-lockfile'
import { publicResourceLink } from './collector.js'
import { renderPublicContent } from './publication-html.js'
import { ensurePagesWorkflow } from './publication-pages.js'
import { exclusionMatcher, publicationExclusions, publicationMapping } from './publication-rules.js'
import { legacyEntries, previousEntries, publicationDiff, sealPublication } from './publication-output.js'
import { checkPublicReferences, localReference } from './publication-references.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */
/** @typedef {{id:string,title:string,date:string,tags:string[],path:string,body:string,original:Buffer,category?:string,slug?:string,description?:string,cover?:string}} Article */
/** @typedef {{title:string,tags:string[],url:string}} Bookmark */
/** @typedef {{path:string,bytes:Buffer}} Asset */

/** Only archived article and bookmark paths are selectable, never arbitrary workspace files.
 * @type {RegExp}
 */
const archivePath = /^(blogs|links)\/\d{4}\/(?:0[1-9]|1[0-2])\/[^/\\\u0000-\u001f]+\.md$/u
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
const managedRoot = new Set(['index.html', 'workspace.json', '.lazynote-site', 'assets', 'vendor', 'blogs', 'links', 'notes', 'LXGW-WenKai-GB-LICENSE.txt'])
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
  if (!/^\s*---[ \t]*(?:\r?\n|$)/.test(raw))
    return { meta: {}, body: raw }
  /** Require an unequivocal closing boundary.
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
 * @returns {Partial<Article>} Explicitly supported optional public fields.
 */
function publicMetadata(meta) {
  /** Preserve text only; avoid exposing private objects to derived products.
   * @type {Partial<Article>} */
  const result = {}
  for (/** SEO, navigation and visual fields consumed by static pages.
   * @type {string} */ const field of ['category', 'slug', 'description', 'cover']) {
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
 * @returns {Promise<Article[]>} Complete originals with safe, current projections.
 */
async function selectNotes(workspace, records, ids, warnings, excluded) {
  /** Only selected note records escape this scope.
   * @type {Article[]} */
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
    notes.push({ id: record.id, title: record.title, tags: record.tags, date: record.date, path, original, body: source.body, ...publicMetadata(source.meta) })
  }
  return notes
}

/** Validate the settings form and the actual selection against the same archive path policy.
 * @param {string} manifest Contents of publish.txt.
 * @returns {Map<string,number>} Archive paths and their source line numbers.
 * @throws {Error} Rejects invalid or duplicate authorizations.
 */
export function publicationAllowlist(manifest) {
  /** Paths allowlisted by the user, with source line numbers.
   * @type {Map<string,number>} */
  const selected = new Map()
  for (/** Selection line with its zero-based position.
   * @type {[number,string]}
   */ const [index, line] of manifest.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    /** Candidate path; spaces inside the name remain intact.
     * @type {string} */
    const path = line.trim()
    if (!path || path.startsWith('#'))
      continue
    if (!archivePath.test(path) || selected.has(path))
      throw new Error(`publish.txt:${index + 1} 只允许不重复的 blogs/年/月/*.md 或 links/年/月/*.md 归档路径`)
    selected.set(path, index + 1)
  }
  return selected
}

/** Build a closed public set. Keep diagnostics and private lookup records out of renderer inputs.
 * @param {Workspace} workspace Private content workspace.
 * @param {string[]} [warnings] Local notices for the operator, never published.
 * @returns {Promise<{articles:Article[],notes:Article[],bookmarks:Bookmark[],assets:Map<string,Asset>}>} Selected sources, public summaries and required asset bytes.
 */
export async function selectPublication(workspace, warnings = []) {
  warnings.push('新增笔记可能公开。请审查笔记和博客的整份原文、元数据、注释、引用和附件；收藏仅公开标题、标签与原网址。')
  /** The missing file is different from an intentionally empty allowlist.
   * @type {string}
   */
  let manifest
  try {
    manifest = utf8.decode(await readFile(await checkedFile(workspace, 'publish.txt')))
  }
  catch (error) {
    if (error?.code === 'ENOENT')
      throw new Error('请先创建 publish.txt，每行填一个要公开的博客或收藏归档路径')
    throw error
  }
  /** Reviewed archive paths and their source lines.
   * @type {Map<string,number>} */
  const selected = publicationAllowlist(manifest)
  /** Independent published article pages.
   * @type {Article[]}
   */
  const articles = []
  /** Only bookmark title, tags, and the original public URL may leave the workspace.
   * @type {Bookmark[]}
   */
  const bookmarks = []
  /** Reject ambiguous duplicate archived identities.
   * @type {Set<string>}
   */
  const ids = new Set()
  for (/** Archive selected for publication.
   * @type {[string,number]}
   */ const [path, line] of selected) {
    try {
      /** Original archive bytes; selected blog sources are exported without rewriting.
       * @type {Buffer}
       */
      const original = await readFile(await checkedFile(workspace, path))
      /** Decode for validation and rendering, separately from the published source.
       * @type {string}
       */
      const raw = utf8.decode(original)
      if (!frontMatter.test(raw))
        throw new Error('不是 LazyNote 归档')
      /** Both archive metadata and the nested author's metadata can veto publication.
       * @type {ReturnType<typeof publicSource>} */
      const archive = publicSource(raw)
      if (!archive) {
        warnings.push(`publish.txt:${line} 私有或文件头无效，未公开。`)
        continue
      }
      /** The archive itself is never used as a bookmark projection.
       * @type {Record<string,unknown>} */
      const meta = archive.meta
      if (meta?.lazynote_generated !== true || typeof meta.lazynote_id !== 'string' || !uuid.test(meta.lazynote_id) || ids.has(meta.lazynote_id))
        throw new Error('归档缺少有效而唯一的 LazyNote 标识')
      /** Archived Markdown after private metadata.
       * @type {string}
       */
      const content = archive.body
      /** A single owned block may be surrounded by private authored notes.
       * @type {RegExpMatchArray|null}
       */
      const body = /^<!-- lazynote:body -->\r?\n([\s\S]*?)\r?\n<!-- lazynote:end -->(?:\r?\n|$)/m.exec(content)
      if (!body || [...content.matchAll(/^<!-- lazynote:(?:body|end) -->\r?$/gm)].length !== 2)
        throw new Error('归档正文边界无效或已编辑，请先整理归档')
      if (typeof meta.title !== 'string' || !meta.title.trim() || !Array.isArray(meta.tags) || meta.tags.some(/** Reject non-text tags rather than emitting metadata objects.
       * @param {unknown} tag Metadata field.
       * @returns {boolean} Whether invalid.
       */ tag => typeof tag !== 'string'))
        throw new Error('归档标题或标签无效')
      ids.add(meta.lazynote_id)
      if (path.startsWith('links/')) {
        if (typeof meta.url !== 'string' || typeof meta.resource_type !== 'string')
          throw new Error('不是带原文网址的收藏归档')
        bookmarks.push({ title: meta.title, tags: meta.tags, url: publicResourceLink(meta.url) })
      }
      else {
        if (typeof meta.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(meta.date) || (meta.metadata_status !== undefined && meta.resource_type !== undefined))
          throw new Error('不是博客归档或归档日期无效')
        /** A nested privacy veto cannot be overridden by archive metadata.
         * @type {ReturnType<typeof publicSource>} */
        const authored = publicSource(body[1])
        if (!authored) {
          warnings.push(`publish.txt:${line} 博客原稿私有或文件头无效，未公开。`)
          continue
        }
        articles.push({
          id: meta.lazynote_id,
          title: meta.title,
          date: meta.date,
          tags: meta.tags,
          path,
          original,
          body: authored.body,
          ...publicMetadata(meta),
        })
      }
    }
    catch (error) {
      throw new Error(`publish.txt:${line} ${error?.code === 'ENOENT' ? '选中的归档文件不存在' : error.message}`)
    }
  }
  articles.sort(/** Newest archived articles first; retain list order for ties.
   * @param {Article} a First article.
   * @param {Article} b Second article.
   * @returns {number} Date order.
   */ (a, b) => b.date.localeCompare(a.date))
  /** Local names are used only for permission checks, not passed to downstream generators.
   * @type {import('./shared.js').WorkspaceSnapshot} */
  const { records } = await workspace.snapshot()
  /** Missing or invalid rules must not silently turn into an empty exclusion list.
   * @type {((path:string)=>boolean)|undefined} */
  let excluded
  try {
    excluded = exclusionMatcher(publicationExclusions(utf8.decode(await readFile(await checkedFile(workspace, 'config/publish.yml')))))
  }
  catch {
    warnings.push('config/publish.yml 缺失或无效，所有笔记均不公开；请检查 exclude 列表。')
  }
  /** Unexcluded originals outside the archive allowlist.
   * @type {Article[]} */
  const notes = excluded ? await selectNotes(workspace, records, ids, warnings, excluded) : []
  /** Unique dependencies from visible sources, not comments or bookmark captures.
   * @type {Map<string,string>} */
  const required = checkPublicReferences([...articles, ...notes], bookmarks, records)
  /** Store the validated bytes so a replacement between preview and staging is not read through.
   * @type {Map<string,Asset>} */
  const assets = new Map()
  for (/** A public source that would disclose this dependency if copied unchanged.
   * @type {[string,string]} */ const [source, owner] of required) {
    if (!excluded || excluded(source) || source.includes('/.') || !/\.(?:png|jpe?g|gif|webp|avif)$/i.test(source))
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
  return { articles, notes, bookmarks, assets }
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
  /** Old root output, or just the older root shell.
   * @type {import('node:fs').Dirent[]}
   */
  const old = entries.filter(/** The output cannot claim arbitrary repository files.
   * @param {import('node:fs').Dirent} entry Candidate output.
   * @returns {boolean} Whether this name could conflict.
   */ entry => managedRoot.has(entry.name))
  /** v2 marker for previously generated content.
   * @type {import('node:fs').Dirent|undefined}
   */
  const owner = old.find(/** Locate the generator marker only.
   * @param {import('node:fs').Dirent} entry Existing entry.
   * @returns {boolean} Whether this is the marker.
   */ entry => entry.name === '.lazynote-site')
  /** Verified legacy output, not an arbitrary directory named site.
   * @type {boolean}
   */
  const legacy = await ownedSite(join(destination, 'site'))
  /** Only trust explicitly owned output; old exports predate per-file inventories.
   * @type {string} */
  const ownership = owner?.isFile() ? await readFile(join(destination, owner.name), 'utf8') : ''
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
  return publicationDiff(await selectPublication(workspace, warnings), previous, warnings).report
}

/** Export only explicitly selected content into a separate Git checkout without pushing data.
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
    /** Content safe for the renderer.
     * @type {Awaited<ReturnType<typeof selectPublication>>} */
    const selection = await selectPublication(workspace, warnings)
    /** Match the review against the exact bytes going into staging.
     * @type {ReturnType<typeof publicationDiff>} */
    const { report, entries } = publicationDiff(selection, previous.entries, warnings)
    /** Selected records by permission type.
     * @type {typeof selection} */
    const { articles, notes, bookmarks } = selection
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
      /** Selected public records grouped under the same archive directories.
       * @type {Map<string,object[]>}
       */
      const months = new Map()
      /** Append one public record under its original year/month group.
       * @param {string} path Original archive path, not exported in the data.
       * @param {object} data Explicit public projection.
       * @returns {void} Adds the selected entry to its group.
       */
      function add(path, data) {
        /** Monthly browser data path.
         * @type {string}
         */
        const month = `${posix.dirname(path)}/index.json`
        if (!months.has(month))
          months.set(month, [])
        months.get(month).push(data)
      }
      if (bookmarks.length) {
        await mkdir(join(next, 'links'))
        await writeFile(join(next, 'links/index.json'), `${JSON.stringify(bookmarks)}\n`)
      }
      /** Rewrite links only to other listed articles and their anchors, never the private filesystem.
       * @type {Map<string,string>}
       */
      const selected = new Map([...articles, ...notes].map(/** Pair each selected source with its public identity.
       * @param {Article} article Selected article.
       * @returns {[string,string]} Source and public ID.
       */ article => [article.path, article.id]))
      if (selection.assets.size)
        await mkdir(join(next, 'assets'))
      for (/** Write the reviewed bytes under the public content-addressed path.
       * @type {Asset} */ const asset of selection.assets.values())
        await writeFile(join(next, asset.path), asset.bytes)
      for (/** One complete article.
       * @type {Article}
       */ const article of articles) {
        /** Self-contained HTML with explicitly checked destinations.
         * @type {string}
         */
        const publishedHtml = await renderPublicContent(article.body, {
          /** Resolve internal or public external links without fetching them.
           * @param {string} href Markdown link target.
           * @returns {string|null} Rewritten navigation target.
           */
          link(href) {
            if (!href || href.startsWith('#') || /^mailto:/i.test(href))
              return null
            if (/^https?:\/\//i.test(href)) {
              try { return publicResourceLink(href) }
              catch { return null }
            }
            /** Local references are allowed only when explicitly published as articles.
             * @type {ReturnType<typeof localReference>}
             */
            const ref = localReference(article.path, href)
            /** Stable article URL relative to this page.
             * @type {string|undefined}
             */
            const id = selected.get(ref) ?? selected.get(`${ref}.md`)
            return id ? `#/record/${id}` : selection.assets.get(ref)?.path ?? null
          },
          /** Include only referenced local raster assets; do not fetch remote images.
           * @param {string} href Markdown image destination.
           * @returns {Promise<string|null>} Published image URL or omitted reference.
           */
          async image(href) {
            /** Local reference after path normalization.
             * @type {ReturnType<typeof localReference>}
             */
            const ref = !href || /^(?:https?:\/\/|#|mailto:)/i.test(href) ? null : localReference(article.path, href)
            return selection.assets.get(ref)?.path ?? null
          },
        })
        add(article.path, { kind: 'article', id: article.id, title: article.title, date: article.date, tags: article.tags, publishedHtml })
      }
      for (/** Monthly public data file and its selected records.
       * @type {[string,object[]]}
       */ const [path, records] of months) {
        await mkdir(join(next, posix.dirname(path)), { recursive: true })
        await writeFile(join(next, path), `${JSON.stringify(records)}\n`)
      }
      for (/** Selected blog archive beside its monthly index.
       * @type {Article}
       */ const { path, original } of [...articles, ...notes]) {
        await mkdir(join(next, posix.dirname(path)), { recursive: true })
        await writeFile(join(next, path), original, { flag: 'wx' })
      }
      await writeFile(join(next, 'workspace.json'), `${JSON.stringify({ months: [...months.keys()] })}\n`)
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
