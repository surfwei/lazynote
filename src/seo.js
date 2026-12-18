import { publicationMapping } from './publication-rules.js'

/** @typedef {{description:string,index:boolean,title?:string}} TopicSeo */
/** @typedef {{title:string,description:string,url:string,index:boolean,topics:Record<string,TopicSeo>}} Seo */

/** Reject non-mappings and unknown properties rather than silently overwriting them.
 * @param {unknown} value Candidate settings.
 * @param {string[]} keys Allowed names.
 * @returns {boolean} Whether this is the expected mapping.
 */
function fields(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(/** Check one setting.
   * @param {string} key Input key.
   * @returns {boolean} True for a known field.
   */ key => keys.includes(key))
}

/** Site and topic indexing are separate explicit permissions.
 * @param {object} value Site metadata or a slug's presentation metadata.
 * @returns {void} Accepts only text and real YAML booleans.
 * @throws {Error} Invalid presentation fields cannot be used for SEO.
 */
function metadata(value) {
  if (typeof value.description !== 'string' || typeof value.index !== 'boolean'
    || (value.title !== undefined && (typeof value.title !== 'string' || !value.title.trim())))
    throw new Error('config/seo.yml 的标题须为非空文本，描述须为文本，索引许可须为 true 或 false。')
}

/** Validate both the editor form and hand-edited SEO files for the static renderer.
 * @param {unknown} input Parsed settings or a submitted form.
 * @returns {Seo} Known metadata only; no inferred search engine consent.
 * @throws {Error} Unsafe base URL or invalid topic overrides.
 */
export function validateSeo(input) {
  if (!fields(input, ['title', 'description', 'url', 'index', 'topics']))
    throw new Error('请检查 config/seo.yml 的格式与字段。')
  /** Local-only sites may have no canonical URL.
   * @type {Seo} */
  const seo = { title: '懒记', description: '', url: '', index: false, topics: {}, ...input }
  metadata(seo)
  if (typeof seo.url !== 'string' || (seo.index && !seo.url))
    throw new Error('允许索引前请填写完整站点网址。')
  if (seo.url) {
    /** Validate a full base including a possible deployment subpath; never accept credentials.
     * @type {URL|null} */
    const url = URL.parse(seo.url)
    if (!url || !/^https?:\/\/[^/]/i.test(seo.url) || url.username || url.password || /[\s\\?#]|%(?![\da-f]{2})/iu.test(seo.url))
      throw new Error('站点网址须为有效的 HTTP(S) 地址，不含登录信息、空格、查询或片段。')
  }
  if (!seo.topics || typeof seo.topics !== 'object' || Array.isArray(seo.topics))
    throw new Error('config/seo.yml 的 topics 须按 tags/标签地址 配置。')
  /** Copy only validated presentation metadata, never mutate caller input.
   * @type {Record<string,TopicSeo>} */
  const topics = Object.create(null)
  for (/** One stable topic address.
   * @type {[string,TopicSeo]} */ const [slug, entry] of Object.entries(seo.topics)) {
    if (!/^tags\/[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(slug) || !fields(entry, ['title', 'description', 'index']))
      throw new Error('请检查 config/seo.yml 的主题字段和地址（tags/slug）。slug 须以字母或数字开头，只能包含文字、数字、下划线或连字符。')
    topics[slug] = { description: '', index: false, ...entry }
    metadata(topics[slug])
  }
  return { ...seo, topics }
}

/** Resolve the fixed config/seo.yml file with safe defaults for a new workspace.
 * @param {string|null} raw Exact file contents, or null if missing.
 * @returns {Seo} Validated SEO settings.
 */
export function parseSeo(raw) {
  return validateSeo(raw === null ? {} : publicationMapping(raw))
}
