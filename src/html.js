import { MIMEType } from 'node:util'
import sniffHTMLEncoding from 'html-encoding-sniffer'
import { DOMParser } from 'linkedom'
import { parse } from 'parse5'
import { SaxesParser } from 'saxes'
import { decode } from 'whatwg-encoding'

/** Build an inert DOM from a standards-compliant HTML5 tree, including omitted document/table tags.
 * Linkedom provides the small DOM implementation, not HTML5 error recovery. Constructing its nodes
 * directly also keeps template contents out of ordinary document queries, as in a browser DOM.
 * Neither parser executes scripts, registers custom elements, or loads referenced resources.
 * @param {string} html Decoded source HTML.
 * @returns {Document} Detached document supporting Readability and Turndown mutations.
 */
export function parseHTML(html) {
  /** Inert linkedom document factory, with no associated resource loader.
   * @type {import('linkedom').HTMLDocument} */
  const document = new DOMParser().parseFromString('', 'text/html')
  /** Pending source subtrees and their inert destination parents; iterative for deeply nested input.
   * @type {{source:import('parse5').DefaultTreeAdapterTypes.ParentNode,target:import('linkedom').Document|import('linkedom').Element|import('linkedom').DocumentFragment}[]} */
  const pending = [{ source: parse(html, { scriptingEnabled: false }), target: document }]
  while (pending.length) {
    /** One source subtree and the corresponding destination node.
     * @type {{source:import('parse5').DefaultTreeAdapterTypes.ParentNode,target:import('linkedom').Document|import('linkedom').Element|import('linkedom').DocumentFragment}} */
    const { source, target } = pending.pop()
    for (/** Original direct child from the standards tree.
      * @type {import('parse5').DefaultTreeAdapterTypes.ChildNode} */
      const child of source.childNodes) {
      if ('tagName' in child) {
        /** Element with its original namespace and parser-normalized local name.
         * @type {import('linkedom').Element} */
        const element = document.createElementNS(child.namespaceURI, child.tagName)
        for (/** Original inert attribute, including namespace-qualified names.
          * @type {import('parse5').Token.Attribute} */
          const attribute of child.attrs)
          element.setAttribute(attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name, attribute.value)
        target.appendChild(element)
        if (child.tagName === 'template' && 'content' in child) {
          pending.push({ source: child.content, target: element.content })
        }
        else {
          pending.push({ source: child, target: element })
        }
      }
      else if (child.nodeName === '#text') {
        target.appendChild(document.createTextNode(child.value))
      }
      else if (child.nodeName === '#comment') {
        target.appendChild(document.createComment(child.data))
      }
      else if (child.nodeName === '#documentType') {
        target.appendChild(document.createDocumentType(child.name, child.publicId, child.systemId))
      }
    }
  }
  return /** @type {Document} */ (/** @type {unknown} */ (document))
}

/** Parse XHTML strictly into the same inert DOM, preserving XML self-closing elements and CDATA.
 * Saxes enforces XML 1.0 and namespaces. Only literal internal entities are accepted, matching the
 * former parser; external DTDs/entities are never fetched. XHTML elements use the HTML DOM classes
 * required by Readability, without reparsing XML as error-recovering HTML.
 * @param {string} html Decoded XHTML source.
 * @returns {Document} Detached XHTML content document.
 */
