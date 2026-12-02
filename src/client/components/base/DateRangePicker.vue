<script setup>
import dayjs from 'dayjs'
import { computed, nextTick, onBeforeUnmount, ref, useId } from 'vue'
import BaseIcon from './BaseIcon.vue'

/** Committed inclusive boundaries and workspace-local current day.
 * @type {Readonly<{start: string, end: string, today: string}>}
 */
const props = defineProps({
  start: { type: String, default: '' },
  end: { type: String, default: '' },
  today: { type: String, default: '' },
})
/** Publish both boundaries together only after completing or clearing a range.
 * @type {(event: 'change', value: {start: string, end: string}) => void}
 */
const emit = defineEmits(['change'])
/** Stable accessible dialog identity.
 * @type {string}
 */
const id = useId()
/** Calendar opener and explicit-close focus return target.
 * @type {import('vue').Ref<HTMLButtonElement | null>}
 */
const trigger = ref(null)
/** Native top-layer dialog element.
 * @type {import('vue').Ref<HTMLElement | null>}
 */
const panel = ref(null)
/** Native popover visibility mirrored for the opener.
 * @type {import('vue').Ref<boolean>}
 */
const opened = ref(false)
/** Day owning the single calendar tab stop.
 * @type {import('vue').Ref<string>}
 */
const focused = ref('')
/** Uncommitted first endpoint, preserved while navigating months.
 * @type {import('vue').Ref<string>}
 */
const anchor = ref('')
/** Hovered or keyboard-focused candidate for the second endpoint.
 * @type {import('vue').Ref<string>}
 */
const candidate = ref('')
/** First day of the visible month.
 * @type {import('vue').Ref<import('dayjs').Dayjs>}
 */
const month = ref(dayjs().startOf('month'))
/** Calendar hierarchy shown inside the same range popover.
 * @type {import('vue').Ref<'days'|'months'|'years'>} */
const view = ref('days')
/** First year of the twelve-year page used for distant date navigation.
 * @type {import('vue').Ref<number>} */
const yearPage = ref(0)
/** Twelve months are local choices, not native operating-system dropdowns.
 * @type {number[]} */
const months = Array.from({ length: 12 }, /** Convert an array offset to a month number.
 * @param {unknown} _ Unused item.
 * @param {number} index Month offset.
 * @returns {number} One-based month. */ (_, index) => index + 1)
/** Visible year choices update only when paging through years.
 * @type {import('vue').ComputedRef<number[]>} */
const years = computed(/** Enumerate a compact year page.
 * @returns {number[]} Twelve consecutive years. */ () => months.map(/** Offset from the year-page start.
 * @param {number} value One-based offset.
 * @returns {number} Selectable year. */ value => yearPage.value + value - 1,
  ),
)
/** Navigation controls describe their current level rather than always saying month.
 * @type {import('vue').ComputedRef<string>} */
const navigationUnit = computed(/** Name the current paging unit.
 * @returns {string} Accessible navigation unit. */ () => view.value === 'years'
    ? '组年份'
    : view.value === 'months'
      ? '年'
      : '个月',
)
/** Monday-first weekday headings.
 * @type {string[]}
 */
const weekdays = ['一', '二', '三', '四', '五', '六', '日']

/** Parse calendar dates without UTC conversion or overflow normalization.
 * @param {string} value ISO calendar date.
 * @returns {import('dayjs').Dayjs | null} Valid local date, otherwise null.
 */
function parseDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    return null
  /** Parsed local calendar value.
   * @type {import('dayjs').Dayjs}
   */
  const date = dayjs(value)
  return date.isValid() && date.format('YYYY-MM-DD') === value
    ? date
    : null
}
/** Workspace today, falling back to the local current day.
 * @type {import('vue').ComputedRef<string>}
 */
const todayIso = computed(/** Resolve the local current calendar date.
 * @returns {string} ISO calendar date.
 */ () => (parseDate(props.today) || dayjs()).format('YYYY-MM-DD'),
)
/** Committed trigger text, unaffected by an unfinished selection.
 * @type {import('vue').ComputedRef<string>}
 */
const display = computed(/** Format committed endpoints without exposing draft state.
 * @returns {string} Range text or selection prompt.
 */ () => parseDate(props.start) && parseDate(props.end)
    ? `${props.start.replaceAll('-', '.')} → ${props.end.replaceAll('-', '.')}`
    : '选择日期范围',
)
/** Ordered highlighted bounds: draft replaces the entire committed highlight.
 * @type {import('vue').ComputedRef<{start: string, end: string}>}
 */
