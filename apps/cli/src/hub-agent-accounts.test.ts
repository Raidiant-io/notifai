import { createRequire } from 'node:module'
import { PutMachineAgentAccountsRequest, type MachineAgentAccount } from '@raidiant/notifai-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { accountFolder, parseCodexUsage, type AgentAccountReading } from './codex-usage.js'
import { HubAgentAccounts, type AgentAccountSession } from './hub-agent-accounts.js'

const { Value } = createRequire(import.meta.resolve('@raidiant/notifai-protocol'))('@sinclair/typebox/value')
const MINUTE = 60_000
const started: HubAgentAccounts[] = []
afterEach(async () => { for (const hub of started.splice(0)) await hub.stop() })

const answer = (accountId: string, usedPercent = 72) => ({
  rateLimits: { limitId: 'codex', limitName: null, primary: { usedPercent, windowDurationMins: 10_080, resetsAt: 1_798_322_333 }, secondary: null, planType: 'pro' },
  accountId,
})

function fixture(options: { enabled?: boolean; features?: string[] } = {}) {
  let now = 0
  const state = { enabled: options.enabled ?? true, sessions: [] as AgentAccountSession[], answers: new Map<string, unknown>(), key: 'machine:1' }
  const sent: MachineAgentAccount[][] = []
  const client = {
    features: vi.fn(async () => ({ features: options.features ?? ['agent_accounts'] })),
    machineAgentAccounts: vi.fn(async () => ({ enabled: state.enabled })),
    putMachineAgentAccounts: vi.fn(async (body: { accounts: MachineAgentAccount[] }) => {
      expect(Value.Check(PutMachineAgentAccountsRequest, body)).toBe(true)
      sent.push(structuredClone(body.accounts))
      return { enabled: state.enabled }
    }),
  }
  const read = vi.fn(async (home: string): Promise<AgentAccountReading | null> => parseCodexUsage(state.answers.get(home) ?? null, home))
  const hub = new HubAgentAccounts({ now: () => now, wall: () => Date.UTC(2026, 11, 22) + now, sessions: () => state.sessions, read,
    connection: () => ({ client, key: state.key, signal: new AbortController().signal }) })
  started.push(hub)
  return { state, client, read, sent, async pass(ms = 0) {
    now += ms
    hub.tick()
    await (hub as unknown as { running: Promise<void> | null }).running
  } }
}
const session = (id: string, home: string): AgentAccountSession => ({ id, home, env: {} })

it('asks no Codex and sends nothing while usage is off, or when the service has none', async () => {
  for (const f of [fixture({ enabled: false }), fixture({ features: [] })]) {
    f.state.sessions = [session('one', '/u/.codex')]
    f.state.answers.set('/u/.codex', answer('a'))
    await f.pass()
    await f.pass(MINUTE)
    expect(f.read).not.toHaveBeenCalled()
    expect(f.sent).toEqual([])
  }
})

it('reports one entry per account with the sessions on it, and never the account id', async () => {
  const f = fixture()
  f.state.sessions = [session('one', '/u/.codex'), session('two', '/u/.codex-work'), session('three', '/orca/copy/home'), session('out', '/u/.codex-out')]
  f.state.answers.set('/u/.codex', answer('acct-main'))
  f.state.answers.set('/orca/copy/home', answer('acct-main'))
  f.state.answers.set('/u/.codex-work', answer('acct-work', 12))
  await f.pass()
  expect(f.sent).toHaveLength(1)
  const [main, work] = [...f.sent[0]!].sort((a, b) => b.session_ids.length - a.session_ids.length)
  expect(f.sent[0]).toHaveLength(2)
  expect(main).toMatchObject({ harness: 'codex', plan: 'pro', session_ids: ['one', 'three'],
    limits: [{ window_minutes: 10_080, used_percent: 72, resets_at: '2026-12-26T21:58:53.000Z' }] })
  expect(main).not.toHaveProperty('folder')
  expect(work).toMatchObject({ folder: 'work', session_ids: ['two'] })
  expect(JSON.stringify(f.sent)).not.toMatch(/acct-|\/u\//)
})

it('reads a folder every five minutes, keeps the last reading when one fails, and lets go of ended sessions', async () => {
  const f = fixture()
  f.state.sessions = [session('one', '/u/.codex')]
  f.state.answers.set('/u/.codex', answer('a', 10))
  await f.pass()
  await f.pass(MINUTE)
  expect(f.read).toHaveBeenCalledTimes(1)
  expect(f.sent).toHaveLength(1)
  f.state.answers.delete('/u/.codex')
  await f.pass(5 * MINUTE)
  expect(f.read).toHaveBeenCalledTimes(2)
  expect(f.sent).toHaveLength(1)
  f.state.sessions = []
  await f.pass(MINUTE)
  expect(f.sent.at(-1)).toEqual([])
  const checks = f.client.machineAgentAccounts.mock.calls.length
  await f.pass(10 * MINUTE)
  expect(f.client.machineAgentAccounts).toHaveBeenCalledTimes(checks)
})

it('stops within a minute of being turned off, and reports again when turned back on', async () => {
  const f = fixture()
  f.state.sessions = [session('one', '/u/.codex')]
  f.state.answers.set('/u/.codex', answer('a'))
  await f.pass()
  f.state.enabled = false
  await f.pass(MINUTE)
  await f.pass(6 * MINUTE)
  expect(f.read).toHaveBeenCalledTimes(1)
  f.state.enabled = true
  await f.pass(MINUTE)
  expect(f.sent).toHaveLength(2)
})

it('reads every limit Codex returns, and nothing from an answer that names no account', () => {
  const window = (usedPercent: number, windowDurationMins: number) => ({ usedPercent, windowDurationMins, resetsAt: null })
  expect(parseCodexUsage({ accountId: 'a', rateLimits: null, rateLimitsByLimitId: {
    codex: { limitName: null, primary: window(101, 300), secondary: window(20, 10_080), planType: 'plus' },
    fast: { limitName: 'Fast model', primary: window(5, 300), secondary: null },
  } }, '/u/.codex')).toMatchObject({ plan: 'plus', limits: [
    { window_minutes: 300, used_percent: 100 }, { window_minutes: 10_080, used_percent: 20 }, { name: 'Fast model', window_minutes: 300, used_percent: 5 }] })
  expect(parseCodexUsage({ rateLimits: { primary: window(1, 300) } }, '/u/.codex')).toBeNull()
  expect(parseCodexUsage(null, '/u/.codex')).toBeNull()
})

it('takes a label only from a folder name that says something', () => {
  expect(['/u/.codex-work', '/u/.t3/client', '/u/.codex', '/x/e522a44d-d368-4b2d-9e0a-e9235c8f6c21/home', '/x/133D856A-4888-46A4-B5E0-FA4D03B047E6'].map(accountFolder))
    .toEqual(['work', 'client', undefined, undefined, undefined])
})
