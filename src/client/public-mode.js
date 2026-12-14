/** Enable static publication reads only in the explicitly marked HTML shell.
 * @type {boolean}
 */
const isPublic = Boolean(globalThis.document?.querySelector('meta[name="lazynote-public"][content="1"]'))

/** The brand always reaches the local overview, even with a different startup page.
 * @type {'blogs'|'home'}
 */
const homeRoute = isPublic ? 'blogs' : 'home'

export { homeRoute, isPublic }
