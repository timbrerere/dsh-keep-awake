/**
 * Host half of `dsh-keep-awake` 1.1.0.
 *
 * The plugin turns every input it can see — live Agent turns, background jobs,
 * a manual hold, the configured active hours, and the AC/battery state — into
 * one hold decision (`lib/policy.js`) and keeps an OS awake request alive while
 * that decision says "hold" (`lib/hold.js`). It also gives the Agent three
 * tools (`keep_awake_status`, `keep_awake_hold`, `keep_awake_release`) so a
 * long unattended run can be pinned, inspected, and released from inside a
 * conversation.
 *
 * Configuration is volatile: a form write or a patch edit calls
 * `loader/volatile-update` and the new policy applies at once, without
 * restarting the row.
 */

import z from '@deepseek-ai/schemastery'
import { AwakeHold } from './lib/hold.js'
import { JobSensor } from './lib/jobs.js'
import { baseHold, decideHold, parseActiveHours } from './lib/policy.js'
import { PowerMonitor } from './lib/power.js'

/** Accepted wake policies. */
const MODES = ['off', 'working', 'always']

/** Default manual hold when the tool is called without `minutes`. */
const MANUAL_HOLD_DEFAULT_MINUTES = 30
/** Hard cap on one manual hold. */
const MANUAL_HOLD_MAX_MINUTES = 480
/** How often jobs and the manual deadline are reconciled. */
const WATCH_INTERVAL_MS = 5_000

export const Config = z.object({
  mode: z.union(MODES).default('working').volatile(),
  keepDisplay: z.boolean().default(true).volatile(),
  releaseDelaySeconds: z.number().step(1).min(0).max(600).default(15).volatile(),
  activeHours: z.string().default('').volatile(),
  acOnly: z.boolean().default(false).volatile(),
  batteryFloorPercent: z.number().step(1).min(0).max(100).default(20).volatile(),
})

/**
 * The live Agent registry whose running turns this plugin counts, plus the tool
 * registry it publishes the Agent-facing tools through.
 *
 * `jobs` is deliberately not in this list. Cordis has no optional injection in
 * this version: naming a service the composition does not provide keeps the
 * whole row from loading. The plugin acquires `ctx.jobs` at apply time and
 * watches for it while it is missing, so a Host without the job registry still
 * gets agent-turn holds and `jobs: "unavailable"` instead of a dead plugin.
 */
export const inject = ['agents', 'tools']

/** Shared output schema for the status and hold/release tools. */
const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    mode: { type: 'string' },
    hold: { type: 'boolean' },
    code: { type: 'string' },
    ok: { type: 'boolean' },
    minutes: { type: 'number' },
  },
}

/**
 * @param {unknown} error - any thrown value.
 * @returns {string} its message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * @param {unknown} value - any configured number.
 * @returns {number} a finite number, or 0.
 */
