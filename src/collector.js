import { Buffer } from 'node:buffer'
import { lookup } from 'node:dns/promises'
import { request as requestHttp } from 'node:http'

import { request as requestHttps } from 'node:https'
import { isIP } from 'node:net'
import { Readability } from '@mozilla/readability'
import dayjs from 'dayjs'
import { JSDOM, VirtualConsole } from 'jsdom'

/** Maximum uncompressed HTML body bytes accepted for a complete public article.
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
 * @param {string} input Absolute article URL or redirect location.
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
    throw new Error('正文网址无效，请使用公开 HTTP(S) 文章地址')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('仅支持不含用户名或密码的公开 HTTP(S) 文章地址')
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
    throw new Error('公开正文获取超时，请稍后重新整理')
  return milliseconds
}

/** Resolve public addresses once and reject private DNS answers.
 * @param {URL} url Validated public article URL.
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
    () => timeout.reject(new Error('公开正文域名解析超时')),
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
      ? '公开正文域名解析超时'
      : '无法解析公开正文域名')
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
 * @param {URL} url Validated article URL retained for Host and TLS verification.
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
  const timer = setTimeout(fail, remaining(deadline), '公开正文获取超时，请稍后重新整理')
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
          fail('公开正文重定向缺少目标地址')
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
        fail('网站仅返回部分正文，无法确认已获取完整公开文章')
        response.destroy()
        return
      }
      if (status < 200 || status >= 300) {
        fail(status === 401 || status === 403
          ? '该网页需要登录、授权或拒绝公开访问，无法留存正文'
          : `公开正文请求失败（HTTP ${status}）`)
        response.destroy()
        return
      }
      /** Response media type validated as supported HTML before the body is read.
 * @type {string} */
      const contentType = response.headers['content-type'] ?? ''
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
        () => fail('公开正文响应读取失败，请稍后重新整理'))
      response.on('aborted', /** Reject an aborted response instead of retaining incomplete article content.
 * @returns {void} Settles the unexpected-stream-abort failure.
 */
        () => fail('公开正文响应意外中断，请稍后重新整理'))
    })
    request.on('error', /** Translate socket and connection failures into a safe public-collection error.
 * @returns {void} Settles the connection failure without exposing internal network details.
 */
      () => fail('无法连接公开文章网站，请检查网络或网址'))
    request.end()
  }
  catch {
    fail('无法发起公开正文请求，请检查网址')
  }
  return promise
}

/** Extract complete public article text without scripts or hidden gated content.
 * @param {import('./shared.js').PageResponse} page Complete validated HTML response and content-type metadata.
 * @param {URL} url Final validated public URL after redirects.
 * @returns {import('./shared.js').CollectedArticle} Article title and normalized readable plain text from the final public URL.
 * @throws {Error} Rejects login walls, subscription walls, insufficient text, missing titles, and unreadable HTML.
 */
