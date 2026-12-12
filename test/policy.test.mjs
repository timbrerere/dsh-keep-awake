/**
 * Unit tests for the pure hold policy.
 *
 * Every rule is exercised with an injected clock, so the active-hours and
 * manual-hold cases are deterministic regardless of when the suite runs.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { baseHold, decideHold, parseActiveHours, withinActiveHours } from '../lib/policy.js'

/**
 * @param {number} hour - local hour.
 * @param {number} minute - local minute.
 * @returns {Date} a local Date on a fixed day.
 */
function at(hour, minute) {
  return new Date(2026, 0, 15, hour, minute, 0, 0)
}

/** Baseline input: AC power, enough charge, no active hours, working mode. */
const BASE = {
  mode: 'working',
  runningAgents: 0,
  runningJobs: 0,
  now: at(10, 0),
  manualHoldUntil: null,
  activeHours: '',
  power: { onBattery: false, percent: 80 },
  acOnly: false,
  batteryFloorPercent: 20,
}

/**
 * @param {object} [overrides] - input fields to override.
 * @returns {object} a complete policy input.
 */
function input(overrides = {}) {
  return { ...BASE, ...overrides }
}

test('mode off never holds', () => {
  const decision = decideHold(input({ mode: 'off', runningAgents: 1 }))
  assert.equal(decision.hold, false)
  assert.equal(decision.code, 'off')
  assert.ok(decision.reasons.some(reason => reason.includes('mode is off')))
})

test('mode always holds while idle', () => {
  const decision = decideHold(input({ mode: 'always' }))
  assert.equal(decision.hold, true)
  assert.equal(decision.code, 'always')
})

test('mode working holds while an agent turn is running', () => {
  const decision = decideHold(input({ runningAgents: 1 }))
  assert.equal(decision.hold, true)
  assert.equal(decision.code, 'working')
  assert.ok(decision.reasons.some(reason => reason.includes('work in progress')))
})

test('mode working holds while a background job is running', () => {
  const decision = decideHold(input({ runningJobs: 2 }))
  assert.equal(decision.hold, true)
  assert.equal(decision.code, 'working')
})

test('mode working releases when all work ends', () => {
  const decision = decideHold(input({ runningAgents: 0, runningJobs: 0 }))
  assert.equal(decision.hold, false)
  assert.equal(decision.code, 'idle')
})

test('an active manual hold outranks mode off', () => {
  const decision = decideHold(input({ mode: 'off', manualHoldUntil: at(10, 30).getTime() }))
  assert.equal(decision.hold, true)
  assert.equal(decision.code, 'manual')
  assert.ok(decision.reasons.some(reason => reason.includes('manual hold')))
})

test('an expired manual hold is ignored', () => {
  const decision = decideHold(input({ mode: 'working', manualHoldUntil: at(9, 59).getTime() }))
  assert.equal(decision.hold, false)
  assert.equal(decision.code, 'idle')
})

test('active hours allow holding inside the window', () => {
  const decision = decideHold(input({ mode: 'always', activeHours: '08:00-23:00', now: at(10, 0) }))
  assert.equal(decision.hold, true)
  assert.equal(decision.code, 'always')
})

test('active hours block holding outside the window', () => {
  const decision = decideHold(input({ mode: 'always', activeHours: '08:00-23:00', now: at(7, 59) }))
  assert.equal(decision.hold, false)
  assert.equal(decision.code, 'outside-hours')
})

test('active-hours boundaries are inclusive at the start and exclusive at the end', () => {
  assert.equal(decideHold(input({ mode: 'always', activeHours: '08:00-23:00', now: at(8, 0) })).hold, true)
  assert.equal(decideHold(input({ mode: 'always', activeHours: '08:00-23:00', now: at(22, 59) })).hold, true)
  assert.equal(decideHold(input({ mode: 'always', activeHours: '08:00-23:00', now: at(23, 0) })).hold, false)
})

test('a cross-midnight window is handled correctly', () => {
  const hours = '22:00-06:00'
  assert.equal(decideHold(input({ mode: 'always', activeHours: hours, now: at(23, 30) })).hold, true)
  assert.equal(decideHold(input({ mode: 'always', activeHours: hours, now: at(1, 30) })).hold, true)
  assert.equal(decideHold(input({ mode: 'always', activeHours: hours, now: at(5, 59) })).hold, true)
  assert.equal(decideHold(input({ mode: 'always', activeHours: hours, now: at(6, 0) })).hold, false)
  assert.equal(decideHold(input({ mode: 'always', activeHours: hours, now: at(12, 0) })).hold, false)
})

test('a zero-length window is treated as all day', () => {
  const window = parseActiveHours('08:00-08:00')
  assert.equal(window.valid, true)
  assert.equal(withinActiveHours(3, window), true)
  assert.equal(decideHold(input({ mode: 'always', activeHours: '08:00-08:00', now: at(3, 0) })).hold, true)
})

test('an invalid active-hours string is treated as all day and reported', () => {
  for (const activeHours of ['abc', '08:00', '25:00-26:00', '08:00-24:00', '08:00-06:60', '-', '08:00-']) {
    const decision = decideHold(input({ mode: 'always', activeHours }))
    assert.equal(decision.hold, true, `expected all-day fallback for ${JSON.stringify(activeHours)}`)
    assert.ok(
      decision.reasons.some(reason => reason.includes('is not HH:MM-HH:MM')),
      `expected an invalid-hours reason for ${JSON.stringify(activeHours)}`,
    )
  }
})

test('unknown power is treated as AC power and does not block holding', () => {
  const decision = decideHold(input({ mode: 'always', power: null, acOnly: true, batteryFloorPercent: 50 }))
  assert.equal(decision.hold, true)
  assert.equal(decision.code, 'always')
  assert.ok(decision.reasons.some(reason => reason.includes('power: unknown')))
})

