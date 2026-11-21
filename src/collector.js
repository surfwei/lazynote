import { Buffer } from 'node:buffer'
import { lookup } from 'node:dns/promises'
import { request as requestHttp } from 'node:http'

import { request as requestHttps } from 'node:https'
import { isIP } from 'node:net'
import { Readability } from '@mozilla/readability'
import dayjs from 'dayjs'
import TurndownService from 'turndown'
import { strikethrough, taskListItems } from 'turndown-plugin-gfm'
import { parsePageDocument } from './html.js'

/** Maximum uncompressed HTML bytes accepted for resource metadata and optional article extraction.
 * @type {number} */
const MAX_BYTES = 3 * 1024 * 1024
/** Shared wall-clock limit covering DNS, redirects, connections, and response reads.
 * @type {20000} */
const TIMEOUT_MS = 20_000
/** Maximum redirects followed, with every target independently validated.
 * @type {5} */
const MAX_REDIRECTS = 5
/** Login and subscription language indicating that a response is not a complete public article.
 * @type {RegExp} */
const WALL_MESSAGE = /(?:登录|登入|付费|订阅|訂閱)后(?:才可|即可|可以)?(?:继续|繼續)?(?:阅读|閱讀|查看全文)|(?:登录|登入|付费|订阅|訂閱)(?:以|来)(?:继续|繼續)(?:阅读|閱讀)|(?:sign in|log in|subscribe) to (?:continue|read|access)|(?:this article|full article) is (?:only )?(?:available|accessible) (?:to|for) (?:paid |registered )?(?:subscribers|members)/i

/** Allow only globally routable IP addresses.
 * @param {string} address Normalized IPv4 or IPv6 address to classify.
 * @returns {boolean} Whether the address belongs to the permitted global unicast ranges.
 */
function publicAddress(address) {
  /** IP version used to select the IPv4 or IPv6 reserved-range policy.
 * @type {number} */
  const family = isIP(address)
  if (family === 4) {
    /** Numeric IPv4 octets used to reject local, private, multicast, and documentation ranges.
 * @type {number[]} */
    const parts = address.split('.').map(Number)
    /** Leading IPv4 octets sufficient to identify all blocked subnet ranges.
 * @type {number[]} */
    const [a, b, c] = parts
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) || b === 168))
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113))
  }
  if (family !== 6)
    return false
  // Only global unicast; mapped/translated IPv4, local, multicast and scoped addresses are excluded.
  /** IPv6 halves around the optional compressed-zero delimiter.
 * @type {string[]} */
  const halves = address.toLowerCase().split('::')
  /** Explicit IPv6 words preceding the compressed-zero section.
 * @type {string[]} */
  const left = halves[0]
    ? halves[0].split(':')
    : []
  /** Explicit IPv6 words following the compressed-zero section.
 * @type {string[]} */
  const right = halves[1]
    ? halves[1].split(':')
    : []
  /** Expanded numeric IPv6 words used for global-unicast and reserved-prefix checks.
 * @type {number[]} */
  const words = (halves.length === 2
    ? [
        ...left,
        ...Array.from({ length: 8 - left.length - right.length }).fill('0'),
        ...right,
      ]
    : left).map(/** Decode each expanded IPv6 hexadecimal word for reserved-range checks.
 * @param {string} word Hexadecimal IPv6 word after zero expansion.
 * @returns {number} Numeric 16-bit word.
 */
    word => Number.parseInt(word, 16),
  )
  /** Leading IPv6 words used to exclude documentation, translation, and special-use prefixes.
 * @type {number[]} */
  const [first, second] = words
  return first >= 0x2000 && first <= 0x3FFF
    && !(first === 0x2001 && (second <= 0x01FF || second === 0x0DB8))
    && first !== 0x2002
    && !(first === 0x3FFF && second <= 0x0FFF)
}

/** Validate public HTTP URLs and remove fragment identifiers.
 * @param {string} input Absolute resource URL or redirect location.
 * @param {URL | undefined} [base] Validated current URL used to resolve relative redirects.
 * @returns {URL} Credential-free HTTP(S) URL with its fragment removed.
 * @throws {Error} Rejects malformed URLs, unsupported schemes, credentials, and local or reserved destinations.
 */
function checkedURL(input, base) {
  /** Parsed article or redirect address validated before any network access.
 * @type {URL} */
  let url
  try {
    url = base
      ? new URL(input, base)
      : new URL(input)
  }
  catch {
    throw new Error('收藏网址无效，请使用公开 HTTP(S) 资源地址')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('仅支持不含用户名或密码的公开 HTTP(S) 资源地址')
  }
  /** Normalized destination name checked for local, reserved, and credential-bearing URL forms.
 * @type {string} */
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (!hostname || (!isIP(hostname) && (!hostname.includes('.')
    || /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|home\.arpa|test|invalid|example|onion|arpa)$/.test(hostname)))) {
    throw new Error('禁止采集本机、内网或保留域名')
  }
  if (isIP(hostname) && !publicAddress(hostname))
    throw new Error('禁止采集本机、内网或保留地址')
  url.hash = ''
  return url
}

/** Normalize a public outbound link without fetching it, preserving its anchor.
 * @param {string} input Authored absolute resource URL.
 * @returns {string} Checked public HTTP(S) link.
 */
export function publicResourceLink(input) {
  /** Public address without navigation fragment.
   * @type {URL}
   */
  const url = checkedURL(input)
  url.hash = new URL(input).hash
  return url.href
}

/** Enforce the shared collection deadline.
 * @param {number} deadline Absolute collection deadline in Unix milliseconds.
 * @returns {number} Positive milliseconds remaining before the deadline.
 * @throws {Error} Reports collection timeout once the shared deadline has elapsed.
 */
