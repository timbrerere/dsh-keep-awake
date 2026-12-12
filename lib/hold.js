/**
 * Platform awake-hold plumbing for `dsh-keep-awake`.
 *
 * The OS APIs that stop idle sleep and display power-off are scoped to a live
 * process, so a helper process owns the request for as long as it must hold:
 *
 * - Windows: a hidden Windows PowerShell process calls
 *   `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED
 *   [| ES_DISPLAY_REQUIRED])` and re-asserts it until the helper ends.
 * - macOS: `caffeinate -i [-d] -w <Host pid>`.
 * - Linux: `systemd-inhibit --what=idle:sleep --mode=block`.
 *
 * Every helper stops on its own when the Host process disappears, so a crash
 * cannot leave a request behind.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** `ES_CONTINUOUS`: keep the request active until it is cleared or the process ends. */
export const ES_CONTINUOUS = 0x80000000
/** `ES_SYSTEM_REQUIRED`: keep the system from idle-sleeping. */
export const ES_SYSTEM_REQUIRED = 0x00000001
/** `ES_DISPLAY_REQUIRED`: keep the display on and the screen saver away. */
export const ES_DISPLAY_REQUIRED = 0x00000002

/** How often the Windows helper re-asserts its request and checks the Host. */
const RECHECK_SECONDS = 3
/** How many times an unexpectedly ended helper is started again. */
const MAX_RESTARTS = 2
/** Delay before restarting a helper that ended on its own. */
const RESTART_DELAY_MS = 5_000

/**
 * @param error - any thrown value.
 * @returns its message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Render the PowerShell helper program.
 * @param flags - `SetThreadExecutionState` flags to hold.
 * @param parentPid - the Host process whose disappearance ends the hold.
 * @returns the script body.
 */
export function windowsScript(flags, parentPid) {
  // PowerShell has no unsigned integer literal: hand it the unsigned decimal value.
  const held = flags >>> 0
  return [
    "$ErrorActionPreference = 'Stop'",
    `$Flags = ${held}`,
    `$ParentId = ${parentPid}`,
    `$Clear = ${ES_CONTINUOUS}`,
    'Add-Type -Namespace DshKeepAwake -Name NativePower -MemberDefinition @\'',
    '[DllImport("kernel32.dll", SetLastError = true)]',
    'public static extern uint SetThreadExecutionState(uint esFlags);',
    "'@",
    '$null = [DshKeepAwake.NativePower]::SetThreadExecutionState($Flags)',
    'while ($true) {',
    '  $process = Get-Process -Id $ParentId -ErrorAction SilentlyContinue',
    '  if ($null -eq $process) { break }',
    `  Start-Sleep -Seconds ${RECHECK_SECONDS}`,
    '  $null = [DshKeepAwake.NativePower]::SetThreadExecutionState($Flags)',
    '}',
    '$null = [DshKeepAwake.NativePower]::SetThreadExecutionState($Clear)',
  ].join('\r\n')
}

/**
 * Encode a script so command-line quoting and script-file execution policy do
 * not apply to it.
 * @param script - PowerShell source.
 * @returns base64 of its UTF-16LE bytes.
 */
export function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64')
}

/**
 * Build the hold command for this platform.
 * @param keepDisplay - whether the display must stay on, not only the system.
 * @param log - logger used for the unsupported-platform report.
 * @returns the command to spawn, or `undefined` when this platform cannot hold a request.
 */
