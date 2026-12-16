import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { antigravitySubagentConversation, antigravitySubagentRoot, antigravitySubagentShell } from './antigravity-subagent.js'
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

  it('names the activated root for a subagent shell below an agy process', () => {
    const h = fixture(false)
    expect(antigravitySubagentRoot(h.shell, h.chain)).toEqual({ rootSessionId: ROOT, rootKey: h.owner.key })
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
})
