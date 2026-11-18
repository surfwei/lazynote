import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import MarkdownIt from 'markdown-it'
import { beforeEach, expect, test, vi } from 'vitest'
import { collectPublicResource } from '../src/collector.js'
import { parseHTML, parsePageDocument } from '../src/html.js'

/** Pinned DNS and HTTP transport seams, never making live network requests.
 * @type {{lookup:ReturnType<typeof vi.fn>,request:ReturnType<typeof vi.fn>}} */
const transport = vi.hoisted(/** Create transport mocks before module evaluation.
 * @returns {{lookup:ReturnType<typeof vi.fn>,request:ReturnType<typeof vi.fn>}} Mock functions.
 */ () => ({
    lookup: vi.fn(),
    request: vi.fn(),
  }),
)
vi.mock('node:dns/promises', /** Supply controlled public DNS answers.
 * @returns {{lookup:ReturnType<typeof vi.fn>}} Mock DNS module.
 */ () => ({ lookup: transport.lookup }))
vi.mock('node:http', /** Supply controlled HTTP response streams.
 * @returns {{request:ReturnType<typeof vi.fn>}} Mock HTTP module.
 */ () => ({ request: transport.request }))
vi.mock('node:https', /** Supply controlled HTTPS response streams.
 * @returns {{request:ReturnType<typeof vi.fn>}} Mock HTTPS module.
 */ () => ({ request: transport.request }))

beforeEach(/** Reset each test to a known public DNS destination.
 * @returns {void} Clears transport history.
 */ () => {
    transport.lookup.mockReset().mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ])
    transport.request.mockReset()
  },
)

/** Queue one response at the actual collector HTTP seam.
 * @param {string|Buffer} html Public HTML or media bytes.
 * @param {Record<string,string>} headers Response headers.
 * @param {number} status HTTP status.
 * @returns {Readable} Response stream for assertions.
 */
function respond(html, headers = { 'content-type': 'text/html; charset=utf-8' }, status = 200) {
  /** Controlled response stream carrying Node HTTP response properties.
   * @type {Readable & {headers:Record<string,string>,statusCode:number}} */
  const response = Object.assign(Readable.from([
    Buffer.from(html),
  ]), { headers, statusCode: status })
  transport.request.mockImplementationOnce(/** Return a request emitting the queued response when ended.
   * @param {URL} _url Checked request URL.
   * @param {unknown} _options Pinned request options.
   * @param {(response:Readable)=>void} callback Collector response callback.
   * @returns {EventEmitter & {end:()=>void,destroy:()=>void}} Minimal HTTP request seam.
   */ (_url, _options, callback) => Object.assign(new EventEmitter(), {
    /** Deliver response only after request setup.
     * @returns {void} Invokes the response callback.
     */
      end() { callback(response) },
      /** Destroy a mocked request without network activity.
     * @returns {void} No external resources exist.
     */
      destroy() {},
    }),
  )
  return response
}

test.each([
  'file:///etc/passwd',
  'http://2130706433/private',
  'http://[::ffff:127.0.0.1]/private',
  'https://user:password@example.org/article',
])('rejects unsafe URL %s', /** Ensure security failures remain hard errors.
 * @param {string} url Unsafe candidate.
 * @returns {Promise<void>} Asserts rejection without transport access.
 */ async (url) => {
    await expect(collectPublicResource(url)).rejects.toBeInstanceOf(Error)
    expect(transport.request).not.toHaveBeenCalled()
  })

