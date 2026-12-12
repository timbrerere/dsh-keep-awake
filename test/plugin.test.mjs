/**
 * Integration tests for the Host half.
 *
 * These import the real `apply()` from `index.js` and drive it through a fake
 * Cordis context: the registered tools, the agent and job events, and the
 * hold/release calls all go through the production code paths. The platform
 * hold and the power probe are replaced with recording doubles, so the suite
 * never spawns a PowerShell helper.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../index.js'

/**
 * @param {object} [overrides] - config values to override.
 * @returns {[Record<string, {get: () => unknown}>, Record<string, unknown>]} the accessor config and its values.
 */
function fakeConfig(overrides = {}) {
  const values = {
    mode: 'working',
    keepDisplay: true,
    releaseDelaySeconds: 0,
    activeHours: '',
    acOnly: false,
    batteryFloorPercent: 0,
    ...overrides,
  }
  const config = {}
  for (const key of Object.keys(values)) config[key] = { get: () => values[key] }
  return [config, values]
}

/**
 * @param {object} [options] - doubles and live services.
 * @returns {object} a fake plugin context.
 */
function fakeCtx(options = {}) {
  const listeners = new Map()
  const cleanups = []
  const tools = new Map()
  const logger = {
    infos: [],
    warns: [],
    info(message) { this.infos.push(String(message)) },
    warn(message) { this.warns.push(String(message)) },
  }
  const jobs = options.jobs
  return {
    logger,
    tools: {
      register(definition) {
        if (tools.has(definition.name)) throw new Error(`tool ${definition.name} already registered`)
        tools.set(definition.name, definition)
        return () => { tools.delete(definition.name) }
      },
    },
    agents: {
      list: () => options.agents ?? [],
    },
    get(name) {
      return name === 'jobs' ? jobs : undefined
    },
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const index = list.indexOf(listener)
        if (index !== -1) list.splice(index, 1)
      }
    },
    emit(event, payload) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload)
    },
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') cleanups.push(dispose)
      return () => {}
    },
    dispose() {
      while (cleanups.length > 0) {
        const cleanup = cleanups.pop()
        try {
          cleanup()
        } catch {}
      }
    },
    registeredTools: tools,
  }
}

/**
 * @returns {object} a recording awake hold.
 */
function fakeHold() {
  return {
    active: false,
    engages: 0,
    releases: 0,
    disposed: false,
    engage() {
      if (!this.active) this.engages += 1
      this.active = true
    },
    release() {
      if (this.active) this.releases += 1
      this.active = false
    },
    dispose() {
      this.release()
      this.disposed = true
    },
  }
}

/**
 * @param {{onBattery: boolean, percent: number | null} | null} [value] - initial sample.
 * @returns {object} a recording power monitor.
 */
function fakePower(value = null) {
  return {
    value,
    started: false,
    starts: 0,
    stops: 0,
    disposed: false,
    start() {
      if (!this.started) this.starts += 1
      this.started = true
    },
    stop() {
      if (this.started) this.stops += 1
      this.started = false
    },
    dispose() {
      this.disposed = true
      this.started = false
    },
  }
}

/**
 * A fake `ctx.jobs`: owner-fenced `list`, and a synchronous event stream.
 * @param {Array<{id: string, status: string, owner?: string}>} [initial] - tracked jobs.
 * @returns {object} the fake registry.
 */
