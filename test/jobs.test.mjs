/**
 * Unit tests for the background-job sensor: event accounting, polling
 * reconciliation, owner-fenced listing, and contained failures.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { JobSensor, isActiveStatus } from '../lib/jobs.js'

/**
 * @param {Array<{id: string, status: string, owner?: string}>} [initial] - tracked jobs.
 * @returns {object} a fake job registry.
 */
function fakeJobs(initial = []) {
  const listeners = new Set()
  return {
    state: initial.map(job => ({ ...job })),
    listed: [],
    throwOnList: false,
    events: {
      subscribe(filter, listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    list(caller) {
      if (this.throwOnList) throw new Error('registry exploded')
      this.listed.push(caller)
      return this.state
        .filter(job => caller === undefined ? job.owner === undefined : job.owner === caller)
        .map(job => ({ ...job }))
    },
    emit(event) {
      for (const listener of [...listeners]) listener(event)
    },
    setState(next) {
      this.state = next.map(job => ({ ...job }))
    },
    listenerCount() {
      return listeners.size
    },
  }
}

test('a sensor without a registry is unavailable and counts nothing', () => {
  const sensor = new JobSensor()
  assert.equal(sensor.available, false)
  assert.equal(sensor.count, 0)
  assert.deepEqual(sensor.activeJobs, [])
  sensor.dispose()
})

test('attaching a registry counts running and stopping jobs only', () => {
  const jobs = fakeJobs([
    { id: 'a', status: 'running' },
    { id: 'b', status: 'stopping' },
    { id: 'c', status: 'completed' },
    { id: 'd', status: 'killed' },
  ])
  const sensor = new JobSensor({ sessions: () => [] })
  assert.equal(sensor.attach(jobs), true)
  assert.equal(sensor.available, true)
  assert.equal(sensor.count, 2)
  assert.deepEqual(sensor.activeJobs.sort((left, right) => left.id.localeCompare(right.id)), [
    { id: 'a', status: 'running' },
    { id: 'b', status: 'stopping' },
  ])
  assert.equal(jobs.listenerCount(), 1)
  sensor.dispose()
  assert.equal(jobs.listenerCount(), 0)
})

test('lifecycle events update the count and notify only on change', () => {
  const jobs = fakeJobs()
  const changes = []
  const sensor = new JobSensor({ sessions: () => [], onChange: count => changes.push(count) })
  sensor.attach(jobs)
  jobs.emit({ type: 'registered', job: { id: 'a', status: 'running' } })
  jobs.emit({ type: 'progress', job: { id: 'a', status: 'running' } })
  jobs.emit({ type: 'settled', job: { id: 'a', status: 'completed' } })
  jobs.emit({ type: 'removed', job: { id: 'a', status: 'completed' } })
  assert.deepEqual(changes, [1, 0])
  sensor.dispose()
})

test('reconcile picks up jobs that settled while no event was delivered', () => {
  const jobs = fakeJobs([{ id: 'a', status: 'running' }])
  const sensor = new JobSensor({ sessions: () => [] })
  sensor.attach(jobs)
  assert.equal(sensor.count, 1)
  jobs.setState([{ id: 'a', status: 'completed' }, { id: 'b', status: 'running' }])
  sensor.reconcile()
  assert.equal(sensor.count, 1)
  assert.deepEqual(sensor.activeJobs, [{ id: 'b', status: 'running' }])
  sensor.dispose()
})

test('owned jobs are listed once per live session', () => {
  const jobs = fakeJobs([
    { id: 'unowned', status: 'running' },
    { id: 'owned-1', status: 'running', owner: 's1' },
    { id: 'owned-2', status: 'running', owner: 's2' },
  ])
  const sensor = new JobSensor({ sessions: () => ['s1', 's2'] })
  sensor.attach(jobs)
  assert.equal(sensor.count, 3)
  assert.ok(jobs.listed.includes(undefined))
  assert.ok(jobs.listed.includes('s1'))
  assert.ok(jobs.listed.includes('s2'))
  sensor.dispose()
})

test('a failing session provider does not break the sensor', () => {
  const jobs = fakeJobs([{ id: 'a', status: 'running' }])
  const sensor = new JobSensor({ sessions: () => { throw new Error('no agents') } })
  sensor.attach(jobs)
  assert.equal(sensor.count, 1)
  sensor.dispose()
})

test('a registry without an event stream falls back to polling without throwing', () => {
  const warnings = []
  const log = { warn: message => warnings.push(message) }
  const jobs = {
    list: () => [{ id: 'a', status: 'running' }],
  }
  const sensor = new JobSensor({ log, sessions: () => [] })
  assert.equal(sensor.attach(jobs), true)
  assert.equal(sensor.count, 1)
  sensor.reconcile()
  assert.equal(sensor.count, 1)
  assert.ok(warnings.some(line => line.includes('polling')))
  sensor.dispose()
})

test('a throwing list keeps the previous view instead of releasing the hold', () => {
  const warnings = []
  const log = { warn: message => warnings.push(message) }
  const jobs = fakeJobs([{ id: 'a', status: 'running' }])
  const sensor = new JobSensor({ log, sessions: () => [] })
  sensor.attach(jobs)
  jobs.throwOnList = true
  sensor.reconcile()
  assert.equal(sensor.count, 1)
  assert.equal(warnings.filter(line => line.includes('could not list')).length, 1)
  sensor.dispose()
})

test('isActiveStatus covers exactly running and stopping', () => {
  assert.equal(isActiveStatus('running'), true)
  assert.equal(isActiveStatus('stopping'), true)
  for (const status of ['completed', 'killed', 'failed', 'unknown', undefined]) {
    assert.equal(isActiveStatus(status), false)
  }
})
