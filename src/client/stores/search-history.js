import { shallowRef } from 'vue'

/** Keep only completed queries, never record text, and never use the port as identity.
 * @param {string|null} workspaceId Local identifier, absent when preferences are unavailable.
 * @returns {{recent:import('vue').ShallowRef<string[]>,error:import('vue').ShallowRef<string>,remember:(query:string)=>void,clear:()=>void,sync:(event:Pick<StorageEvent,'key'>)=>void}} Browser-local search history.
 */
export function useSearchHistory(workspaceId) {
  /** An unknown workspace must not share a default bucket.
   * @type {string|null} */
  const key = workspaceId ? `lazynote:search:${workspaceId}` : null
  /** A storage failure must not block searching or navigating to a record.
   * @type {import('vue').ShallowRef<string>} */
  const error = shallowRef('')
  /** Newest query first.
   * @type {import('vue').ShallowRef<string[]>} */
  const recent = shallowRef(read())

  /** Discard malformed history; never display arbitrary storage values as queries.
   * @returns {string[]} Previously completed queries for this workspace alone.
   */
  function read() {
    if (!key)
      return []
    try {
      /** Untrusted browser data, including possible values written by previous versions.
       * @type {unknown} */
      const saved = JSON.parse(localStorage.getItem(key) || '[]')
      if (!Array.isArray(saved))
        return []
      /** Repeated terms cannot share a key in the keyboard selection list.
       * @type {string[]} */
      const terms = []
      for (/** Never offer a stored query too long to enter through the search field.
       * @type {unknown} */ const term of saved) {
        if (typeof term !== 'string' || term.length > 256)
          continue
        /** Treat a padded older query like its unpadded form.
         * @type {string} */
        const query = term.trim()
        if (query && !terms.includes(query))
          terms.push(query)
        if (terms.length === 8)
          break
      }
      return terms
    }
    catch (failure) {
      if (failure instanceof SyntaxError)
        return []
      if (!(failure instanceof DOMException))
        throw failure
      error.value = '无法读取搜索历史，请检查浏览器的存储权限。'
      return []
    }
  }

  /** Update storage before reporting success, particularly when deleting private queries.
   * @param {string[]} terms New history, empty for a deletion.
   * @returns {void}
   */
  function save(terms) {
    if (!key)
      return
    try {
      if (terms.length)
        localStorage.setItem(key, JSON.stringify(terms))
      else
        localStorage.removeItem(key)
      recent.value = terms
      error.value = ''
    }
    catch (failure) {
      if (!(failure instanceof DOMException))
        throw failure
      error.value = '无法更新搜索历史，请检查浏览器的存储权限或可用空间。'
    }
  }

  /** Deduplicate the final query against the latest saved terms, including other tabs.
   * @param {string} query One completed search, not each keystroke.
   * @returns {void}
   */
  function remember(query) {
    /** Preserve the spelling the reader entered.
     * @type {string} */
    const term = query.trim()
    if (key && term)
      save([term, ...read().filter(previous => previous !== term).slice(0, 7)])
  }

  /** Remove only this workspace's history.
   * @returns {void}
   */
  function clear() {
    save([])
  }
  /** Do not keep showing queries after the person clears them from a different tab.
   * @param {Pick<StorageEvent,'key'>} event Browser storage notification; a null key indicates a full clear.
   * @returns {void}
   */
  function sync(event) {
    if (key && (event.key === key || event.key === null))
      recent.value = read()
  }
  return { recent, error, remember, clear, sync }
}
