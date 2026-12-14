import { isMap, parseDocument } from 'yaml'

/** Parse one unambiguous YAML mapping without accepting aliases or implicit merges.
 * @param {string} text YAML document.
 * @returns {Record<string,unknown>|null} Mapping or null when a privacy decision is unsafe.
 */
export function publicationMapping(text) {
  /** Preserve parser warnings, e.g. unknown tags, as validation failures.
   * @type {import('yaml').Document} */
  const document = parseDocument(text)
  if (!isMap(document.contents) || document.errors.length || document.warnings.length || document.has('<<'))
    return null
  try {
    return document.toJS({ maxAliasCount: 0 })
  }
  catch {
    // Alias expansion cannot reliably establish an explicit permission.
    return null
  }
}

/** Validate rules before admitting any content. Paths are workspace-relative; notes also accept relative names.
 * @param {string} text Contents of config/publish.yml.
 * @returns {string[]} Original validated patterns for settings and selection.
 * @throws {Error} Rejects malformed paths and unsupported glob syntax instead of ignoring entries.
 */
export function publicationExclusions(text) {
  /** Missing is not equivalent to an explicitly empty list.
   * @type {Record<string,unknown>|null} */
  const rules = publicationMapping(text)
  if (!Array.isArray(rules?.exclude) || Object.keys(rules).length !== 1)
    throw new Error('config/publish.yml 必须包含 exclude 列表，空列表请写 exclude: []')
  for (/** A relative path, folder or glob, never a negation or escape.
   * @type {unknown} */ const pattern of rules.exclude) {
    if (typeof pattern !== 'string' || !pattern || pattern !== pattern.trim() || pattern.startsWith('/')
      || /[\u0000-\u001f\u007f\\:[\]{}!]/u.test(pattern) || pattern.includes('//')
      || /(?:^|\/)\.{1,2}(?:\/|$)/.test(pattern) || /(?:[^/]\*\*|\*\*[^/])/.test(pattern))
      throw new Error('config/publish.yml 排除项必须是相对目录或文件模式（可使用 *、** 和 ?）')
  }
  return rules.exclude
}

/** Match the file and every parent so excluding a folder covers all depths.
 * @param {string[]} patterns Validated rules.
 * @returns {(path:string)=>boolean} Whether the workspace-relative path is forbidden.
 */
export function exclusionMatcher(patterns) {
  /** Use case-insensitive canonical paths across different checkout filesystems.
   * @type {Bun.Glob[]} */
  const globs = patterns.map(/** Compile once per selection rather than once per file.
   * @param {string} pattern Workspace-relative or notes-relative pattern.
   * @returns {Bun.Glob} Directory separators remain significant.
   */ pattern => new Bun.Glob(pattern.normalize().toLowerCase().replace(/\/$/, '')))
  return (/** Check workspace-qualified paths as well as note-relative paths.
   * @param {string} path Slash-separated path.
   * @returns {boolean} A match vetoes publication.
   */ (path) => {
    /** Current path or ancestor directory.
     * @type {string} */
    let candidate = path.normalize().toLowerCase()
    while (candidate) {
      for (/** Explicit denial always takes precedence.
       * @type {Bun.Glob} */ const glob of globs) {
        if (glob.match(candidate) || (candidate.startsWith('notes/') && glob.match(candidate.slice(6))))
          return true
      }
      candidate = candidate.substring(0, candidate.lastIndexOf('/'))
    }
    return false
  })
}
