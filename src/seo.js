import { publicationMapping } from './publication-rules.js'
import { taxonomyIndex } from './taxonomy.js'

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
 * @param {boolean} [legacy] Only direct file reads may contain old unqualified addresses.
 * @returns {Seo} Known metadata only; no inferred search engine consent.
 * @throws {Error} Unsafe base URL or invalid topic overrides.
 */
export function validateSeo(input, legacy = false) {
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
    throw new Error('config/seo.yml 的 topics 须按 categories/分类地址 或 tags/标签地址 配置。')
  /** Copy only validated presentation metadata, never mutate caller input.
   * @type {Record<string,TopicSeo>} */
  const topics = Object.create(null)
  for (/** One stable topic address.
   * @type {[string,TopicSeo]} */ const [slug, entry] of Object.entries(seo.topics)) {
    if ((!legacy && !slug.includes('/')) || !/^(?:(?:categories|tags)\/)?[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(slug)
      || !fields(entry, ['title', 'description', 'index']))
      throw new Error('请检查主题字段和地址（categories/slug 或 tags/slug）。slug 须以字母或数字开头，只能包含文字、数字、下划线或连字符。')
    topics[slug] = { description: '', index: false, ...entry }
    metadata(topics[slug])
  }
  return { ...seo, topics }
}

/** Qualify legacy slugs only when exactly one dictionary address owns them. Keep
 * unresolved keys editable, but never look them up when rendering a page.
 * @param {Seo} seo Validated settings.
 * @param {import('./taxonomy.js').Taxonomy} taxonomy Full dictionary, including terms without public entries.
 * @returns {Seo} Settings keyed by canonical page address when uniquely identifiable.
 */
export function scopeSeo(seo, taxonomy) {
  if (Object.keys(seo.topics).every(/** A qualified address needs no lookup.
   * @param {string} key Topic key.
   * @returns {boolean} Whether the address already includes its namespace.
   */ key => key.includes('/')))
    return seo
  /** Track ambiguous slugs separately from missing ones; aliases share a canonical address.
   * @type {Map<string,string|null>} */
  const addresses = new Map()
  /** Reuse the index to include child categories.
   * @type {import('./taxonomy.js').TaxonomyIndex} */
  const index = taxonomyIndex(taxonomy)
  for (/** Distinct URL namespaces.
   * @type {'categories'|'tags'} */ const kind of ['categories', 'tags']) {
    for (/** A canonical term or an alias of the same term.
     * @type {import('./taxonomy.js').Term} */ const { slug } of index[kind].values()) {
      if (!Object.hasOwn(seo.topics, slug))
        continue
      /** Only a repeated address in the other namespace creates ambiguity.
       * @type {string} */
      const address = `${kind}/${slug}`
      addresses.set(slug, !addresses.has(slug) || addresses.get(slug) === address ? address : null)
    }
  }
  /** Never overwrite an explicitly qualified override.
   * @type {Record<string,TopicSeo>} */
  const topics = Object.create(null)
  for (/** Original key and all presentation and permission fields.
   * @type {[string,TopicSeo]} */ const [key, entry] of Object.entries(seo.topics)) {
    /** Ambiguous or unrecognized slugs have no qualified address.
     * @type {string|null|undefined} */
    const address = addresses.get(key)
    topics[address && !Object.hasOwn(seo.topics, address) ? address : key] = entry
  }
  return { ...seo, topics }
}

/** Resolve the fixed config/seo.yml file with safe defaults for a new workspace.
 * @param {string|null} raw Exact file contents, or null if missing.
 * @param {import('./taxonomy.js').Taxonomy} [taxonomy] Optional dictionary for projecting old addresses into the form.
 * @returns {Seo} Validated SEO settings.
 */
export function parseSeo(raw, taxonomy) {
  /** Keep the original keys when patching the YAML file.
   * @type {Seo} */
  const seo = validateSeo(raw === null ? {} : publicationMapping(raw), true)
  return taxonomy ? scopeSeo(seo, taxonomy) : seo
}