function remaining(deadline) {
  /** Unspent collection time passed to each bounded network operation.
 * @type {number} */
  const milliseconds = deadline - dayjs().valueOf()
  if (milliseconds <= 0)
    throw new Error('公开网页获取超时，请稍后重试')
  return milliseconds
}

/** Resolve public addresses once and reject private DNS answers.
 * @param {URL} url Validated public resource URL.
 * @param {number} deadline Absolute deadline shared with redirects and response reads.
 * @returns {Promise<import('node:dns').LookupAddress>} Pinned address selected only after every DNS answer passes the public-address policy.
 * @throws {Error} Rejects DNS failures, elapsed deadlines, empty answers, and private or reserved DNS results.
 */
async function publicDestination(url, deadline) {
  /** Unbracketed destination name used for literal-IP detection or one-time DNS resolution.
 * @type {string} */
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  /** Literal-IP version allowing already-validated addresses to bypass DNS resolution.
 * @type {number} */
  const family = isIP(hostname)
  if (family)
    return { address: hostname, family }
  /** Rejection promise bounding DNS resolution by the shared collection deadline.
 * @type {PromiseWithResolvers<never>} */
  const timeout = Promise.withResolvers()
  /** DNS timeout handle cleared once resolution settles to avoid late rejection.
 * @type {NodeJS.Timeout} */
  const timer = setTimeout(/** Reject pending DNS resolution when the shared collection deadline expires.
 * @returns {void} Settles the DNS timeout rejection.
 */
    () => timeout.reject(new Error('公开网页域名解析超时')),
    remaining(deadline),
  )
  /** Complete DNS answer set rejected if any address violates the public-destination policy.
 * @type {import('node:dns').LookupAddress[]} */
  let addresses
  try {
    addresses = await Promise.race([
      lookup(hostname, { all: true, verbatim: true }),
      timeout.promise,
    ])
  }
  catch {
    throw new Error(dayjs().valueOf() >= deadline
      ? '公开网页域名解析超时'
      : '无法解析公开网页域名')
  }
  finally {
    clearTimeout(timer)
  }
  if (!addresses.length || addresses.some(/** Reject a hostname if any resolved address violates the public-address policy.
 * @param {import('node:dns').LookupAddress} result One IPv4 or IPv6 DNS answer.
 * @returns {boolean} Whether this answer is private, reserved, or otherwise forbidden.
 */
    result => !publicAddress(result.address),
  )) {
    throw new Error('正文域名解析到本机、内网或保留地址，已拒绝访问')
  }
  return addresses[0]
}

/** Fetch bounded HTML using a pinned public destination.
 * @param {URL} url Validated resource URL retained for Host and TLS verification.
 * @param {import('node:dns').LookupAddress} address Previously validated IP address pinned for this connection.
 * @param {number} deadline Absolute collection deadline shared across all redirects.
 * @returns {Promise<import('./shared.js').PageResponse>} Bounded HTML bytes or a redirect location without following it implicitly.
 */
