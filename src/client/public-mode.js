/** Enable static publication reads only in the explicitly marked HTML shell.
 * @type {boolean}
 */
const isPublic = Boolean(globalThis.document?.querySelector('meta[name="lazynote-public"][content="1"]'))

/** Home list route for the active shell.
 * @type {'blogs'|'links'}
 */
const homeRoute = isPublic ? 'blogs' : 'links'

export { homeRoute, isPublic }
