/**
 * Power-source sampling for `dsh-keep-awake`.
 *
 * The policy needs to know whether the machine currently draws from battery
 * and how much charge is left, so `acOnly` and `batteryFloorPercent` can keep a
 * low battery from being pinned awake. Sampling is deliberately boring:
 *
 * - Windows: `Win32_Battery` through PowerShell/CIM (no extra dependency).
 * - macOS: `pmset -g batt`.
 * - Linux: `/sys/class/power_supply/*`.
 *
 * Every probe is contained. A failed or unsupported probe yields `null`, which
 * the policy treats as "unknown / AC power", and the failure is logged once per
 * failure streak instead of every 30 seconds. Sampling never throws and never
 * keeps the process alive (the interval is unref'd).
 */

import { execFile as nodeExecFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(nodeExecFile)

/** The shortest interval the sampler will schedule, in milliseconds. */
export const MIN_SAMPLE_INTERVAL_MS = 30_000

/** The interval used when the caller does not ask for one. */
export const DEFAULT_SAMPLE_INTERVAL_MS = 60_000

/** Timeout for one external probe. */
const PROBE_TIMEOUT_MS = 8_000

/** The Windows PowerShell executable used by the probe. */
const WINDOWS_POWERSHELL = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)

/**
 * @param {unknown} error - any thrown value.
 * @returns {string} its message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Parse the compact JSON the Windows probe prints.
 * @param {string} stdout - probe output.
 * @returns {{onBattery: boolean, percent: number | null} | null} the sample, or null when unreadable.
 */
export function parseWindowsBattery(stdout) {
  const text = typeof stdout === 'string' ? stdout.trim() : ''
  if (text === '') return null
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object') return null
    const percent = value.percent === null || value.percent === undefined
      ? null
      : Number.isFinite(Number(value.percent))
        ? Math.min(100, Math.max(0, Math.round(Number(value.percent))))
        : null
    return { onBattery: value.onBattery === true, percent }
  } catch {
    return null
  }
}

/**
 * Parse `pmset -g batt` output.
 * @param {string} stdout - probe output.
 * @returns {{onBattery: boolean, percent: number | null} | null} the sample, or null when it names no power source.
 */
export function parsePmsetBattery(stdout) {
  const text = typeof stdout === 'string' ? stdout : ''
  if (!/Battery Power|AC Power/i.test(text)) return null
  const onBattery = /Battery Power/i.test(text)
  const match = /(\d{1,3})%/.exec(text)
  const percent = match === null ? null : Math.min(100, Math.max(0, Number(match[1])))
  return { onBattery, percent }
}

/**
 * Parse the entries read from `/sys/class/power_supply`.
 * @param {Array<{type?: string, status?: string, capacity?: string | number, online?: string | number}>} entries - one entry per supply.
 * @returns {{onBattery: boolean, percent: number | null} | null} the sample, or null when no battery is present.
 */
export function parseSysfsPower(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return null
  const batteries = entries.filter(entry => entry && entry.type === 'Battery')
  if (batteries.length === 0) return null
  let percent = null
  for (const battery of batteries) {
    const value = Number(battery.capacity)
    if (Number.isFinite(value)) {
      percent = Math.min(100, Math.max(0, Math.round(value)))
      break
    }
  }
  const mains = entries.filter(entry => entry && (entry.type === 'Mains' || entry.type === 'AC'))
  let onBattery
  if (mains.length > 0) {
    onBattery = mains.every(entry => String(entry.online) !== '1')
  } else {
    onBattery = batteries.some(battery => /discharg/i.test(String(battery.status ?? '')))
  }
  return { onBattery, percent }
}

/**
 * The PowerShell program used on Windows. `Win32_Battery` returns nothing on a
 * desktop without a battery, which is reported as AC power with unknown charge.
 * @returns {string} the script body.
 */
export function windowsPowerScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$battery = Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1',
    'if ($null -eq $battery) {',
    '  Write-Output \'{"onBattery":false,"percent":null}\'',
    '  exit 0',
    '}',
    '$percent = $battery.EstimatedChargeRemaining',
    'if ($null -eq $percent) { $percent = $null }',
    '$onBattery = $battery.BatteryStatus -eq 1',
    '@{ onBattery = [bool]$onBattery; percent = $percent } | ConvertTo-Json -Compress',
  ].join('\r\n')
}

/**
 * Read every `/sys/class/power_supply` entry's `type` plus its status fields.
 * @param {typeof readdir} [readdirFn] - directory reader, injectable for tests.
 * @param {typeof readFile} [readFileFn] - file reader, injectable for tests.
 * @returns {Promise<Array<Record<string, string>> | null>} supply entries, or null when unreadable.
 */
export async function readSysfsPowerSupply(readdirFn = readdir, readFileFn = readFile) {
  const root = '/sys/class/power_supply'
  const names = await readdirFn(root)
  const entries = []
  for (const name of names) {
    const base = join(root, String(name))
    const read = async (file) => {
      try {
        return String(await readFileFn(join(base, file), 'utf8')).trim()
      } catch {
        return undefined
      }
    }
    const type = await read('type')
    if (type === 'Battery') {
      entries.push({ name: String(name), type, status: await read('status'), capacity: await read('capacity') })
    } else if (type === 'Mains' || type === 'AC') {
      entries.push({ name: String(name), type, online: await read('online') })
    }
  }
  return entries
}

