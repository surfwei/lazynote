import DOMPurify from 'dompurify'
import { isPublic } from './public-mode.js'

/** Scope URL restrictions to exported articles without changing local Markdown sanitization.
 * @type {ReturnType<typeof DOMPurify>|null}
 */
const purifier = isPublic ? DOMPurify(globalThis.window) : null
purifier?.addHook('uponSanitizeAttribute', restrictUrl)

/** Accept only copied public images and explicit external or in-app article links.
 * @param {Element} node Element being sanitized.
 * @param {import('dompurify').UponSanitizeAttributeHookEvent} attribute Attribute under inspection.
 * @returns {void}
 */
function restrictUrl(node, attribute) {
  if (attribute.attrName === 'src')
    attribute.keepAttr = node.localName === 'img' && /^assets\/[0-9a-f]{64}\.(?:png|jpg|gif|webp|avif)$/.test(attribute.attrValue)
  if (attribute.attrName === 'href')
    attribute.keepAttr = node.localName === 'a' && /^(?:https?:\/\/|#\/record\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$)/i.test(attribute.attrValue)
}

/** Sanitize explicitly exported HTML and return nodes for direct insertion.
 * @param {string} html Exported article markup.
 * @returns {DocumentFragment} Safe HTML nodes without any remote image URLs.
 */
export function sanitizePublicMarkup(html) {
  if (!purifier)
    throw new Error('无法在本地模式下读取公开正文。')
  return purifier.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['a', 'b', 'blockquote', 'br', 'caption', 'code', 'dd', 'del', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'li', 'ol', 'p', 'pre', 's', 'span', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul'],
    ALLOWED_ATTR: ['alt', 'aria-label', 'class', 'decoding', 'height', 'href', 'loading', 'role', 'scope', 'src', 'start', 'tabindex', 'title', 'width'],
    ALLOW_DATA_ATTR: false,
  })
}
