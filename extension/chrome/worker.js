/* global chrome */
import { host, isPage } from './protocol.js'

/** Keep the result visible on the originating tab, even after this worker sleeps.
 * @param {number|undefined} tabId Tab that received the shortcut.
 * @param {string} text Toolbar badge state.
 * @param {string} title Accessible description for the user.
 * @returns {Promise<void>} Updates the action without writing a browsing history.
 */
async function show(tabId, text, title) {
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setBadgeBackgroundColor({ tabId, color: text === 'OK' || text === '…' ? '#0f62fe' : '#ba1b23' }),
    chrome.action.setTitle({ tabId, title }),
  ])
}

/** Use the tab granted by this keyboard gesture, never a later active tab.
 * @param {string} command Name defined by the manifest.
 * @param {{id?:number,url?:string}} [tab] Snapshot provided by Chrome's commands API.
 * @returns {Promise<void>} Only a positive receipt for this workspace earns an OK badge.
 */
async function capture(command, tab) {
  if (command !== 'capture')
    return
  /** Do not leave the preceding success visible during the next handoff.
   * @type {number|undefined} */
  const tabId = tab?.id
  try {
    await show(tabId, '…', '正在记录网址…')
    /** Local-only selection survives worker restarts, not Chrome sync.
     * @type {{workspace?:string}} */
    const { workspace } = await chrome.storage.local.get('workspace')
    if (!workspace)
      return await show(tabId, 'SET', '未记录。请点击懒记图标选择工作区。')
    if (!isPage(tab?.url))
      return await show(tabId, 'URL', '未记录。请打开不含用户名或密码的 HTTP(S) 网页。')
    /** sendNativeMessage launches one process and resolves with its first reply.
     * @type {{saved?:boolean,workspace?:string}|undefined} */
    const receipt = await chrome.runtime.sendNativeMessage(host, { type: 'add', workspace, url: tab.url })
    if (receipt?.saved === true && receipt.workspace === workspace)
      return await show(tabId, 'OK', `已记录到 ${workspace}/links.md，运行 lazynote link 整理。`)
    await show(tabId, 'ERR', `未确认记录。请检查 ${workspace}/links.md 和工作区授权后重试。`)
  }
  catch {
    // No native response is not proof of failure: check the inbox before retrying.
    await show(tabId, 'ERR', '未确认记录。请检查 links.md、本机接收程序和工作区选择后重试。')
  }
}

chrome.commands.onCommand.addListener(capture)
