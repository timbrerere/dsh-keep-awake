/**
 * Background-job sensing for `dsh-keep-awake`.
 *
 * A working Agent turn is not the only thing that must keep the machine awake:
 * a background job (`job_output`/`job_list` family) keeps running after the
 * turn that started it has finished. DSH exposes the job registry as
 * `ctx.jobs` (`@deepseek-ai/dsh-jobs`) and its local provider announces every
 * lifecycle commit on `ctx.jobs.events` (`{ owners: 'all' }`).
 *
 * This module listens to those events and also rebuilds its view from
 * `ctx.jobs.list()` on a timer, because a job that settled or was dropped while
 * the listener was not attached must not keep counting. The registry's
 * `list(caller)` is caller-fenced, so reconciliation asks once without a caller
 * (unowned jobs) and once per live Agent session (owned jobs).
 *
 * If the registry is missing, the caller still works: only Agent turns are
 * counted and the status tool reports `jobs: "unavailable"`.
 */

/** Job statuses that count as still running. */
export const ACTIVE_JOB_STATUSES = ['running', 'stopping']

/**
 * @param {string} status - a job status.
 * @returns {boolean} whether that status counts as active.
 */
export function isActiveStatus(status) {
  return ACTIVE_JOB_STATUSES.includes(status)
}

/**
 * @param {unknown} error - any thrown value.
 * @returns {string} its message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Tracks how many background jobs are active, by event and by polling. */
export class JobSensor {
  /**
   * @param {object} [options] - sensor options.
   * @param {object} [options.log] - host logger.
   * @param {() => string[]} [options.sessions] - live Agent session ids used to list owned jobs.
   * @param {(count: number) => void} [options.onChange] - called when the active count changes.
   */
  constructor(options = {}) {
    this.log = options.log
    this.sessions = options.sessions ?? (() => [])
    this.onChange = options.onChange
    /** The attached registry, or undefined when jobs are unavailable. */
    this.jobs = undefined
    /** id → status for every job this sensor has seen. */
    this.states = new Map()
    this.unsubscribe = undefined
    this.subscribeWarned = false
    this.listWarned = false
    this.disposed = false
  }

  /** @returns {boolean} whether a job registry is attached. */
  get available() {
    return this.jobs !== undefined
  }

  /** @returns {number} active jobs (`running` or `stopping`). */
  get count() {
    let count = 0
    for (const status of this.states.values()) {
      if (isActiveStatus(status)) count += 1
    }
    return count
  }

  /** @returns {Array<{id: string, status: string}>} the tracked job views, for diagnostics. */
  get activeJobs() {
    const jobs = []
    for (const [id, status] of this.states) {
      if (isActiveStatus(status)) jobs.push({ id, status })
    }
    return jobs
  }

  /**
   * Attach to a job registry. Idempotent for the same registry.
   * @param {object} jobs - `ctx.jobs`.
   * @returns {boolean} whether a registry is attached now.
   */
  attach(jobs) {
    if (this.disposed || jobs === undefined || jobs === null) return false
    if (jobs === this.jobs) return true
    this.detach()
    this.jobs = jobs
    this.unsubscribe = this.subscribe(jobs)
    this.reconcile()
    return true
  }

  /**
   * Subscribe to every lifecycle event; a registry without the event seam is
   * tolerated and left to polling.
   * @param {object} jobs - `ctx.jobs`.
   * @returns {(() => void) | undefined} the disposer, when the registry returned one.
   */
  subscribe(jobs) {
    try {
      const events = jobs.events
      if (events === undefined || events === null || typeof events.subscribe !== 'function') {
        this.warnSubscribe('the job registry has no event stream')
        return undefined
      }
      const dispose = events.subscribe({ owners: 'all' }, event => { this.handleEvent(event) })
      return typeof dispose === 'function' ? dispose : undefined
    } catch (error) {
      this.warnSubscribe(messageOf(error))
      return undefined
    }
  }

  /**
   * Detect that this registry cannot deliver events, once per attach.
   * @param {string} reason - what was missing.
   */
  warnSubscribe(reason) {
    if (this.subscribeWarned) return
    this.subscribeWarned = true
    if (this.log) this.log.warn(`keep-awake: background job events are unavailable (${reason}); polling every few seconds instead`)
  }

  /**
   * Apply one lifecycle event and notify the owner when the active count moved.
   * @param {{type?: string, job?: {id?: string, status?: string}}} event - a job event.
   */
  handleEvent(event) {
    if (this.disposed || event === null || typeof event !== 'object') return
    const previous = this.count
    const job = event.job
    if (event.type === 'removed') {
      if (job && typeof job.id === 'string') this.states.delete(job.id)
    } else if (job && typeof job.id === 'string' && typeof job.status === 'string') {
      this.states.set(job.id, job.status)
    } else {
      return
    }
    this.notify(previous)
  }

  /**
   * Rebuild the tracked set from the registry. Unreadable registries keep the
   * previous view, so a transient failure does not release a hold.
   */
  reconcile() {
    if (this.disposed || this.jobs === undefined) return
    const next = new Map()
    let successes = 0
    const collect = (caller) => {
      try {
        const jobs = caller === undefined ? this.jobs.list() : this.jobs.list(caller)
        if (!Array.isArray(jobs)) return
        successes += 1
        for (const job of jobs) {
          if (job && typeof job.id === 'string' && typeof job.status === 'string') {
            next.set(job.id, job.status)
          }
        }
      } catch (error) {
        if (!this.listWarned) {
          this.listWarned = true
          if (this.log) this.log.warn(`keep-awake: could not list background jobs: ${messageOf(error)}`)
        }
      }
    }
    collect(undefined)
    for (const session of this.safeSessions()) collect(session)
    if (successes === 0) return
    const previous = this.count
    this.states = next
    this.notify(previous)
  }

  /** @returns {string[]} session ids, with a failing provider contained. */
  safeSessions() {
    try {
      const sessions = this.sessions()
      return Array.isArray(sessions) ? sessions.filter(session => typeof session === 'string' && session !== '') : []
    } catch (error) {
      if (this.log) this.log.warn(`keep-awake: could not read Agent sessions: ${messageOf(error)}`)
      return []
    }
  }

  /**
   * Notify the owner when the count changed.
   * @param {number} previous - the active count before the change.
   */
  notify(previous) {
    if (this.count === previous) return
    try {
      this.onChange?.(this.count)
    } catch (error) {
      if (this.log) this.log.warn(`keep-awake: job change handler failed: ${messageOf(error)}`)
    }
  }

  /** Unsubscribe from the current registry and forget every tracked job. */
  detach() {
    if (typeof this.unsubscribe === 'function') {
      try {
        this.unsubscribe()
      } catch (error) {
        if (this.log) this.log.warn(`keep-awake: could not unsubscribe from job events: ${messageOf(error)}`)
      }
    }
    this.unsubscribe = undefined
    this.jobs = undefined
    this.states = new Map()
  }

  /** Release the subscription and stop tracking. */
  dispose() {
    this.disposed = true
    this.detach()
  }
}