test.each([
  ['course', '<title>教程目录</title><nav><a>一</a><a>二</a><a>三</a><a>四</a><a>五</a></nav>'],
  ['tool', '<title>Editor</title><script type="application/ld+json">{"@type":"SoftwareApplication"}</script>'],
  ['video', '<title>Watch</title><meta property="og:type" content="video.other"><video src="movie.mp4"></video>'],
  ['unknown', `<title>Homepage</title><main>${'Navigation landing content. '.repeat(100)}</main>`],
])('retains %s metadata without article extraction', /** Classify metadata-only responses without requiring article prose.
 * @param {string} type Expected resource kind.
 * @param {string} html Response HTML.
 * @returns {Promise<void>} Asserts metadata-only completion and no child requests.
 */ async (type, html) => {
    respond(html)
    /** Metadata-only resource returned through the HTTP seam.
   * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/resource')
    expect(result.resourceType).toBe(type)
    expect(result.title).toBeTruthy()
    expect(result.content).toBeNull()
    expect(result.collectionError).toBeNull()
    expect(transport.request).toHaveBeenCalledTimes(1)
  })

test('extracts actual article body and original metadata', /** Preserve metadata before Readability mutates the extraction DOM.
 * @returns {Promise<void>} Asserts complete public article retention.
 */ async () => {
    respond(`<title>Original</title><meta property="og:title" content="Public title"><meta name="description" content="Summary"><meta name="author" content="Writer"><meta property="og:site_name" content="Publisher"><meta property="og:type" content="article"><article><h1>Public title</h1><p>${'公开文章中的完整内容，包含可独立阅读的说明和细节。'.repeat(30)}</p></article>`)
    /** Public article with independently retained metadata.
   * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/article')
    expect(result).toMatchObject({
      resourceType: 'article',
      title: 'Public title',
      description: 'Summary',
      author: 'Writer',
      siteName: 'Publisher',
      metadataError: null,
      collectionError: null,
    })
    expect(result.content).toContain('公开文章')
  })

test.each([
  '<article><p>Short.</p></article>',
  '<article><p>Subscribe to continue</p><div class="paywall">Subscribers only</div></article>',
  '<input type="password"><p>Sign in to read</p>',
])('retains article identity on incomplete body', /** Keep declared article metadata despite body-stage failure.
 * @param {string} body Short or gated article markup.
 * @returns {Promise<void>} Asserts separate collection failure.
 */ async (body) => {
    respond(`<title>Article</title><meta property="og:type" content="article">${body}`)
    expect(await collectPublicResource('https://public.org/article')).toMatchObject({
      resourceType: 'article',
      title: 'Article',
      content: null,
      metadataError: null,
      collectionError: expect.any(String),
    })
  })

test('destroys direct video response without reading its body', /** Avoid downloading media while retaining its resource classification.
 * @returns {Promise<void>} Asserts no stream data consumer is attached.
 */ async () => {
  /** Unread video stream whose lifecycle proves media is not downloaded.
   * @type {Readable} */
    const response = respond('video bytes', { 'content-type': 'video/mp4', 'content-length': '900000000' })
    /** Video bookmark without fabricated page metadata.
   * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/movie.mp4')
    expect(result).toMatchObject({ resourceType: 'video', title: null, content: null })
    expect(response.destroyed).toBe(true)
    expect(response.listenerCount('data')).toBe(0)
  })

test.each([403, 500])('retains truthful URL after HTTP %s', /** Public response failures do not discard bookmarks or fabricate metadata.
 * @param {number} status Failure response status.
 * @returns {Promise<void>} Asserts explicit metadata failure.
 */ async (status) => {
    respond('', { 'content-type': 'text/html' }, status)
    expect(await collectPublicResource('https://public.org/missing')).toMatchObject({
      url: 'https://public.org/missing',
      title: null,
      description: null,
      content: null,
      metadataError: expect.any(String),
    })
  })

test('rejects private redirect targets before issuing another request', /** Revalidate every redirect instead of swallowing security failures.
 * @returns {Promise<void>} Asserts private redirect rejection.
 */ async () => {
    respond('', { location: 'http://127.0.0.1/private' }, 302)
    await expect(collectPublicResource('https://public.org/start')).rejects.toBeInstanceOf(Error)
    expect(transport.request).toHaveBeenCalledTimes(1)
  })

test('rejects hostnames with any private DNS answer', /** Never pin a public address from a mixed public-private answer set.
 * @returns {Promise<void>} Asserts DNS security rejection.
 */ async () => {
    transport.lookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ])
    await expect(collectPublicResource('https://public.org/start')).rejects.toBeInstanceOf(Error)
    expect(transport.request).not.toHaveBeenCalled()
  })

test('retains unsupported response URL without reading bytes', /** Unsupported non-HTML metadata is a persisted failure, not an exception.
 * @returns {Promise<void>} Asserts explicit failure and no body consumption.
 */ async () => {
  /** Unsupported media stream closed before consuming payload bytes.
   * @type {Readable} */
    const response = respond('opaque bytes', { 'content-type': 'application/pdf' })
    expect(await collectPublicResource('https://public.org/file')).toMatchObject({
      resourceType: 'unknown',
      title: null,
      metadataError: expect.any(String),
    })
    expect(response.listenerCount('data')).toBe(0)
    expect(response.destroyed).toBe(true)
  })

test('does not invent missing metadata titles', /** Missing factual metadata remains null with an explicit status.
 * @returns {Promise<void>} Asserts unknown pages do not acquire hostname display titles.
 */ async () => {
    respond('<main>Unclassified public page</main>')
    expect(await collectPublicResource('https://public.org/')).toMatchObject({
      resourceType: 'unknown',
      title: null,
      metadataError: expect.any(String),
      content: null,
    })
  })

test('semantic navigation containers are not articles despite their length', /** Link directories must not pass the substantial-prose article rule.
 * @returns {Promise<void>} Asserts no article body is retained.
 */ async () => {
    respond(`<title>Links</title><article><p>${'<a href=\"/next\">Navigation destination with a long label</a>'.repeat(100)}</p></article>`)
    expect(await collectPublicResource('https://public.org/')).toMatchObject({ resourceType: 'unknown', content: null, collectionError: null })
  })

test('publisher schema does not override article identity', /** Nested organization and embedded-media metadata do not classify the resource.
 * @returns {Promise<void>} Asserts root article schema is respected.
 */ async () => {
    respond('<title>Article</title><script type=\"application/ld+json\">{\"@type\":\"Article\",\"publisher\":{\"@type\":\"EducationalOrganization\"},\"video\":{\"@type\":\"VideoObject\"}}</script><article>Short.</article>')
    expect(await collectPublicResource('https://public.org/article')).toMatchObject({
      resourceType: 'article',
      collectionError: expect.any(String),
    })
  })

test('local article correction enables body collection for an unclassified page', /** Honor user type corrections before deciding whether readable content is needed.
 * @returns {Promise<void>} Asserts actual public text is retained after the correction.
 */ async () => {
    respond(`<title>Public notes</title><main><h1>Public notes</h1><p>${'这段公开说明提供完整的技术内容和可阅读的具体步骤。'.repeat(30)}</p></main>`)
    /** Corrected resource with its independently extracted article body.
   * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/notes', { resourceType: 'article' })
    expect(result).toMatchObject({ resourceType: 'article', collectionError: null })
    expect(result.content).toContain('具体步骤')
  })

test('local course correction does not require the declared article body', /** Directory overrides must not inherit article-body failures.
 * @returns {Promise<void>} Asserts the bookmark remains intentionally metadata-only.
 */ async () => {
    respond('<title>Course index</title><meta property="og:type" content="article"><article>Short.</article>')
    expect(await collectPublicResource('https://public.org/course', { resourceType: 'course' })).toMatchObject({ resourceType: 'course', content: null, collectionError: null })
  })

test('metadata refresh does not invalidate an already saved article body', /** A metadata-only refresh must not turn a currently gated body into a new body failure.
 * @returns {Promise<void>} Asserts title retrieval without extraction errors.
 */ async () => {
    respond('<title>New public title</title><meta property="og:type" content="article"><div class="paywall">Subscribe to continue</div>')
    expect(await collectPublicResource('https://public.org/article', { metadataOnly: true })).toMatchObject({
      resourceType: 'article',
      title: 'New public title',
      content: null,
      collectionError: null,
    })
  })

test('an article with embedded video still retains its public text', /** Embedded media must not replace the destination article identity.
 * @returns {Promise<void>} Asserts article capture rather than a video-only bookmark.
 */ async () => {
    respond(`<title>Article with a demonstration</title><meta property="og:type" content="article"><article><p>${'这篇文章使用一段演示视频补充文字说明，文章正文仍然需要独立保存。'.repeat(20)}</p><video src="/demo.mp4"></video></article>`)
    /** Collected article whose embedded video remains an unfetched reference.
   * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/article')
    expect(result.resourceType).toBe('article')
    expect(result.content).toContain('文章正文仍然需要独立保存')
    expect(transport.request).toHaveBeenCalledTimes(1)
  })

test('retains readable article structure instead of flattening it into text', /** Saved Markdown must retain the structures readers need to understand technical articles.
 * @returns {Promise<void>} Asserts heading, links, list semantics and exact code indentation through the public collector.
 */ async () => {
    respond(`<title>结构化文章</title><meta property="og:type" content="article"><article>
      <p>这是一篇介绍如何安装、配置并验证工具的公开文章。文字和代码需要同时保留，不能把章节、步骤和参数表格压成普通段落。</p>
      <h2>安装与配置</h2>
      <p>先阅读<a href="/docs/start">官方文档</a>，再设置 <code>API_KEY</code>。</p>
      <ol start="3"><li>安装依赖<ul><li>使用 Bun</li></ul></li><li>启动服务</li></ol>
      <blockquote><p>密钥只保存在本地。</p></blockquote>
      <pre><code class="language-js">function setup() {
  return {
    enabled: true,
  }
}</code></pre>
      <table><thead><tr><th>参数</th><th>含义</th></tr></thead><tbody><tr><td>port</td><td>本机端口</td></tr></tbody></table>
    </article>`)
    /** Markdown whose structural markers survive persistence and ordinary Markdown readers.
     * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/articles/setup')
    /** Ordinary Markdown readers must recover the source's semantic structures.
     * @type {Document} */
    const document = parseHTML(new MarkdownIt({ html: false }).render(result.content || ''))
    expect(document.querySelector('h2')?.textContent).toBe('安装与配置')
    expect(document.querySelector('a')?.href).toBe('https://public.org/docs/start')
    expect(document.querySelector('p code')?.textContent).toBe('API_KEY')
    expect(Number(document.querySelector('ol')?.getAttribute('start'))).toBe(3)
    expect(document.querySelector('ol li ul li')?.textContent).toBe('使用 Bun')
    expect(document.querySelector('blockquote')?.textContent.trim()).toBe('密钥只保存在本地。')
    expect(document.querySelector('pre code')?.className).toBe('language-js')
    expect(document.querySelector('pre code')?.textContent).toBe('function setup() {\n  return {\n    enabled: true,\n  }\n}\n')
    expect(Array.from(document.querySelectorAll('th')).map(/** Read the original table header cells in document order.
     * @param {HTMLTableCellElement} cell Saved header cell.
     * @returns {string|null} Its literal visible label.
     */ cell => cell.textContent,
    )).toEqual(['参数', '含义'])
    expect(Array.from(document.querySelectorAll('td')).map(/** Read the retained row without flattening its column relationship.
     * @param {HTMLTableCellElement} cell Saved body cell.
     * @returns {string|null} Its literal visible value.
     */ cell => cell.textContent,
    )).toEqual(['port', '本机端口'])
  })

test('retains literal fenced code with nested backticks and explicit wrapper languages', /** Markdown readers must recover original code rather than prematurely closing a fixed-length fence.
 * @returns {Promise<void>} Asserts literal whitespace, language annotations and toolbar removal through the public collector.
 */ async () => {
    /** Original code with indented fence-looking text, tabs and significant trailing whitespace.
     * @type {string} */
    const source = 'const snippet = `sample`\n  ````\n\tconst value = "<tag>"  \n\n'
    respond(`<title>Code notes and exact whitespace</title><meta property="og:type" content="article"><article>
      <p>${'公开技术说明需要完整保留代码、标点和缩进，复制命令的说明仍是正文。'.repeat(8)}</p>
      <h1>Literal top level</h1><h3>Literal examples</h3><p><strong>Important</strong> and <em>literal</em>.</p>
      <div class="highlight-source-js"><button>Copy toolbar label</button><pre><code>${source.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code></pre></div>
      <pre data-language="python"><code>if ready:\n\tprint("ok")  </code></pre>
    </article>`)
    /** Saved structured article returned without live HTTP or AI calls.
     * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/code')
    /** Ordinary consumer rendering safe Markdown with no raw HTML support.
     * @type {Document} */
    const document = parseHTML(new MarkdownIt({ html: false }).render(result.content || ''))
    expect(result.collectionError).toBeNull()
    expect(result.content).not.toContain('Copy toolbar label')
    expect(result.content).toContain('复制命令的说明仍是正文')
    expect(document.querySelector('h1')?.textContent).toBe('Literal top level')
    expect(document.querySelector('h3')?.textContent).toBe('Literal examples')
    expect(document.querySelector('strong')?.textContent).toBe('Important')
    expect(document.querySelector('em')?.textContent).toBe('literal')
    expect(document.querySelector('code.language-js')?.textContent).toBe(source)
    expect(document.querySelector('code.language-python')?.textContent).toBe('if ready:\n\tprint("ok")  \n')
    expect(transport.request).toHaveBeenCalledTimes(1)
  })

test('resolves inert article references against the final URL and discards unsafe schemes', /** Retained links and image labels must not execute scripts or request image resources.
 * @returns {Promise<void>} Asserts absolute source links, disabled unsafe destinations and image-free consumer HTML.
 */ async () => {
    respond('', { location: '/articles/final' }, 302)
    respond(`<title>References</title><base href="https://untrusted.org/"><meta property="og:type" content="article"><article>
      <p>${'公开文章中的链接应指向原始来源，图片仅保留说明和可手动打开的引用，不能自动请求外部服务。'.repeat(10)}</p>
      <p><a href="../guide?q=1#intro">Guide</a>, <a href="#details">Details</a>,
      <a href="mailto:author@example.org">Email</a>,
      <a href="javascript:alert(1)">Unsafe script label</a>,
      <a href="data:text/html,unsafe">Unsafe data label</a>,
      <a href="file:///etc/passwd">Unsafe local label</a>.</p>
      <p><img src="/images/diagram.png" alt="Architecture diagram">
      <img src="data:image/svg+xml,unsafe" alt="Unsafe image label">
      <img src="javascript:alert(1)" alt="Script image label"></p>
    </article>`)
    /** Article containing only safe, never automatically fetched references.
     * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/start')
    /** Consumer DOM created with the same raw-HTML restriction as the saved-article reader.
     * @type {Document} */
    const document = parseHTML(new MarkdownIt({ html: false }).render(result.content || ''))
    expect(result.collectionError).toBeNull()
    expect(result.url).toBe('https://public.org/articles/final')
    expect(Array.from(document.querySelectorAll('a')).map(/** Inspect destinations without following them.
     * @param {HTMLAnchorElement} link Rendered source reference.
     * @returns {string} Absolute inert destination.
     */ link => link.href,
    )).toEqual([
      'https://public.org/guide?q=1#intro',
      'https://public.org/articles/final#details',
      'mailto:author@example.org',
      'https://public.org/images/diagram.png',
    ])
    expect(document.querySelector('img, script, iframe')).toBeNull()
    expect(document.body.textContent).toContain('Unsafe script label')
    expect(document.body.textContent).toContain('Unsafe data label')
    expect(document.body.textContent).toContain('Unsafe local label')
    expect(document.body.textContent).toContain('Unsafe image label')
    expect(document.body.textContent).toContain('Script image label')
    expect(transport.lookup).toHaveBeenCalledTimes(2)
    expect(transport.request).toHaveBeenCalledTimes(2)
  })

test('retains headerless tables with pipes, captions and multiline cells without raw HTML', /** Tables without declared headings still need readable columns rather than an HTML fallback.
 * @returns {Promise<void>} Asserts every original data cell survives an ordinary Markdown consumer.
 */ async () => {
    respond(`<title>Table notes</title><meta property="og:type" content="article"><article>
      <p>${'这份公开说明通过表格展示选项与行为，各列内容需要保持关联，第一行数据不能被错误用作列名。'.repeat(8)}</p>
      <table>
        <caption>Original options</caption>
        <tbody>
          <tr><td>left | right</td><td><code>a|b</code></td></tr>
          <tr><td>first<br>second</td><td><strong>enabled</strong></td></tr>
          <tr><td>last row</td></tr>
        </tbody>
      </table>
    </article>`)
    /** Retained table Markdown, not serialized source HTML.
     * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/tables')
    /** Independent Markdown consumer that would display raw table tags as ugly literal text.
     * @type {Document} */
    const document = parseHTML(new MarkdownIt({ html: false }).render(result.content || ''))
    expect(result.collectionError).toBeNull()
    expect(result.content).not.toMatch(/<\/?(?:table|thead|tbody|tr|td|th|br)\b/i)
    expect(document.body.textContent).toContain('Original options')
    expect(Array.from(document.querySelectorAll('td')).map(/** Read all source data in row-major order.
     * @param {HTMLTableCellElement} cell Rendered original data or empty padding cell.
     * @returns {string} Visible cell value.
     */ cell => cell.textContent || '',
    )).toEqual([
      'left | right',
      'a|b',
      'first second',
      'enabled',
      'last row',
      '',
    ])
    expect(document.querySelector('td code')?.textContent).toBe('a|b')
    expect(document.querySelector('td strong')?.textContent).toBe('enabled')
    expect(transport.request).toHaveBeenCalledTimes(1)
  })

test('does not count Markdown punctuation or destinations as visible article length', /** A short source cannot become a complete article merely because conversion adds long syntax.
 * @returns {Promise<void>} Asserts the minimum public-text guard is applied before Markdown conversion.
 */ async () => {
    respond(`<title>Short article</title><meta property="og:type" content="article"><article><h2>Short</h2><p>Read <a href="/${'long-destination/'.repeat(30)}">this</a>.</p></article>`)
    expect(await collectPublicResource('https://public.org/short')).toMatchObject({
      resourceType: 'article',
      title: 'Short article',
      content: null,
      metadataError: null,
      collectionError: expect.any(String),
    })
    expect(transport.request).toHaveBeenCalledTimes(1)
  })

test('does not confuse a Chinese section heading with an article title sharing one technical name', /** ASCII title similarity must not delete a distinct semantic section.
 * @returns {Promise<void>} Asserts all original section levels survive extraction.
 */ async () => {
    respond(`<title>Pi Agent 工程手册</title><meta property="og:type" content="article"><article>
      <h2>一、开场</h2><p>文章先介绍工程背景、配置目标以及目录中各个文件的用途，随后逐项说明如何安装和维护服务。</p>
      <h2>二、Pi 是什么：一张图看懂</h2><p>这一节与文章总标题不是同一句话。技术名相同不代表标题重复，不能删除整个章节的结构信息。</p>
      <h1>配置章节</h1><p>完整的配置说明还包含服务启动、参数检查和故障恢复步骤，供读者在离线收藏中逐项查阅。</p>
    </article>`)
    /** Publicly collected Markdown containing independently named sections.
     * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/pi-guide')
    /** Read the saved format through an ordinary Markdown renderer.
     * @type {Document} */
    const document = parseHTML(new MarkdownIt({ html: false }).render(result.content || ''))
    expect(Array.from(document.querySelectorAll('h2')).map(/** Read retained section labels without relying on generated Markdown punctuation.
     * @param {HTMLHeadingElement} heading Original second-level section.
     * @returns {string|null} Literal section label.
     */ heading => heading.textContent,
    )).toEqual(['一、开场', '二、Pi 是什么：一张图看懂'])
    expect(document.querySelector('h1')?.textContent).toBe('配置章节')
  })

test('omits only an exact leading article-title heading without removing distinct sections', /** Metadata already supplies the document title while body sections still carry meaning.
 * @returns {Promise<void>} Prevents duplicate titles without fuzzy technical-name matching.
 */ async () => {
    respond(`<title>Pi Agent 工程手册</title><meta property="og:type" content="article"><article>
      <h1>Pi Agent 工程手册</h1>
      <h2>Pi 的配置方法</h2>
      <p>这篇文章的开头使用了与页面元信息完全一致的标题，收藏后不应再重复显示一遍。下面的配置方法是独立章节，虽然包含相同的技术名称，也必须保留其标题层级和具体说明。</p>
    </article>`)
    /** Saved article with a metadata title separate from the readable body.
     * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/pi-configuration')
    /** Rendered body whose only removed heading duplicates the metadata title exactly.
     * @type {Document} */
    const document = parseHTML(new MarkdownIt({ html: false }).render(result.content || ''))
    expect(result.title).toBe('Pi Agent 工程手册')
    expect(document.querySelector('h1')).toBeNull()
    expect(document.querySelector('h2')?.textContent).toBe('Pi 的配置方法')
  })

test('retains wrapped README section headings and the introductory paragraph', /** Permalink wrappers must not erase the document outline during article selection.
 * @returns {Promise<void>} Preserves source section labels alongside code and prose.
 */ async () => {
    respond(`<title>Project repository</title><meta property="og:type" content="article"><article class="markdown-body entry-content container-lg">
      <div align="center">
      <div class="markdown-heading" dir="auto"><h1 tabindex="-1" class="heading-element" dir="auto">Project handbook</h1><a class="anchor" aria-label="Permalink: Project handbook" href="#project-handbook"><svg aria-hidden="true"></svg></a></div>
      <p>This project provides a complete local configuration. The introduction explains its purpose and supported environments before the installation instructions.</p>
      <p><a href="/build"><img src="/build.svg" alt="Continuous integration build status"></a><a href="/release"><img src="/release.svg" alt="Latest downloadable release version"></a><a href="/license"><img src="/license.svg" alt="Open source license information"></a><a href="/downloads"><img src="/downloads.svg" alt="Total package downloads this month"></a><a href="/coverage"><img src="/coverage.svg" alt="Automated test coverage percentage"></a><a href="/docs"><img src="/docs.svg" alt="Project documentation and user guide"></a></p>
      </div>
      <div class="markdown-heading" dir="auto"><h2 tabindex="-1" class="heading-element" dir="auto">Install</h2><a class="anchor" aria-label="Permalink: Install" href="#install"><svg aria-hidden="true"></svg></a></div>
      <p>Install the required dependencies and keep the configuration in the user's content directory. Existing files remain intact until an explicit operation completes.</p>
      <pre><code class="language-shell">tool install</code></pre>
      <div class="markdown-heading" dir="auto"><h2 tabindex="-1" class="heading-element" dir="auto">Usage</h2><a class="anchor" aria-label="Permalink: Usage" href="#usage"><svg aria-hidden="true"></svg></a></div>
      <p>Run the tool in the selected workspace. Check its output and preserve local notes before replacing any generated content.</p>
    </article><div class="sidebar"><div class="markdown-heading"><h2>Sponsored resources</h2><a href="#sponsor"><svg></svg></a></div><p>This navigation area contains promotional recommendations and repeated unrelated links. It is not part of the handbook or any installation instructions.</p></div>`)
    /** Extracted body whose original document outline remains readable.
     * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/project')
    /** Ordinary Markdown rendering provides the consumer-visible structural assertion.
     * @type {Document} */
    const document = parseHTML(new MarkdownIt({ html: false }).render(result.content || ''))
    expect(document.querySelector('h1')?.textContent).toBe('Project handbook')
    expect(Array.from(document.querySelectorAll('h2')).map(/** Read source section labels in order.
     * @param {HTMLHeadingElement} heading Retained section heading.
     * @returns {string|null} Literal section label.
     */ heading => heading.textContent,
    )).toEqual(['Install', 'Usage'])
    expect(document.body.textContent).toContain('The introduction explains its purpose')
    expect(document.querySelector('pre code')?.textContent).toBe('tool install\n')
    expect(document.querySelector('a:empty')).toBeNull()
  })

test('constructs standard document and table containers without exposing inert template metadata', /** HTML5 recovery must be general, not a workaround for a particular article fixture.
 * @returns {void} Asserts document, foster-parenting, implicit-table and template query semantics.
 */ () => {
  /** Omitted document/table containers and text illegally nested directly inside a table.
   * @type {Document} */
  const document = parseHTML('<title>Recovered document</title><template><meta name="author" content="Hidden author"><script type="application/ld+json">{"@type":"Product"}</script></template><article><table>Before the table<tr><th>Left<th>Right<tr><td>one<td>two</table><p>After the table')
  expect(document.documentElement.tagName).toBe('HTML')
  expect(document.head.querySelector('title')?.textContent).toBe('Recovered document')
  expect(document.body.querySelector('article')?.firstChild?.textContent).toBe('Before the table')
  expect(document.querySelectorAll('table > tbody > tr')).toHaveLength(2)
  expect(document.querySelectorAll('table > tbody > tr > th')).toHaveLength(2)
  expect(document.querySelector('td + td')?.textContent).toBe('two')
  expect(document.querySelector('meta[name="author"], script')).toBeNull()
  expect(document.querySelector('template')?.content.querySelector('meta')?.getAttribute('content')).toBe('Hidden author')
})

test.each([
  ['text/html; charset="windows-1252"', ''],
  ['text/html', '<meta charset="windows-1252">'],
  ['text/html', '<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">'],
  ['text/html', ''],
])('decodes legacy article bytes with %s and %s', /** Preserve HTTP/meta/default encoding behavior rather than assuming UTF-8.
 * @param {string} contentType Transport MIME type and optional charset.
 * @param {string} declaration Optional HTML charset declaration.
 * @returns {Promise<void>} Asserts factual metadata and retained article prose.
 */ async (contentType, declaration) => {
  respond(Buffer.from(`${declaration}<title>Café notes</title><meta name="author" content="René"><meta property="og:type" content="article"><article><p>${'Café documentation explains the complete configuration, original examples and practical installation steps. '.repeat(5)}</p></article>`, 'latin1'), { 'content-type': contentType })
  /** Legacy-encoded metadata and body passing through the actual collector seam.
   * @type {import('../src/shared.js').CollectedResource} */
  const result = await collectPublicResource('https://public.org/legacy')
  expect(result).toMatchObject({ title: 'Café notes', author: 'René', metadataError: null, collectionError: null })
  expect(result.content).toContain('Café documentation')
  expect(transport.request).toHaveBeenCalledTimes(1)
})

test('honors Unicode BOM before conflicting HTTP and HTML encoding declarations', /** Byte-order signatures must retain precedence over publisher charset mistakes.
 * @returns {Promise<void>} Asserts UTF-16 metadata and body decode without replacement characters.
 */ async () => {
  respond(Buffer.concat([
    Buffer.from([0xFF, 0xFE]),
    Buffer.from(`<meta charset="windows-1252"><title>中文编码文章</title><meta property="og:type" content="article"><article><p>${'中文完整正文需要按原始编码保留，不能因为替换解析器而损坏标题、标点和阅读内容。'.repeat(8)}</p></article>`, 'utf16le'),
  ]), { 'content-type': 'text/html; charset=windows-1252' })
  /** BOM-decoded public article.
   * @type {import('../src/shared.js').CollectedResource} */
  const result = await collectPublicResource('https://public.org/unicode')
  expect(result).toMatchObject({ title: '中文编码文章', metadataError: null, collectionError: null })
  expect(result.content).toContain('中文完整正文需要按原始编码保留')
  expect(result.content).not.toContain('\uFFFD')
})

test('decodes Chinese legacy charset labels without installing a browser runtime', /** Chinese sources encoded as GBK must not be silently treated as UTF-8.
 * @returns {Promise<void>} Asserts actual GBK bytes decode through metadata collection.
 */ async () => {
  respond(Buffer.concat([
    Buffer.from('<title>'),
    Buffer.from([0xD6, 0xD0, 0xCE, 0xC4]),
    Buffer.from('</title><meta name="description" content="Public legacy document">'),
  ]), { 'content-type': 'text/html; charset=gbk' })
  expect(await collectPublicResource('https://public.org/chinese')).toMatchObject({
    title: '中文',
    description: 'Public legacy document',
    metadataError: null,
  })
})

test('does not execute source scripts or load CSS, images, frames or external DTDs', /** Parser changes must preserve the no-script and no-subresource safety boundary.
 * @returns {Promise<void>} Asserts no script effects, no fetch calls and exactly one pinned request.
 */ async () => {
  /** Independent subresource seam must remain unused by the inert parsers.
   * @type {ReturnType<typeof vi.spyOn>} */
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected parser resource request'))
  try {
    respond(`<!DOCTYPE html SYSTEM "https://untrusted.org/external.dtd"><title>Safe public article</title><meta property="og:type" content="article">
      <link rel="stylesheet" href="https://untrusted.org/style.css">
      <script>globalThis.__lazynoteCollectorScriptExecuted = true</script>
      <script src="https://untrusted.org/script.js"></script>
      <article onload="globalThis.__lazynoteCollectorScriptExecuted = true">
      <p>${'The complete public article can be read without running scripts or requesting third-party resources. '.repeat(8)}</p>
      <p><img src="https://untrusted.org/image.png" alt="Source diagram"></p>
      <iframe src="https://untrusted.org/frame"></iframe>
      <template><p>Hidden template content</p></template>
      <p hidden>Hidden source content</p><p aria-hidden="true">Hidden accessible content</p>
      <p style="display:none">Hidden styled content</p></article>`)
    /** Article retained with only inert image references and public visible prose.
     * @type {import('../src/shared.js').CollectedResource} */
    const result = await collectPublicResource('https://public.org/inert')
    expect(result.collectionError).toBeNull()
    expect(result.content).toContain('complete public article')
    expect(result.content).toContain('[Source diagram](https://untrusted.org/image.png)')
    expect(result.content).not.toMatch(/Hidden (?:template|source|accessible|styled) content/)
    expect(globalThis.__lazynoteCollectorScriptExecuted).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
    expect(transport.lookup).toHaveBeenCalledTimes(1)
    expect(transport.request).toHaveBeenCalledTimes(1)
  }
  finally {
    fetch.mockRestore()
  }
})

test.each([
  '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Broken</title></head><body><p>Wrong close</body></html>',
  '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Broken</title></head><body><p id="a" id="b">Duplicate</p></body></html>',
  '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Broken</title></head><body><undeclared:p>Namespace</undeclared:p></body></html>',
  '<!DOCTYPE html SYSTEM "https://untrusted.org/external.dtd"><html xmlns="http://www.w3.org/1999/xhtml"><head><title>&external;</title></head><body /></html>',
])('rejects malformed XHTML rather than recovering a fabricated article: %s', /** XHTML must retain strict XML errors instead of silently using HTML error recovery.
 * @param {string} source Malformed or unresolved-entity XHTML.
 * @returns {Promise<void>} Asserts explicit metadata failure with no child requests.
 */ async (source) => {
  respond(source, { 'content-type': 'application/xhtml+xml; charset=utf-8' })
  expect(await collectPublicResource('https://public.org/broken.xhtml')).toMatchObject({
    url: 'https://public.org/broken.xhtml',
    title: null,
    content: null,
    metadataError: expect.any(String),
  })
  expect(transport.lookup).toHaveBeenCalledTimes(1)
  expect(transport.request).toHaveBeenCalledTimes(1)
})

test('retains strict XHTML self-closing structure, literal entities and CDATA code', /** Valid XML uses its own tree rules without reparsing self-closing tags as HTML.
 * @returns {Promise<void>} Asserts XML tree semantics and complete Readability/Markdown extraction.
 */ async () => {
  /** XHTML source with literal internal entities and a code sample that must not become markup.
   * @type {string} */
  const source = `<!DOCTYPE html [<!ENTITY publisher "Public publisher">]><html xmlns="http://www.w3.org/1999/xhtml"><head><title>XHTML article</title><meta name="author" content="&publisher;"/><meta property="og:type" content="article"/></head><body><article><p/><p>${'This public XHTML article includes complete documentation with independently readable prose and examples. '.repeat(6)}</p><pre><code class="language-xml"><![CDATA[<command enabled="true"/>\n]]></code></pre><table><tr><th>Option</th><th>Meaning</th></tr><tr><td>enabled</td><td>Available</td></tr></table></article></body></html>`
  /** Standards XML document inspected before the collector mutates its separate DOM.
   * @type {Document} */
  const parsed = parsePageDocument(Buffer.from(source), 'application/xhtml+xml')
  expect(parsed.querySelectorAll('article > p')).toHaveLength(2)
  expect(parsed.querySelector('article > p')?.textContent).toBe('')
  expect(parsed.querySelector('pre code')?.textContent).toBe('<command enabled="true"/>\n')
  expect(parsed.querySelector('command')).toBeNull()
  respond(source, { 'content-type': 'application/xhtml+xml; charset=utf-8' })
  /** Collected XHTML follows the same metadata/body contract as HTML.
   * @type {import('../src/shared.js').CollectedResource} */
  const result = await collectPublicResource('https://public.org/article.xhtml')
  expect(result).toMatchObject({ title: 'XHTML article', author: 'Public publisher', metadataError: null, collectionError: null })
  /** Consumer-visible code and table semantics recovered from the saved Markdown.
   * @type {Document} */
  const document = parseHTML(new MarkdownIt({ html: false }).render(result.content || ''))
  expect(document.querySelector('pre code.language-xml')?.textContent).toBe('<command enabled="true"/>\n')
  expect(document.querySelector('td + td')?.textContent).toBe('Available')
  expect(transport.request).toHaveBeenCalledTimes(1)
})

test('preserves HTML table collection ordering without browser-specific table properties', /** Footer sections may precede headings/body in source but must retain standard row order.
 * @returns {Promise<void>} Asserts headings and each body/footer cell retain their relationships.
 */ async () => {
  respond(`<title>Table sections</title><meta property="og:type" content="article"><article><p>${'This public article explains the original table values and their relationship to the documentation. '.repeat(6)}</p><table><tfoot><tr><td>Total</td><td>3</td></tr></tfoot><thead><tr><th>Option</th><th>Count</th></tr></thead><tbody><tr><td>First</td><td>1</td></tr><tr><td>Second</td><td>2</td></tr></tbody></table></article>`)
  /** Article with a normalized standards-ordered data table.
   * @type {import('../src/shared.js').CollectedResource} */
  const result = await collectPublicResource('https://public.org/table-sections')
  expect(result.collectionError).toBeNull()
  /** Ordinary Markdown consumer supplies the semantic row/cell assertion.
   * @type {Document} */
  const document = parseHTML(new MarkdownIt({ html: false }).render(result.content || ''))
  expect(Array.from(document.querySelectorAll('th'), /** Read the retained source headings.
   * @param {Element} cell Rendered heading.
   * @returns {string|null} Heading text.
   */ cell => cell.textContent,
  )).toEqual(['Option', 'Count'])
  expect(Array.from(document.querySelectorAll('td'), /** Read data rows followed by the original footer.
   * @param {Element} cell Rendered body/footer cell.
   * @returns {string|null} Cell text.
   */ cell => cell.textContent,
  )).toEqual(['First', '1', 'Second', '2', 'Total', '3'])
})