function fetchPage(url, address, deadline) {
  /** Page promise and single-settlement controls shared by the HTTP stream callbacks.
 * @type {PromiseWithResolvers<import('./shared.js').PageResponse>} */
  const { promise, resolve, reject } = Promise.withResolvers()
  /** Active HTTP request destroyed when collection fails or exceeds the deadline.
 * @type {import('node:http').ClientRequest | undefined} */
  let request
  /** Single-settlement guard preventing stream, socket, and timeout events from racing completion.
 * @type {boolean} */
  let settled = false
  /** HTTP deadline handle cancelled whenever the request settles.
 * @type {NodeJS.Timeout} */
  const timer = setTimeout(fail, remaining(deadline), '公开网页获取超时，请稍后重试')
  /** Settle the page request once and destroy its connection.
 * @param {string} message Safe collection failure text exposed to the organizer.
 * @returns {void} Settles rejection once, clears the timer, and destroys the request.
 */
  function fail(message) {
    if (settled)
      return
    settled = true
    clearTimeout(timer)
    reject(new Error(message))
    request?.destroy()
  }
  /** Complete the page request once and clear its deadline.
 * @param {import('./shared.js').PageResponse} value Completed bounded response or validated redirect metadata.
 * @returns {void} Settles the page promise once and clears its deadline timer.
 */
  function succeed(value) {
    if (settled)
      return
    settled = true
    clearTimeout(timer)
    resolve(value)
  }
  try {
    request = (url.protocol === 'https:'
      ? requestHttps
      : requestHttp)(url, {
      method: 'GET',
      agent: false,
      family: address.family,
      // Preserve the original hostname for Host/TLS, but never resolve it again at connection time.
      lookup: /** Provide the already-validated IP address without performing a second DNS lookup.
 * @param {string} _hostname Original hostname retained by the HTTP client for Host and TLS.
 * @param {import('node:dns').LookupOptions} options Node lookup options selecting one address or an address list.
 * @param {(err: NodeJS.ErrnoException | null, address: string | import('node:dns').LookupAddress[], family?: number) => void} callback Node DNS completion callback for the pinned destination.
 * @returns {void} Supplies the pinned answer using the requested callback shape.
 */
(_hostname, options, callback) => {
  if (options.all)
    callback(null, [address])
  else callback(null, address.address, address.family)
},
      headers: {
        'Accept': 'text/html, application/xhtml+xml;q=0.9',
        'Accept-Encoding': 'identity',
        'User-Agent': 'LazyNote/1.0 (public article collector)',
      },
      maxHeaderSize: 32 * 1024,
    }, /** Validate response status, headers, encoding, and size before accepting HTML chunks.
 * @param {import('node:http').IncomingMessage} response HTTP response stream from the pinned public connection.
 * @returns {void} Registers bounded body readers or settles the response rejection or redirect.
 */
    (response) => {
      /** Response status deciding redirect handling, access rejection, or complete HTML acceptance.
 * @type {number} */
      const status = response.statusCode ?? 0
      if ([301, 302, 303, 307, 308].includes(status)) {
        if (!response.headers.location) {
          fail('公开网页重定向缺少目标地址')
        }
        else {
          succeed({
            location: response.headers.location,
            contentType: '',
            body: Buffer.alloc(0),
          })
        }
        response.destroy()
        return
      }
      if (status === 206 || response.headers['content-range']) {
        fail('网站仅返回部分页面，无法确认已获取完整公开网页')
        response.destroy()
        return
      }
      if (status < 200 || status >= 300) {
        fail(status === 401 || status === 403
          ? '该网页需要登录、授权或拒绝公开访问，无法获取公开元信息'
          : `公开网页请求失败（HTTP ${status}）`)
        response.destroy()
        return
      }
      /** Response media type validated as supported HTML before the body is read.
 * @type {string} */
      const contentType = response.headers['content-type'] ?? ''
      if (/^video\//i.test(contentType)) {
        succeed({
          location: null,
          contentType,
          body: Buffer.alloc(0),
        })
        response.destroy()
        return
      }
      if (!/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|\s*$)/i.test(contentType)) {
        fail('该网址不是支持的 HTML 网页，无法提取正文')
        response.destroy()
        return
      }
      /** Content encoding checked to reject compressed bodies that would bypass the raw-byte limit.
 * @type {string | undefined} */
      const encoding = response.headers['content-encoding']
      if (encoding && encoding.toLowerCase() !== 'identity') {
        fail('网页未提供请求的未压缩 HTML 内容，无法提取正文')
        response.destroy()
        return
      }
      /** Declared response length used to reject obviously oversized pages before accumulating chunks.
 * @type {number} */
      const declaredLength = Number(response.headers['content-length'])
      if (Number.isFinite(declaredLength) && declaredLength > MAX_BYTES) {
        fail('网页超过 3 MB 正文采集大小限制')
        response.destroy()
        return
      }
      /** Accepted HTML chunks retained only while the body remains within the byte limit.
 * @type {Buffer[]} */
      const chunks = []
      /** Accumulated HTML byte count enforcing the size cap independently of Content-Length.
 * @type {number} */
      let bytes = 0
      response.on('data', /** Accumulate response chunks only while the complete HTML body stays within the byte limit.
 * @param {Buffer<ArrayBufferLike>} chunk Incoming binary HTML chunk.
 * @returns {void} Appends an accepted chunk or aborts an oversized body.
 */
        (chunk) => {
          if (settled)
            return
          bytes += chunk.length
          if (bytes > MAX_BYTES) {
            fail('网页超过 3 MB 正文采集大小限制')
            response.destroy()
            return
          }
          chunks.push(chunk)
        })
      response.on('end', /** Complete the page response only after the full body stream ends.
 * @returns {void} Resolves the page with the concatenated bounded HTML bytes.
 */
        () => succeed({
          location: null,
          contentType,
          body: Buffer.concat(chunks, bytes),
        }))
      response.on('error', /** Reject a failed response stream without treating partial bytes as a saved article.
 * @returns {void} Settles the response-read failure.
 */
        () => fail('公开网页响应读取失败，请稍后重试'))
      response.on('aborted', /** Reject an aborted response instead of retaining incomplete article content.
 * @returns {void} Settles the unexpected-stream-abort failure.
 */
        () => fail('公开网页响应意外中断，请稍后重试'))
    })
    request.on('error', /** Translate socket and connection failures into a safe public-collection error.
 * @returns {void} Settles the connection failure without exposing internal network details.
 */
      () => fail('无法连接公开资源网站，请检查网络或网址'))
    request.end()
  }
  catch {
    fail('无法发起公开网页请求，请检查网址')
  }
  return promise
}

/** Resolve retained references without permitting executable or embedded-resource schemes.
 * @param {string|null} reference Original link or image reference.
 * @param {URL} source Final validated article address, independent of document base elements.
 * @param {boolean} [image] Whether only ordinary web image references are permitted.
 * @returns {string|null} Absolute safe reference, including any source fragment.
 */
function articleReference(reference, source, image = false) {
  if (!reference?.trim())
    return null
  try {
    /** Parsed reference never fetched by the collector.
     * @type {URL} */
    const target = new URL(reference, source)
    return (target.protocol === 'https:' || target.protocol === 'http:' || (!image && target.protocol === 'mailto:'))
      ? target.href
      : null
  }
  catch {
    return null
  }
}

/** Recover an explicitly declared code language without guessing from the source text.
 * @param {Element} element Code block or its code child.
 * @returns {string} Safe Markdown fence language, or an empty string when unspecified.
 */
