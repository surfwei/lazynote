import { expect, test } from 'vite-plus/test'
import { collectPublicArticle } from '../src/collector.js'

test.each([
  ['非网页协议', 'file:///etc/passwd'],
  ['整数形式的回环地址', 'http://2130706433/private'],
  ['IPv4 映射的 IPv6 回环地址', 'http://[::ffff:127.0.0.1]/private'],
  ['链接中携带登录凭据', 'https://user:password@example.org/article'],
])('收藏拒绝%s，不将其当作公开正文', /** Verify forbidden schemes, loopback encodings, and embedded credentials are rejected.
 * @param {string} _case Human-readable forbidden URL case label.
 * @param {string} url Untrusted candidate article URL for the current rejection case.
 * @returns {Promise<void>} Resolves after confirming collection rejects the forbidden destination.
 */
  async (_case, url) => {
    await expect(collectPublicArticle(url)).rejects.toBeInstanceOf(Error)
  })
