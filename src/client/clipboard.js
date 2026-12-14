/** Share exact code and link copying without falling back to a denied permission.
 * @param {string} text Literal text supplied by a user-activated reader control.
 * @returns {Promise<string>} Visible and announced outcome for the originating button.
 * @throws {Error} Propagates non-browser programming errors.
 */
export async function copyText(text) {
  if (!navigator.clipboard?.writeText)
    return '复制失败，请手动复制'
  try {
    await navigator.clipboard.writeText(text)
    return '已复制'
  }
  catch (error) {
    if (!(error instanceof DOMException))
      throw error
    return '复制失败，请检查剪贴板权限'
  }
}
