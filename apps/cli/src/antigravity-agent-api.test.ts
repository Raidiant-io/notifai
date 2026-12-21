import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { AntigravityRouteWatch, selfMessageRoute } from './antigravity-agent-api.js'
import { sessionInputWake } from './session-inputs.js'

const root = 'root-1'
const shell = {
  ANTIGRAVITY_CONVERSATION_ID: root, ANTIGRAVITY_ROOT_CONVERSATION_ID: root,
  ANTIGRAVITY_LS_ADDRESS: 'fixture', ANTIGRAVITY_CSRF_TOKEN: 'fixture',
}
const metadata = { rootConversationId: root, parentConversationId: '', nestingDepth: 0 }
const reply = (value: object) => JSON.stringify({ response: { conversationMetadata: { metadata: value } } })

describe('Antigravity command shell self-message', () => {
  it('refuses another conversation, an inherited child and a hook without a host connection', () => {
    const run = vi.fn()
    expect(selfMessageRoute('other', shell, run)).toBeNull()
    expect(selfMessageRoute(root, { ...shell, ANTIGRAVITY_ROOT_CONVERSATION_ID: 'other' }, run)).toBeNull()
    expect(selfMessageRoute(root, { ANTIGRAVITY_CONVERSATION_ID: root }, run)).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('needs a matching root result and sends only a unique content-free wake to itself', async () => {
    const run = vi.fn(async (_args: string[]) => reply(metadata))
    const route = selfMessageRoute(root, shell, run)!
    for (const bad of [{}, { ...metadata, rootConversationId: 'other' }, { ...metadata, nestingDepth: 1 }, { ...metadata, parentConversationId: 'parent' }]) {
      run.mockResolvedValueOnce(reply(bad))
      expect(await route.verify()).toBe(false)
    }
    run.mockRejectedValueOnce(new Error('offline'))
    expect(await route.verify()).toBe(false)
    expect(await route.verify()).toBe(true)
    const wake = sessionInputWake(randomUUID())
    const signal = new AbortController().signal
    expect(await route.send(wake + ' a note', signal)).toBe('failed')
    expect(await route.send(wake, AbortSignal.abort())).toBe('failed')
    expect(await route.send(wake, signal)).toBe('written')
    expect(run.mock.calls.map(([args]) => args).filter(args => args[0] === 'send-message')).toEqual([['send-message', root, wake]])
  })
})

describe('Antigravity conversation lifetime', () => {
  it('rechecks a shared host independently, recovers a transient miss and withdraws a missing conversation', async () => {
    let now = 0
    const withdraw = vi.fn()
    const watch = new AntigravityRouteWatch(() => now, true, withdraw)
    const verify = vi.fn(async () => false)
    now = 59_999
    await watch.poll(verify)
    expect(verify).not.toHaveBeenCalled()
    now++
    await watch.poll(verify)
    expect(watch.ready()).toBe(false)
    now += 9_999
    await watch.poll(verify)
    expect(withdraw).not.toHaveBeenCalled()
    now++
    await watch.poll(async () => true)
    expect(watch.ready()).toBe(true)
    now += 60_000
    await watch.poll(verify)
    expect(withdraw).not.toHaveBeenCalled()
    now += 10_000
    await watch.poll(verify)
    expect(withdraw).toHaveBeenCalledOnce()
  })

  it('avoids polling a healthy terminal and ignores stale checks after fresh evidence', async () => {
    let now = 0
    const withdraw = vi.fn()
    const watch = new AntigravityRouteWatch(() => now, false, withdraw)
    const verify = vi.fn(async () => false)
    now += 60_000
    await watch.poll(verify)
    expect(verify).not.toHaveBeenCalled()
    watch.observe(false)
    now += 10_000
    const late = watch.poll(verify)
    watch.observe(true)
    await late
    expect(watch.ready()).toBe(true)
    expect(withdraw).not.toHaveBeenCalled()
  })
})