function numberOrZero(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

/** Human names for decision codes, both languages. */
const CODE_TEXT = {
  off: ['模式关闭', 'mode off'],
  idle: ['空闲', 'idle'],
  working: ['任务运行中', 'work in progress'],
  always: ['始终保持', 'always'],
  manual: ['手动保持', 'manual hold'],
  'outside-hours': ['不在保持时段', 'outside active hours'],
  'battery-floor': ['电量低于下限', 'battery at or below the floor'],
  'on-battery': ['正在用电池', 'on battery power'],
  unknown: ['未知', 'unknown'],
}

/**
 * @param {{onBattery: boolean, percent: number | null} | null} power - a power sample.
 * @returns {[string, string]} Chinese and English descriptions.
 */
function powerText(power) {
  if (power === null || power === undefined) return ['未知（按交流电处理）', 'unknown (treated as AC)']
  const sourceZh = power.onBattery ? '电池' : '交流电'
  const sourceEn = power.onBattery ? 'battery' : 'AC power'
  if (power.percent === null) return [`${sourceZh}（电量未知）`, `${sourceEn} (charge unknown)`]
  return [`${sourceZh} ${power.percent}%`, `${sourceEn} ${power.percent}%`]
}

/**
 * @param {Record<string, any>} value - a status tool value.
 * @returns {string} the human-readable rendering.
 */
function renderStatus(value) {
  const code = CODE_TEXT[value.code] ?? [String(value.code), String(value.code)]
  const power = powerText(value.power)
  const jobsZh = value.jobs === 'unavailable' ? '后台任务不可用' : `${value.jobs} 个后台任务`
  const jobsEn = value.jobs === 'unavailable' ? 'jobs unavailable' : `${value.jobs} job(s)`
  const lines = [
    `保持唤醒：${value.hold ? '是' : '否'}（${code[0]}）；${value.runningAgents} 个 Agent / ${jobsZh}；电源：${power[0]}`,
    `Hold: ${value.hold ? 'yes' : 'no'} (${code[1]}); ${value.runningAgents} agent(s), ${jobsEn}; power: ${power[1]}`,
  ]
  if (value.manualHoldSeconds > 0) {
    lines.push(`手动保持剩余 ${value.manualHoldSeconds} 秒 / ${value.manualHoldSeconds}s manual hold left`)
  }
  if (Array.isArray(value.reasons) && value.reasons.length > 0) {
    lines.push(`原因 / reasons: ${value.reasons.join('; ')}`)
  }
  lines.push(JSON.stringify({
    mode: value.mode,
    hold: value.hold,
    code: value.code,
    runningAgents: value.runningAgents,
    runningJobs: value.runningJobs,
    jobs: value.jobs,
    manualHoldSeconds: value.manualHoldSeconds,
    power: value.power,
    powerKnown: value.powerKnown,
    activeHours: value.activeHours,
    acOnly: value.acOnly,
    batteryFloorPercent: value.batteryFloorPercent,
  }))
  return lines.join('\n')
}

/**
 * @param {Record<string, any>} value - a hold tool value.
 * @returns {string} the human-readable rendering.
 */
function renderHold(value) {
  const lines = [
    `已手动保持唤醒 ${value.minutes} 分钟，到期时间 ${value.untilLocal}。`,
    `Manually holding the machine awake for ${value.minutes} minute(s), until ${value.untilLocal}.`,
  ]
  if (value.status) {
    const code = CODE_TEXT[value.status.code] ?? [String(value.status.code), String(value.status.code)]
    lines.push(`当前：${value.status.hold ? '保持中' : '未保持'}（${code[0]}）/ now: ${value.status.hold ? 'holding' : 'not holding'} (${code[1]})`)
  }
  lines.push(JSON.stringify({ ok: true, minutes: value.minutes, until: value.until, hold: value.status?.hold ?? false, code: value.status?.code ?? 'manual' }))
  return lines.join('\n')
}

/**
 * @param {Record<string, any>} value - a release tool value.
 * @returns {string} the human-readable rendering.
 */
function renderRelease(value) {
  const lines = [value.released
    ? '已清除手动保持，并重新计算当前策略。'
    : '当前没有手动保持；已重新计算当前策略。',
  value.released
    ? 'The manual hold was cleared and the policy was re-evaluated.'
    : 'There was no manual hold; the policy was re-evaluated.']
  if (value.status) {
    const code = CODE_TEXT[value.status.code] ?? [String(value.status.code), String(value.status.code)]
    lines.push(`当前：${value.status.hold ? '保持中' : '未保持'}（${code[0]}）/ now: ${value.status.hold ? 'holding' : 'not holding'} (${code[1]})`)
  }
  lines.push(JSON.stringify({ ok: true, released: value.released, hold: value.status?.hold ?? false, code: value.status?.code ?? 'off' }))
  return lines.join('\n')
}

/**
 * Host half: collect the policy inputs, hold the machine awake while the policy
 * says so, and publish the Agent-facing tools.
 *
 * @param ctx - the plugin context.
 * @param config - resolved volatile configuration.
 * @param {object} [options] - test seams; the Host never passes this.
 */
export function apply(ctx, config, options = {}) {
  const log = ctx.logger
  const hold = options.hold ?? new AwakeHold(log)
  const power = options.power ?? new PowerMonitor({ log, onChange: () => { reconcile() } })
  /** Live agents whose driver is running. */
  const running = new Set()
  let manualHoldUntil = null
  let manualTimer
  let releaseTimer
  let watchTimer
  let lastDecision = { hold: false, reasons: [], code: 'idle' }
  let hoursWarnedFor
  let jobsWarned = false

  const jobs = new JobSensor({
    log,
    sessions: () => sessionIds(),
    onChange: () => { reconcile() },
  })

  /** @returns {string[]} session ids of the live agents, for owner-fenced job listing. */
  function sessionIds() {
    const ids = []
    try {
      for (const agent of ctx.agents.list()) {
        const id = agent?.session?.id ?? agent?.id
        if (typeof id === 'string' && id) ids.push(id)
      }
    } catch (error) {
      log.warn(`keep-awake: could not read live agents: ${messageOf(error)}`)
    }
    return ids
  }

  /** Attach `ctx.jobs` when the composition provides it. */
  function ensureJobs() {
    if (jobs.available) return true
    let service
    try {
      service = typeof ctx.get === 'function' ? ctx.get('jobs') : undefined
    } catch (error) {
      service = undefined
    }
    if (service === undefined || service === null) {
      if (!jobsWarned) {
        jobsWarned = true
        log.warn('keep-awake: ctx.jobs is unavailable; only Agent turns are counted and background jobs are ignored')
      }
      return false
    }
    return jobs.attach(service)
  }

  /** @returns {boolean} whether any configured rule needs a power sample. */
  function needsPower() {
    return config.acOnly.get() === true || numberOrZero(config.batteryFloorPercent.get()) > 0
  }

  /** Stop power sampling and drop the cached sample, so nothing reads a stale charge. */
  function stopPower() {
    if (typeof power.reset === 'function') power.reset()
    else power.stop?.()
  }

  /** Start or stop power sampling to match the current policy. */
  function syncPower() {
    // Sample only while the machine would otherwise be held. An idle plugin must
    // not spawn a PowerShell probe every minute just to learn it has nothing to
    // protect, and a stale sample must not decide the next hold.
    if (!needsPower() || !baseHold(readInput()).hold) {
      stopPower()
      return
    }
    power.start?.()
  }

  /** @returns {object} the policy input collected from the Host right now. */
  function readInput() {
    const rawHours = String(config.activeHours.get() ?? '')
    const parsed = parseActiveHours(rawHours)
    if (!parsed.valid) {
      if (hoursWarnedFor !== rawHours) {
        hoursWarnedFor = rawHours
        log.warn(`keep-awake: activeHours ${JSON.stringify(rawHours)} is not HH:MM-HH:MM; treating it as all day`)
      }
    } else if (hoursWarnedFor !== undefined) {
      hoursWarnedFor = undefined
    }
    let manualRemaining = 0
    if (manualHoldUntil !== null) {
      manualRemaining = Math.max(0, manualHoldUntil - Date.now())
      if (manualRemaining === 0) {
        manualHoldUntil = null
        if (manualTimer !== undefined) {
          clearTimeout(manualTimer)
          manualTimer = undefined
        }
      }
    }
    return {
      mode: config.mode.get(),
      runningAgents: running.size,
      runningJobs: jobs.available ? jobs.count : 0,
      now: new Date(),
      manualHoldUntil,
      activeHours: rawHours,
      power: power.value ?? null,
      acOnly: config.acOnly.get() === true,
      batteryFloorPercent: numberOrZero(config.batteryFloorPercent.get()),
    }
  }

  /**
   * Apply one decision to the platform hold, keeping the existing release delay
   * semantics so back-to-back turns do not chatter the request.
   * @param {{hold: boolean}} decision - the policy decision.
   */
  function applyDecision(decision) {
    if (decision.hold) {
      if (releaseTimer !== undefined) {
        clearTimeout(releaseTimer)
        releaseTimer = undefined
      }
      hold.engage(config.keepDisplay.get() !== false)
      return
    }
    if (!hold.active || releaseTimer !== undefined) return
    const delayMs = Math.max(0, numberOrZero(config.releaseDelaySeconds.get())) * 1000
    if (delayMs === 0) {
      hold.release()
      return
    }
    releaseTimer = setTimeout(() => {
      releaseTimer = undefined
      reconcile()
    }, delayMs)
    if (typeof releaseTimer.unref === 'function') releaseTimer.unref()
  }

  /** Recompute the decision from every current input and apply it. */
  function reconcile() {
    ensureJobs()
    syncPower()
    const decision = decideHold(readInput())
    lastDecision = decision
    applyDecision(decision)
    return decision
  }

  /**
   * @param {{hold: boolean, code: string, reasons: string[]}} [decision] - a decision to report.
   * @returns {Record<string, any>} the status tool's value.
   */
  function statusValue(decision = lastDecision) {
    const now = Date.now()
    const manualRemaining = manualHoldUntil !== null && manualHoldUntil > now
      ? Math.ceil((manualHoldUntil - now) / 1000)
      : 0
    return {
      mode: String(config.mode.get()),
      hold: decision.hold === true,
      code: decision.code ?? 'unknown',
      reasons: Array.isArray(decision.reasons) ? decision.reasons : [],
      runningAgents: running.size,
      runningJobs: jobs.available ? jobs.count : 0,
      jobs: jobs.available ? jobs.count : 'unavailable',
      manualHoldSeconds: manualRemaining,
      manualHoldUntil: manualRemaining > 0 ? manualHoldUntil : null,
      power: power.value ?? null,
      powerKnown: (power.value ?? null) !== null,
      activeHours: String(config.activeHours.get() ?? ''),
      acOnly: config.acOnly.get() === true,
      batteryFloorPercent: numberOrZero(config.batteryFloorPercent.get()),
      keepDisplay: config.keepDisplay.get() !== false,
      releaseDelaySeconds: numberOrZero(config.releaseDelaySeconds.get()),
    }
  }

  /**
   * Start a manual hold, which outranks every configured rule including
   * `mode: 'off'`.
   * @param {unknown} minutes - requested minutes.
   * @returns {Record<string, any>} the hold tool's value.
   */
  function startManualHold(minutes) {
    const requested = minutes === undefined || minutes === null ? MANUAL_HOLD_DEFAULT_MINUTES : Number(minutes)
    if (!Number.isFinite(requested) || requested <= 0) {
      throw new Error(`keep_awake_hold: minutes must be a positive number, got ${JSON.stringify(minutes)}`)
    }
    const capped = Math.min(MANUAL_HOLD_MAX_MINUTES, Math.max(1, Math.round(requested)))
    manualHoldUntil = Date.now() + capped * 60_000
    if (manualTimer !== undefined) clearTimeout(manualTimer)
    manualTimer = setTimeout(() => {
      manualTimer = undefined
      manualHoldUntil = null
      reconcile()
    }, capped * 60_000)
    if (typeof manualTimer.unref === 'function') manualTimer.unref()
    const decision = reconcile()
    return {
      ok: true,
      minutes: capped,
      until: manualHoldUntil,
      untilLocal: new Date(manualHoldUntil).toLocaleString(),
      status: statusValue(decision),
    }
  }

  /** @returns {Record<string, any>} the release tool's value. */
  function clearManualHold() {
    const released = manualHoldUntil !== null && manualHoldUntil > Date.now()
    manualHoldUntil = null
    if (manualTimer !== undefined) {
      clearTimeout(manualTimer)
      manualTimer = undefined
    }
    const decision = reconcile()
    return { ok: true, released, until: null, status: statusValue(decision) }
  }

  const forget = (agent) => {
    if (!running.delete(agent)) return
    reconcile()
  }

  // An agent that was already running when this row loaded still holds the machine.
  try {
    for (const agent of ctx.agents.list()) {
      if (agent.status === 'running') running.add(agent)
    }
  } catch (error) {
    log.warn(`keep-awake: could not read live agents: ${messageOf(error)}`)
  }

  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'running') {
      if (running.has(agent)) return
      running.add(agent)
      reconcile()
      return
    }
    forget(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => { forget(agent) })
  // A form write updates volatile fields in place, so the new policy applies at once.
  ctx.on('loader/volatile-update', () => { reconcile() })

  // ── Agent-facing tools ────────────────────────────────────────────────────
  ctx.tools.register({
    name: 'keep_awake_status',
    description: [
      '读取 dsh-keep-awake 的当前状态：是否正在保持唤醒、原因、手动保持剩余秒数、运行中的 Agent 与后台任务、电源状态。',
      'Report the current dsh-keep-awake state: whether the computer is being held awake, why, the manual-hold time left, running agents and background jobs, and the power source.',
    ].join('\n'),
    parameters: {},
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderStatus(value ?? {}) }],
    },
    isConcurrencySafe: () => true,
    async execute() {
      const decision = reconcile()
      return statusValue(decision)
    },
  })

  ctx.tools.register({
    name: 'keep_awake_hold',
    description: [
      '手动保持电脑唤醒一段时间（默认 30 分钟，上限 480 分钟），即使配置的 mode 是 off 也生效；用于长任务开始前或需要让机器一直醒着时。',
      'Manually keep the computer awake for a while (default 30 minutes, capped at 480); this works even when the configured mode is off. Use it before a long unattended run.',
    ].join('\n'),
    parameters: {
      minutes: {
        type: 'integer',
        description: '保持的分钟数；默认 30，最大 480 / minutes to hold; default 30, capped at 480',
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderHold(value ?? {}) }],
    },
    isConcurrencySafe: () => false,
    async execute(args) {
      return startManualHold(args?.minutes)
    },
  })

  ctx.tools.register({
    name: 'keep_awake_release',
    description: [
      '清除手动保持，并立即按当前配置重新计算是否仍需要保持唤醒。',
      'Clear the manual hold and immediately re-evaluate the configured policy to decide whether a hold is still needed.',
    ].join('\n'),
    parameters: {},
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderRelease(value ?? {}) }],
    },
    isConcurrencySafe: () => false,
    async execute() {
      return clearManualHold()
    },
  })

  // Jobs and the manual deadline are reconciled on a timer as well: the event
  // stream is best-effort, and a registry that appears late must be picked up.
  ensureJobs()
  watchTimer = setInterval(() => {
    if (!jobs.available) ensureJobs()
    else jobs.reconcile()
    reconcile()
  }, WATCH_INTERVAL_MS)
  if (typeof watchTimer.unref === 'function') watchTimer.unref()

  ctx.effect(() => () => {
    if (releaseTimer !== undefined) clearTimeout(releaseTimer)
    if (manualTimer !== undefined) clearTimeout(manualTimer)
    if (watchTimer !== undefined) clearInterval(watchTimer)
    jobs.dispose()
    power.dispose?.()
    hold.dispose()
  }, 'dsh-keep-awake: awake hold')

  reconcile()
  log.info(
    `keep-awake: mode ${String(config.mode.get())}, keep display ${String(config.keepDisplay.get() !== false)}, active hours ${JSON.stringify(String(config.activeHours.get() ?? ''))}, acOnly ${String(config.acOnly.get() === true)}, battery floor ${String(numberOrZero(config.batteryFloorPercent.get()))}%, jobs ${jobs.available ? 'available' : 'unavailable'}`,
  )
}
