import core from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'

/** Isolate the explicitly bundled grammars from other package consumers.
 * @type {import('highlight.js').HLJSApi}
 */
const highlighter = core.newInstance()
/** Resolve bundled grammar names and aliases to stable canonical labels.
 * @type {Map<string, string>}
 */
const languages = new Map()
/** Escape literal source without interpreting markup or running any code.
 * @type {Record<string, string>}
 */
const escapedCharacters = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  '\'': '&#39;',
}

registerLanguage('bash', bash)
registerLanguage('c', c)
registerLanguage('cpp', cpp)
registerLanguage('csharp', csharp)
registerLanguage('css', css)
registerLanguage('diff', diff)
registerLanguage('dockerfile', dockerfile)
registerLanguage('go', go)
registerLanguage('java', java)
registerLanguage('javascript', javascript)
registerLanguage('json', json)
registerLanguage('markdown', markdown)
registerLanguage('python', python)
registerLanguage('rust', rust)
registerLanguage('sql', sql)
registerLanguage('typescript', typescript)
registerLanguage('xml', xml)
registerLanguage('yaml', yaml)
languages.set('shell', 'bash')
languages.set('vue', 'xml')

/** Register a local grammar and retain its declared aliases without auto-detection.
 * @param {string} name Canonical bundled language identifier.
 * @param {import('highlight.js').LanguageFn} grammar Static grammar factory.
 * @returns {void} Registers the grammar and its canonical alias lookup.
 */
function registerLanguage(name, grammar) {
  highlighter.registerLanguage(name, grammar)
  languages.set(name, name)
  /** Grammar-provided aliases share the same explicitly selected implementation.
   * @type {string[]}
   */
  const aliases = highlighter.getLanguage(name)?.aliases || []
  for (/** Each alias resolves to a canonical bundled language rather than user markup.
   * @type {string} */
    const alias of aliases)
    languages.set(alias, name)
}

/** Replace a source delimiter with its literal HTML entity.
 * @param {string} character Matched unsafe HTML delimiter.
 * @returns {string} Safe entity preserving the original visible character.
 */
function escapeCharacter(character) {
  return escapedCharacters[character]
}

/** Highlight only explicitly labelled, bundled languages while retaining literal source.
 * @param {string} source Unmodified fenced or indented code content.
 * @param {string} [language] Explicit fence language; missing or unsupported labels stay plain.
 * @returns {{html: string, language: string}} Safe token markup and canonical language, or escaped text labelled text.
 */
export function highlightCode(source, language = '') {
  /** Normalize labels only; source whitespace and line endings remain untouched.
   * @type {string | undefined}
   */
  const resolved = languages.get(language.trim().toLowerCase())
  if (!resolved) {
    return {
      html: source.replace(/[&<>"']/g, escapeCharacter),
      language: 'text',
    }
  }
  return {
    html: highlighter.highlight(source, { language: resolved, ignoreIllegals: true }).value,
    language: resolved,
  }
}
