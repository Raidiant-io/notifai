/**
 * Antigravity's later model calls, and the one thing that keeps them.
 *
 * Antigravity runs the PreInvocation hook before every model call of a turn.
 * The native launcher (launcher/antigravity-model-call.h) ends every call after
 * a root conversation's first one, and every subagent call, before the runtime
 * starts, unless this marker names the conversation. Whatever hands staged
 * input to a running turn on a later model call marks the conversation when it
 * stages that input and clears the mark once it is handed in; a stale mark
 * only costs a runtime start.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { stateDir } from './config.js'

/** Conversation ids the launcher accepts in a marker's name; anything else always reaches the runtime. */
const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/

export function antigravityInputsMarker(conversationId: string, env: NodeJS.ProcessEnv): string | null {
  if (!CONVERSATION_ID.test(conversationId)) return null
  return path.join(stateDir(env), 'run', 'antigravity-inputs', conversationId)
}

/** Later model calls of this conversation start the runtime until the mark is cleared. */
export function markAntigravityInputs(conversationId: string, env: NodeJS.ProcessEnv): void {
  const marker = antigravityInputsMarker(conversationId, env)
  if (marker === null) return
  mkdirSync(path.dirname(marker), { recursive: true, mode: 0o700 })
  writeFileSync(marker, '', { mode: 0o600 })
}

export function clearAntigravityInputs(conversationId: string, env: NodeJS.ProcessEnv): void {
  const marker = antigravityInputsMarker(conversationId, env)
  if (marker !== null) rmSync(marker, { force: true })
}