const range = computed(/** Resolve the inclusive visible selection or preview.
 * @returns {{start: string, end: string}} Ordered boundaries, empty when unselected.
 */ () => {
  /** First endpoint of the active draft or committed range.
   * @type {string}
   */
    const first = anchor.value || (parseDate(props.start)
      ? props.start
      : '')
    /** Second endpoint, defaulting to the anchor until a candidate is visited.
   * @type {string}
   */
    const last = anchor.value
      ? candidate.value || anchor.value
      : (parseDate(props.end)
          ? props.end
          : '')
    if (!first || !last)
      return { start: '', end: '' }
    return first <= last
      ? { start: first, end: last }
      : { start: last, end: first }
  },
)
/** Six complete Monday-first weeks with inclusive preview styling.
 * @type {import('vue').ComputedRef<Array<{iso: string, day: number, current: boolean, included: boolean, start: boolean, end: boolean}>>}
 */
const cells = computed(/** Build every visible date and its range membership.
 * @returns {Array<{iso: string, day: number, current: boolean, included: boolean, start: boolean, end: boolean}>} Calendar cells.
 */ () => {
  /** Monday at or before the month begins.
   * @type {import('dayjs').Dayjs}
   */
    const first = month.value.subtract((month.value.day() + 6) % 7, 'day')
    return Array.from({ length: 42 }, /** Resolve one dated cell and endpoint states.
   * @param {unknown} _ Unused array item.
   * @param {number} index Day offset from Monday.
   * @returns {{iso: string, day: number, current: boolean, included: boolean, start: boolean, end: boolean}} Calendar cell.
   */ (_, index) => {
        /** Local date represented by this cell.
     * @type {import('dayjs').Dayjs}
     */
        const date = first.add(index, 'day')
        /** Sortable calendar identity.
     * @type {string}
     */
        const iso = date.format('YYYY-MM-DD')
        return {
          iso,
          day: date.date(),
          current: date.isSame(month.value, 'month'),
          included: Boolean(range.value.start && iso >= range.value.start && iso <= range.value.end),
          start: iso === range.value.start,
          end: iso === range.value.end,
        }
      })
  },
)

/** Keep the panel inside the viewport after layout, scrolling, or resizing.
 * @returns {void}
 */
function positionPanel() {
  if (!opened.value || !trigger.value || !panel.value)
    return
  /** Trigger bounds in viewport coordinates.
   * @type {DOMRect}
   */
  const rect = trigger.value.getBoundingClientRect()
  /** Actual panel size, including its bounded scrolling area.
   * @type {DOMRect}
   */
  const popup = panel.value.getBoundingClientRect()
  /** Available viewport width, including mobile visual viewport constraints.
   * @type {number}
   */
  const width = window.visualViewport?.width || window.innerWidth
  /** Available viewport height.
   * @type {number}
   */
  const height = window.visualViewport?.height || window.innerHeight
  /** Left edge of the visible viewport when pinch-zoomed.
   * @type {number}
   */
  const x = window.visualViewport?.offsetLeft || 0
  /** Top edge of the visible viewport when pinch-zoomed.
   * @type {number}
   */
  const y = window.visualViewport?.offsetTop || 0
  /** Preferred below-trigger position, otherwise above.
   * @type {number}
   */
  const preferredTop = rect.bottom + popup.height + 8 <= y + height
    ? rect.bottom + 6
    : rect.top - popup.height - 6
  panel.value.style.left = `${Math.max(x + 8, Math.min(rect.left, x + width - popup.width - 8))}px`
  panel.value.style.top = `${Math.max(y + 8, Math.min(preferredTop, y + height - popup.height - 8))}px`
}
/** Release viewport tracking when closed or unmounted.
 * @returns {void}
 */
function removeListeners() {
  window.removeEventListener('resize', positionPanel)
  window.removeEventListener('scroll', positionPanel, true)
  window.visualViewport?.removeEventListener('resize', positionPanel)
  window.visualViewport?.removeEventListener('scroll', positionPanel)
}
/** Focus the roving day after a newly rendered month becomes available.
 * @returns {Promise<void>}
 */
async function focusCell() {
  await nextTick()
  if (opened.value)
    panel.value?.querySelector(`button[data-date="${focused.value}"]`)?.focus({ preventScroll: true })
}
/** Discard incomplete state on every close, without changing filters.
 * @returns {void}
 */
function cancelDraft() {
  anchor.value = ''
  candidate.value = ''
}
/** Close through an explicit action and return focus to the opener.
 * @returns {void}
 */
