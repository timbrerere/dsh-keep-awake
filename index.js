/**
 * Host half of `dsh-keep-awake`: it counts running Agent turns and translates
 * "work in progress" into an OS awake hold (see `lib/hold.js`).
 *
 * Default policy `working` holds only while a turn runs, so an idle DSH does
 * not drain the battery or keep the display on all day. `always` holds for as
 * long as this Host runs; `off` disables the plugin.
 */

import z from '@deepseek-ai/schemastery'
import { AwakeHold } from './lib/hold.js'

/** Accepted wake policies. */
const MODES = ['off', 'working', 'always']

export const Config = z.object({
  mode: z.union(MODES).default('working').volatile(),
  keepDisplay: z.boolean().default(true).volatile(),
  releaseDelaySeconds: z.number().step(1).min(0).max(600).default(15).volatile(),
})

/** The live Agent registry whose running turns this plugin counts. */
export const inject = ['agents']

/**
 * @param error - any thrown value.
 * @returns its message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Count running turns and translate "work in progress" into an awake hold.
 * @param ctx - the plugin context.
 * @param config - resolved volatile configuration.
 */
export function apply(ctx, config) {
  const hold = new AwakeHold(ctx.logger)
  /** Live agents whose driver is running. */
  const running = new Set()
  let releaseTimer

  const wanted = () => {
    const mode = config.mode.get()
    if (mode === 'always') return true
    if (mode !== 'working') return false
    return running.size > 0
  }

  const reconcile = () => {
    if (wanted()) {
      if (releaseTimer !== undefined) {
        clearTimeout(releaseTimer)
        releaseTimer = undefined
      }
      hold.engage(config.keepDisplay.get() !== false)
      return
    }
    if (!hold.active || releaseTimer !== undefined) return
    const delayMs = Math.max(0, Number(config.releaseDelaySeconds.get() ?? 0)) * 1000
    if (delayMs === 0) {
      hold.release()
      return
    }
    releaseTimer = setTimeout(() => {
      releaseTimer = undefined
      if (!wanted()) hold.release()
    }, delayMs)
    if (typeof releaseTimer.unref === 'function') releaseTimer.unref()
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
    ctx.logger.warn(`keep-awake: could not read live agents: ${messageOf(error)}`)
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

  ctx.effect(() => () => {
    if (releaseTimer !== undefined) clearTimeout(releaseTimer)
    hold.dispose()
  }, 'dsh-keep-awake: awake hold')

  reconcile()
  ctx.logger.info(
    `keep-awake: mode ${String(config.mode.get())}, keep display ${String(config.keepDisplay.get() !== false)}`,
  )
}
