import assert from 'node:assert/strict'
import test from 'node:test'
import { lostRunnerJobs } from './rerun-lost-runners.mjs'

// The shape GitHub returned for a release whose macOS jobs never got a runner.
const run = { conclusion: 'failure', run_attempt: 1 }
const lost = { name: 'platform (macos-latest)', conclusion: 'cancelled', runner_id: 0, steps: [] }
const passed = { name: 'source', conclusion: 'success', runner_id: 7, steps: [{}] }
const skipped = { name: 'npm', conclusion: 'skipped', runner_id: null, steps: [] }
const summary = { name: 'release-result', conclusion: 'failure', runner_id: 8, steps: [{}] }
const broken = { name: 'source', conclusion: 'failure', runner_id: 7, steps: [{}] }

test('reruns a release whose only lost jobs never got a runner', () => {
  assert.deepEqual(lostRunnerJobs({ run, jobs: [passed, lost, skipped, summary] }), [lost.name])
})

test('leaves a real failure, a cancelled run and used-up attempts alone', () => {
  assert.deepEqual(lostRunnerJobs({ run, jobs: [broken, lost, summary] }), [])
  assert.deepEqual(lostRunnerJobs({ run, jobs: [passed, summary] }), [])
  assert.deepEqual(lostRunnerJobs({ run: { ...run, conclusion: 'cancelled' }, jobs: [lost, summary] }), [])
  assert.deepEqual(lostRunnerJobs({ run: { ...run, run_attempt: 6 }, jobs: [lost, summary] }), [])
})