function close() {
  cancelDraft()
  opened.value = false
  panel.value?.hidePopover()
  removeListeners()
  trigger.value?.focus({ preventScroll: true })
}
/** Open at the committed start or today, or close an already-open panel.
 * @returns {Promise<void>}
 */
async function toggle() {
  if (opened.value) {
    close()
    return
  }
  cancelDraft()
  /** Selected day or local current day for the initial focus.
   * @type {import('dayjs').Dayjs}
   */
  const initial = parseDate(props.start) || parseDate(props.end) || dayjs(todayIso.value)
  focused.value = initial.format('YYYY-MM-DD')
  month.value = initial.startOf('month')
  view.value = 'days'
  panel.value?.showPopover()
  opened.value = true
  await nextTick()
  positionPanel()
  await focusCell()
}
/** Cancel native light-dismissed drafts without redirecting outside-click focus.
 * @param {Event} event Native beforetoggle event.
 * @returns {void}
 */
function onBeforeToggle(event) {
  if (/** @type {ToggleEvent} */ (event).newState === 'closed') {
    opened.value = false
    cancelDraft()
    removeListeners()
  }
}
/** Track native visibility and install viewport listeners only while open.
 * @param {Event} event Native toggle event.
 * @returns {void}
 */
function onToggle(event) {
  opened.value = /** @type {ToggleEvent} */ (event).newState === 'open'
  if (!opened.value) {
    cancelDraft()
    removeListeners()
    return
  }
  window.addEventListener('resize', positionPanel)
  window.addEventListener('scroll', positionPanel, true)
  window.visualViewport?.addEventListener('resize', positionPanel)
  window.visualViewport?.addEventListener('scroll', positionPanel)
  positionPanel()
}
/** Publish a completed range or an explicit empty range in one event.
 * @param {string} start Inclusive start date, or empty string.
 * @param {string} end Inclusive end date, or empty string.
 * @returns {void}
 */
function commit(start, end) {
  emit('change', { start, end })
  close()
}
/** Start an uncommitted selection or finish it, including reverse and same-day ranges.
 * @param {string} iso Chosen ISO calendar day.
 * @returns {void}
 */
function choose(iso) {
  focused.value = iso
  if (!anchor.value) {
    anchor.value = iso
    candidate.value = iso
    return
  }
  commit(iso < anchor.value
    ? iso
    : anchor.value, iso < anchor.value
    ? anchor.value
    : iso)
}
/** Preview a hovered day only while choosing the second endpoint.
 * @param {string} iso Candidate ISO day.
 * @returns {void}
 */
function preview(iso) {
  if (anchor.value)
    candidate.value = iso
}
/** Update the roving stop and keyboard preview on date focus.
 * @param {string} iso Focused ISO day.
 * @returns {void}
 */
function focusDay(iso) {
  focused.value = iso
  preview(iso)
}
/** Change months without discarding an unfinished first endpoint.
 * @param {number} offset Number of months to move.
 * @returns {void}
 */
function navigate(offset) {
  /** Focus date shifted with day-of-month clamping supplied by dayjs.
   * @type {import('dayjs').Dayjs}
   */
  const target = (parseDate(focused.value) || month.value).add(offset, 'month')
  focused.value = target.format('YYYY-MM-DD')
  month.value = target.startOf('month')
}

/** Switch calendar levels while preserving any unfinished range anchor.
 * @param {'days'|'months'|'years'} next Desired selection level.
 * @returns {Promise<void>} Repositions and focuses the appropriate calendar choice.
 */
async function showView(next) {
  view.value = next
  if (next === 'years')
    yearPage.value = Math.floor(month.value.year() / 12) * 12
  await nextTick()
  positionPanel()
  if (next === 'days') {
    await focusCell()
  }
  else {
    panel.value?.querySelector('.period-grid button[aria-pressed="true"], .period-grid button:not(:disabled)')?.focus({ preventScroll: true })
  }
}
/** Select a year, then choose a month without committing date boundaries.
 * @param {number} year Visible year.
 * @returns {void} Opens the month grid for the selected year.
 */
function chooseYear(year) {
  month.value = month.value.year(year)
  focused.value = month.value.format('YYYY-MM-DD')
  void showView('months')
}
/** Select a month and return to the actual range day selection.
 * @param {number} value One-based month.
 * @returns {void} Shows the selected month's dates.
 */
function chooseMonth(value) {
  month.value = month.value.month(value - 1).startOf('month')
  focused.value = month.value.format('YYYY-MM-DD')
  void showView('days')
}
/** Page according to the visible calendar level.
 * @param {number} direction Previous or next page.
 * @returns {void} Never commits or discards the pending range.
 */
