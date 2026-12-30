import { createHash } from 'node:crypto'
import path from 'node:path'
import type { AgentAccountLimit, MachineAgentAccount } from '@raidiant/notifai-protocol'
import { codexStdioRequest } from './codex-native-control.js'

/** Codex asks its own service for the limits, so this is slower than a local question. */
const READ_MS = 15_000
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

export type AgentAccountReading = Omit<MachineAgentAccount, 'session_ids' | 'read_at'>

/**
 * What the Codex signed in at `home` says about its own limits. Codex does the
 * asking with its own sign-in; Notifai never reads that sign-in. Null when
 * Codex cannot be asked, is signed out, or names no account.
 */
export type ReadCodexUsage = (home: string, env: NodeJS.ProcessEnv) => Promise<AgentAccountReading | null>

export const readCodexUsage: ReadCodexUsage = async (home, env) =>
  // Asked from the account's own folder: a project's configuration has no part in it.
  parseCodexUsage(await codexStdioRequest({ ...env, CODEX_HOME: home }, home, 'account/rateLimits/read', undefined, READ_MS), home)

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
const plain = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !CONTROL.test(value) ? value : undefined

export function parseCodexUsage(result: unknown, home: string): AgentAccountReading | null {
  const answer = record(result)
  const accountId = plain(answer?.['accountId'], 256)
  if (answer === null || accountId === undefined) return null
  const main = record(answer['rateLimits'])
  const byId = Object.values(record(answer['rateLimitsByLimitId']) ?? {}).map(record).filter((group) => group !== null)
  const groups = byId.length > 0 ? byId : main === null ? [] : [main]
  const limits = groups.flatMap((group) => [group['primary'], group['secondary']].flatMap((window) => limit(window, plain(group['limitName'], 80))))
  const plan = plain(main?.['planType'] ?? groups[0]?.['planType'], 64)
  const folder = accountFolder(home)
  return {
    key: createHash('sha256').update(`notifai-agent-account\0codex\0${accountId}`).digest('hex'), harness: 'codex',
    ...(folder === undefined ? {} : { folder }), ...(plan === undefined ? {} : { plan }), limits: limits.slice(0, 16),
  }
}

function limit(value: unknown, name: string | undefined): AgentAccountLimit[] {
  const window = record(value)
  const used = window?.['usedPercent']
  if (window === null || typeof used !== 'number' || !Number.isFinite(used)) return []
  const minutes = window['windowDurationMins']
  const resets = window['resetsAt']
  return [{
    ...(name === undefined ? {} : { name }),
    ...(typeof minutes === 'number' && Number.isInteger(minutes) && minutes > 0 && minutes <= 5_256_000 ? { window_minutes: minutes } : {}),
    used_percent: Math.min(100, Math.max(0, used)),
    ...(typeof resets === 'number' && resets > 0 && resets < 4_102_444_800 ? { resets_at: new Date(resets * 1_000).toISOString() } : {}),
  }]
}

/** `work` for `~/.codex-work`. Nothing when the name says nothing: `~/.codex`, or an app's own numbered folder. */
export function accountFolder(home: string): string | undefined {
  const name = path.basename(home).replace(/^\.+/, '').replace(/^codex[-_. ]?/i, '')
  if (/^(home|default)?$/i.test(name) || /^[0-9a-f]{8}(-?[0-9a-f]{4}){3}-?[0-9a-f]{12}$/i.test(name)) return undefined
  return plain(name, 40)
}
