import { parse } from 'yaml'

/** @typedef {{name:string,slug:string,aliases:string[],description?:string}} Term */
/** @typedef {{tags:Term[],disabled:string[],threshold:number}} Taxonomy */
/** @typedef {{tags:Map<string,Term>}} TaxonomyIndex */

/** Keep lookups separate from the editable YAML and JSON settings shape.
 * @type {WeakMap<Taxonomy,TaxonomyIndex>} */
const indexes = new WeakMap()

/** Use consistent comparison without changing the user's chosen display spelling.
 * @param {string} value Name or alias.
 * @returns {string} Dictionary lookup key.
 */
export function termKey(value) {
  return value.trim().normalize('NFC').toLowerCase()
}

/** Reject invalid settings before any workflow can use an ambiguous mapping.
 * @param {string} reason Corrective diagnostic.
 * @returns {never} Always rejects.
 * @throws {Error} Identifies the editable configuration file.
 */
function invalid(reason) {
  throw new Error(`config/taxonomy.yml：${reason}`)
}

/** Require named fields and reject unknown shapes rather than silently losing settings.
 * @param {unknown} value Parsed YAML or submitted configuration.
 * @param {string} path Location in the dictionary.
 * @param {string[]} fields Allowed keys.
 * @returns {Record<string,unknown>} Checked mapping.
 */
function mapping(value, path, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    invalid(`${path} 必须是键值映射`)
  for (/** Unrecognized settings are likely editing mistakes.
   * @type {string} */ const key of Object.keys(value)) {
    if (!fields.includes(key))
      invalid(`${path} 不支持字段 ${key}`)
  }
  return /** @type {Record<string,unknown>} */ (value)
}

/** Absent lists are empty; an explicitly mistyped list is an error.
 * @param {unknown} value Parsed setting.
 * @param {string} path Field location.
 * @returns {unknown[]} Items pending validation.
 */
function list(value, path) {
  if (value === undefined)
    return []
  return Array.isArray(value) ? value : invalid(`${path} 必须是列表`)
}

/** Validate a canonical term or an alternate spelling.
 * @param {unknown} value User input.
 * @param {string} path Field location.
 * @returns {string} Single-line label.
 */
function nameOf(value, path) {
  if (typeof value !== 'string' || !value.trim() || /\p{Cc}/u.test(value))
    invalid(`${path} 必须是非空单行文字`)
  return value.trim()
}

/** Validate the tag list and build its namespace in one pass.
 * @param {unknown} entries Parsed configuration list.
 * @param {Map<string,Term>} names Shared canonical and alias namespace.
 * @returns {Term[]} Validated terms in user order.
 */
function terms(entries, names) {
  /** Public addresses must remain unique even when display names change.
   * @type {Set<string>} */
  const slugs = new Set()
  return list(entries, 'tags').map(/** Assign each spelling and address to exactly one concept.
   * @param {unknown} item Untrusted entry.
   * @param {number} i Zero-based position in this list.
   * @returns {Term} Validated tag.
   */ (item, i) => {
    /** Field prefix for actionable errors.
     * @type {string} */
    const at = `tags[${i}]`
    /** Tags form a flat vocabulary.
     * @type {Record<string,unknown>} */
    const entry = mapping(item, at, ['name', 'slug', 'aliases', 'description'])
    /** Display name can change independently of the public path.
     * @type {string} */
    const name = nameOf(entry.name, `${at}.name`)
    /** One path segment, never a relative or escaped path.
     * @type {string} */
    const slug = nameOf(entry.slug, `${at}.slug`)
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(slug) || slugs.has(termKey(slug)))
      invalid(`${at}.slug 无效或重复：${slug}`)
    slugs.add(termKey(slug))
    /** Only explicit aliases are equivalent; similar words remain independent.
     * @type {Term} */
    const term = { name, slug, aliases: [] }
    if (names.has(termKey(name)))
      invalid(`${at} 名称或别名冲突：${name}`)
    names.set(termKey(name), term)
    for (/** Alternate spelling.
     * @type {unknown} */ const value of list(entry.aliases, `${at}.aliases`)) {
      /** Alias must resolve directly to this term, never a chain.
       * @type {string} */
      const alias = nameOf(value, `${at}.aliases`)
      if (names.has(termKey(alias)))
        invalid(`${at} 名称或别名冲突：${alias}`)
      term.aliases.push(alias)
      names.set(termKey(alias), term)
    }
    if (entry.description !== undefined) {
      if (typeof entry.description !== 'string')
        invalid(`${at}.description 必须是文字`)
      term.description = entry.description
    }
    Object.freeze(term.aliases)
    return Object.freeze(term)
  })
}