function fakeJobs(initial = []) {
  const listeners = new Set()
  const registry = {
    state: initial.map(job => ({ ...job })),
    events: {
      subscribe(filter, listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    list(caller) {
      return registry.state
        .filter(job => caller === undefined ? job.owner === undefined : job.owner === caller)
        .map(job => ({ ...job }))
    },
    emit(event) {
      for (const listener of [...listeners]) listener(event)
    },
    setState(next) {
      registry.state = next.map(job => ({ ...job }))
    },
    listenerCount() {
      return listeners.size
    },
  }
  return registry
}

/**
 * Apply the plugin and return everything a test needs to drive it.
 * @param {object} [options] - config overrides, agents, jobs, and doubles.
 * @returns {object} the harness.
 */
function setup(options = {}) {
  const [config, values] = fakeConfig(options.config)
  const jobs = Object.hasOwn(options, 'jobs') ? options.jobs : fakeJobs()
  const ctx = fakeCtx({ agents: options.agents, jobs })
  const hold = fakeHold()
  const power = options.power ?? fakePower(options.powerValue ?? null)
  apply(ctx, config, { hold, power })
  return { ctx, config, values, jobs, hold, power, tools: ctx.registeredTools }
}

/**
 * @param {object} harness - from setup().
 * @param {string} name - tool name.
 * @param {object} [args] - tool arguments.
 * @returns {Promise<any>} the tool's value.
 */
async function run(harness, name, args = {}) {
  const tool = harness.tools.get(name)
  assert.ok(tool, `tool ${name} is registered`)
  return tool.execute(args, {})
}

test('registers the three Agent-facing tools with bilingual descriptions', (t) => {
  const harness = setup()
  t.after(() => harness.ctx.dispose())
  assert.deepEqual([...harness.tools.keys()].sort(), ['keep_awake_hold', 'keep_awake_release', 'keep_awake_status'])
  for (const tool of harness.tools.values()) {
    assert.ok(/保持唤醒|手动保持|清除手动保持/.test(tool.description), `${tool.name} has Chinese guidance`)
    assert.ok(/[A-Za-z]{10,}/.test(tool.description), `${tool.name} has English guidance`)
    assert.equal(typeof tool.output.render, 'function')
  }
})

test('status reports mode, reasons, power, and unavailable jobs', async (t) => {
  const harness = setup({ jobs: undefined })
  t.after(() => harness.ctx.dispose())
  const value = await run(harness, 'keep_awake_status')
  assert.equal(value.mode, 'working')
  assert.equal(value.hold, false)
  assert.equal(value.code, 'idle')
  assert.equal(value.jobs, 'unavailable')
  assert.equal(value.runningJobs, 0)
  assert.equal(value.powerKnown, false)
  assert.ok(Array.isArray(value.reasons) && value.reasons.length > 0)
  assert.ok(harness.ctx.logger.warns.some(line => line.includes('ctx.jobs is unavailable')))
  const rendered = harness.tools.get('keep_awake_status').output.render({}, value)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /保持唤醒/)
  assert.match(rendered[0].text, /Hold:/)
})

test('a manual hold works while the configured mode is off', async (t) => {
  const harness = setup({ config: { mode: 'off' } })
  t.after(() => harness.ctx.dispose())
  const held = await run(harness, 'keep_awake_hold', { minutes: 5 })
  assert.equal(held.ok, true)
  assert.equal(held.minutes, 5)
  assert.ok(held.until > Date.now())
  assert.equal(held.status.hold, true)
  assert.equal(held.status.code, 'manual')
  assert.ok(held.status.manualHoldSeconds > 0 && held.status.manualHoldSeconds <= 300)
  assert.equal(harness.hold.active, true)
  assert.equal(harness.hold.engages, 1)
  const rendered = harness.tools.get('keep_awake_hold').output.render({}, held)
  assert.match(rendered[0].text, /已手动保持唤醒 5 分钟/)
  assert.match(rendered[0].text, /Manually holding/)
})

test('the hold tool defaults to 30 minutes and caps at 480', async (t) => {
  const harness = setup({ config: { mode: 'off' } })
  t.after(() => harness.ctx.dispose())
  const defaulted = await run(harness, 'keep_awake_hold', {})
  assert.equal(defaulted.minutes, 30)
  const capped = await run(harness, 'keep_awake_hold', { minutes: 9999 })
  assert.equal(capped.minutes, 480)
})

test('the hold tool rejects a non-positive duration', async (t) => {
  const harness = setup()
  t.after(() => harness.ctx.dispose())
  await assert.rejects(run(harness, 'keep_awake_hold', { minutes: 0 }), /positive number/)
  await assert.rejects(run(harness, 'keep_awake_hold', { minutes: -3 }), /positive number/)
})

test('release clears the manual hold and re-evaluates the policy', async (t) => {
  const harness = setup({ config: { mode: 'off' } })
  t.after(() => harness.ctx.dispose())
  await run(harness, 'keep_awake_hold', { minutes: 10 })
  assert.equal(harness.hold.active, true)
  const released = await run(harness, 'keep_awake_release')
  assert.equal(released.ok, true)
  assert.equal(released.released, true)
  assert.equal(released.status.hold, false)
  assert.equal(released.status.code, 'off')
  assert.equal(harness.hold.active, false)
  assert.equal(harness.hold.releases, 1)
})

test('a running background job event engages the hold and its settlement releases it', async (t) => {
  const jobs = fakeJobs()
  const harness = setup({ jobs })
  t.after(() => harness.ctx.dispose())
  assert.equal(harness.jobs.listenerCount(), 1, 'the plugin subscribed to job events')
  jobs.emit({ type: 'registered', job: { id: 'job-1', status: 'running' } })
  let status = await run(harness, 'keep_awake_status')
  assert.equal(status.runningJobs, 1)
  assert.equal(status.jobs, 1)
  assert.equal(status.hold, true)
  assert.equal(status.code, 'working')
  assert.equal(harness.hold.active, true)
  jobs.emit({ type: 'settled', job: { id: 'job-1', status: 'completed' } })
  status = await run(harness, 'keep_awake_status')
  assert.equal(status.runningJobs, 0)
  assert.equal(status.hold, false)
  assert.equal(status.code, 'idle')
  assert.equal(harness.hold.active, false)
})

test('a stopping job still counts as active', async (t) => {
  const jobs = fakeJobs()
  const harness = setup({ jobs })
  t.after(() => harness.ctx.dispose())
  jobs.emit({ type: 'stopping', job: { id: 'job-2', status: 'stopping' } })
  const status = await run(harness, 'keep_awake_status')
  assert.equal(status.runningJobs, 1)
  assert.equal(status.hold, true)
})

test('agent status events engage and release the hold', async (t) => {
  const harness = setup()
  t.after(() => harness.ctx.dispose())
  const agent = { id: 'agent-1', status: 'idle', session: { id: 'session-1' } }
  harness.ctx.emit('agent/status', { agent, status: 'running' })
  assert.equal(harness.hold.active, true)
  let status = await run(harness, 'keep_awake_status')
  assert.equal(status.runningAgents, 1)
  assert.equal(status.code, 'working')
  harness.ctx.emit('agent/status', { agent, status: 'idle' })
  assert.equal(harness.hold.active, false)
  status = await run(harness, 'keep_awake_status')
  assert.equal(status.runningAgents, 0)
})

test('an agent disposed while running stops holding it awake', async (t) => {
  const harness = setup()
  t.after(() => harness.ctx.dispose())
  const agent = { id: 'agent-2', status: 'running', session: { id: 'session-2' } }
  harness.ctx.emit('agent/status', { agent, status: 'running' })
  assert.equal(harness.hold.active, true)
  harness.ctx.emit('agent/disposed', { agent })
  assert.equal(harness.hold.active, false)
})

test('acOnly blocks the hold on battery power and samples only when needed', async (t) => {
  const power = fakePower({ onBattery: true, percent: 77 })
  const harness = setup({ config: { mode: 'always', acOnly: true }, power })
  t.after(() => harness.ctx.dispose())
  assert.equal(power.started, true)
  const status = await run(harness, 'keep_awake_status')
  assert.equal(status.hold, false)
  assert.equal(status.code, 'on-battery')
  assert.deepEqual(status.power, { onBattery: true, percent: 77 })
})

test('the battery floor blocks the hold at the configured percentage', async (t) => {
  const power = fakePower({ onBattery: true, percent: 15 })
  const harness = setup({ config: { mode: 'always', batteryFloorPercent: 20 }, power })
  t.after(() => harness.ctx.dispose())
  const status = await run(harness, 'keep_awake_status')
  assert.equal(status.hold, false)
  assert.equal(status.code, 'battery-floor')
})

test('unknown power never blocks a hold', async (t) => {
  const harness = setup({
    config: { mode: 'always', acOnly: true, batteryFloorPercent: 50 },
    power: fakePower(null),
  })
  t.after(() => harness.ctx.dispose())
  const status = await run(harness, 'keep_awake_status')
  assert.equal(status.powerKnown, false)
  assert.equal(status.hold, true)
  assert.equal(status.code, 'always')
})

test('power sampling is skipped when no power rule is configured', (t) => {
  const harness = setup({ config: { mode: 'always', acOnly: false, batteryFloorPercent: 0 } })
  t.after(() => harness.ctx.dispose())
  assert.equal(harness.power.starts, 0)
})

test('an invalid active-hours string warns once and falls back to all day', async (t) => {
  const harness = setup({ config: { mode: 'always', activeHours: 'not-a-time' } })
  t.after(() => harness.ctx.dispose())
  let status = await run(harness, 'keep_awake_status')
  assert.equal(status.activeHours, 'not-a-time')
  assert.equal(status.hold, true)
  status = await run(harness, 'keep_awake_status')
  assert.equal(status.hold, true)
  const warnings = harness.ctx.logger.warns.filter(line => line.includes('activeHours'))
  assert.equal(warnings.length, 1, 'the invalid value is warned about once, not every reconcile')
})

test('a live active-hours window is honoured by the running plugin', async (t) => {
  const now = new Date()
  const nowMinutes = now.getHours() * 60 + now.getMinutes()
  // A one-hour window that starts two hours from now can never contain "now",
  // whatever time the suite happens to run at.
  const start = (nowMinutes + 120) % (24 * 60)
  const end = (start + 60) % (24 * 60)
  const clock = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  const harness = setup({ config: { mode: 'always', activeHours: `${clock(start)}-${clock(end)}` } })
  t.after(() => harness.ctx.dispose())
  const status = await run(harness, 'keep_awake_status')
  assert.equal(status.hold, false)
  assert.equal(status.code, 'outside-hours')
})

test('a pre-existing running agent is adopted when the row loads', async (t) => {
  const agent = { id: 'agent-3', status: 'running', session: { id: 'session-3' } }
  const harness = setup({ agents: [agent] })
  t.after(() => harness.ctx.dispose())
  const status = await run(harness, 'keep_awake_status')
  assert.equal(status.runningAgents, 1)
  assert.equal(status.hold, true)
})

test('the status renderer always ends with a JSON payload', async (t) => {
  const harness = setup({ config: { mode: 'always' } })
  t.after(() => harness.ctx.dispose())
  const value = await run(harness, 'keep_awake_status')
  const rendered = harness.tools.get('keep_awake_status').output.render({}, value)
  const lines = rendered[0].text.split('\n')
  const payload = JSON.parse(lines[lines.length - 1])
  assert.equal(payload.mode, 'always')
  assert.equal(payload.hold, true)
  assert.deepEqual(payload.power, null)
})

test('power sampling stays off while idle even when a floor is configured', (t) => {
  const harness = setup({ config: { mode: 'working', acOnly: false, batteryFloorPercent: 20 } })
  t.after(() => harness.ctx.dispose())
  assert.equal(harness.power.starts, 0, 'an idle plugin must not probe the power source')
})

test('power sampling starts with work and stops when the work ends', (t) => {
  const harness = setup({ config: { mode: 'working', batteryFloorPercent: 20 } })
  t.after(() => harness.ctx.dispose())
  const agent = { id: 'agent-1', status: 'running', session: { id: 'session-1' } }
  harness.ctx.emit('agent/status', { agent, status: 'running' })
  assert.equal(harness.power.starts, 1)
  assert.equal(harness.power.started, true)
  harness.ctx.emit('agent/status', { agent, status: 'idle' })
  assert.equal(harness.power.started, false, 'releasing the hold also stops sampling')
})

test('mode always keeps sampling because the machine is always held', (t) => {
  const harness = setup({ config: { mode: 'always', batteryFloorPercent: 20 } })
  t.after(() => harness.ctx.dispose())
  assert.equal(harness.power.starts, 1)
})
