/**
 * Which root Agent Session an Antigravity subagent's question belongs to.
 *
 * Antigravity runs a subagent as a child conversation inside the root's own
 * `agy` process and gives the child's `run_command` shells the child's
 * conversation in `ANTIGRAVITY_CONVERSATION_ID` and the root's in
 * `ANTIGRAVITY_ROOT_CONVERSATION_ID` (verified live on `agy` 1.5.32, terminal
 * and `agy acp`). Notifai activates only the root, so a subagent's `ask`
 * names a conversation Notifai never activated. As for a Codex subagent
 * (`codex-subagent.ts`), its question belongs to the root and its answer
 * continues the root.
 *
 * This takes the root's identity on the same evidence Notifai accepts from
 * the root's own shell (`docs/TRUST.md`, "Agent Session identity"): the
 * variables naming the conversations, and the `agy` process among this
 * process's ancestors, the one Notifai recorded for the root when anything
 * did. A subagent's shell could copy one variable into the other and pass;
 * the ancestry check guards against an honest mistake (a terminal opened
 * from a subagent's shell), not against the subagent.
 *
 * Whether a subagent should ask at all is its brief's business: an ordinary
 * worker is told by its worker context to report to its parent instead.
 */
import { readSessionIncarnation, sessionHasEnded } from './hook-session-state.js'
import type { AncestorProcess } from './process-ancestry.js'
import { processIdentityLiveness, processStartTime, type ProcessIdentity } from './process-identity.js'

const set = (env: NodeJS.ProcessEnv, key: string): string | undefined => {
  const value = env[key]?.trim()
  return value === undefined || value === '' ? undefined : value
}

/** Whether this shell says it belongs to an Antigravity subagent. Says nothing about which root; never routes. */
export function antigravitySubagentShell(env: NodeJS.ProcessEnv): boolean {
  const conversation = set(env, 'ANTIGRAVITY_CONVERSATION_ID')
  const root = set(env, 'ANTIGRAVITY_ROOT_CONVERSATION_ID')
  return conversation !== undefined && root !== undefined && conversation !== root
}

/** The subagent's own conversation, which names the asker to its root. */
export function antigravitySubagentConversation(env: NodeJS.ProcessEnv): string | undefined {
  return antigravitySubagentShell(env) ? set(env, 'ANTIGRAVITY_CONVERSATION_ID') : undefined
}

/** The executables that host Antigravity conversations: `agy`, and the app's `language_server`. */
export const isAntigravityHost = (name: string): boolean => /^(?:agy|language_server)(?:\.exe)?$/i.test(name)

/**
 * The root this Antigravity subagent's shell asks for, with the root's
 * current incarnation, when the root conversation is live and a process that
 * hosts it is among this process's ancestors; otherwise null.
 * Registration rechecks that incarnation under the root's lock, so a root that
 * ends or restarts meanwhile takes nothing. Where the process tree cannot be
 * read, there is no evidence, so nothing is rerouted.
 */
export function antigravitySubagentRoot(
  env: NodeJS.ProcessEnv,
  chain: readonly AncestorProcess[] | null,
  startOf: (pid: number) => string | null = processStartTime,
): { rootSessionId: string; rootKey: string; rootHost?: ProcessIdentity } | null {
  if (chain === null || !antigravitySubagentShell(env)) return null
  const rootSessionId = set(env, 'ANTIGRAVITY_ROOT_CONVERSATION_ID')!
  const incarnation = readSessionIncarnation(rootSessionId, env)
  if (incarnation === null || sessionHasEnded(rootSessionId, env)) return null
  const host = incarnation.harness_process
  // A recorded host must be this very process tree's.
  if (host !== undefined) {
    return processIdentityLiveness(host) === 'alive' && chain.some((ancestor) => ancestor.pid === host.pid)
      ? { rootSessionId, rootKey: incarnation.key } : null
  }
  // Otherwise the nearest `agy` or app `language_server` runs both the root
  // and this subagent, since a child conversation never leaves its root's
  // process. Registration must still check this host is alive.
  const nearest = chain.slice(1).find((ancestor) => isAntigravityHost(ancestor.name))
  const start = nearest === undefined ? null : startOf(nearest.pid)
  return nearest === undefined || start === null ? null
    : { rootSessionId, rootKey: incarnation.key, rootHost: { pid: nearest.pid, start } }
}
