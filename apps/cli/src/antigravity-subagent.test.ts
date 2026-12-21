import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { antigravitySubagentConversation, antigravitySubagentRoot, antigravitySubagentShell } from './antigravity-subagent.js'
import { QuestionRegistrationChanged, registerQuestion } from './hook-lifecycle.js'
import { beginSessionIncarnation, lifecycleStamp } from './hook-session-state.js'
import { currentProcessIdentity } from './process-identity.js'

const ROOT = '5306ea50-0119-420a-9d71-133efe3bd369'
const CHILD = '88b05350-695f-441c-b550-9487be644440'

function fixture(recordHost: boolean) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'notifai-antigravity-subagent-'))
  const env: NodeJS.ProcessEnv = { HOME: root, XDG_CONFIG_HOME: root, XDG_STATE_HOME: root }
  // The test process stands in for the `agy` process hosting both conversations.
  const host = currentProcessIdentity()!
  const owner = beginSessionIncarnation(ROOT, env, { stamp: lifecycleStamp(), ...(recordHost ? { harnessProcess: host } : {}) })
  const shell = { ...env, ANTIGRAVITY_CONVERSATION_ID: CHILD, ANTIGRAVITY_ROOT_CONVERSATION_ID: ROOT }
  // The subagent's `run_command` shell runs below the `agy` process.
  const chain = [{ pid: 9_000_001, name: 'zsh' }, { pid: host.pid, name: 'agy' }, { pid: 1, name: 'launchd' }]
  return { env, host, owner, shell, chain }
}

describe('Antigravity subagent root', () => {
  it('tells a subagent shell from the root\'s own', () => {
    expect(antigravitySubagentShell({ ANTIGRAVITY_CONVERSATION_ID: CHILD, ANTIGRAVITY_ROOT_CONVERSATION_ID: ROOT })).toBe(true)
    expect(antigravitySubagentConversation({ ANTIGRAVITY_CONVERSATION_ID: CHILD, ANTIGRAVITY_ROOT_CONVERSATION_ID: ROOT })).toBe(CHILD)
    expect(antigravitySubagentShell({ ANTIGRAVITY_CONVERSATION_ID: ROOT, ANTIGRAVITY_ROOT_CONVERSATION_ID: ROOT })).toBe(false)
    expect(antigravitySubagentShell({ ANTIGRAVITY_CONVERSATION_ID: CHILD })).toBe(false)
  })

  // A root activated before host binding still needs a live process.
  it('names the activated root and its host for a subagent shell below an agy process', () => {
    const h = fixture(false)
    expect(antigravitySubagentRoot(h.shell, h.chain)).toEqual({ rootSessionId: ROOT, rootKey: h.owner.key, rootHost: h.host })
  })

  it('names the root and its host for a subagent shell below the Antigravity app\'s language_server', () => {
    const h = fixture(false)
    const app = [{ pid: 9_000_001, name: 'zsh' }, { pid: h.host.pid, name: 'language_server' }, { pid: 1, name: 'launchd' }]
    expect(antigravitySubagentRoot(h.shell, app)).toEqual({ rootSessionId: ROOT, rootKey: h.owner.key, rootHost: h.host })
    // A host whose start cannot be read is no evidence.
    expect(antigravitySubagentRoot(h.shell, app, () => null)).toBeNull()
  })

  it('requires the agy process recorded for the root, when one was', () => {
    const h = fixture(true)
    expect(antigravitySubagentRoot(h.shell, h.chain)).toEqual({ rootSessionId: ROOT, rootKey: h.owner.key })
    const otherAgy = [{ pid: 9_000_001, name: 'zsh' }, { pid: 9_000_004, name: 'agy' }, { pid: 1, name: 'launchd' }]
    expect(antigravitySubagentRoot(h.shell, otherAgy)).toBeNull()
  })

  it('refuses a shell outside any agy process, an unknown root, and an unreadable tree', () => {
    const h = fixture(false)
    const tmuxPane = [{ pid: 9_000_002, name: 'zsh' }, { pid: 9_000_003, name: 'tmux' }, { pid: 1, name: 'launchd' }]
    expect(antigravitySubagentRoot(h.shell, tmuxPane)).toBeNull()
    expect(antigravitySubagentRoot({ ...h.shell, ANTIGRAVITY_ROOT_CONVERSATION_ID: 'never-started' }, h.chain)).toBeNull()
    expect(antigravitySubagentRoot(h.shell, null)).toBeNull()
  })

  it('registers a placed subagent\'s question on a root with no recorded process only while the placed host runs', () => {
    const h = fixture(false)
    const guard = (start: string) => ({ owner_key: h.owner.key, owner_host: { pid: h.host.pid, start }, machineStillMatches: () => true })
    const question = (text: string) => ({ question: text, service_identity: { base_url: 'https://api.example', machine_id: 'mac_1' } })
    expect(registerQuestion(ROOT, h.env, question('Beta or Stable?'), Date.now(), undefined, guard(h.host.start)).registered).toBe(true)
    // The host that was found has gone (its pid now names another process).
    expect(() => registerQuestion(ROOT, h.env, question('Now or later?'), Date.now(), undefined, guard('not-its-start')))
      .toThrow(QuestionRegistrationChanged)
    // Without any host to check, nothing is registered on the root's behalf.
    expect(() => registerQuestion(ROOT, h.env, question('Here or there?'), Date.now(), undefined,
      { owner_key: h.owner.key, machineStillMatches: () => true })).toThrow(QuestionRegistrationChanged)
  })
})
