/**
 * Pure hold-decision policy for `dsh-keep-awake`.
 *
 * The Host half collects facts — how many agent turns and background jobs are
 * running, whether a manual hold is active, the local clock, the configured
 * active hours, and the latest power sample — and this module turns them into
 * one decision. Nothing here touches a timer, a process, or the filesystem, so
 * every rule (including the ones that depend on wall-clock time) is testable by
 * injecting `now`.
 *
 * Precedence, highest first:
 *
 * 1. A manual hold that has not expired holds, even when `mode` is `off`.
 * 2. `mode: 'off'` never holds.
 * 3. An `activeHours` window restricts when holding is allowed.
 * 4. Power guards: `acOnly` and `batteryFloorPercent` refuse to hold on battery.
 * 5. `mode: 'always'` holds; `mode: 'working'` holds only while work runs.
 *
 * An unparsable `activeHours` value is treated as "all day" and reported in
 * `reasons`, so a typo degrades to the previous behaviour instead of silently
 * pinning the machine awake or never holding at all.
 */

/** Accepted wake policies. */
export const MODES = ['off', 'working', 'always']

/** Decision codes, in the order they can be produced. */
export const CODES = [
  'off',
  'idle',
  'working',
  'always',
  'manual',
  'outside-hours',
  'battery-floor',
  'on-battery',
  'unknown',
]

const TIME_PATTERN = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/

/**
 * @param {unknown} value - any configured value.
 * @returns {number} a non-negative whole count.
 */
function countOf(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return 0
  return Math.floor(number)
}

/**
 * @param {unknown} value - a percentage.
 * @returns {number} the value clamped to 0–100, or 0 when it is not a number.
 */
function percentOf(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.min(100, Math.max(0, number))
}

/**
 * @param {unknown} value - a clock value.
 * @returns {number} epoch milliseconds; `Date.now()` when the value is unusable.
 */
function epochOf(value) {
  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isFinite(time) ? time : Date.now()
  }
  const number = Number(value)
  return Number.isFinite(number) ? number : Date.now()
}

/**
 * @param {string} hours - hour digits.
 * @param {string} minutes - minute digits.
 * @returns {number | null} minutes since local midnight, or null when invalid.
 */
function minutesOf(hours, minutes) {
  const hour = Number(hours)
  const minute = Number(minutes)
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return hour * 60 + minute
}

/**
 * @param {number} minutes - minutes since midnight.
 * @returns {string} `HH:MM`.
 */
function clockOf(minutes) {
  const hour = String(Math.floor(minutes / 60)).padStart(2, '0')
  const minute = String(minutes % 60).padStart(2, '0')
  return `${hour}:${minute}`
}

/**
 * Parse an `activeHours` window.
 *
 * Accepted: `''` (all day) and `HH:MM-HH:MM`; one-digit hours are accepted and
 * normalized. A window whose start and end are equal is treated as all day.
 *
 * @param {unknown} value - the configured string.
 * @returns {{valid: boolean, empty: boolean, start: number | null, end: number | null, text: string}} the parsed window.
 */
export function parseActiveHours(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') return { valid: true, empty: true, start: null, end: null, text: '' }
  const match = TIME_PATTERN.exec(text)
  if (match === null) return { valid: false, empty: false, start: null, end: null, text }
  const start = minutesOf(match[1], match[2])
  const end = minutesOf(match[3], match[4])
  if (start === null || end === null) return { valid: false, empty: false, start: null, end: null, text }
  return { valid: true, empty: false, start, end, text: `${clockOf(start)}-${clockOf(end)}` }
}

/**
 * Whether a local wall-clock time falls in a parsed window.
 *
 * The start is inclusive and the end exclusive. A window with `start > end`
 * crosses midnight, so `22:00-06:00` contains 23:30 and 05:59 but not 06:00.
 * An empty window and a zero-length window are always open.
 *
 * @param {number} minutes - minutes since local midnight.
 * @param {ReturnType<typeof parseActiveHours>} window - the parsed window.
 * @returns {boolean} whether holding is allowed at that time.
 */
export function withinActiveHours(minutes, window) {
  if (!window || !window.valid || window.empty) return true
  if (window.start === null || window.end === null) return true
  if (window.start === window.end) return true
  if (window.start < window.end) return minutes >= window.start && minutes < window.end
  return minutes >= window.start || minutes < window.end
}

/**
 * Normalize a power sample.
 * @param {unknown} power - `{ onBattery, percent }` or null.
 * @returns {{onBattery: boolean, percent: number | null} | null} the sample, or null when unknown.
 */
