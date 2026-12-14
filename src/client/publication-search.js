import { searchRecords, searchSnippet } from './search.js'

/** Search runs entirely on the dedicated page, without a service, local storage or URL queries.
 * @type {HTMLInputElement|null} */
const input = document.querySelector('search input')

/** Keep the reader shortcuts available even when a visitor arrives on a deep link.
 * @param {KeyboardEvent} event Browser key press.
 * @returns {void} Navigates to search or focuses the existing field.
 */
function shortcut(event) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey)
    return
  if (event.ctrlKey || event.metaKey) {
    if (event.key.toLowerCase() !== 'k')
      return
  }
  else if (event.key !== '/' || event.target === input)
    return
  event.preventDefault()
  if (input) {
    input.focus()
    input.select()
  }
  else
    document.querySelector('header nav a[href$="search/"]').click()
}
document.addEventListener('keydown', shortcut)

/** Kind labels are shared with the three browse links on this page.
 * @type {Record<string,string>} */
const labels = { article: '博客', note: '笔记', link: '收藏' }
/** @typedef {{title:string,kind:string,href:string,tags:string[],date?:string}} Entry */
/** @typedef {import('./search.js').SearchMatch & {record:Entry}} Hit */

/** Show a title once and highlight the original matched text without interpreting it as markup.
 * @param {Hit} hit One published search result.
 * @returns {HTMLLIElement} A keyboard-navigable record.
 */
function result(hit) {
  /** Title hits keep the entire title instead of duplicating it in the snippet.
   * @type {boolean} */
  const inTitle = hit.text === hit.record.title
  /** Bound only the context around a non-title match.
   * @type {ReturnType<typeof searchSnippet>} */
  const { before, match, after } = searchSnippet(hit, inTitle ? hit.text.length : undefined)
  /** One native link for the public destination.
   * @type {HTMLAnchorElement} */
  const link = document.createElement('a')
  link.href = hit.record.href
  link.className = 'title'
  /** Literal text, including code that looks like HTML.
   * @type {HTMLElement} */
  const mark = document.createElement('mark')
  mark.textContent = match
  /** Context belongs below the title unless the title itself matched.
   * @type {HTMLElement} */
  const context = inTitle ? link : document.createElement('p')
  context.append(before, mark, after)
  /** Distinguish a bookmark from a local reading page, even for duplicate titles.
   * @type {HTMLElement} */
  const meta = document.createElement('div')
  meta.className = 'count'
  meta.textContent = labels[hit.record.kind] + (hit.record.date ? ` · ${hit.record.date}` : '')
  /** Render at most one row per matching record.
   * @type {HTMLLIElement} */
  const row = document.createElement('li')
  row.append(meta, link)
  if (!inTitle) {
    link.textContent = hit.record.title
    row.append(context)
  }
  return row
}

if (input) {
  /** Only the search page carries the public text index.
   * @type {Entry[]} */
  const records = JSON.parse(document.getElementById('index').textContent)
  /** Results remain separate from live announcements.
   * @type {HTMLElement} */
  const results = document.getElementById('results')
  /** Count, empty query and recovery guidance.
   * @type {HTMLElement} */
  const status = document.querySelector('[role="status"]')
  /** Hide the entire navigation when there is one page or less.
   * @type {HTMLElement} */
  const pager = document.querySelector('.pager')
  /** Previous and next move within the current matches, without repeating the search.
   * @type {NodeListOf<HTMLButtonElement>} */
  const [previous, next] = pager.querySelectorAll('button')
  /** Current query's matches in publication order.
   * @type {Hit[]} */
  let hits = []
  /** Zero-based page, reset on every new query.
   * @type {number} */
  let page = 0
  /** Switch windows and keep keyboard users at the first new result after paging.
   * @param {number} step Zero for a new search, otherwise the requested direction.
   * @returns {void} Updates the visible window and announced result count.
   */
  function show(step) {
    page = step ? page + step : 0
    /** Shared 24-record browsing window.
     * @type {number} */
    const pages = Math.ceil(hits.length / 24)
    results.replaceChildren(...hits.slice(page * 24, (page + 1) * 24).map(result))
    pager.hidden = pages < 2
    previous.disabled = page === 0
    next.disabled = page + 1 >= pages
    pager.querySelector('span').textContent = `${page + 1} / ${pages}`
    status.textContent = !input.value.trim() ? '输入关键词即可搜索。'
      : hits.length ? `找到 ${hits.length} 条结果 · 第 ${page + 1} 页` : '没有匹配的内容，请换个关键词。'
    if (step)
      results.querySelector('a').focus()
  }
  /** Run the same literal matcher as the local reader, but never read or store its history.
   * @returns {void} Show a fresh first page.
   */
  function search() {
    hits = searchRecords(records, input.value)
    show(0)
  }
  input.parentElement.hidden = false
  input.addEventListener('input', search)
  input.addEventListener('keydown', /** Enter opens the first visible result; arrow down focuses it for browsing.
   * @param {KeyboardEvent} event Search field key press.
   * @returns {void} Leaves IME confirmation and ordinary editing alone.
   */ event => {
    if (event.isComposing)
      return
    if (event.key === 'Enter')
      results.querySelector('a')?.click()
    if (event.key === 'ArrowDown' && hits.length) {
      event.preventDefault()
      results.querySelector('a').focus()
    }
  })
  previous.addEventListener('click', /** Move to the preceding window.
   * @returns {void} Previous results.
   */ () => show(-1))
  next.addEventListener('click', /** Move to the following window.
   * @returns {void} Next results.
   */ () => show(1))
  search()
  input.focus({ preventScroll: true })
}
