import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AttendanceRequestT, AttendanceResponse } from '@raidiant/notifai-protocol'
import { antigravityNeedsWake, antigravityHostConversation, antigravityHostOf, holdStoppedChat, recordAntigravityHostConversation, type StoppedChatContext } from './antigravity-attendant.js'
import type { ApiClient } from './client.js'
import { beginSessionIncarnation, lifecycleStamp, markCurrentSessionEnded, sessionHasEnded, updateSessionState } from './hook-session-state.js'
import { nullLogger } from './logging.js'

const chain = (...names: string[]) => names.map((name, index) => ({ pid: 100 + index, name }))
const commands: Record<number, string> = {}
const host = (command: string) => {
  commands[101] = command
  return antigravityHostOf(chain('node', 'agy', 'Orca'), pid => commands[pid] ?? null, () => 'start-1')
}

describe('Antigravity host process', () => {
  it('attends a chat host and an interactive terminal, never a scripted or remote run', () => {
    expect(host('/Users/u/.local/bin/agy acp --dangerously-skip-permissions --gemini-dir /g'))
      .toEqual({ pid: 101, start: 'start-1', kind: 'acp' })
    expect(host('/Users/u/.local/bin/agy')).toEqual({ pid: 101, start: 'start-1', kind: 'terminal' })
    expect(host('agy -p "fix it"')).toBeNull()
    expect(host('agy --print=yes')).toBeNull()
    expect(host('agy --remote-agent x')).toBeNull()
  })

  it('keeps independent conversations in a shared app or IDE host', () => {
    expect(host('agy --hub --hub-port=4400')).toEqual({ pid: 101, start: 'start-1', kind: 'hub' })
    const app = (cmd: string) => antigravityHostOf(chain('node', 'language_server'), () => cmd, () => 's')
    expect(app('language_server --standalone --override_ide_name antigravity --subclient_type hub'))
      .toEqual({ pid: 101, start: 's', kind: 'hub' })
    expect(app('language_server --standalone --subclient_type hub')).toBeNull()
    expect(app('language_server --standalone --override_ide_name=antigravity --subclient_type=hub --remote-agent')).toBeNull()
  })

  it('gives a busy turn a chance to take input but recovers from Escape without Stop', () => {
    const busy = { last_prompt_at: 20, last_stop_at: 10 }
    expect(antigravityNeedsWake(busy, 20_000)).toBe(false)
    expect(antigravityNeedsWake({ ...busy, input_waiting: { since: 500 } }, 1_000)).toBe(false)
    expect(antigravityNeedsWake({ ...busy, input_waiting: { since: 500 } }, 20_000)).toBe(true)
    expect(antigravityNeedsWake({ ...busy, last_stop_at: 30 }, 31)).toBe(true)
  })

  it('needs an agy ancestor whose identity it can read', () => {
    expect(antigravityHostOf(chain('node', 'zsh', 'Terminal'), () => 'zsh', () => 's')).toBeNull()
    expect(antigravityHostOf(null, () => 'agy', () => 's')).toBeNull()
    expect(antigravityHostOf(chain('node', 'agy'), () => 'agy', () => null)).toBeNull()
  })
})

describe('Antigravity terminal conversation marker', () => {
  let root: string | null = null
  afterEach(() => { if (root !== null) rmSync(root, { recursive: true, force: true }) })

  it('guards a resumed conversation against a delayed exit of the previous host', () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'notifai-agy-host-'))
    const env = { HOME: path.join(root, 'home'), XDG_STATE_HOME: path.join(root, 'state') }
    const start = (pid: number) => beginSessionIncarnation('conv', env, {
      stamp: lifecycleStamp(pid), harnessProcess: { pid, start: String(pid) }, clearEarlierEnd: true,
    })
    const original = start(10)
    const resumed = start(20)
    expect(markCurrentSessionEnded('conv', env, 25, original.key)).toBeNull()
    expect(sessionHasEnded('conv', env)).toBe(false)
    expect(markCurrentSessionEnded('conv', env, 30, resumed.key)?.ends).toBe(resumed.key)
    expect(sessionHasEnded('conv', env)).toBe(true)
    start(40)
    expect(sessionHasEnded('conv', env)).toBe(false)
  })

  it('names the conversation a terminal process last ran, per process identity', () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'notifai-agy-host-'))
    const env = { HOME: path.join(root, 'home'), XDG_STATE_HOME: path.join(root, 'state') }
    const terminal = { pid: 4242, start: 'a' }
    expect(antigravityHostConversation(terminal, env)).toBeNull()
    recordAntigravityHostConversation(terminal, env, 'conv-1')
    recordAntigravityHostConversation(terminal, env, 'conv-2')
    expect(antigravityHostConversation(terminal, env)).toBe('conv-2')
    // A reused pid is another process.
    expect(antigravityHostConversation({ pid: 4242, start: 'b' }, env)).toBeNull()
  })
})

