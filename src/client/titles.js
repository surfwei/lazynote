import { articleBody } from '../references.js'

/** Reduce source formatting only for card previews; original Markdown remains untouched.
 * @param {string} value Source Markdown.
 * @returns {string} Compact plain-text excerpt input.
 */
function plainText(value) {
  return articleBody(value)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
/** Choose a readable title without creating or rewriting source content.
 * @param {import('../shared.js').NoteRecord} record File-backed record.
 * @returns {string} Nonempty display title.
 */
export function titleOf(record) {
  if (record.kind === 'link')
    return record.collectedTitle?.trim() || record.url || record.resolvedUrl || '网址未提供'
  return (
    record.title.trim()
    || record.collectedTitle?.trim()
    || plainText(record.content).slice(0, 60)
    || record.url
    || '无标题记录'
  )
}