test('acOnly blocks holding on battery', () => {
  const decision = decideHold(input({ mode: 'always', acOnly: true, power: { onBattery: true, percent: 90 } }))
  assert.equal(decision.hold, false)
  assert.equal(decision.code, 'on-battery')
})

test('acOnly allows holding on AC power', () => {
  const decision = decideHold(input({ mode: 'always', acOnly: true, power: { onBattery: false, percent: 90 } }))
  assert.equal(decision.hold, true)
  assert.equal(decision.code, 'always')
})

test('the battery floor blocks at and below the configured percentage', () => {
  const atFloor = decideHold(input({ mode: 'always', power: { onBattery: true, percent: 20 }, batteryFloorPercent: 20 }))
  assert.equal(atFloor.hold, false)
  assert.equal(atFloor.code, 'battery-floor')
  const aboveFloor = decideHold(input({ mode: 'always', power: { onBattery: true, percent: 21 }, batteryFloorPercent: 20 }))
  assert.equal(aboveFloor.hold, true)
})

test('a battery floor of 0 disables the rule', () => {
  const decision = decideHold(input({ mode: 'always', power: { onBattery: true, percent: 5 }, batteryFloorPercent: 0 }))
  assert.equal(decision.hold, true)
  assert.equal(decision.code, 'always')
})

test('an unknown charge percentage with a floor configured does not block', () => {
  const decision = decideHold(input({ mode: 'always', power: { onBattery: true, percent: null }, batteryFloorPercent: 40 }))
  assert.equal(decision.hold, true)
  assert.equal(decision.code, 'always')
})

test('a manual hold outranks active hours and power guards', () => {
  const decision = decideHold(input({
    mode: 'always',
    now: at(3, 0),
    activeHours: '08:00-23:00',
    acOnly: true,
    power: { onBattery: true, percent: 3 },
    batteryFloorPercent: 20,
    manualHoldUntil: at(4, 0).getTime(),
  }))
  assert.equal(decision.hold, true)
  assert.equal(decision.code, 'manual')
})

test('active hours outrank the power guards, and mode off outranks both', () => {
  const outside = decideHold(input({
    mode: 'always',
    now: at(3, 0),
    activeHours: '08:00-23:00',
    acOnly: true,
    power: { onBattery: true, percent: 5 },
  }))
  assert.equal(outside.code, 'outside-hours')
  const off = decideHold(input({ mode: 'off', now: at(3, 0), activeHours: '08:00-23:00', acOnly: true, power: { onBattery: true } }))
  assert.equal(off.code, 'off')
})

test('negative or fractional counts are clamped', () => {
  assert.equal(decideHold(input({ runningAgents: -2, runningJobs: -1 })).code, 'idle')
  assert.equal(decideHold(input({ runningAgents: 0.4, runningJobs: 0.6 })).code, 'idle')
  assert.equal(decideHold(input({ runningJobs: 1.9 })).code, 'working')
})

test('parseActiveHours normalizes one-digit hours and preserves empty input', () => {
  assert.deepEqual(parseActiveHours(''), { valid: true, empty: true, start: null, end: null, text: '' })
  assert.equal(parseActiveHours('   ').empty, true)
  const window = parseActiveHours('8:05-23:09')
  assert.equal(window.valid, true)
  assert.equal(window.text, '08:05-23:09')
  assert.equal(window.start, 8 * 60 + 5)
  assert.equal(window.end, 23 * 60 + 9)
})

test('an unknown mode falls back to working and says so', () => {
  const decision = decideHold(input({ mode: 'sometimes', runningAgents: 1 }))
  assert.equal(decision.hold, true)
  assert.equal(decision.code, 'working')
  assert.ok(decision.reasons.some(reason => reason.includes('unknown mode')))
})

test('baseHold ignores the power guards, so an idle machine never samples', () => {
  const onBattery = input({ mode: 'always', power: { onBattery: true, percent: 3 }, acOnly: true, batteryFloorPercent: 80 })
  assert.equal(decideHold(onBattery).hold, false, 'the guarded decision refuses to hold')
  assert.equal(baseHold(onBattery).hold, true, 'the power-free decision still wants to hold')
  const idle = input({ mode: 'working', runningAgents: 0, runningJobs: 0, acOnly: true, batteryFloorPercent: 80 })
  assert.equal(baseHold(idle).hold, false)
  assert.equal(baseHold(idle).code, 'idle')
})

test('baseHold still lets a manual hold outrank mode off and active hours', () => {
  const now = at(3, 0)
  const manual = baseHold(input({
    mode: 'off',
    now,
    activeHours: '08:00-23:00',
    manualHoldUntil: now.getTime() + 60_000,
    acOnly: true,
    batteryFloorPercent: 90,
    power: { onBattery: true, percent: 2 },
  }))
  assert.equal(manual.hold, true)
  assert.equal(manual.code, 'manual')
})

test('baseHold agrees with decideHold whenever the power state is unknown', () => {
  const cases = [
    input({ mode: 'off', runningAgents: 1 }),
    input({ mode: 'working', runningAgents: 0, runningJobs: 0 }),
    input({ mode: 'working', runningJobs: 1 }),
    input({ mode: 'always' }),
    input({ mode: 'always', activeHours: '22:00-06:00', now: at(12, 0) }),
    input({ mode: 'working', now: at(10, 0), manualHoldUntil: at(10, 5).getTime() }),
  ]
  for (const value of cases) {
    const neutral = { ...value, power: null, acOnly: true, batteryFloorPercent: 90 }
    assert.equal(baseHold(value).hold, decideHold(neutral).hold)
    assert.equal(baseHold(value).code, decideHold(neutral).code)
  }
})
