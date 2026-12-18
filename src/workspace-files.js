import { createHash } from 'node:crypto'

/** Compute exact source revision and history digests.
 * @type {(text: string) => string}
 * @param {string} text Unmodified UTF-8 source text.
 * @returns {string} Lowercase hexadecimal SHA-256 digest.
 */
export function hash(text) {
  return createHash('sha256').update(text).digest('hex')
}
/** Distinguish missing files from other filesystem failures.
 * @type {(error: unknown) => boolean}
 * @param {unknown} error Filesystem failure to inspect.
 * @returns {boolean} Whether the failure reports ENOENT.
 */
export function isMissing(error) {
  return (/** @type {NodeJS.ErrnoException} */ (error)).code === 'ENOENT'
}

/** Recognize only an intake file or a monthly bookmark, never another tree.
 * @param {string|null} path Indexed workspace-relative path.
 * @returns {boolean} Whether the path can hold a bookmark.
 */
export function isBookmarkPath(path) {
  return typeof path === 'string' && /^links\/(?:\d{4}\/(?:0[1-9]|1[0-2])\/)?[^./\\][^/\\]*\.md$/i.test(path)
}

export class WorkspaceError extends Error {
  /** Attach an HTTP-safe status to a workspace failure.
 * @param {string} message User-facing workspace failure message.
 * @param {number} [status] HTTP response status; defaults to a bad request.
 */
  constructor(message, status = 400) {
    super(message)
    /** HTTP status exposed for this safe workspace failure.
     * @type {number} */
    this.status = status
  }
}