function parseXHTML(html) {
  /** Inert HTML DOM classes used to represent the validated XHTML tree.
   * @type {import('linkedom').HTMLDocument} */
  const document = new DOMParser().parseFromString('', 'text/html')
  /** Strict namespace-aware XML parser with browser-compatible XML 1.0 restrictions.
   * @type {SaxesParser<{xmlns:true}>} */
  const parser = new SaxesParser({ xmlns: true, defaultXMLVersion: '1.0', forceXMLVersion: true })
  /** Open element/content parents; document-level whitespace is not retained.
   * @type {(import('linkedom').Document|import('linkedom').Element|import('linkedom').DocumentFragment)[]} */
  const parents = [document]
  parser.on('opentag', /** Copy validated XML elements without HTML error recovery.
   * @param {import('saxes').SaxesTagNS} tag XML element and namespace-aware attributes.
   * @returns {void} Appends the element and enters its content.
   */ (tag) => {
    /** XHTML/foreign element represented by an inert DOM node.
     * @type {import('linkedom').Element} */
    const element = document.createElementNS(tag.uri, tag.local)
    for (/** Namespace-qualified source attribute retained without executing event text.
      * @type {import('saxes').SaxesAttributeNS} */
      const attribute of Object.values(tag.attributes))
      element.setAttribute(attribute.name, attribute.value)
    parents.at(-1).appendChild(element)
    parents.push(tag.local === 'template' && tag.uri === 'http://www.w3.org/1999/xhtml' ? element.content : element)
  })
  parser.on('closetag', /** Leave the closed XML content parent.
   * @returns {void} Restores the previous parent.
   */ () => { parents.pop() })
  parser.on('text', /** Retain literal XML text inside the document element only.
   * @param {string} text Decoded XML text.
   * @returns {void} Appends an inert text node.
   */ (text) => {
    if (parents.length > 1)
      parents.at(-1).appendChild(document.createTextNode(text))
  })
  parser.on('cdata', /** Preserve CDATA as literal text rather than reparsed markup.
   * @param {string} text Literal CDATA content.
   * @returns {void} Appends a text node.
   */ (text) => { parents.at(-1).appendChild(document.createTextNode(text)) })
  parser.on('comment', /** Keep XML comments inert and out of visible text.
   * @param {string} text Original XML comment.
   * @returns {void} Appends a comment node.
   */ (text) => { parents.at(-1).appendChild(document.createComment(text)) })
  parser.on('doctype', /** Retain the former parser's bounded literal internal entity support.
   * @param {string} doctype Internal/external DTD declaration, never fetched or executed.
   * @returns {void} Registers only explicitly declared literal entity strings.
   */ (doctype) => {
    for (/** Simple internal entity declaration accepted by the previous XML parser.
      * @type {RegExpMatchArray} */
      const match of doctype.matchAll(/<!ENTITY ([^ ]+) "([^"]+)">/g)) {
      if (!(match[1] in parser.ENTITIES))
        parser.ENTITIES[match[1]] = match[2]
    }
  })
  // The default error handler throws; malformed XML never reaches metadata or body extraction.
  parser.write(html).close()
  return /** @type {Document} */ (/** @type {unknown} */ (document))
}

/** Decode bounded response bytes, then construct a standards HTML5 or strict XML inert DOM.
 * BOM, HTTP charset and HTML meta-charset precedence and legacy encodings match the prior parser.
 * The source URL is intentionally not installed on a window: references are resolved explicitly
 * against the validated final URL by the collector, never against an untrusted base element.
 * @param {Uint8Array} bytes Complete response bytes accepted by the collector's transport limits.
 * @param {string} contentType Validated HTML/XHTML response MIME type including encoding parameters.
 * @returns {Document} Script-free document with no resource loader or browser lifecycle.
 */
export function parsePageDocument(bytes, contentType) {
  /** Native MIME parser preserves quoted charset parameter semantics.
   * @type {MIMEType} */
  const type = new MIMEType(contentType)
  /** XHTML requires strict XML parsing rather than HTML5 recovery.
   * @type {boolean} */
  const xml = type.essence === 'application/xhtml+xml'
  /** Browser-compatible byte encoding chosen before any DOM construction.
   * @type {string} */
  const encoding = sniffHTMLEncoding(bytes, {
    defaultEncoding: xml ? 'UTF-8' : 'windows-1252',
    transportLayerEncodingLabel: type.params.get('charset') ?? undefined,
  })
  /** Decoded response text; no external declarations or resources are consulted.
   * @type {string} */
  const html = decode(bytes, encoding)
  return xml ? parseXHTML(html) : parseHTML(html)
}
