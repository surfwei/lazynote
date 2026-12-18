import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir } from 'node:fs/promises'
import { parse as parseEnv } from 'dotenv'
import { isMap, parse, parseDocument, stringify } from 'yaml'
import { registerMove, relocateDocument, sourceMarker } from './documents.js'
import { frontMatter } from './front-matter.js'
import { parseSettings } from './settings.js'
import { taxonomyIndex, termKey, validateTaxonomy } from './taxonomy.js'
import { workspaceTemplates } from './templates.js'
import { isBookmarkPath } from './workspace-files.js'
import { withArticleMetadata } from './workspace.js'

/** @typedef {import('./workspace.js').Workspace} Workspace */
/** @typedef {import('./shared.js').StoredRecord} RecordEntry */
/** @typedef {{source:string,raw:string,id:string}} Original */
/** @typedef {{source:string,raw:string,output:string}} ConfigEdit */
/** @typedef {{spellings:Map<string,string>,disabled:Set<string>,dictionary:Map<string,import('./taxonomy.js').Term>}} TagReview */

/** Preserve the original index independently of any migrated settings.
 * @type {string} */
const indexPath = '.lazynote/state.json'

/** Known entries belonging to the old or current workspace; never enter these trees.
 * @type {Set<string>} */
const reserved = new Set([
  'links.md', 'readme.md', 'todos.md', 'publish.txt', '.env', '.lazynote', '.git', '.github',
  'notes', 'drafts', 'blogs', 'links', 'assets', 'config', 'dones',
])

/** Diagnose, but never rewrite or merge, user spellings and poorly formed tags.
 * @param {string[]} lines User-facing report.
 * @param {TagReview} review Existing vocabulary and first spelling of each term.
 * @param {string} path Article or bookmark location.
 * @param {string|null} raw Live Markdown, if present.
 * @param {string[]} [indexed] Tags retained only by the old index.
 * @returns {void} Appends evidence without mutating metadata.
 */
function diagnose(lines, review, path, raw, indexed = []) {
  /** Markdown headers take precedence over cached tags.
   * @type {string|undefined} */
  const header = raw?.match(frontMatter)?.[1]
  /** Non-array and non-text terms need manual review too.
   * @type {unknown} */
  let tags = indexed
  if (header) {
    try {
      tags = parse(header)?.tags ?? indexed
    }
    catch {
      lines.push(`历史标签：${path} 文件头无法解析，请人工检查`)
      return
    }
  }
  if (!Array.isArray(tags)) {
    lines.push(`历史标签：${path} tags 不是列表`)
    return
  }
  /** Repetition between different articles is not a duplicate tag.
   * @type {Set<string>} */
  const seen = new Set()
  for (/** Original manual or indexed term.
   * @type {unknown} */ const tag of tags) {
    if (typeof tag !== 'string' || !tag.trim() || /[\p{Cc}\p{Cf}\\/<>:"|?*]/u.test(tag)) {
      lines.push(`历史标签：${path} 含无效标签`)
      continue
    }
    /** Suggest spelling variants, without changing the vocabulary.
     * @type {string} */
    const key = termKey(tag)
    /** Declared aliases inform the preview but are not written to the Markdown.
     * @type {string|undefined} */
    const canonical = review.dictionary.get(key)?.name
    if (canonical && canonical !== tag)
      lines.push(`历史标签：${path} 已有别名 ${tag} → ${canonical}，未改原文`)
    if (review.disabled.has(key))
      lines.push(`历史标签：${path} 使用禁用词 ${tag}`)
    /** The first spelling is evidence, not a chosen canonical name.
     * @type {string|undefined} */
    const first = review.spellings.get(key)
    if (seen.has(key) || (first && first !== tag))
      lines.push(`历史标签：${path} 疑似重复 ${first} / ${tag}`)
    if (tag !== tag.trim() || [...tag].length > 24 || /^(个人记录|笔记|教程)$/.test(key))
      lines.push(`历史标签：${path} 请检查低质量词 ${tag}`)
    if (!first)
      review.spellings.set(key, tag)
    seen.add(key)
  }
}

/** Convert only the model definition; credentials stay in the original private file.
 * @param {string|null} env Legacy workspace environment, not the invoking shell.
 * @param {string[]} lines User-facing report, never containing credential values.
 * @returns {string|undefined} A safe profile or no model change.
 */
function modelProfile(env, lines) {
  /** Import only explicitly supported legacy options.
   * @type {Record<string,string>} */
  const settings = parseEnv(env ?? '')
  /** Model identifier, not a credential or request template.
   * @type {string|undefined} */
  const model = settings.OPENAI_MODEL?.trim()
  if (!model)
    return
  /** Only plain HTTP(S) API endpoints may leave the environment file.
   * @type {string} */
  const baseURL = (settings.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '')
  /** Never surface a parsing exception containing the original address.
   * @type {URL|null} */
  const url = URL.parse(baseURL)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || (settings.OPENAI_API_KEY && (baseURL.includes(settings.OPENAI_API_KEY) || model.includes(settings.OPENAI_API_KEY)))) {
    lines.push('配置：.env 模型地址或名称不安全，保留原文件，请手动设置模型')
    return
  }
  lines.push('配置：.env → config/models.yml（仅迁移模型定义，密钥保留在 .env）')
  return stringify({
    default: 'openai',
    models: [{ id: 'openai', name: 'OpenAI', model, baseURL, apiKeyEnv: 'OPENAI_API_KEY' }],
  })
}

