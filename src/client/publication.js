/** @typedef {{name:string,href:string,members?:number[]}} Directory */
/** @typedef {{kind:'article'|'note'|'link',title:string,tags:string[],url?:string,href?:string,html?:string,backlinks?:number[],date?:string,category?:string|null,description?:string}} PublishedEntry */

/** Only generated Pages documents opt into static navigation. The canonical origin may differ.
 * @type {string|undefined} */
const root = globalThis.document?.getElementById?.('app')?.dataset?.publicRoot
/** The public reader never inherits the local application's identity or HTTP credentials.
 * @type {{base:string,title:string,groups:Map<string,Directory>,tags:Map<string,string>}|null} */
const publication = root ? {
  base: new URL(root, location.href).pathname,
  title: document.querySelector('meta[property="og:site_name"]').content,
  groups: new Map(), tags: new Map(),
} : null
export { publication }

/** Use the approved URL, not a source UUID, for history and reading order.
 * @param {string} id Workspace identity or public route with trailing slash.
 * @returns {import('vue-router').RouteLocationRaw} Directly reloadable internal destination.
 */
export function recordRoute(id) {
  return publication ? `/${encodeURI(id)}` : { name: 'record', params: { id } }
}

/** Keep identically named blog and note slugs distinct across route changes.
 * @param {import('vue-router').RouteLocationNormalized} route Current router location.
 * @returns {string|undefined} Reader identity only on a record route.
 */
export function recordId(route) {
  if (route.name === 'record')
    return publication ? `${route.params.section}/${route.params.id}/` : route.params.id
}

/** Pending and canonical topics both have generated URLs unrelated to their display labels.
 * @param {string} tag Visible canonical topic name.
 * @returns {import('vue-router').RouteLocationRaw} Public directory or local topic route.
 */
export function topicRoute(tag) {
  return publication ? `/${encodeURI(publication.tags.get(tag))}` : { name: 'topic', params: { tag } }
}
