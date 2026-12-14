/* global chrome */
import { host } from './protocol.js'

/** Controls remain unavailable until Chrome and the local host agree on the choices.
 * @type {HTMLFormElement} */
const form = document.querySelector('form')
/** Keep the outcome visible for keyboard and screen reader users.
 * @type {HTMLParagraphElement} */
const message = document.querySelector('[role=status]')

/** Persist the selection only after an explicit submit, never on opening the popup.
 * @param {SubmitEvent} event Keyboard or pointer submission.
 * @returns {Promise<void>} No page navigation or capture on settings changes.
 */
async function save(event) {
  event.preventDefault()
  /** Native radio groups keep exactly one checked, including the paused choice.
   * @type {HTMLInputElement} */
  const selected = choices.find(/** Identify the operator-selected destination.
   * @param {HTMLInputElement} input One choice.
   * @returns {boolean} */ input => input.checked)
  /** Prevent double submission while Chrome persists this change.
   * @type {HTMLButtonElement} */
  const button = form.querySelector('button')
  button.disabled = true
  message.textContent = '正在保存…'
  try {
    await chrome.storage.local.set({ workspace: selected.value })
    message.classList.remove('error')
    message.textContent = selected.value ? `已保存。下次快捷记录到 ${selected.value}/links.md。` : '已暂停。重新选择工作区后才能记录。'
  }
  catch {
    message.classList.add('error')
    message.textContent = '未保存。请检查扩展的本地存储权限后重试。'
  }
  finally {
    button.disabled = false
  }
}

/** The first radio deliberately represents no workspace, even for a single authorized path.
 * @type {HTMLInputElement[]} */
const choices = []
try {
  /** Show the actual shortcut; Chrome may leave conflicting shortcuts unassigned.
   * @type {[{name:string,shortcut:string}[],{workspace?:string},{workspaces:string[]}]} */
  const [commands, { workspace }, { workspaces }] = await Promise.all([
    chrome.commands.getAll(), chrome.storage.local.get('workspace'), chrome.runtime.sendNativeMessage(host, { type: 'list' }),
  ])
  /** Never silently select a different workspace if an authorization is withdrawn.
   * @type {boolean} */
  const revoked = Boolean(workspace && !workspaces.includes(workspace))
  /** Each path is plain text even when it contains HTML punctuation.
   * @type {HTMLFieldSetElement} */
  const fieldset = form.querySelector('fieldset')
  for (/** Canonical root or an explicit pause.
   * @type {string} */ const path of ['', ...workspaces]) {
    /** The full path is visible and clickable, with no truncation of similar names.
     * @type {HTMLLabelElement} */
    const label = document.createElement('label')
    /** Keep native keyboard and assistive technology support.
     * @type {HTMLInputElement} */
    const radio = document.createElement('input')
    radio.id = `workspace-${choices.length}`
    label.htmlFor = radio.id
    radio.type = 'radio'
    radio.name = 'workspace'
    radio.value = path
    radio.checked = path === (revoked ? '' : workspace || '')
    label.append(radio, path || '暂停记录')
    fieldset.append(label)
    choices.push(radio)
  }
  /** Use the current Chrome binding instead of assuming the suggested key was free.
   * @type {string|undefined} */
  const key = commands.find(/** Locate the capture command, not the popup action.
   * @param {{name:string}} item Chrome command.
   * @returns {boolean} */ item => item.name === 'capture')?.shortcut
  document.querySelector('#shortcut').textContent = key ? `按 ${key} 将当前网址记入 links.md，不抓取正文。` : '请在 chrome://extensions/shortcuts 设置记录快捷键。'
  message.textContent = revoked ? '原工作区已取消授权，请重新选择。' : '固定扩展图标，按快捷键后查看记录结果。'
  form.addEventListener('submit', save)
  form.hidden = false
}
catch {
  message.classList.add('error')
  message.textContent = '无法读取工作区。请按安装说明运行 register.js，检查扩展 ID 后重新打开。'
}
