import { taskMaterial, taskTag } from './workflow.js'

/** @typedef {Pick<import('./habitica.js').HabiticaTask,'title'|'due'|'notes'|'tags'|'done'>} Material */
/** @typedef {ReturnType<import('./workflow.js').parseTodos>['items'][number] & {id:string,material:Material}} LocalTask */
/** @typedef {{start:number,end:number,text:string}} Edit */

/** Normalize explicitly escaped literal hashtags from either side.
 * @param {string} title Title as entered.
 * @returns {string} Comparison title.
 */
export function titleText(title) {
  return title.trim().replace(/(^|[ \t])\\#/g, '$1#')
}

/** Extract complete authored material, not the UI's shortened title.
 * @param {string} raw Markdown task and indented notes.
 * @param {string|null} due Calendar deadline.
 * @returns {Material} Content for the sync comparison.
 */
export function localMaterial(raw, due) {
  /** Remove bookkeeping before reading the notes.
   * @type {ReturnType<typeof taskMaterial>}
   */
  const { content, tags } = taskMaterial(raw.replace(/^\[ln:[a-f0-9-]{36}\]: #\r?$|^<!-- lazynote:[a-f0-9-]{36} -->\r?$/gm, ''))
  /** Title and marker-free notes.
   * @type {string[]}
   */
  const [first, ...lines] = content.replace(/\r\n/g, '\n').replace(/\n[\n \t]*$/, '').split('\n')
  return {
    title: titleText(first.replace(/^- \[[ x]\][ \t]+/i, '')),
    due,
    notes: lines.map(/** Remove the task's two-space or tab indentation only.
     * @param {string} line Note line.
     * @returns {string} Unindented line.
     */ line => line.replace(/^(?:\t| {1,2})/, '')).join('\n'),
    tags,
    done: /^- \[x\]/i.test(first),
  }
}

/** Compare scalar fields and unordered label names.
 * @param {Material[keyof Material]} a First field.
 * @param {Material[keyof Material]} b Second field.
 * @returns {boolean} Whether they agree.
 */
export function sameField(a, b) {
  return a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every(/** Check presence.
   * @param {string} name Label name.
   * @returns {boolean} Whether present.
   */ name => b.includes(name)))
}

/** Render one task, preserving its raw prose when only the state/date changes.
 * @param {Material} material Agreed fields.
 * @param {LocalTask|undefined} existing Original source task.
 * @param {string} id Stable local identity.
 * @param {string} eol Source newline.
 * @returns {string} Task text including marker, without separator after it.
 */
export function renderTask(material, existing, id, eol) {
  if (!material.title || /[\r\n\u0000]/.test(material.title))
    throw new Error('Habitica 待办标题必须为非空单行；请在手机修改后重试')
  if (/<!-- lazynote:[a-f0-9-]{36} -->/.test(material.title + '\n' + material.notes))
    throw new Error('待办内容包含保留的 LazyNote 标识；请在 Habitica 修改后重试')
  if (existing && material.title === existing.material.title && material.notes === existing.material.notes && sameField(material.tags, existing.material.tags))
    return existing.raw.trimEnd().replace(/^- \[[ x]\]/i, material.done ? '- [x]' : '- [ ]')
  /** Escape literal hashtags, not tag suffixes.
   * @type {string}
   */
  const title = material.title.replace(/(^|[ \t])#/g, '$1\\#')
  /** Tag suffix with quoting where needed.
   * @type {string}
   */
  const tags = material.tags.map(taskTag).join(' ')
  /** Notes retain their relative indentation.
   * @type {string}
   */
  const notes = material.notes ? eol + material.notes.split('\n').map(/** Indent a note as task prose.
   * @param {string} line Markdown note line.
   * @returns {string} Indented line.
   */ line => line ? `  ${line}` : '').join(eol) : ''
  return `- [${material.done ? 'x' : ' '}] ${title}${tags ? ` ${tags}` : ''}${notes}${eol}${eol}[ln:${id}]: #`
}

/** Stitch checked source changes without regenerating untouched sections.
 * @param {string} source Previously captured Markdown.
 * @param {Edit[]} edits Non-overlapping task-span changes.
 * @param {Map<string|null,string[]>} additions New or moved tasks by deadline.
 * @param {string} eol File newline.
 * @returns {string} Updated Markdown.
 */
export function renderSource(source, edits, additions, eol) {
  /** Existing date headings and positions.
   * @type {RegExpMatchArray[]}
   */
  const headings = additions.size ? Array.from(source.matchAll(/^## ([^\r\n]+)\r?$/gm)) : []
  /** Merge end-of-file insertions to retain order.
   * @type {string}
   */
  let tail = ''
  for (/** Existing group.
   * @type {[number,RegExpMatchArray]}
   */ const [index, header] of headings.entries()) {
    /** Calendar date or unscheduled group.
     * @type {string|null}
     */
    const due = header[1].trimEnd() === '待安排' ? null : header[1].trimEnd()
    /** Tasks to insert in this group.
     * @type {string[]|undefined}
     */
    const tasks = additions.get(due)
    if (!tasks)
      continue
    /** Position before the next original heading.
     * @type {number}
     */
    const position = headings[index + 1]?.index ?? source.length
    /** Task block with separating newlines.
     * @type {string}
     */
    const text = `${eol}${tasks.join(eol + eol)}${eol}${eol}`
    if (position === source.length)
      tail += text
    else
      edits.push({ start: position, end: position, text })
    additions.delete(due)
  }
  for (/** New date group and its tasks.
   * @type {[string|null,string[]]}
   */ const [due, tasks] of additions)
    tail += `${source || tail ? eol : ''}## ${due ?? '待安排'}${eol}${eol}${tasks.join(eol + eol)}${eol}`
  if (tail)
    edits.push({ start: source.length, end: source.length, text: tail })
  edits.sort(/** Order source splices.
   * @param {Edit} a First edit.
   * @param {Edit} b Second edit.
   * @returns {number} Position comparison.
   */ (a, b) => a.start - b.start || a.end - b.end)
  /** Source fragments, copied once.
   * @type {string[]}
   */
  const parts = []
  /** End of the last source splice.
   * @type {number}
   */
  let cursor = 0
  for (/** One ordered splice.
   * @type {Edit}
   */ const edit of edits) {
    parts.push(source.slice(cursor, edit.start), edit.text)
    cursor = edit.end
  }
  parts.push(source.slice(cursor))
  return parts.join('')
}
