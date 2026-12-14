import axios from 'axios'
import { publication } from '../../publication.js'

/** Load the published collection once, without the local API's session interceptor.
 * @returns {Promise<{records:object[]}>} Display metadata, inert search text and approved HTML.
 * @throws {Error} A failed load leaves the standalone document available.
 */
export async function readPublication() {
  /** Static data has no local service envelope, preference file or user identity.
   * @type {import('axios').AxiosResponse<{directories:import('../../publication.js').Directory[],records:import('../../publication.js').PublishedEntry[]}>} */
  const { data } = await axios.get(`${publication.base}library.json`, { timeout: 30000 })
  for (/** Precomputed public memberships, including subcategories.
   * @type {import('../../publication.js').Directory} */ const group of data.directories) {
    publication.groups.set(group.href, group)
    if (group.href.startsWith('tags/'))
      publication.tags.set(group.name, group.href)
  }
  /** A template's contents stay inert: extracting search text must never request article images.
   * @type {HTMLTemplateElement} */
  const template = document.createElement('template')
  return { records: data.records.map(/** Adapt the published fields without inventing private file paths or dates.
   * @param {import('../../publication.js').PublishedEntry} entry One approved record.
   * @returns {object} Record for the shared list, global search and reader.
   */ entry => {
    if (entry.kind === 'link')
      return { ...entry, id: entry.url, collectedTitle: entry.title, content: '' }
    template.innerHTML = entry.html
    return {
      ...entry, id: entry.href, source: entry.href.slice(0, -1), sourceAvailable: true,
      archivePath: entry.kind === 'article' ? entry.href : null,
      content: template.content.textContent.replace(/\s+/g, ' ').trim(),
    }
  }) }
}
