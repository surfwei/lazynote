import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'

dayjs.extend(utc)

/** Format calendar days in UTC so the browser cannot shift a workspace date.
 * @type {Intl.DateTimeFormat|undefined} */
let calendar
/** History timestamps need both the workspace zone and regional conventions.
 * @type {Intl.DateTimeFormat|undefined} */
let historyClock

/** Apply only a server-validated locale, never a draft input.
 * @param {Pick<import('../settings.js').Settings,'language'|'timeZone'>} settings Saved language and calendar.
 * @returns {void}
 */
export function applyLocale({ language, timeZone }) {
  if (typeof document !== 'undefined')
    document.documentElement.lang = language
  calendar = language === 'zh-CN' ? undefined : new Intl.DateTimeFormat(language, {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC',
  })
  historyClock = new Intl.DateTimeFormat(language, { timeZone, dateStyle: 'medium', timeStyle: 'medium' })
}

/** Display an ISO calendar day already normalized to the workspace zone.
 * @param {string} day Calendar day, without a time component.
 * @returns {string} Localized date, preserving the default compact style.
 */
export function formatDay(day) {
  /** Reject malformed dates before calling Intl, which throws for NaN.
   * @type {import('dayjs').Dayjs} */
  const date = dayjs.utc(day)
  if (!date.isValid())
    return '日期未知'
  return calendar ? calendar.format(date.valueOf()) : date.format('YYYY.MM.DD')
}

/** Show an audit timestamp using saved workspace settings rather than the computer's time zone.
 * @param {string} instant ISO revision time.
 * @returns {string} Date and time, or the recorded timestamp before settings load.
 */
export function historyTimestamp(instant) {
  return historyClock ? historyClock.format(dayjs(instant).valueOf()) : instant
}
