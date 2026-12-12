/**
 * Unit tests for the power probe parsers and the cached monitor. No real
 * platform command is executed: every probe dependency is injected.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MIN_SAMPLE_INTERVAL_MS,
  PowerMonitor,
  parsePmsetBattery,
  parseSysfsPower,
  parseWindowsBattery,
  samplePower,
} from '../lib/power.js'

test('the Windows probe JSON is parsed into a sample', () => {
  assert.deepEqual(parseWindowsBattery('{"onBattery":true,"percent":42}'), { onBattery: true, percent: 42 })
  assert.deepEqual(parseWindowsBattery('{"onBattery":false,"percent":null}'), { onBattery: false, percent: null })
  assert.equal(parseWindowsBattery('not json'), null)
  assert.equal(parseWindowsBattery(''), null)
})

test('pmset output is parsed for battery and AC power', () => {
  const battery = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t85%; discharging; 3:12 remaining present: true"
  assert.deepEqual(parsePmsetBattery(battery), { onBattery: true, percent: 85 })
  const ac = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining present: true"
  assert.deepEqual(parsePmsetBattery(ac), { onBattery: false, percent: 100 })
  assert.equal(parsePmsetBattery('garbage'), null)
})

test('Linux sysfs entries report the AC adapter and the battery charge', () => {
  const discharging = [
    { type: 'Mains', online: '0' },
    { type: 'Battery', status: 'Discharging', capacity: '37' },
  ]
  assert.deepEqual(parseSysfsPower(discharging), { onBattery: true, percent: 37 })
  const charging = [
    { type: 'Mains', online: '1' },
    { type: 'Battery', status: 'Charging', capacity: '64' },
  ]
  assert.deepEqual(parseSysfsPower(charging), { onBattery: false, percent: 64 })
  const noAdapter = [{ type: 'Battery', status: 'Discharging', capacity: '12' }]
  assert.deepEqual(parseSysfsPower(noAdapter), { onBattery: true, percent: 12 })
  assert.equal(parseSysfsPower([]), null)
  assert.equal(parseSysfsPower([{ type: 'Mains', online: '1' }]), null)
  assert.equal(parseSysfsPower(null), null)
})

test('samplePower dispatches to the right probe and contains failures', async () => {
  const windows = await samplePower('win32', {
    execFile: async () => ({ stdout: '{"onBattery":false,"percent":null}' }),
  })
  assert.deepEqual(windows, { onBattery: false, percent: null })
  const mac = await samplePower('darwin', {
    execFile: async () => ({ stdout: "Now drawing from 'AC Power'\n 100%; charged" }),
  })
  assert.deepEqual(mac, { onBattery: false, percent: 100 })
  const unknown = await samplePower('aix', { execFile: async () => ({ stdout: '' }) })
  assert.equal(unknown, null)
  await assert.rejects(samplePower('win32', { execFile: async () => { throw new Error('boom') } }), /boom/)
})

test('the monitor caches a sample and clamps its interval to at least 30s', async () => {
  const monitor = new PowerMonitor({
    platform: 'win32',
    execFile: async () => ({ stdout: '{"onBattery":true,"percent":55}' }),
    intervalMs: 100,
  })
  assert.equal(monitor.intervalMs, MIN_SAMPLE_INTERVAL_MS)
  assert.equal(monitor.value, null)
  const sample = await monitor.refresh()
  assert.deepEqual(sample, { onBattery: true, percent: 55 })
  assert.deepEqual(monitor.value, { onBattery: true, percent: 55 })
  monitor.dispose()
})

test('a failed probe yields unknown, warns once per failure streak, and recovers', async () => {
  const warnings = []
  const monitor = new PowerMonitor({
    platform: 'win32',
    execFile: async () => { throw new Error('powershell missing') },
    log: { warn: message => warnings.push(message) },
  })
  assert.equal(await monitor.refresh(), null)
  assert.equal(monitor.value, null)
  assert.equal(warnings.length, 1)
  await monitor.refresh()
  assert.equal(warnings.length, 1, 'a repeated failure does not spam the log')
  monitor.execFile = async () => ({ stdout: '{"onBattery":false,"percent":90}' })
  assert.deepEqual(await monitor.refresh(), { onBattery: false, percent: 90 })
  monitor.execFile = async () => { throw new Error('gone again') }
  assert.equal(await monitor.refresh(), null)
  assert.equal(warnings.length, 2, 'a new failure streak warns again')
  monitor.dispose()
})

test('a disposed monitor stops reporting samples', async () => {
  const monitor = new PowerMonitor({
    platform: 'win32',
    execFile: async () => ({ stdout: '{"onBattery":true,"percent":20}' }),
  })
  monitor.dispose()
  assert.equal(await monitor.refresh(), null)
  assert.equal(monitor.value, null)
})