function powerOf(power) {
  if (power === null || power === undefined || typeof power !== 'object') return null
  const onBattery = power.onBattery === true
  const percent = power.percent === null || power.percent === undefined
    ? null
    : Number.isFinite(Number(power.percent))
      ? percentOf(power.percent)
      : null
  return { onBattery, percent }
}

/**
 * The decision with the power guards neutralized: whether the machine would be
 * held awake if the power source were unknown. The Host uses this to decide
 * whether a power sample is worth taking at all — an idle machine must not
 * spawn a probe every minute just to learn it has nothing to protect.
 *
 * @param {object} [input] - the same facts `decideHold` accepts.
 * @returns {{hold: boolean, reasons: string[], code: string}} the power-free decision.
 */
export function baseHold(input = {}) {
  return decideHold({ ...input, power: null, acOnly: false, batteryFloorPercent: 0 })
}

/**
 * Decide whether the machine should be held awake right now.
 * @param {object} input - the collected facts.
 * @param {'off' | 'working' | 'always'} [input.mode] - configured policy.
 * @param {number} [input.runningAgents] - live agent turns.
 * @param {number} [input.runningJobs] - background jobs in `running` or `stopping`.
 * @param {Date | number} [input.now] - the instant to evaluate against.
 * @param {number | null} [input.manualHoldUntil] - epoch ms of a manual hold.
 * @param {string} [input.activeHours] - `''` or `HH:MM-HH:MM`.
 * @param {{onBattery: boolean, percent: number | null} | null} [input.power] - latest sample; null = unknown.
 * @param {boolean} [input.acOnly] - refuse to hold on battery.
 * @param {number} [input.batteryFloorPercent] - refuse to hold at or below this charge; 0 disables.
 * @returns {{hold: boolean, reasons: string[], code: string}} the decision.
 */
export function decideHold(input = {}) {
  const source = input ?? {}
  const mode = MODES.includes(source.mode) ? source.mode : 'working'
  const now = epochOf(source.now)
  const runningAgents = countOf(source.runningAgents)
  const runningJobs = countOf(source.runningJobs)
  const manualUntil = Number.isFinite(Number(source.manualHoldUntil)) && source.manualHoldUntil !== null
    ? Number(source.manualHoldUntil)
    : null
  const manualRemainingMs = manualUntil === null ? 0 : Math.max(0, manualUntil - now)
  const hours = parseActiveHours(source.activeHours)
  const power = powerOf(source.power)
  const acOnly = source.acOnly === true
  const floor = percentOf(source.batteryFloorPercent)

  const reasons = []
  if (mode !== source.mode) reasons.push(`unknown mode ${JSON.stringify(String(source.mode))}; treating it as working`)
  reasons.push(`running: ${runningAgents} agent(s), ${runningJobs} background job(s)`)
  if (power === null) {
    reasons.push('power: unknown; treated as AC power')
  } else {
    const sourceName = power.onBattery ? 'battery' : 'AC power'
    reasons.push(power.percent === null
      ? `power: ${sourceName}, charge unknown`
      : `power: ${sourceName}, ${power.percent}%`)
  }
  if (!hours.valid) {
    reasons.push(`activeHours ${JSON.stringify(hours.text)} is not HH:MM-HH:MM; treated as all day`)
  } else if (!hours.empty) {
    reasons.push(`active hours: ${hours.text}`)
  }

  if (manualRemainingMs > 0) {
    reasons.push(`manual hold: ${Math.ceil(manualRemainingMs / 1000)}s remaining`)
    return { hold: true, reasons, code: 'manual' }
  }
  if (mode === 'off') {
    reasons.push('mode is off')
    return { hold: false, reasons, code: 'off' }
  }
  {
    const date = new Date(now)
    const minutes = date.getHours() * 60 + date.getMinutes()
    if (hours.valid && !withinActiveHours(minutes, hours)) {
      reasons.push(`outside active hours ${hours.text}`)
      return { hold: false, reasons, code: 'outside-hours' }
    }
  }
  if (power !== null) {
    if (acOnly && power.onBattery) {
      reasons.push('on battery power and acOnly is on')
      return { hold: false, reasons, code: 'on-battery' }
    }
    if (floor > 0 && power.percent !== null && power.percent <= floor) {
      reasons.push(`battery ${power.percent}% is at or below the floor ${floor}%`)
      return { hold: false, reasons, code: 'battery-floor' }
    }
  }
  if (mode === 'always') {
    reasons.push('mode is always')
    return { hold: true, reasons, code: 'always' }
  }
  if (runningAgents + runningJobs > 0) {
    reasons.push('work in progress')
    return { hold: true, reasons, code: 'working' }
  }
  reasons.push('no running agents or background jobs')
  return { hold: false, reasons, code: 'idle' }
}