function articleCodeLanguage(element) {
  for (/** Current code element or enclosing syntax-highlighter wrapper.
    * @type {Element|null} */
    let current = element; current; current = current.parentElement) {
    /** Explicit language supplied by common HTML code annotations.
     * @type {string} */
    const language = current.getAttribute('data-language')
      || current.getAttribute('data-lang')
      || current.className.match(/(?:^|\s)(?:language-|lang-|highlight-(?:source|text)-)(\S+)/)?.[1]
      || ''
    if (/^\w[\w.+#-]*$/.test(language))
      return language
  }
  return ''
}

/** Normalize DOM tables for structured GFM serialization, including headerless and ragged tables.
 * @param {Element} container Article extraction DOM.
 * @returns {void} Retains all cells and captions without inventing column labels.
 */
function prepareArticleTables(container) {
  container.querySelectorAll('table').forEach(/** Supply a single rectangular Markdown-compatible header section.
   * @param {HTMLTableElement} table Source table retained by Readability.
   * @returns {void} Normalizes table sections and whitespace for the maintained GFM converter.
   */ (table) => {
    /** Original direct table rows, excluding nested tables, in HTML table collection order.
     * @type {HTMLTableRowElement[]} */
      const rows = Array.from(table.querySelectorAll('tr')).filter(/** Select the direct rows included in an HTML table collection.
       * @param {HTMLTableRowElement} row Descendant candidate row.
       * @returns {boolean} Whether the row belongs to this table rather than a nested table.
       */ row =>
        row.parentElement === table
        || (row.parentElement?.parentElement === table && /^(?:THEAD|TBODY|TFOOT)$/.test(row.parentElement.tagName)),
      ).sort(/** Match standard HTML table collection order independently of section source order.
       * @param {HTMLTableRowElement} left First source row.
       * @param {HTMLTableRowElement} right Second source row.
       * @returns {number} Header-before-body-before-footer ordering.
       */ (left, right) => {
        /** Stable section priorities, preserving original row order within each group.
         * @type {Record<string,number>} */
        const order = { THEAD: 0, TABLE: 1, TBODY: 1, TFOOT: 2 }
        return order[left.parentElement.tagName] - order[right.parentElement.tagName]
      })
      if (!rows.length) {
        table.replaceWith(...table.childNodes)
        return
      }
      /** Maximum original column count, used to pad ragged rows without dropping values.
     * @type {number} */
      const width = Math.max(...rows.map(/** Count source row cells.
     * @param {HTMLTableRowElement} row Original table row.
     * @returns {number} Number of cells in this row.
     */ row => row.querySelectorAll(':scope > th, :scope > td').length,
      ))
      if (!width) {
        table.replaceWith(...table.childNodes)
        return
      }
      /** Whether the first source row actually declares headings.
     * @type {boolean} */
      const hasHeader = rows[0].parentElement?.tagName === 'THEAD'
        || Array.from(rows[0].querySelectorAll(':scope > th, :scope > td')).some(/** Recognize declared header cells rather than promoting ordinary data.
       * @param {HTMLTableCellElement} cell First-row source cell.
       * @returns {boolean} Whether the source calls this cell a heading.
       */ cell => cell.tagName === 'TH',
        )
      /** DOM document used to build safe table sections.
     * @type {Document} */
      const document = table.ownerDocument
      /** A single header section required by Markdown tables.
     * @type {HTMLTableSectionElement} */
      const head = document.createElement('thead')
      /** Body section preserving source row order.
     * @type {HTMLTableSectionElement} */
      const body = document.createElement('tbody')
      /** Original direct caption, never a nested table's caption.
       * @type {Element|undefined} */
      const originalCaption = Array.from(table.children).find(/** Exclude nested tables' captions.
       * @param {Element} child Direct table child.
       * @returns {boolean} Whether this is the table's own caption.
       */ child => child.tagName === 'CAPTION',
      )
      if (originalCaption) {
      /** Separate paragraph retaining the source table caption.
       * @type {HTMLParagraphElement} */
        const caption = document.createElement('p')
        caption.append(...originalCaption.childNodes)
        table.before(caption)
      }
      rows.forEach(/** Retain each source row with uniform cell tags and no inter-cell text nodes.
     * @param {HTMLTableRowElement} row Source row.
     * @param {number} index Original row position.
     * @returns {void} Moves cells into the normalized source table.
     */ (row, index) => {
          /** Whether this row is the one declared heading row.
       * @type {boolean} */
          const heading = hasHeader && index === 0
          /** Original cell nodes retained in their original order.
       * @type {HTMLTableCellElement[]} */
          const cells = Array.from(row.querySelectorAll(':scope > th, :scope > td'))
          row.replaceChildren()
          for (/** Current column position, including any empty padding cells.
        * @type {number} */
            let column = 0; column < width; column++) {
            /** Replacement cell preserving inline content rather than HTML tags.
         * @type {HTMLTableCellElement} */
            const cell = document.createElement(heading ? 'th' : 'td')
            if (cells[column])
              cell.append(...cells[column].childNodes)
            row.append(cell)
          }
          ;(heading ? head : body).append(row)
        },
      )
      if (!hasHeader) {
      /** Empty header represents absent source labels without relabeling the first data row.
       * @type {HTMLTableRowElement} */
        const header = document.createElement('tr')
        head.append(header)
        for (/** Blank header column matching the source table width.
        * @type {number} */
          let column = 0; column < width; column++)
          header.append(document.createElement('th'))
      }
      table.replaceChildren(head, body)
    },
  )
}

/** Normalize article links and retain image references without executable or automatic-load markup.
 * @param {Element} container Article extraction DOM.
 * @param {URL} source Final validated source address.
 * @returns {void} Keeps safe absolute destinations and visible labels before Readability mutates them.
 */
function prepareArticleReferences(container, source) {
  container.querySelectorAll('a').forEach(/** Normalize every retained link and disable unsafe schemes.
   * @param {HTMLAnchorElement} link Source link.
   * @returns {void} Resolves safe links and leaves unsafe link text readable.
   */ (link) => {
      if (!link.textContent?.trim() && !link.querySelector('img')) {
        link.remove()
        return
      }
      /** Safe source-relative destination, never requested during extraction.
     * @type {string|null} */
      const target = articleReference(link.getAttribute('href'), source)
      if (target)
        link.setAttribute('href', target)
      else
        link.removeAttribute('href')
    },
  )
  container.querySelectorAll('img').forEach(/** Retain images as clickable text, not automatically loaded media.
   * @param {HTMLImageElement} image Source image.
   * @returns {void} Keeps meaningful alt text and only safe web references.
   */ (image) => {
    /** Image label retained even when the original image URI is unsafe.
     * @type {string} */
      const label = image.getAttribute('alt') || '图片'
      /** Optional inert reference that becomes a normal Markdown link.
     * @type {string|null} */
      const target = articleReference(image.getAttribute('src'), source, true)
      if (!target || image.closest('a')) {
        image.replaceWith(image.ownerDocument.createTextNode(label))
        return
      }
      /** Ordinary link never causing an image request when Markdown is rendered.
     * @type {HTMLAnchorElement} */
      const link = image.ownerDocument.createElement('a')
      link.href = target
      link.textContent = label
      image.replaceWith(link)
    },
  )
}

/** Convert isolated article HTML to safe structured Markdown without fetching any referenced resource.
 * @param {HTMLDivElement} container Readability-selected article DOM.
 * @returns {string} Markdown preserving prose structure and literal fenced code whitespace.
 */
function articleMarkdown(container) {
  /** Maintained CommonMark serializer with GFM tables, task lists and strikethrough.
   * @type {TurndownService} */
  const converter = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    preformattedCode: true,
    /** Never use a plugin's raw-HTML fallback, even for malformed tables.
     * @param {string} content Converted child content.
     * @returns {string} Readable Markdown child content only.
     */
    keepReplacement(content) { return content },
  })
  // Use DOM queries rather than the GFM table plugin's browser-only rows/cells collections.
  // The aggregate gfm plugin also installs a code-wrapper rule with unsafe fixed-length fences.
  converter.use([strikethrough, taskListItems])
  converter.addRule('articleTableSections', {
    filter: ['thead', 'tbody', 'tfoot'],
    /** Retain converted rows without introducing section markup.
     * @param {string} content Converted table-section content.
     * @returns {string} Markdown rows.
     */
    replacement(content) { return content },
  })
  converter.addRule('articleTableRows', {
    filter: 'tr',
    /** Insert the GFM heading separator after the single normalized header row.
     * @param {string} content Converted row cells.
     * @param {HTMLElement} node Normalized table row.
     * @returns {string} Markdown row with any required heading separator.
     */
    replacement(content, node) {
      /** Exactly one separator per normalized column, including empty heading cells.
       * @type {string} */
      const border = node.parentElement?.tagName === 'THEAD'
        ? `\n| ${'--- | '.repeat(node.children.length).trimEnd()}`
        : ''
      return `\n${content}${border}`
    },
  })
  converter.addRule('articleTables', {
    filter: 'table',
    /** Serialize normalized rows without raw HTML or excess empty lines.
     * @param {string} content Converted table content.
     * @returns {string} Block-delimited GFM table.
     */
    replacement(content) { return `\n\n${content.replace('\n\n', '\n')}\n\n` },
  })
  converter.addRule('literalCodeBlocks', {
    filter: 'pre',
    /** Use literal DOM text, not escaped or whitespace-collapsed child Markdown.
     * @param {string} _content Unused converted children.
     * @param {HTMLElement} node Original preformatted source block.
     * @returns {string} A safely fenced block with its original text and explicit language.
     */
    replacement(_content, node) {
      /** Code child carrying the most specific language annotation.
       * @type {Element} */
      const code = node.querySelector('code') || node
      /** Literal original source, including tabs, indentation and trailing spaces.
       * @type {string} */
      const text = node.textContent || ''
      /** Fence longer than every backtick run, including indented closing-looking lines.
       * @type {string} */
      let fence = '```'
      for (/** Literal backtick run in the source, not Markdown syntax to escape.
        * @type {RegExpMatchArray} */
        const match of text.matchAll(/`+/g)) {
        if (match[0].length >= fence.length)
          fence = '`'.repeat(match[0].length + 1)
      }
      return `\n\n${fence}${articleCodeLanguage(code)}\n${text}${text.endsWith('\n')
        ? ''
        : '\n'}${fence}\n\n`
    },
  })
  converter.addRule('singleLineTableCells', {
    filter: ['th', 'td'],
    /** Keep literal pipes and multiline cells inside their original table column.
     * @param {string} content Converted inline cell Markdown.
     * @param {HTMLElement} node Source table cell.
     * @returns {string} GFM cell syntax without raw HTML line-break fallbacks.
     */
    replacement(content, node) {
      return `${node.previousElementSibling ? ' ' : '| '}${content.trim().replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|')} |`
    },
  })
  return converter.turndown(container)
}

/** Give a source heading group section semantics without losing its exclusion/visibility attributes.
 * @param {HTMLElement} wrapper Original heading wrapper or single-heading introduction.
 * @returns {HTMLElement} Replacement section containing the original children.
 */
function headingSection(wrapper) {
  /** Source-owned section uses the same script-disabled document.
   * @type {HTMLElement} */
  const section = wrapper.ownerDocument.createElement('section')
  for (/** Preserve filtering context instead of unwrapping navigation or hidden headings.
    * @type {Attr} */
    const attribute of wrapper.attributes)
    section.setAttribute(attribute.name, attribute.value)
  section.append(...wrapper.childNodes)
  wrapper.replaceWith(section)
  return section
}

/** Extract complete public article Markdown without scripts or hidden gated content.
 * @param {import('./shared.js').PageResponse} page Complete validated HTML response and content-type metadata.
 * @param {URL} url Final validated public URL after redirects.
 * @param {string|null} publicTitle Public metadata title, used only for exact leading-title deduplication.
 * @returns {{url:string,title:string,content:string}} Article title and structured readable Markdown from the final public URL.
 * @throws {Error} Rejects login walls, subscription walls, insufficient text, missing titles, and unreadable HTML.
 */
function readableArticle(page, url, publicTitle) {
  /** Detached standards-parsed DOM with no browser lifecycle, scripts, or resource loader.
 * @type {Document} */
  let document
  try {
    document = parsePageDocument(page.body, page.contentType)
  }
  catch {
    throw new Error('网页编码或 HTML 内容无法解析')
  }
  try {
    // Metadata uses a separate document, before this extraction pass mutates any nodes.
    /** Page title retained as a fallback and inspected for login-page indicators.
 * @type {string} */
    const originalTitle = document.title.trim()
    if (document.querySelector('input[type="password"]')
      && (/登录|登入|sign[ -]?in|log[ -]?in/i.test(originalTitle)
        || !document.querySelector('article, [itemprop="articleBody"]'))) {
      throw new Error('该网页是登录页面，无法留存公开正文')
    }
    // Do not turn hidden, subscriber-only content or scripted data into an apparent saved article.
    /** Original page text inspected for subscription and authentication requirements.
 * @type {string} */
    const visibleText = document.body?.textContent ?? ''
    if (WALL_MESSAGE.test(visibleText)
      && document.querySelector('[class*="paywall"], [id*="paywall"], [data-testid*="paywall"], input[type="password"]')) {
      throw new Error('该网页要求登录或订阅，无法留存完整公开正文')
    }
    document.querySelectorAll('script, style, noscript, template, iframe, canvas, svg, form, button, [role="button"], base, [hidden], [aria-hidden="true"], [style*="display:none"], [style*="display: none"]').forEach(/** Remove executable, hidden, gated-form, and UI controls before article extraction.
 * @param {Element} node Unsafe or non-readable element selected from the document.
 * @returns {void} Removes the selected element from the extraction document.
 */
      node => node.remove(),
    )
    prepareArticleReferences(document.body, url)
    prepareArticleTables(document.body)
    document.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach(/** Retain short heading/permalink groups that generic DIV cleanup mistakes for empty chrome.
     * @param {HTMLHeadingElement} heading Original semantic heading.
     * @returns {void} Makes only a pure heading wrapper semantic while preserving its filtering attributes.
     */ (heading) => {
      /** Neutral source wrapper, never an article/body or a container with independent prose.
       * @type {HTMLElement|null} */
        const wrapper = heading.parentElement
        if (wrapper?.tagName !== 'DIV' || wrapper.textContent?.trim() !== heading.textContent?.trim())
          return
        if (!Array.from(wrapper.children).every(/** Only empty permalink anchors may accompany the heading.
       * @param {Element} child Direct source child.
       * @returns {boolean} Whether no independent content would be reclassified.
       */ child => child === heading || (child.tagName === 'A' && !child.textContent?.trim()),
        )) {
          return
        }
        /** Short heading wrapper, retained even when its title has no following paragraph.
       * @type {HTMLElement} */
        const section = headingSection(wrapper)
        /** A single-heading introduction is still prose when it also contains linked project badges.
       * @type {HTMLElement|null} */
        const introduction = section.parentElement
        if (introduction?.tagName === 'DIV'
          && introduction.firstElementChild === section
          && introduction.querySelectorAll('h1, h2, h3, h4, h5, h6').length === 1
          && Array.from(introduction.children).some(/** Do not promote an otherwise empty structural container.
         * @param {Element} child Direct source block.
         * @returns {boolean} Whether this title introduces a nonempty prose paragraph.
         */ child => child.tagName === 'P' && !!child.textContent?.trim(),
          )) {
          headingSection(introduction)
        }
      },
    )
    document.querySelectorAll('pre').forEach(/** Retain explicit wrapper language even if Readability simplifies the wrapper.
     * @param {HTMLPreElement} block Original code block.
     * @returns {void} Copies an existing language annotation onto the block itself.
     */ (block) => {
      /** Original explicit language, never inferred from source code.
       * @type {string} */
        const language = articleCodeLanguage(block.querySelector('code') || block)
        if (language)
          block.setAttribute('data-language', language)
      },
    )
    /** Only exact duplicate document titles are redundant; shared technical words are not.
     * @type {string} */
    const metadataTitle = (publicTitle || originalTitle).replace(/\s+/g, ' ').trim()
    /** First semantic heading in the article, before any library heuristics run.
     * @type {Element|null} */
    const leadingHeading = (document.querySelector('article, [itemprop="articleBody"]') || document.body).querySelector('h1, h2, h3, h4, h5, h6')
    if (metadataTitle && leadingHeading?.tagName === 'H1' && leadingHeading.textContent?.replace(/\s+/g, ' ').trim() === metadataTitle)
      leadingHeading.remove()
    // Readability's ASCII-only title similarity can mistake a Chinese section containing "Pi" for the title.
    // Protect semantic levels through its heuristic pass, then restore only headings in the selected article.
    document.querySelectorAll('h1, h2').forEach(/** Preserve source heading identity without overriding private library methods.
     * @param {HTMLHeadingElement} heading Source top-level or second-level heading.
     * @returns {void} Temporarily protects the heading from title-removal heuristics.
     */ (heading) => {
      /** Neutral semantic heading accepted by the same article-selection pass.
       * @type {HTMLHeadingElement} */
        const protectedHeading = document.createElement('h3')
        for (/** Original heading attribute retained for normal article selection.
        * @type {Attr} */
          const attribute of heading.attributes)
          protectedHeading.setAttribute(attribute.name, attribute.value)
        protectedHeading.setAttribute('data-lazynote-source-heading', heading.tagName.toLowerCase())
        protectedHeading.append(...heading.childNodes)
        heading.replaceWith(protectedHeading)
      },
    )
    document.querySelectorAll('pre br').forEach(/** Preserve explicit line breaks inside preformatted source blocks.
     * @param {HTMLBRElement} lineBreak Source code line break.
     * @returns {void} Replaces the element with literal code whitespace before Readability.
     */ lineBreak => lineBreak.replaceWith('\n'),
    )
    /** Readability extraction accepted only when an actual article body is present.
 * @type {{ title: string | null | undefined; content: string | null | undefined; textContent: string | null | undefined; length: number | null | undefined; excerpt: string | null | undefined; byline: string | null | undefined; dir: string | null | undefined; siteName: string | null | undefined; lang: string | null | undefined; publishedTime: string | null | undefined; } | null} */
    const article = new Readability(document, { charThreshold: 80, maxElemsToParse: 60_000, keepClasses: true }).parse()
    if (!article?.content)
      throw new Error('网页未包含可读正文，可能需要登录或由脚本加载')
    /** Detached readable-article container retaining source structure for Markdown conversion.
 * @type {HTMLDivElement} */
    const container = document.createElement('div')
    container.innerHTML = article.content
    container.querySelectorAll('h3[data-lazynote-source-heading="h1"], h3[data-lazynote-source-heading="h2"]').forEach(/** Restore the original semantic level after readable-content selection.
     * @param {HTMLHeadingElement} heading Protected heading retained in the readable article.
     * @returns {void} Restores source hierarchy without reintroducing excluded navigation.
     */ (heading) => {
      /** Validated original level; no source-supplied arbitrary element names are created.
       * @type {HTMLHeadingElement} */
        const original = document.createElement(heading.getAttribute('data-lazynote-source-heading') === 'h1'
          ? 'h1'
          : 'h2')
        original.append(...heading.childNodes)
        heading.replaceWith(original)
      },
    )
    /** Visible article text checked before Markdown punctuation can inflate its length.
 * @type {string} */
    const content = (container.textContent ?? '').replace(/\s+/g, ' ').trim()
    if (WALL_MESSAGE.test(content))
      throw new Error('正文提示需要登录或订阅，无法留存完整公开正文')
    if (content.replace(/\s/g, '').length < 80) {
      throw new Error('网页可读正文过少，无法确认已获取文章内容')
    }
    /** Nonempty normalized article title returned with the retained public Markdown.
 * @type {string} */
    const title = (article.title || originalTitle).replace(/\s+/g, ' ').trim()
    return {
      url: url.href,
      title,
      content: articleMarkdown(container),
    }
  }
  catch (/** Extraction failure translated without disguising recognized login and incomplete-body errors.
 * @type {unknown} */
    error) {
    if (error instanceof Error && /^(?:该网页|网页|正文)/.test(error.message))
      throw error
    throw new Error('网页正文解析失败，无法确认已完整获取公开文章')
  }
}

/** Inspect bounded HTML metadata without allowing scripts, resource loads, or Readability mutations.
 * @param {import('./shared.js').PageResponse} page Complete response bytes.
 * @param {URL} url Validated final address.
 * @returns {import('./shared.js').CollectedResource} Truthful metadata and conservative resource classification.
 */
function inspectResource(page, url) {
  /** Metadata result populated only from the public response.
   * @type {import('./shared.js').CollectedResource} */
  const result = {
    url: url.href,
    resourceType: 'unknown',
    title: null,
    description: null,
    siteName: null,
    author: null,
    content: null,
    metadataError: null,
    collectionError: null,
  }
  if (/^video\//i.test(page.contentType)) {
    result.resourceType = 'video'
    result.metadataError = '视频媒体未提供网页标题元数据'
    return result
  }
  /** Separate inert document inspected before article extraction mutates its own DOM.
   * @type {Document} */
  const document = parsePageDocument(page.body, page.contentType)
  {
    /** Read one nonempty metadata field.
     * @param {string} selector Metadata selector.
     * @returns {string|null} Normalized response value, never a fabricated fallback.
     */
    function meta(selector) {
      return document.querySelector(selector)?.getAttribute('content')?.trim() || null
    }
    result.title = meta('meta[property="og:title"]') || document.title.trim() || null
    result.description = meta('meta[name="description"]') || meta('meta[property="og:description"]')
    result.siteName = meta('meta[property="og:site_name"]')
    result.author = meta('meta[name="author"]')
    /** Finite structured-data traversal budget independent of nested input size.
     * @type {number} */
    let budget = 1000
    /** Recognized schema types collected from finite JSON-LD objects.
     * @type {Set<string>} */
    const types = new Set()
    /** Visit bounded structured metadata without interpreting arbitrary script text.
     * @param {unknown} value Parsed JSON-LD value.
     * @param {number} depth Current nesting depth.
     * @returns {void} Records schema types and factual metadata.
     */
    function visit(value, depth) {
      if (--budget < 0 || depth > 12 || !value || typeof value !== 'object')
        return
      if (Array.isArray(value)) {
        for (/** Structured-data array member bounded by the traversal budget.
          * @type {unknown} */
          const item of value) {
          if (budget <= 0)
            break
          visit(item, depth + 1)
        }
        return
      }
      /** JSON object read without trusting its field types.
       * @type {Record<string,unknown>} */
      const object = /** @type {Record<string,unknown>} */ (value)
      for (/** Untrusted declared schema type, validated before classification.
        * @type {unknown} */
        const type of Array.isArray(object['@type'])
          ? object['@type']
          : [object['@type']]) {
        if (typeof type === 'string')
          types.add(type.replace(/^https?:\/\/schema\.org\//, '').toLowerCase())
      }
      if (!result.title && typeof object.headline === 'string')
        result.title = object.headline.trim() || null
      if (!result.description && typeof object.description === 'string')
        result.description = object.description.trim() || null
      if (!result.author && object.author && typeof object.author === 'object' && 'name' in object.author && typeof object.author.name === 'string')
        result.author = object.author.name.trim() || null
      // Publisher, author and embedded-media types do not describe the saved resource.
      for (/** Main-resource structured metadata, excluding embedded publisher and media.
        * @type {unknown} */
        const child of [object['@graph'], object.mainEntity]) {
        if (budget <= 0)
          break
        visit(child, depth + 1)
      }
    }
    for (/** Declarative metadata script parsed as data, never executed.
      * @type {Element} */
      const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      if (budget <= 0)
        break
      try {
        visit(JSON.parse(script.textContent || 'null'), 0)
      }
      catch {
        // Invalid publisher JSON-LD does not erase other public metadata.
      }
    }
    /** Publisher-declared Open Graph resource type.
     * @type {string} */
    const ogType = meta('meta[property="og:type"]')?.toLowerCase() || ''
    /** Semantic article container, never the whole navigation-heavy document.
     * @type {Element|null} */
    const article = document.querySelector('article, [itemprop="articleBody"]')
    /** Substantial paragraph text supporting semantic article classification.
     * @type {number} */
    const paragraphs = Array.from(article?.querySelectorAll('p') || []).reduce(/** Sum actual paragraph text.
     * @param {number} total Current character count.
     * @param {HTMLParagraphElement} paragraph Semantic paragraph.
     * @returns {number} Updated character count.
     */
      (total, paragraph) => total + (paragraph.textContent?.trim().length || 0),
      0,
    )
    /** Link text excluded from evidence for substantial article prose.
     * @type {number} */
    const linkedText = Array.from(article?.querySelectorAll('a') || []).reduce(/** Sum linked navigation text.
     * @param {number} total Current linked character count.
     * @param {HTMLAnchorElement} link Document link.
     * @returns {number} Updated linked character count.
     */
      (total, link) => total + (link.textContent?.trim().length || 0),
      0,
    )
    if (types.has('course') || types.has('educationalorganization')) {
      result.resourceType = 'course'
    }
    else if (types.has('softwareapplication') || types.has('webapplication') || types.has('product') || ogType === 'product') {
      result.resourceType = 'tool'
    }
    else if (types.has('article') || types.has('blogposting') || types.has('newsarticle') || ogType === 'article') {
      result.resourceType = 'article'
    }
    else if (types.has('videoobject') || ogType.startsWith('video')) {
      result.resourceType = 'video'
    }
    else if (paragraphs >= 160 && linkedText < paragraphs / 2) {
      result.resourceType = 'article'
    }
    else if (document.querySelectorAll('a').length >= 5 && /教程|课程|教學|課程|tutorial|curriculum|course/i.test(`${result.title || ''} ${result.description || ''}`)) {
      result.resourceType = 'course'
    }
    else if (document.querySelector('video')
      || (/(?:^|\.)youtu\.be$/.test(url.hostname) && url.pathname.length > 1)
      || (/(?:^|\.)(?:youtube\.com|vimeo\.com|bilibili\.com)$/.test(url.hostname) && /^\/(?:watch(?:\/|$)|video\/|shorts\/)|^\/\d+\/?$/.test(url.pathname))) {
      result.resourceType = 'video'
    }
    if (!result.title)
      result.metadataError = '网页未提供可识别的标题元数据'
    return result
  }
}

/** Collect public metadata and article-only body through bounded revalidated redirects.
 * @param {string} input Public resource URL.
 * @param {{resourceType?:import('./shared.js').ResourceType,metadataOnly?:boolean}} [options] Local type correction and optional metadata-only refresh.
 * @returns {Promise<import('./shared.js').CollectedResource>} Safe metadata, with independent body failure status.
 * @throws {Error} Rejects unsafe URL or private DNS and redirect destinations.
 */
export async function collectPublicResource(input, options = {}) {
  /** Explicit user-selected kind, if the archive was locally corrected.
   * @type {import('./shared.js').ResourceType|undefined} */
  const { resourceType } = options
  /** Shared DNS, request and redirect deadline.
   * @type {number} */
  const deadline = dayjs().valueOf() + TIMEOUT_MS
  /** Independently checked current destination.
   * @type {URL} */
  let url = checkedURL(input)
  /** Produce a truthful metadata failure without inventing a page title.
   * @param {unknown} error Recoverable network or response failure.
   * @returns {import('./shared.js').CollectedResource} Safely retained URL and explicit error.
   */
  function failed(error) {
    return {
      url: url.href,
      resourceType: resourceType || 'unknown',
      title: null,
      description: null,
      siteName: null,
      author: null,
      content: null,
      metadataError: error instanceof Error
        ? error.message
        : '公开网页元数据获取失败',
      collectionError: resourceType === 'article'
        ? '文章正文未获取'
        : null,
    }
  }
  for (/** Redirect traversal counter.
   * @type {number} */
    let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    /** Pinned public DNS destination.
     * @type {import('node:dns').LookupAddress} */
    let destination
    try {
      destination = await publicDestination(url, deadline)
    }
    catch (/** DNS or deadline failure distinguished from a forbidden destination.
      * @type {unknown} */
      error) {
      if (error instanceof Error && /本机|内网|保留地址/.test(error.message))
        throw error
      return failed(error)
    }
    /** Complete bounded response or redirect.
     * @type {import('./shared.js').PageResponse} */
    let page
    try {
      page = await fetchPage(url, destination, deadline)
    }
    catch (/** Recoverable response failure that cannot erase the bookmark URL.
      * @type {unknown} */
      error) {
      return failed(error)
    }
    if (page.location !== null) {
      url = checkedURL(page.location, url)
      if (redirects === MAX_REDIRECTS)
        return failed(new Error('公开网页重定向超过 5 次，已停止采集'))
      continue
    }
    /** Original metadata retained independently from extraction success.
     * @type {import('./shared.js').CollectedResource} */
    let resource
    try {
      resource = inspectResource(page, url)
    }
    catch (/** Metadata parse failure retained as an explicit partial result.
      * @type {unknown} */
      error) {
      return failed(error)
    }
    resource.resourceType = resourceType ?? resource.resourceType
    if (resource.resourceType === 'article' && !options.metadataOnly) {
      try {
        resource.content = readableArticle(page, url, resource.title).content
      }
      catch (/** Article extraction failure independent of saved metadata.
        * @type {unknown} */
        error) {
        resource.collectionError = error instanceof Error
          ? error.message
          : '公开正文提取失败'
      }
    }
    return resource
  }
  return failed(new Error('公开网页重定向次数过多'))
}
