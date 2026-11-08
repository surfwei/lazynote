import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { request as requestHttp, type ClientRequest } from 'node:http';
import { request as requestHttps } from 'node:https';
import { isIP } from 'node:net';
import { Readability } from '@mozilla/readability';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { CollectedArticle } from './shared.ts';

const MAX_BYTES = 3 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;
const WALL_MESSAGE = /(?:登录|登入|付费|订阅|訂閱)后(?:才可|即可|可以)?(?:继续|繼續)?(?:阅读|閱讀|查看全文)|(?:登录|登入|付费|订阅|訂閱)(?:以|来)(?:继续|繼續)(?:阅读|閱讀)|(?:sign in|log in|subscribe) to (?:continue|read|access)|(?:this article|full article) is (?:only )?(?:available|accessible) (?:to|for) (?:paid |registered )?(?:subscribers|members)/i;

function publicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const parts = address.split('.').map(Number);
    const [a, b, c] = parts;
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) || b === 168))
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113));
  }
  if (family !== 6) return false;
  // Only global unicast; mapped/translated IPv4, local, multicast and scoped addresses are excluded.
  const halves = address.toLowerCase().split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const words = (halves.length === 2
    ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
    : left).map(word => Number.parseInt(word, 16));
  const [first, second] = words;
  return first >= 0x2000 && first <= 0x3fff
    && !(first === 0x2001 && (second <= 0x01ff || second === 0x0db8))
    && first !== 0x2002
    && !(first === 0x3fff && second <= 0x0fff);
}

function checkedURL(input: string, base?: URL): URL {
  let url: URL;
  try {
    url = base ? new URL(input, base) : new URL(input);
  } catch {
    throw new Error('正文网址无效，请使用公开 HTTP(S) 文章地址');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('仅支持不含用户名或密码的公开 HTTP(S) 文章地址');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!hostname || (!isIP(hostname) && (!hostname.includes('.')
    || /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|home\.arpa|test|invalid|example|onion|arpa)$/.test(hostname)))) {
    throw new Error('禁止采集本机、内网或保留域名');
  }
  if (isIP(hostname) && !publicAddress(hostname)) throw new Error('禁止采集本机、内网或保留地址');
  url.hash = '';
  return url;
}

function remaining(deadline: number): number {
  const milliseconds = deadline - Date.now();
  if (milliseconds <= 0) throw new Error('公开正文获取超时，请稍后重新整理');
  return milliseconds;
}

async function publicDestination(url: URL, deadline: number): Promise<LookupAddress> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const family = isIP(hostname);
  if (family) return { address: hostname, family };
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => timeout.reject(new Error('公开正文域名解析超时')), remaining(deadline));
  let addresses: LookupAddress[];
  try {
    addresses = await Promise.race([lookup(hostname, { all: true, verbatim: true }), timeout.promise]);
  } catch {
    throw new Error(Date.now() >= deadline ? '公开正文域名解析超时' : '无法解析公开正文域名');
  } finally {
    clearTimeout(timer);
  }
  if (!addresses.length || addresses.some(result => !publicAddress(result.address))) {
    throw new Error('正文域名解析到本机、内网或保留地址，已拒绝访问');
  }
  return addresses[0]!;
}

interface PageResponse {
  location: string | null;
  contentType: string;
  body: Buffer;
}

function fetchPage(url: URL, address: LookupAddress, deadline: number): Promise<PageResponse> {
  const { promise, resolve, reject } = Promise.withResolvers<PageResponse>();
  let request: ClientRequest | undefined;
  let settled = false;
  const timer = setTimeout(() => fail('公开正文获取超时，请稍后重新整理'), remaining(deadline));
  function fail(message: string) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(new Error(message));
    request?.destroy();
  }
  function succeed(value: PageResponse) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(value);
  }
  try {
    request = (url.protocol === 'https:' ? requestHttps : requestHttp)(url, {
      method: 'GET',
      agent: false,
      family: address.family,
      // Preserve the original hostname for Host/TLS, but never resolve it again at connection time.
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      },
      headers: {
        Accept: 'text/html, application/xhtml+xml;q=0.9',
        'Accept-Encoding': 'identity',
        'User-Agent': 'LazyNote/1.0 (public article collector)',
      },
      maxHeaderSize: 32 * 1024,
    }, response => {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        if (!response.headers.location) fail('公开正文重定向缺少目标地址');
        else succeed({ location: response.headers.location, contentType: '', body: Buffer.alloc(0) });
        response.destroy();
        return;
      }
      if (status === 206 || response.headers['content-range']) {
        fail('网站仅返回部分正文，无法确认已获取完整公开文章');
        response.destroy();
        return;
      }
      if (status < 200 || status >= 300) {
        fail(status === 401 || status === 403
          ? '该网页需要登录、授权或拒绝公开访问，无法留存正文'
          : `公开正文请求失败（HTTP ${status}）`);
        response.destroy();
        return;
      }
      const contentType = response.headers['content-type'] ?? '';
      if (!/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|\s*$)/i.test(contentType)) {
        fail('该网址不是支持的 HTML 网页，无法提取正文');
        response.destroy();
        return;
      }
      const encoding = response.headers['content-encoding'];
      if (encoding && encoding.toLowerCase() !== 'identity') {
        fail('网页未提供请求的未压缩 HTML 内容，无法提取正文');
        response.destroy();
        return;
      }
      const declaredLength = Number(response.headers['content-length']);
      if (Number.isFinite(declaredLength) && declaredLength > MAX_BYTES) {
        fail('网页超过 3 MB 正文采集大小限制');
        response.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on('data', (chunk: Buffer) => {
        if (settled) return;
        bytes += chunk.length;
        if (bytes > MAX_BYTES) {
          fail('网页超过 3 MB 正文采集大小限制');
          response.destroy();
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => succeed({ location: null, contentType, body: Buffer.concat(chunks, bytes) }));
      response.on('error', () => fail('公开正文响应读取失败，请稍后重新整理'));
      response.on('aborted', () => fail('公开正文响应意外中断，请稍后重新整理'));
    });
    request.on('error', () => fail('无法连接公开文章网站，请检查网络或网址'));
    request.end();
  } catch {
    fail('无法发起公开正文请求，请检查网址');
  }
  return promise;
}