function readableArticle(page, url) {
  /** Script-disabled DOM whose window is always closed after readable-text extraction.
 * @type {JSDOM} */
  let dom
  try {
    // No runScripts or resources: neither scripts nor external resources are loaded.
    dom = new JSDOM(page.body, {
      url: url.href,
      contentType: page.contentType,
      virtualConsole: new VirtualConsole(),
    })
  }
  catch {
    throw new Error('网页编码或 HTML 内容无法解析')
  }
  try {
    /** HTML document inspected for login walls and cleaned before Readability runs.
 * @type {Document} */
    const document = dom.window.document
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
    document.querySelectorAll('script, style, noscript, template, iframe, canvas, svg, form, [hidden], [aria-hidden="true"], [style*="display:none"], [style*="display: none"]').forEach(/** Remove executable, hidden, gated-form, and nontext DOM elements before article extraction.
 * @param {Element} node Unsafe or non-readable element selected from the document.
 * @returns {void} Removes the selected element from the extraction document.
 */
      node => node.remove(),
    )
    /** Readability extraction accepted only when an actual article body is present.
 * @type {{ title: string | null | undefined; content: string | null | undefined; textContent: string | null | undefined; length: number | null | undefined; excerpt: string | null | undefined; byline: string | null | undefined; dir: string | null | undefined; siteName: string | null | undefined; lang: string | null | undefined; publishedTime: string | null | undefined; } | null} */
    const article = new Readability(document, { charThreshold: 80, maxElemsToParse: 60_000 }).parse()
    if (!article?.content)
      throw new Error('网页未包含可读正文，可能需要登录或由脚本加载')
    /** Detached readable-article container used to preserve line and paragraph boundaries in plain text.
 * @type {HTMLDivElement} */
    const container = document.createElement('div')
    container.innerHTML = article.content
    container.querySelectorAll('br').forEach(/** Preserve HTML line breaks in the extracted plain-text article.
 * @param {HTMLBRElement} node Line-break element in the readable article container.
 * @returns {void} Replaces the break element with a newline text node.
 */
      node => node.replaceWith('\n'),
    )
    container.querySelectorAll('p, div, section, article, h1, h2, h3, h4, h5, h6, li, blockquote, pre, tr').forEach(/** Preserve paragraph and block boundaries in the extracted plain-text article.
 * @param {Element} node Readable block element in the article container.
 * @returns {void} Appends a paragraph separator before plain-text normalization.
 */
      node => node.append('\n\n'),
    )
    /** Normalized visible article text rejected when gated, incomplete, or too short.
 * @type {string} */
    const content = (container.textContent ?? '').replace(/\r\n?/g, '\n').replace(/[\t\f\v \u00A0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    if (WALL_MESSAGE.test(content))
      throw new Error('正文提示需要登录或订阅，无法留存完整公开正文')
    if (content.replace(/\s/g, '').length < 80) {
      throw new Error('网页可读正文过少，无法确认已获取文章内容')
    }
    /** Nonempty normalized article title returned with the retained public text.
 * @type {string} */
    const title = (article.title || originalTitle).replace(/\s+/g, ' ').trim()
    if (!title)
      throw new Error('网页没有可识别的文章标题，无法留存正文')
    return { url: url.href, title, content }
  }
  catch (/** Extraction failure translated without disguising recognized login and incomplete-body errors.
 * @type {unknown} */
    error) {
    if (error instanceof Error && /^(?:该网页|网页|正文)/.test(error.message))
      throw error
    throw new Error('网页正文解析失败，无法确认已完整获取公开文章')
  }
  finally {
    dom.window.close()
  }
}

/** Collect a public article through bounded, revalidated redirects.
 * @param {string} input User-provided public article URL found in source Markdown.
 * @returns {Promise<import('./shared.js').CollectedArticle>} Complete readable article from a bounded, public-only redirect chain.
 * @throws {Error} Rejects forbidden URLs or addresses, excessive redirects, network failures, and nonpublic or unreadable content.
 */
export async function collectPublicArticle(input) {
  /** Absolute deadline shared by the entire public-only redirect chain.
 * @type {number} */
  const deadline = dayjs().valueOf() + TIMEOUT_MS
  /** Current validated article URL, replaced only with independently validated redirect targets.
 * @type {URL} */
  let url = checkedURL(input)
  for (/** Redirect count enforcing the bounded traversal policy.
 * @type {number} */
    let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    /** Public DNS answer pinned for this hop so connection-time DNS cannot change the destination.
 * @type {import('node:dns').LookupAddress} */
    const destination = await publicDestination(url, deadline)
    /** Complete bounded hop response deciding whether to revalidate a redirect or extract the article.
 * @type {import('./shared.js').PageResponse} */
    const page = await fetchPage(url, destination, deadline)
    if (page.location !== null) {
      if (redirects === MAX_REDIRECTS)
        throw new Error('公开正文重定向超过 5 次，已停止采集')
      url = checkedURL(page.location, url)
      continue
    }
    return readableArticle(page, url)
  }
  throw new Error('公开正文重定向次数过多')
}
