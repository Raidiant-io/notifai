#!/usr/bin/env node
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const MAX_ATTEMPTS = 6
// Reports the other jobs' results, so it fails whenever one of them is lost.
const SUMMARY_JOB = 'release-result'

const ended = job => !['success', 'skipped', 'neutral'].includes(job.conclusion)
const neverStarted = job => !job.runner_id && !job.steps?.length

/** The jobs GitHub never gave a runner, or none when anything else went wrong. */
export function lostRunnerJobs({ run, jobs }) {
  if (run.conclusion !== 'failure' || run.run_attempt >= MAX_ATTEMPTS) return []
  const unsuccessful = jobs.filter(job => ended(job) && job.name !== SUMMARY_JOB)
  return unsuccessful.every(neverStarted) ? unsuccessful.map(job => job.name) : []
}

async function github(path, method = 'GET') {
  const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${path}`, {
    method,
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${process.env.GH_TOKEN}` },
  })
  if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status} for ${method} ${path}`)
  return method === 'GET' ? response.json() : undefined
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const id = process.env.RUN_ID
  if (!/^\d+$/u.test(id ?? '')) throw new Error('RUN_ID must name a workflow run')
  const run = await github(id)
  const { jobs, total_count: total } = await github(`${id}/attempts/${run.run_attempt}/jobs?per_page=100`)
  if (jobs.length !== total) throw new Error('The run has more jobs than one page lists')
  const lost = lostRunnerJobs({ run, jobs })
  if (lost.length) await github(`${id}/rerun-failed-jobs`, 'POST')
  console.log(lost.length
    ? `Rerunning ${lost.join(', ')}: GitHub never gave them a runner.`
    : 'Nothing rerun: a job really failed, or the attempts are used up.')
}
