import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isMap, parseDocument } from 'yaml'

/** Only these local reader preferences may leave the settings file.
 * @typedef {{webPort:number, settingPort:number, timeZone:string, language:string, home:string, theme:string, fontSize:number, lineWidth:number, density:string}} Settings
 */

/** Use the same defaults when initializing a workspace or reading an older directory.
 * @param {string} [timeZone] IANA workspace time zone when initializing.
 * @returns {Settings} Fresh editable settings.
 */
export function defaultSettings(timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  return {
    webPort: 4310,
    settingPort: 4320,
    timeZone,
    language: 'zh-CN',
    home: 'home',
    theme: 'system',
    fontSize: 18,
    lineWidth: 760,
    density: 'comfortable',
  }
}

/** Parse proposed or disk settings without forwarding arbitrary YAML keys or parser diagnostics.
 * @param {string|null} raw UTF-8 settings file or null for a missing file.
 * @param {string} [timeZone] Calendar retained by a pre-settings index.
 * @returns {Settings} Validated preferences with omitted fields defaulted.
 * @throws {Error} Rejects malformed documents and unsupported preference values.
 */
export function parseSettings(raw, timeZone) {
  /** Explicit allowlist, including for workspaces with extra private options.
   * @type {Settings} */
  const settings = defaultSettings(timeZone)
  if (raw === null)
    return settings
  /** Inspect scalars directly rather than expanding potentially recursive aliases.
   * @type {import('yaml').Document} */
  const document = parseDocument(raw, { prettyErrors: false })
  if (document.errors.length || document.warnings.length || !isMap(document.contents))
    throw new Error('config/settings.yml 必须是有效的 YAML 键值映射')
  for (/** Known preference name.
   * @type {string} */ const key of Object.keys(settings)) {
    if (!document.has(key))
      continue
    /** Value must have the same scalar type as its default.
     * @type {unknown} */
    const value = document.get(key)
    if (typeof value !== typeof settings[key])
      throw new Error(`config/settings.yml 中的 ${key} 类型无效`)
    settings[key] = value
  }
  for (/** Bounded numeric preferences shared with the settings editor.
   * @type {[string,number,number]} */ const [key, min, max] of [
    ['webPort', 1, 65535], ['settingPort', 1, 65535], ['fontSize', 12, 32], ['lineWidth', 320, 1600],
  ]) {
    if (!Number.isInteger(settings[key]) || settings[key] < min || settings[key] > max)
      throw new Error(`config/settings.yml 中的 ${key} 必须是 ${min}–${max} 的整数`)
  }
  if (!['home', 'blogs', 'notes', 'links', 'tags', 'categories', 'archives'].includes(settings.home)
    || !['light', 'dark', 'system'].includes(settings.theme)
    || !['comfortable', 'compact'].includes(settings.density))
    throw new Error('请检查 config/settings.yml 中的 home、theme 和 density')
  try {
    Intl.DateTimeFormat(settings.language, { timeZone: settings.timeZone })
  }
  catch {
    throw new Error('请检查 config/settings.yml 中的 language 和 timeZone')
  }
  return settings
}

/** Read only the explicitly selected workspace through its safe path guard.
 * @param {import('./workspace.js').Workspace} workspace Current content directory.
 * @returns {Promise<Settings>} Current validated preferences.
 * @throws {Error} Rejects unsafe paths, unreadable configuration and invalid settings.
 */
export async function readSettings(workspace) {
  return parseSettings(await workspace.read('config/settings.yml'))
}

/** Scope local reader history and local process discovery to the canonical workspace.
 * @param {string} root Selected workspace directory, possibly via a filesystem alias.
 * @returns {Promise<string>} Opaque identity instead of a private filesystem path.
 */
export async function workspaceId(root) {
  return createHash('sha256').update(await realpath(root)).digest('hex')
}