/**
 * Sample one platform's power state.
 * @param {string} platform - `process.platform`.
 * @param {object} deps - probe dependencies.
 * @param {(file: string, args: string[], options?: object) => Promise<{stdout: string}>} deps.execFile - command runner.
 * @param {typeof readdir} [deps.readdirFn] - Linux directory reader.
 * @param {typeof readFile} [deps.readFileFn] - Linux file reader.
 * @returns {Promise<{onBattery: boolean, percent: number | null} | null>} the sample, or null when unknown.
 */
export async function samplePower(platform, deps) {
  if (platform === 'win32') {
    const script = windowsPowerScript()
    const { stdout } = await deps.execFile(
      WINDOWS_POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 },
    )
    return parseWindowsBattery(stdout)
  }
  if (platform === 'darwin') {
    const { stdout } = await deps.execFile('pmset', ['-g', 'batt'], { timeout: PROBE_TIMEOUT_MS, maxBuffer: 64 * 1024 })
    return parsePmsetBattery(stdout)
  }
  if (platform === 'linux') {
    const entries = await readSysfsPowerSupply(deps.readdirFn, deps.readFileFn)
    return parseSysfsPower(entries)
  }
  return null
}

/**
 * Periodically samples the power source and caches the last result.
 *
 * `value` is `null` until the first probe settles and after any failed probe.
 * Callers read it synchronously while deciding, so a slow probe can never block
 * a hold decision.
 */
export class PowerMonitor {
  /**
   * @param {object} [options] - monitor options.
   * @param {object} [options.log] - host logger.
   * @param {string} [options.platform] - platform to probe; defaults to the runtime platform.
   * @param {Function} [options.execFile] - command runner, injectable for tests.
   * @param {Function} [options.readdirFn] - Linux directory reader.
   * @param {Function} [options.readFileFn] - Linux file reader.
   * @param {number} [options.intervalMs] - sampling interval; clamped to at least 30s.
   * @param {Function} [options.onChange] - called after each probe settles.
   * @param {Function} [options.after] - timer factory, injectable for tests.
   */
  constructor(options = {}) {
    this.log = options.log
    this.platform = options.platform ?? process.platform
    this.execFile = options.execFile ?? execFileAsync
    this.readdirFn = options.readdirFn ?? readdir
    this.readFileFn = options.readFileFn ?? readFile
    this.intervalMs = Math.max(MIN_SAMPLE_INTERVAL_MS, Number(options.intervalMs) || DEFAULT_SAMPLE_INTERVAL_MS)
    this.onChange = options.onChange
    this.after = options.after ?? setInterval
    /** Last successful or failed sample; null means unknown. */
    this.value = null
    this.timer = undefined
    this.warned = false
    this.inFlight = undefined
    this.disposed = false
  }

  /** @returns {boolean} whether the sampling interval is armed. */
  get started() {
    return this.timer !== undefined
  }

  /** Arm the interval and take one sample immediately. Idempotent. */
  start() {
    if (this.disposed || this.timer !== undefined) return
    this.timer = this.after(() => { void this.refresh() }, this.intervalMs)
    if (typeof this.timer?.unref === 'function') this.timer.unref()
    void this.refresh()
  }

  /** Disarm the interval. An in-flight probe still settles but its result is dropped. */
  stop() {
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  /** Stop sampling and forget the last sample, so an idle hold decision never reads a stale charge. */
  reset() {
    this.stop()
    this.value = null
  }

  /** Release timers permanently. */
  dispose() {
    this.disposed = true
    this.stop()
  }

  /**
   * Probe the power source once and cache the result.
   * @returns {Promise<{onBattery: boolean, percent: number | null} | null>} the latest sample.
   */
  async refresh() {
    if (this.disposed) return null
    if (this.inFlight !== undefined) return this.inFlight
    this.inFlight = this.probe().then(
      (value) => {
        this.inFlight = undefined
        if (this.disposed) return null
        this.value = value
        if (value !== null) this.warned = false
        try {
          this.onChange?.(value)
        } catch (error) {
          this.log?.warn(`keep-awake: power change handler failed: ${messageOf(error)}`)
        }
        return value
      },
      (error) => {
        this.inFlight = undefined
        if (this.disposed) return null
        this.value = null
        this.warn(error)
        return null
      },
    )
    return this.inFlight
  }

  /**
   * Run the platform probe with every failure contained.
   * @returns {Promise<{onBattery: boolean, percent: number | null} | null>} the sample, or null.
   */
  async probe() {
    try {
      return await samplePower(this.platform, {
        execFile: this.execFile,
        readdirFn: this.readdirFn,
        readFileFn: this.readFileFn,
      })
    } catch (error) {
      this.warn(error)
      return null
    }
  }

  /**
   * Warn once per failure streak; a successful sample re-arms the warning.
   * @param {unknown} error - the probe failure.
   */
  warn(error) {
    if (this.warned) return
    this.warned = true
    if (this.log) this.log.warn(`keep-awake: power status is unavailable (${messageOf(error)}); treating the machine as on AC power`)
  }
}