function navigatePeriod(direction) {
  if (view.value === 'years') {
    yearPage.value += direction * 12
  }
  else if (view.value === 'months') {
    month.value = month.value.add(direction, 'year')
    focused.value = month.value.format('YYYY-MM-DD')
  }
  else {
    navigate(direction)
  }
}
/** Cancel from anywhere in the panel, restoring opener focus only for Escape.
 * @param {KeyboardEvent} event Keyboard input.
 * @returns {void}
 */
function onPanelKeydown(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
  }
}
/** Implement Monday-first roving keyboard navigation; native buttons handle selection.
 * @param {KeyboardEvent} event Keyboard input on a calendar date.
 * @returns {void}
 */
function onCalendarKeydown(event) {
  /** Current roving date.
   * @type {import('dayjs').Dayjs | null}
   */
  const date = parseDate(focused.value)
  if (!date)
    return
  /** Navigation destination.
   * @type {import('dayjs').Dayjs}
   */
  let target = date
  switch (event.key) {
    case 'ArrowLeft':
      target = date.subtract(1, 'day')
      break
    case 'ArrowRight':
      target = date.add(1, 'day')
      break
    case 'ArrowUp':
      target = date.subtract(7, 'day')
      break
    case 'ArrowDown':
      target = date.add(7, 'day')
      break
    case 'Home':
      target = date.subtract((date.day() + 6) % 7, 'day')
      break
    case 'End':
      target = date.add(6 - (date.day() + 6) % 7, 'day')
      break
    case 'PageUp':
      target = date.subtract(1, event.shiftKey ? 'year' : 'month')
      break
    case 'PageDown':
      target = date.add(1, event.shiftKey ? 'year' : 'month')
      break
    default:
      return
  }
  event.preventDefault()
  focused.value = target.format('YYYY-MM-DD')
  month.value = target.startOf('month')
  preview(focused.value)
  void focusCell()
}
onBeforeUnmount(removeListeners)
</script>

<template>
  <button
    ref="trigger" class="range-trigger" type="button" :aria-label="`日期范围：${display}`"
    aria-haspopup="dialog" :aria-expanded="opened" :aria-controls="id" @click="toggle"
  >
    <BaseIcon name="calendar" /><span>{{ display }}</span>
  </button>
  <div
    :id="id" ref="panel" class="range-panel" popover="auto" role="dialog" aria-label="日期范围"
    :aria-describedby="`${id}-status`" @beforetoggle="onBeforeToggle" @toggle="onToggle" @keydown="onPanelKeydown"
  >
    <header class="range-heading">
      <button type="button" :aria-label="`日期范围：上一${navigationUnit}`" :disabled="view === 'years' && yearPage <= 0" @click="navigatePeriod(-1)">
        <BaseIcon name="previous" />
      </button>
      <span v-if="view === 'years'" class="period-title" aria-live="polite">{{ yearPage }} – {{ yearPage + 11 }}</span>
      <div v-else class="period-titles">
        <button class="period-title" type="button" :aria-label="`选择年份，当前 ${month.year()} 年`" @click="showView('years')">
          {{ month.year() }} 年
        </button>
        <button v-if="view === 'days'" class="period-title" type="button" :aria-label="`选择月份，当前 ${month.month() + 1} 月`" @click="showView('months')">
          {{ month.month() + 1 }} 月
        </button>
      </div>
      <button type="button" :aria-label="`日期范围：下一${navigationUnit}`" :disabled="view === 'years' && yearPage + 12 > 9999" @click="navigatePeriod(1)">
        <BaseIcon name="next" />
      </button>
    </header>
    <p :id="`${id}-status`" class="range-status" role="status">
      {{ view === 'years' ? '请选择年份' : view === 'months' ? '请选择月份' : anchor ? '请选结束日期' : '请选择开始日期' }}
    </p>
    <div v-if="view === 'years'" class="period-grid" role="group" aria-label="选择年份">
      <button v-for="year in years" :key="year" type="button" :data-year="year" :disabled="year < 1 || year > 9999" :aria-pressed="year === month.year()" @click="chooseYear(year)">
        {{ year }} 年
      </button>
    </div>
    <div v-else-if="view === 'months'" class="period-grid" role="group" :aria-label="`${month.year()} 年月份`">
      <button v-for="value in months" :key="value" type="button" :data-month="value" :aria-pressed="value === month.month() + 1" @click="chooseMonth(value)">
        {{ value }} 月
      </button>
    </div>
    <div v-if="view === 'days'" class="range-weekdays" aria-hidden="true">
      <span v-for="weekday in weekdays" :key="weekday">{{ weekday }}</span>
    </div>
    <div v-if="view === 'days'" class="range-grid" role="group" :aria-label="`${month.format('YYYY 年 M 月')}日期`" @keydown="onCalendarKeydown">
      <button
        v-for="cell in cells" :key="cell.iso" type="button" :data-date="cell.iso"
        :tabindex="cell.iso === focused ? 0 : -1" :aria-pressed="cell.included"
        :aria-label="`${cell.iso}${cell.start ? '，开始日期' : ''}${cell.end ? '，结束日期' : ''}`"
        :aria-current="cell.iso === todayIso ? 'date' : undefined"
        :class="{ 'outside': !cell.current, 'included': cell.included, 'range-start': cell.start, 'range-end': cell.end, 'today': cell.iso === todayIso }"
        @focus="focusDay(cell.iso)" @pointerenter="preview(cell.iso)" @click="choose(cell.iso)"
      >
        {{ cell.day }}
      </button>
    </div>
    <footer class="range-footer">
      <button type="button" @click="commit(todayIso, todayIso)">
        今日
      </button>
      <button type="button" @click="commit('', '')">
        清除
      </button>
    </footer>
  </div>