describe('a stopped Orca chat', () => {
  let root: string | null = null
  afterEach(() => { if (root !== null) rmSync(root, { recursive: true, force: true }) })

  const note = { message_id: 'sm_held', created_at: 'x', agent_acknowledgement_text_required: true, kind: 'note' as const, body: 'hi' }
  const route = { kind: 'orca-chat' as const, chat: 'chat-1', cli: '/orca' }

  function setup(verify: StoppedChatContext['verify'], onSend: () => void) {
    root = mkdtempSync(path.join(os.tmpdir(), 'notifai-agy-stopped-'))
    const env = { HOME: path.join(root, 'home'), XDG_STATE_HOME: path.join(root, 'state') }
    const record = beginSessionIncarnation('conv-1', env, { stamp: lifecycleStamp(), harnessProcess: { pid: 1111, start: 'a' } })
    const bodies: AttendanceRequestT[] = []
    const client = {
      attend: async (_session: string, body: AttendanceRequestT): Promise<AttendanceResponse> => {
        bodies.push(body)
        return body.state === 'stopped' ? { status: 'stopped', generation: 5, message_cursor: 'c1', messages: [] } : { status: 'withdrawn' }
      },
      compatibility: async () => ({ server_capabilities: ['session_attendance', 'session_confirmed_end'] }),
    } as unknown as ApiClient
    const sent: string[] = []
    const ctx: StoppedChatContext = {
      sessionId: 'conv-1', env, key: record.key, gate: () => ({ ok: true }), logger: nullLogger(),
      signalled: new Promise(() => undefined), verify,
      send: async (_route, text) => { sent.push(text); onSend(); return 'written' }, heartbeat: () => undefined,
    }
    const held = { client, incarnation: record.incarnation, generation: 5,
      response: { status: 'stopped' as const, generation: 5, message_cursor: 'c0', messages: [note] } }
    return { env, ctx, held, bodies, sent }
  }

  it('wakes the chat for held input once, then steps aside when its next process starts', async () => {
    const t = setup(async () => route, () => {
      // Orca starts agy again; its first hook begins a newer incarnation.
      beginSessionIncarnation('conv-1', t.env, { stamp: lifecycleStamp(), harnessProcess: { pid: 2222, start: 'b' } })
    })
    await holdStoppedChat(t.held, t.ctx)
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]).toMatch(/^Notifai wake [0-9a-f-]{36}\. /)
    expect(t.bodies.every(body => body.state === 'stopped')).toBe(true)
  })

  it('rechecks a staged answer after a stopped chat could not be verified', async () => {
    let checks = 0
    const t = setup(async () => ++checks === 1 ? null : route, () => {
      beginSessionIncarnation('conv-1', t.env, { stamp: lifecycleStamp(), harnessProcess: { pid: 2222, start: 'b' } })
    })
    updateSessionState('conv-1', t.env, state => ({ ...state,
      waiting_answers: [{ pending: { request_id: 'req_waiting' } } as never],
      acknowledgement_due: [{ request_id: 'req_waiting' } as never],
    }))
    t.held.response.messages = []
    let exchanges = 0
    t.held.client.attend = async () => ++exchanges === 1
      ? { status: 'stopped', generation: 5, message_cursor: 'c1', messages: [] }
      : { status: 'withdrawn' }
    await holdStoppedChat(t.held, t.ctx)
    expect(t.sent).toHaveLength(1)
    expect(exchanges).toBe(1)
  })

  it('coalesces repeated offers while a stopped chat is starting', async () => {
    const t = setup(async () => route, () => undefined)
    let exchanges = 0
    t.held.client.attend = async () => ++exchanges === 1
      ? { ...t.held.response, message_cursor: 'c1' }
      : { status: 'withdrawn' }
    await holdStoppedChat(t.held, t.ctx)
    expect(t.sent).toHaveLength(1)
    expect(exchanges).toBe(2)
  })

  it('ends the session when Orca no longer has the conversation in that chat', async () => {
    const t = setup(async () => 'gone', () => undefined)
    await holdStoppedChat(t.held, t.ctx)
    expect(t.sent).toEqual([])
    expect(t.bodies.at(-1)).toEqual({ incarnation: t.held.incarnation, generation: 5, state: 'ended', end_reason: 'closed' })
  })
})