/** Back up every original before publishing any destination or changing the index.
 * @param {Workspace} workspace Locked migration target.
 * @param {string|null} index Exact legacy index, or absent.
 * @param {Original[]} originals Legacy originals to remove only after persistence.
 * @param {Map<string,string>} additions New paths and their complete contents.
 * @param {ConfigEdit[]} edits Existing configuration to back up before replacing it.
 * @returns {Promise<string>} Private recovery folder relative to the workspace.
 */
async function backup(workspace, index, originals, additions, edits) {
  /** One immutable namespace per application, separate from document history.
   * @type {string} */
  const directory = `.lazynote/backups/migrate-${randomUUID()}`
  await mkdir(await workspace.safePath(directory), { recursive: true, mode: 0o700 })
  if (index !== null)
    await workspace.exclusive(`${directory}/${indexPath}`, index)
  for (/** Mirror the original location for a direct restore.
   * @type {Original} */ const { source, raw } of originals)
    await workspace.exclusive(`${directory}/${source}`, raw)
  for (/** Existing grouped configuration also needs a recoverable exact copy.
   * @type {ConfigEdit} */ const { source, raw } of edits)
    await workspace.exclusive(`${directory}/${source}`, raw)
  await workspace.exclusive(`${directory}/manifest.json`, JSON.stringify({
    index: index !== null,
    created: [...additions.keys()],
    restore: '先保留当前修改，核对新增文件和索引，再按备份相对路径恢复原稿与旧索引。',
  }, null, 2))
  return directory
}

/** Probe without opening a potentially large, non-file or already owned destination.
 * @param {Workspace} workspace Selected workspace.
 * @param {string} path Relative destination.
 * @returns {Promise<import('node:fs').Stats|null>} Existing file information, or no entry.
 * @throws {Error} Unsafe or unreadable paths cannot be considered available.
 */
async function inspect(workspace, path) {
  try {
    return await lstat(await workspace.safePath(path))
  }
  catch (error) {
    if (error.code !== 'ENOENT')
      throw error
    return null
  }
}

/** Plan only known retired keys; never rewrite unrelated configuration.
 * @param {Workspace} workspace Guarded legacy files.
 * @param {ConfigEdit[]} edits Exact old and new revisions for the apply step.
 * @param {string[]} lines Human-readable migration evidence.
 * @returns {Promise<{settings?:string,taxonomy:import('./taxonomy.js').Taxonomy}>} Validated view before installation.
 */
