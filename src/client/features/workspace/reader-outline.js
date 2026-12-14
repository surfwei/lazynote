/** @typedef {{element:HTMLElement,label:string,level:number,children:Section[]}} Section */
/** @typedef {{sections:Section[],headings:HTMLElement[]}} Outline */

/** Index only rendered headings, never Markdown-looking lines in code or the generated diagram SVG.
 * @param {HTMLElement} root Sanitized Markdown container.
 * @param {string} title Separate reader title.
 * @returns {Outline} Hierarchy for display, and document order for scroll tracking.
 */
export function readerOutline(root, title) {
  /** A title refresh must be able to reveal the first heading again without rewriting the Markdown.
   * @type {HTMLElement|null} */
  const first = root.firstElementChild
  if (first?.matches('h1,h2,h3,h4,h5,h6'))
    first.hidden = !first.querySelector('a, .reference-problem, .image-reference') && first.textContent.trim() === title.trim()

  /** Each subheading belongs to the nearest preceding shallower heading, even if a level is skipped.
   * @type {Section[]} */
  const parents = []
  /** Only top-level sections go directly into the root list.
   * @type {Section[]} */
  const sections = []
  /** Preserve the original document order even for repeated heading labels.
   * @type {HTMLElement[]} */
  const headings = []
  for (/** Only headings in the authored body, not copied text from controls.
   * @type {HTMLElement} */ const element of root.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    /** Render as plain text in the outline, never as another copy of the heading HTML.
     * @type {string} */
    const label = element.textContent.trim()
    if (!label || element.hidden)
      continue
    element.tabIndex = -1
    headings.push(element)
    /** Deliberately independent of author-controlled text and URL fragments.
     * @type {Section} */
    const section = { element, label, level: Number(element.tagName[1]), children: [] }
    while (parents.length && parents.at(-1).level >= section.level)
      parents.pop()
    if (parents.length)
      parents.at(-1).children.push(section)
    else
      sections.push(section)
    parents.push(section)
  }
  return { sections, headings }
}
