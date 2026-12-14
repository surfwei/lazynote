/** @typedef {Pick<import('../settings.js').Settings, 'theme'|'density'|'fontSize'|'lineWidth'>} Appearance */

/** Apply validated workspace values without changing the browser's base font size.
 * @param {Appearance} settings Shared reader and management preferences.
 * @returns {void}
 */
export function applyAppearance({ theme, density, fontSize, lineWidth }) {
  /** Leave system theme changes to CSS, including when the window is already open.
   * @type {HTMLElement} */
  const root = document.documentElement
  root.dataset.theme = theme
  root.dataset.density = density
  root.style.setProperty('--reading-size', `${fontSize / 16}rem`)
  root.style.setProperty('--reading-width', `${lineWidth}px`)
}
