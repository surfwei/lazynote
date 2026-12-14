/** Chrome looks up the per-user host manifest by this name.
 * @type {string} */
const host = 'com.lazynote.capture'
export { host }

/** Only browser page addresses can become the single positional argument of `add`.
 * @param {unknown} value Address from Chrome or a decoded native request.
 * @returns {value is string} A single HTTP(S) URL with no embedded credentials.
 */
export function isPage(value) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/\\]/i.test(value) || /[\s\p{Cc}\\]/u.test(value))
    return false
  /** Do not normalize away query strings or fragments before handing off to the CLI.
   * @type {URL|null} */
  const url = URL.parse(value)
  return Boolean(url && !url.username && !url.password)
}