/** Check direct edits and settings submissions with one set of constraints.
 * @param {unknown} input Parsed YAML or submitted configuration.
 * @returns {Taxonomy} Validated dictionary with a separate compiled lookup.
 */
export function validateTaxonomy(input) {
  /** Missing groups are allowed in a hand-written file.
   * @type {Record<string,unknown>} */
  const config = mapping(input, '标签词典', ['tags', 'threshold', 'disabled'])
  /** Only a positive whole number of distinct records can trigger promotion.
   * @type {unknown} */
  const threshold = config.threshold === undefined ? 3 : config.threshold
  if (typeof threshold !== 'number' || !Number.isSafeInteger(threshold) || threshold < 1)
    invalid('threshold 必须是正整数')
  /** Canonical tags and aliases share one namespace.
   * @type {TaxonomyIndex} */
  const index = { tags: new Map() }
  /** Public and editable configuration does not contain lookup keys.
   * @type {Taxonomy} */
  const taxonomy = {
    tags: terms(config.tags, index.tags),
    disabled: [],
    threshold,
  }
  /** Disabled names cannot also be active names or aliases.
   * @type {Set<string>} */
  const disabled = new Set()
  for (/** Disabled topic spellings.
   * @type {unknown} */ const value of list(config.disabled, 'disabled')) {
    /** Preserve the chosen spelling for display.
     * @type {string} */
    const word = nameOf(value, 'disabled')
    if (index.tags.has(termKey(word)) || disabled.has(termKey(word)))
      invalid(`禁用词重复或与标签、别名冲突：${word}`)
    disabled.add(termKey(word))
    taxonomy.disabled.push(word)
  }
  indexes.set(taxonomy, index)
  return taxonomy
}

/** Reuse the compiled lookup for all records in one pass, never across file reads.
 * @param {Taxonomy} taxonomy Validated dictionary from readTaxonomy or validateTaxonomy.
 * @returns {TaxonomyIndex} Canonical terms by normalized name or alias.
 */
export function taxonomyIndex(taxonomy) {
  return indexes.get(taxonomy)
}

/** Read the shared, editable dictionary without initializing an old or empty workspace.
 * @param {import('./workspace.js').Workspace} workspace Safe local file access.
 * @returns {Promise<Taxonomy>} Configured terms or empty defaults.
 */
export async function readTaxonomy(workspace) {
  /** Configuration may be absent before migration.
   * @type {string|null} */
  const raw = await workspace.read('config/taxonomy.yml')
  /** Never echo YAML source lines into logs.
   * @type {unknown} */
  let config
  try {
    config = raw === null ? {} : parse(raw, { maxAliasCount: 0 })
  }
  catch {
    invalid('YAML 无法解析，请检查重复字段、缩进与锚点')
  }
  return validateTaxonomy(config)
}

/** Resolve only declared synonyms; manual topics remain searchable.
 * @param {Record<string,unknown>} metadata Current header, never the previous index.
 * @param {Taxonomy} [taxonomy] Dictionary for the current pass.
 * @returns {Pick<import('./shared.js').NoteRecord,'tags'|'tagsLocked'>} Live terms and author protection.
 */
export function taxonomyFields(metadata, taxonomy) {
  /** A selected file can be read before a vocabulary is configured.
   * @type {TaxonomyIndex|undefined} */
  const index = taxonomy && taxonomyIndex(taxonomy)
  /** Preserve manual order and keep only one reference per concept.
   * @type {Set<string>} */
  const tags = new Set()
  if (Array.isArray(metadata.tags)) {
    for (/** Authored tags have no model limit.
     * @type {unknown} */ const value of metadata.tags) {
      if (typeof value === 'string' && value.trim())
        tags.add(index?.tags.get(termKey(value))?.name ?? value.trim())
    }
  }
  return { tags: [...tags], tagsLocked: metadata.tags_locked === true }
}

/** Keep canonical names distinct from public addresses and alternate spellings.
 * @param {Term} term Configured concept.
 * @returns {string} Single CLI line.
 */
function label(term) {
  return `${term.name} (${term.slug})${term.aliases?.length ? ` · 别名：${term.aliases.join('、')}` : ''}`
}

/** Display canonical tags, alternate spellings and promotion rules.
 * @param {Taxonomy} taxonomy Current validated settings.
 * @returns {string} Plain text to print without any model or index access.
 */
export function taxonomySummary(taxonomy) {
  return [
    '主题标签',
    ...taxonomy.tags.map(label),
    `禁用词：${taxonomy.disabled.join('、') || '无'}`,
    `转正门槛：${taxonomy.threshold} 条不同记录`,
  ].join('\n')
}