async function configuration(workspace, edits, lines) {
  /** Only needed if a retired homepage prevents loading the index.
   * @type {string|undefined} */
  let settings
  /** Missing dictionary is equivalent to an empty dictionary.
   * @type {import('./taxonomy.js').Taxonomy} */
  let taxonomy = validateTaxonomy({})
  for (/** No model credentials or arbitrary YAML documents participate.
   * @type {string} */ const source of ['config/settings.yml', 'config/taxonomy.yml']) {
    /** Capture complete original bytes for backup and concurrency checks.
     * @type {string|null} */
    const raw = await workspace.read(source)
    if (raw === null)
      continue
    /** Keep comments and the ordering of the remaining fields.
     * @type {import('yaml').Document} */
    const document = parseDocument(raw, { prettyErrors: false })
    if (document.errors.length || document.warnings.length || !isMap(document.contents))
      throw new Error(`${source} 必须是有效的 YAML 键值映射`)
    if (source === 'config/settings.yml') {
      /** Replace only pages removed from the reader.
       * @type {unknown} */
      const home = document.get('home')
      if (home !== 'blogs' && home !== 'categories')
        continue
      document.set('home', home === 'blogs' ? 'notes' : 'tags')
      settings = document.toString()
      parseSettings(settings)
      lines.push(`配置：更新 ${source} 首页 ${home} → ${document.get('home')}`)
    }
    else {
      /** Validation still rejects unknown keys, malformed tags and alias conflicts.
       * @type {boolean} */
      const changed = document.delete('categories')
      taxonomy = validateTaxonomy(document.toJS())
      if (!changed)
        continue
      lines.push(`配置：移除 ${source} 中的 categories，保留标签词典`)
    }
    edits.push({ source, raw, output: document.toString() })
  }
  return { settings, taxonomy }
}

/** Inspect an old workspace without initializing it or loading model services.
 * @param {Workspace} workspace Explicit migration target.
 * @param {boolean} [apply] Back up and commit the inspected changes under the write lock.
 * @returns {Promise<string>} Paths, configuration differences and diagnostics.
 */
