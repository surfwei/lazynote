/** A possible YAML header, including a BOM or leading blank space. Never prepend another header to it.
 * @type {RegExp} */
const startsFrontMatter = /^\s*---[ \t]*(?:\r?\n|$)/

/** A complete header. Capture only the YAML lines so callers can retain exact surrounding bytes.
 * @type {RegExp} */
const frontMatter = /^\s*---[ \t]*\r?\n((?:[^\n]*\n)*?)---[ \t]*(?:\r?\n|$)/

export { frontMatter, startsFrontMatter }