export function holdPlan(keepDisplay, log) {
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const exe = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    if (!existsSync(exe)) {
      log.warn('keep-awake: Windows PowerShell was not found; no awake hold is available')
      return undefined
    }
    const flags = (ES_CONTINUOUS | ES_SYSTEM_REQUIRED | (keepDisplay ? ES_DISPLAY_REQUIRED : 0)) >>> 0
    return {
      label: 'Windows execution state',
      command: exe,
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encodePowerShell(windowsScript(flags, process.pid)),
      ],
    }
  }
  if (process.platform === 'darwin') {
    const args = keepDisplay ? ['-d', '-i'] : ['-i']
    args.push('-w', String(process.pid))
    return { label: 'caffeinate', command: 'caffeinate', args }
  }
  if (process.platform === 'linux') {
    return {
      label: 'systemd-inhibit',
      command: 'systemd-inhibit',
      args: [
        `--what=${keepDisplay ? 'idle:sleep' : 'sleep'}`,
        '--who=DeepSeek Harness',
        '--why=An agent turn is running',
        '--mode=block',
        'sleep',
        'infinity',
      ],
    }
  }
  log.warn(`keep-awake: ${process.platform} has no awake-hold implementation; nothing is held`)
  return undefined
}

/** Owns the helper process and the platform request it holds. */
export class AwakeHold {
  /**
   * @param log - host logger.
   */
  constructor(log) {
    this.log = log
    this.wanted = false
    this.keepDisplay = true
    this.child = undefined
    this.restarts = 0
    this.restartTimer = undefined
    this.disposed = false
  }

  /** @returns whether a helper currently holds the request. */
  get active() {
    return this.child !== undefined
  }

  /**
   * Start holding, or switch the kind of hold.
   * @param keepDisplay - whether the display must stay on too.
   */
  engage(keepDisplay) {
    if (this.disposed) return
    if (this.wanted && this.keepDisplay === keepDisplay && this.child !== undefined) return
    this.wanted = true
    this.keepDisplay = keepDisplay
    this.restarts = 0
    this.stopChild('restarted')
    this.start()
  }

  /** Stop holding and drop any queued restart. */
  release() {
    if (this.disposed) return
    this.wanted = false
    this.clearRestart()
    this.stopChild('released')
  }

  /** Release and stop reacting to anything further. */
  dispose() {
    this.release()
    this.disposed = true
  }

  /** Spawn one helper for the wanted policy. */
  start() {
    if (this.disposed || !this.wanted || this.child !== undefined) return
    const plan = holdPlan(this.keepDisplay, this.log)
    if (plan === undefined) return
    let child
    try {
      child = spawn(plan.command, plan.args, { windowsHide: true, stdio: 'ignore' })
    } catch (error) {
      this.failed(plan, error)
      return
    }
    child.on('error', (error) => {
      if (this.child !== child) return
      this.child = undefined
      this.failed(plan, error)
    })
    child.on('exit', (code, signal) => {
      if (this.child !== child) return
      this.child = undefined
      if (!this.wanted) return
      this.failed(plan, new Error(`helper exited (code ${String(code)}, signal ${String(signal)})`))
    })
    this.child = child
    this.log.info(`keep-awake: ${plan.label} hold started (helper pid ${String(child.pid)})`)
  }

  /**
   * Report a helper failure and restart it a bounded number of times.
   * @param plan - the command that failed.
   * @param error - what went wrong.
   */
  failed(plan, error) {
    if (this.disposed || !this.wanted) return
    this.log.warn(`keep-awake: ${plan.label} helper failed: ${messageOf(error)}`)
    if (this.restarts >= MAX_RESTARTS) {
      this.log.warn('keep-awake: giving up on the awake hold for this session')
      this.wanted = false
      return
    }
    this.restarts += 1
    this.clearRestart()
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      this.start()
    }, RESTART_DELAY_MS)
    if (typeof this.restartTimer.unref === 'function') this.restartTimer.unref()
  }

  /**
   * Terminate the helper if one is running.
   * @param reason - why, for the log line.
   */
  stopChild(reason) {
    const child = this.child
    this.child = undefined
    if (child === undefined) return
    try {
      child.kill()
    } catch (error) {
      this.log.warn(`keep-awake: could not stop the helper: ${messageOf(error)}`)
    }
    this.log.info(`keep-awake: awake hold ${reason}`)
  }

  /** Drop a queued restart. */
  clearRestart() {
    if (this.restartTimer === undefined) return
    clearTimeout(this.restartTimer)
    this.restartTimer = undefined
  }
}