export async function migrate(workspace, apply = false) {
  if (!(await lstat(workspace.root)).isDirectory())
    throw new Error('工作区根路径必须是普通目录')
  /** Capture the exact previous revision before loading the editable index.
   * @type {string|null} */
  const index = await workspace.read(indexPath)
  if (index === null && !(await inspect(workspace, 'links.md'))?.isFile())
    throw new Error('未找到旧工作区，请在含 links.md 或 .lazynote/state.json 的内容目录运行')
  /** Never include credentials or arbitrary metadata in the report.
   * @type {string[]} */
  const lines = [`${apply ? '迁移' : '迁移预览'}：${workspace.root}`]
  /** Obsolete grouped preferences are replaced only after exact backups.
   * @type {ConfigEdit[]} */
  const edits = []
  /** Preview and apply validate the same effective settings.
   * @type {Awaited<ReturnType<typeof configuration>>} */
  const { settings, taxonomy } = await configuration(workspace, edits, lines)
  /** Legacy index includes the original time zone and archive ownership.
   * @type {import('./shared.js').State} */
  const state = await workspace.state(settings)
  /** Existing root originals lacking a marker still own their paths.
   * @type {Map<string,RecordEntry>} */
  const owners = new Map()
  /** Source bytes remain the revision guard until the last cleanup step.
   * @type {Original[]} */
  const originals = []
  /** Exclusive creation never replaces an existing document or config.
   * @type {Map<string,string>} */
  const additions = new Map()
  /** Report all collisions before performing any destructive work.
   * @type {string[]} */
  const conflicts = []
  /** Old workspaces did not require dedicated content or attachment trees.
   * @type {string[]} */
  const directories = []
  for (/** New content directories, never arbitrary paths from user metadata.
   * @type {string} */ const path of ['notes', 'links', 'assets']) {
    /** Reject a regular file or symlink in place of an authoring tree.
     * @type {import('node:fs').Stats|null} */
    const existing = await inspect(workspace, path)
    if (!existing) {
      directories.push(path)
      lines.push(`目录：新增 ${path}/`)
    }
    else if (!existing.isDirectory()) {
      conflicts.push(`目录冲突：${path}`)
    }
  }
  /** Track spelling variants across old originals and current records.
   * @type {TagReview} */
  const review = {
    spellings: new Map(),
    dictionary: taxonomyIndex(taxonomy).tags,
    disabled: new Set(taxonomy.disabled.map(termKey)),
  }
  for (/** Only owned archives supply historical terms; never move or refresh them.
   * @type {import('./shared.js').StoredRecord} */ const record of Object.values(state.records)) {
    if (record.kind === 'link' && isBookmarkPath(record.archivePath))
      diagnose(lines, review, record.archivePath, await workspace.read(record.archivePath), record.tags)
    else if (!record.archivePath && (record.kind === 'note' || !record.source?.includes('/')))
      owners.set(record.source, record)
  }
  /** Preserve cross-references between old originals moving into notes together.
   * @type {Map<string,string>} */
  const moves = new Map()
  for (/** Legacy drafts lived at the root, not in arbitrary nested folders.
   * @type {import('node:fs').Dirent} */ const entry of await readdir(workspace.root, { withFileTypes: true })) {
    /** Preserve authored filename case and spelling.
     * @type {string} */
    const name = entry.name
    if (reserved.has(name.toLowerCase()))
      continue
    if (!entry.isFile() || !/^[^.].*\.md$/i.test(name) || /^(?:AGENTS|CLAUDE|CHANGELOG|CONTRIBUTING|LICENSE|SECURITY|CODE_OF_CONDUCT)\.md$/i.test(name)) {
      lines.push(`未知文件，保留原位：${name}`)
      continue
    }
    /** Untagged root Markdown was also valid in the legacy workflow.
     * @type {string|null} */
    const raw = await workspace.read(name)
    if (!raw?.trim() || raw.includes('\0') || raw.includes('\uFFFD')) {
      lines.push(`未知文件，保留原位：${name}`)
      continue
    }
    /** Former unpublished originals must never acquire implicit publication or AI consent.
     * @type {string} */
    const destination = `notes/${name}`
    lines.push(`笔记：${name} → ${destination}（private: true，ai: false）`)
    diagnose(lines, review, name, raw, owners.get(name)?.tags)
    try {
      if (owners.has(destination) || await inspect(workspace, destination)) {
        conflicts.push(`目标冲突：${destination}，请先核对双方并改名`)
        continue
      }
      /** Reject copied identities rather than stealing another record's history.
       * @type {string} */
      const id = sourceMarker(raw) ?? owners.get(name)?.id ?? randomUUID()
      if (!/^[a-f0-9-]{36}$/.test(id) || (state.records[id] && state.records[id] !== owners.get(name))
        || (owners.has(name) && owners.get(name).id !== id)) {
        conflicts.push(`草稿标识冲突：${name}，请检查标识及原件`)
        continue
      }
      originals.push({ source: name, raw, id })
      registerMove(moves, name, destination)
      state.records[id] = workspace.record(state, id, 'note', destination, raw, undefined, taxonomy)
    }
    catch (error) {
      conflicts.push(`迁移冲突：${name} → ${destination}：${error.message}`)
    }
  }
  for (/** Resolve links only when all migration targets are known.
   * @type {Original} */ const { source, raw, id } of originals) {
    try {
      /** New destination that cannot replace an existing file.
       * @type {string} */
      const destination = moves.get(source)
      /** Preserve attachment semantics and explicitly deny both permissions.
       * @type {string} */
      const moved = withArticleMetadata(await relocateDocument(workspace, raw, source, destination, moves), { private: true, ai: false })
      additions.set(destination, moved)
      state.records[id] = workspace.record(state, id, 'note', destination, moved, undefined, taxonomy)
    }
    catch (error) {
      conflicts.push(`迁移冲突：${source}：${error.message}`)
    }
  }
  /** The caller's environment is not necessarily the workspace's configuration.
   * @type {string|null} */
  const env = await workspace.read('.env')
  for (/** Show only grouped configuration changes, not credentials or values.
   * @type {[string,string]} */ const [path, content] of Object.entries(workspaceTemplates(state.timeZone))) {
    if (!path.startsWith('config/'))
      continue
    if (await workspace.read(path) !== null) {
      if (!edits.some(/** Rewritten preferences already have a specific diagnostic.
       * @param {ConfigEdit} edit Existing replacement.
       * @returns {boolean} Whether this file changes.
       */ edit => edit.source === path))
        lines.push(`配置：保留 ${path}`)
      continue
    }
    lines.push(`配置：新增 ${path}`)
    additions.set(path, path === 'config/models.yml' ? modelProfile(env, lines) ?? content : content)
  }
  if (conflicts.length) {
    lines.push(...conflicts, '未写入；请先解决冲突，再运行 lazynote migrate。')
    if (apply)
      throw new Error(lines.join('\n'))
  }
  else if (!apply)
    lines.push('未写入；核对后运行 lazynote migrate --apply。')
  else if (!additions.size && !directories.length && !edits.length)
    lines.push('无需迁移。')
  else {
    await workspace.lock('write', /** Save sources and their index before removing any old drafts.
     * @returns {Promise<void>} Completes only after every guarded source removal.
     */ async () => {
      if (await workspace.read(indexPath) !== index || await workspace.read('.env') !== env)
        throw new Error('索引或配置已更改，请重新预览')
      /** Always report where to recover originals after a partial failure.
       * @type {string} */
      const directory = await backup(workspace, index, originals, additions, edits)
      lines.push(`备份：${directory}`)
      /** Before the index commits, remove only our own unchanged additions on failure.
       * @type {string[]} */
      const installed = []
      /** Existing configuration can be rolled back only before the index commit.
       * @type {number} */
      let changed = 0
      try {
        for (/** The new draft's history must follow its original identity.
         * @type {Original} */ const { source, raw, id } of originals) {
          if (await workspace.read(source) !== raw)
            throw new Error(`原稿发生变化：${source}`)
          await workspace.preserve(id, raw)
        }
        for (/** Do not follow a new symlink or replace a concurrently created file.
         * @type {string} */ const path of directories)
          await mkdir(await workspace.safePath(path))
        for (/** New private notes and grouped configuration.
         * @type {[string,string]} */ const [path, content] of additions) {
          await workspace.atomic(path, content, null)
          installed.push(path)
        }
        for (/** Do not overwrite an intervening edit, even a formatting change.
         * @type {ConfigEdit} */ const { source, raw, output } of edits) {
          await workspace.atomic(source, output, raw)
          changed++
        }
        if (await workspace.read(indexPath) !== index || await workspace.read('.env') !== env)
          throw new Error('索引或配置已更改，请重新预览')
        if (originals.length) {
          await workspace.saveState(state)
          installed.length = 0
          changed = 0
          for (/** Never discard a concurrent edit or remove an original whose new copy vanished.
           * @type {Original} */ const { source, raw } of originals) {
            /** A subsequent editor replacement must remain untouched.
             * @type {string} */
            const target = `notes/${source}`
            if (await workspace.read(target) !== additions.get(target))
              throw new Error(`目标发生变化：${target}`)
            await workspace.atomic(source, null, raw)
          }
        }
      }
      catch (error) {
        while (changed) {
          /** Restore only unchanged migration output.
           * @type {ConfigEdit} */
          const { source, raw, output } = edits[--changed]
          if (await workspace.read(source) === output)
            await workspace.atomic(source, raw, output)
        }
        for (/** Partial copies published before index commit; leave user edits alone.
         * @type {string} */ const path of installed) {
          if (await workspace.read(path) === additions.get(path))
            await workspace.atomic(path, null, additions.get(path))
        }
        throw new Error(`迁移中断：${error.message}；请对照备份恢复：${directory}`)
      }
    })
  }
  return lines.join('\n')
}