</template>

<style scoped>
.range-trigger { display: inline-flex; align-items: center; gap: 7px; max-width: 100%; min-height: 32px; padding: 4px 9px; border: 1px solid var(--rule); border-radius: 4px; font-size: 15px; background: var(--paper); }
.range-trigger i { flex: none; color: var(--muted); }
.range-trigger span { min-width: 0; }
.range-panel { box-sizing: border-box; position: fixed; inset: auto; margin: 0; width: min(304px, calc(100vw - 16px)); max-height: calc(100dvh - 16px); overflow-y: auto; padding: 12px; border: 1px solid var(--rule); border-radius: 6px; background: var(--paper); color: var(--ink); font: inherit; box-shadow: 0 8px 26px #24232120; }
.range-heading { display: flex; align-items: center; justify-content: space-between; }
.range-heading .period-title { width: auto; min-height: 30px; padding: 2px 6px; font-size: 16px; font-weight: 500; }
.period-titles { display: flex; align-items: center; gap: 2px; }
.period-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding: 6px 0 12px; }
.period-grid button { min-height: 40px; border-radius: 4px; font-size: 15px; }
.period-grid button[aria-pressed="true"] { background: var(--accent); color: #fff; }
.period-grid button:disabled { cursor: not-allowed; }
.range-heading button { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 4px; font-size: 25px; }
.range-status { margin: 6px 0 10px; color: var(--muted); text-align: center; font-size: 14px; }
.range-weekdays, .range-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); text-align: center; }
.range-weekdays { margin-bottom: 5px; font-size: 14px; color: var(--muted); }
.range-grid { gap: 4px 0; }
.range-grid button { box-sizing: border-box; min-width: 0; height: 34px; margin: 0; padding: 0; border: 0; border-radius: 0; font-size: 15px; background: transparent; }
.range-grid button.outside { color: var(--muted); }
.range-grid button.today { box-shadow: inset 0 0 0 1px var(--accent-rule); }
.range-grid button.included { color: var(--accent-hover); background: var(--accent-wash); }
.range-grid button.included:nth-child(7n + 1), .range-grid button.range-start { border-top-left-radius: 5px; border-bottom-left-radius: 5px; }
.range-grid button.included:nth-child(7n), .range-grid button.range-end { border-top-right-radius: 5px; border-bottom-right-radius: 5px; }
.range-grid button.range-start, .range-grid button.range-end { background: var(--accent); color: #fff; box-shadow: none; }
.range-panel button:hover:not(:disabled) { background: var(--paper-inset); color: var(--ink); }
.range-grid button.included:hover { background: var(--accent-wash); color: var(--accent-hover); }
.range-grid button.range-start:hover, .range-grid button.range-end:hover { background: var(--accent-hover); color: #fff; }
.range-panel button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.range-grid button.range-start:focus-visible, .range-grid button.range-end:focus-visible { outline-color: #fff; outline-offset: -3px; }
.range-footer { display: flex; justify-content: space-between; padding-top: 9px; margin-top: 9px; border-top: 1px solid var(--rule); }
.range-footer button { padding: 4px 8px; border-radius: 3px; font-size: 15px; }
</style>