function readableArticle(page: PageResponse, url: URL): CollectedArticle {
  let dom: JSDOM;
  try {
    // No runScripts or resources: neither scripts nor external resources are loaded.
    dom = new JSDOM(page.body, { url: url.href, contentType: page.contentType, virtualConsole: new VirtualConsole() });
  } catch {
    throw new Error('网页编码或 HTML 内容无法解析');
  }
  try {
    const document = dom.window.document;
    const originalTitle = document.title.trim();
    if (document.querySelector('input[type="password"]')
      && (/登录|登入|sign[ -]?in|log[ -]?in/i.test(originalTitle)
        || !document.querySelector('article, [itemprop="articleBody"]'))) {
      throw new Error('该网页是登录页面，无法留存公开正文');
    }
    // Do not turn hidden, subscriber-only content or scripted data into an apparent saved article.
    const visibleText = document.body?.textContent ?? '';
    if (WALL_MESSAGE.test(visibleText)
      && document.querySelector('[class*="paywall"], [id*="paywall"], [data-testid*="paywall"], input[type="password"]')) {
      throw new Error('该网页要求登录或订阅，无法留存完整公开正文');
    }
    document.querySelectorAll('script, style, noscript, template, iframe, canvas, svg, form, [hidden], [aria-hidden="true"], [style*="display:none"], [style*="display: none"]').forEach(node => node.remove());
    const article = new Readability(document, { charThreshold: 80, maxElemsToParse: 60_000 }).parse();
    if (!article?.content) throw new Error('网页未包含可读正文，可能需要登录或由脚本加载');
    const container = document.createElement('div');
    container.innerHTML = article.content;
    container.querySelectorAll('br').forEach(node => node.replaceWith('\n'));
    container.querySelectorAll('p, div, section, article, h1, h2, h3, h4, h5, h6, li, blockquote, pre, tr').forEach(node => node.append('\n\n'));
    const content = (container.textContent ?? '').replace(/\r\n?/g, '\n').replace(/[\t\f\v \u00a0]+/g, ' ')
      .replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (WALL_MESSAGE.test(content)) throw new Error('正文提示需要登录或订阅，无法留存完整公开正文');
    if (content.replace(/\s/g, '').length < 80) {
      throw new Error('网页可读正文过少，无法确认已获取文章内容');
    }
    const title = (article.title || originalTitle).replace(/\s+/g, ' ').trim();
    if (!title) throw new Error('网页没有可识别的文章标题，无法留存正文');
    return { url: url.href, title, content };
  } catch (error) {
    if (error instanceof Error && /^(?:该网页|网页|正文)/.test(error.message)) throw error;
    throw new Error('网页正文解析失败，无法确认已完整获取公开文章');
  } finally {
    dom.window.close();
  }
}

export async function collectPublicArticle(input: string): Promise<CollectedArticle> {
  const deadline = Date.now() + TIMEOUT_MS;
  let url = checkedURL(input);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const destination = await publicDestination(url, deadline);
    const page = await fetchPage(url, destination, deadline);
    if (page.location !== null) {
      if (redirects === MAX_REDIRECTS) throw new Error('公开正文重定向超过 5 次，已停止采集');
      url = checkedURL(page.location, url);
      continue;
    }
    return readableArticle(page, url);
  }
  throw new Error('公开正文重定向次数过多');
}
