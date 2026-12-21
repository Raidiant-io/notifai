import { openclawNativeSession } from './openclaw-native-session.js'
import {
  hermesClassicCliLocalInstance,
  type HermesClassicCliLocalInstance,
  type SourceContextHarness,
} from './harnesses.js'
import { codexSubagentRoot } from './codex-subagent.js'
import { antigravitySubagentRoot, isAntigravityHost } from './antigravity-subagent.js'
import { readSessionIncarnation } from './hook-session-state.js'
import { OPENCODE_2_SHELL_MARKER, recordedOpencodeHost, trustedOpencodeShellSession } from './opencode-shell-session.js'
import { processAncestry, type AncestorProcess } from './process-ancestry.js'
import { processIdentityLiveness, type ProcessIdentity } from './process-identity.js'

/**
 * Exact evidence that this shell command is running inside one supported
 * harness. Configuration-directory variables are deliberately absent: they
 * describe where a tool stores files, not which tool owns the current shell.
 * OpenCode's generated plugin supplies the Notifai-owned marker because its
 * plugin API exposes Agent Session identity but the ordinary environment does
 * not. OpenCode 2's plugin cannot name the session in a shell, so there the
 * marker says to read OpenCode's own `OPENCODE_SESSION_ID`, believed only for
 * a session the plugin recorded (`opencode-shell-session.ts`).
 *
 * Hermes contributes `HERMES_SESSION_ID` only — the durable Agent Session id
 * bridged into tool subprocesses. `HERMES_SESSION_KEY` is a gateway routing
 * key and must never be treated as Agent Session identity.
 */
export interface ActiveHarnessSession {
  harness: SourceContextHarness
  label: string
  sessionId?: string
  /** Exact surface/backend cell proven for this marker envelope. */
  integrationInstance?: HermesClassicCliLocalInstance
  /** Trusted human title published by this harness's managed adapter. */
  sessionLabel?: string
  /** The harness has only a temporary placeholder title so far. */
  sessionLabelPending?: boolean
  /**
   * Whether a delegated worker is asking. OpenCode: its plugin reported the
   * session as one; absent from a plugin too old to say, which hands back no
   * form. Codex: set only by `resolveAskingHarness`, for a subagent asking on
   * its root's behalf.
   */
  worker?: boolean
  /**
   * Codex subagent asking on its root's behalf: the root's start when this
   * shell was resolved. Registration rechecks it under the root's lock.
   */
  rootKey?: string
  /**
   * Antigravity subagent whose root's record names no process: the process
   * found hosting both conversations, which registration requires to run.
   */
  rootHost?: ProcessIdentity
}

/**
 * Every harness marker present in this environment, in declared order.
 *
 * Order is only for diagnostic display. A harness exports its markers
 * into every process it starts, so a nested harness inherits its parent's
 * markers alongside its own and the environment alone cannot say which of them
 * owns this shell; only the process tree can (`innermostHost`).
 */
function harnessEnvCandidates(env: NodeJS.ProcessEnv): ActiveHarnessSession[] {
  const candidates: ActiveHarnessSession[] = []
  if (env['NOTIFAI_ACTIVE_HARNESS'] === 'opencode' && env['NOTIFAI_OPENCODE_PLUGIN'] === OPENCODE_2_SHELL_MARKER) {
    // OpenCode 2 names the session only in its own variable; see opencode-shell-session.ts.
    const trusted = trustedOpencodeShellSession(env, env['OPENCODE_SESSION_ID'], () => (callerChain ??= processAncestry()))
    candidates.push({ harness: 'opencode', label: 'OpenCode', ...(trusted === null ? {} : {
      sessionId: trusted.sessionId,
      worker: trusted.worker,
      ...(trusted.sessionLabel === undefined ? {} : { sessionLabel: trusted.sessionLabel }),
      ...(trusted.sessionLabelPending === true ? { sessionLabelPending: true } : {}),
    }) })
  } else if (env['NOTIFAI_ACTIVE_HARNESS'] === 'opencode') {
    const sessionId = env['NOTIFAI_ACTIVE_SESSION_ID']
    const sessionLabel = env['NOTIFAI_ACTIVE_SESSION_LABEL']
    const sessionLabelPending = env['NOTIFAI_ACTIVE_SESSION_LABEL_PENDING'] === '1'
    const worker = env['NOTIFAI_ACTIVE_SESSION_WORKER']
    candidates.push({
      harness: 'opencode',
      label: 'OpenCode',
      ...(sessionId === undefined || sessionId === '' ? {} : { sessionId }),
      ...(sessionLabel === undefined || sessionLabel === '' ? {} : { sessionLabel }),
      ...(sessionLabelPending ? { sessionLabelPending: true } : {}),
      ...(worker === '0' ? { worker: false } : worker === '1' ? { worker: true } : {}),
    })
  }
  if (env['NOTIFAI_ACTIVE_HARNESS'] === 'openclaw') {
    const sessionId = env['NOTIFAI_ACTIVE_SESSION_ID']
    candidates.push({
      harness: 'openclaw',
      label: 'OpenClaw',
      ...(sessionId === undefined || sessionId === '' ? {} : { sessionId }),
    })
  }
  if (env['CLAUDECODE'] === '1') {
    const sessionId = env['CLAUDE_CODE_SESSION_ID']
    candidates.push({
      harness: 'claude-code',
      label: 'Claude Code',
      ...(sessionId === undefined || sessionId === '' ? {} : { sessionId }),
    })
  }
  const codexSession = env['CODEX_THREAD_ID']
  if (codexSession !== undefined && codexSession !== '') {
    const owner = openclawNativeSession(env)
    if (owner === undefined) candidates.push({ harness: 'codex', label: 'Codex', sessionId: codexSession })
    else if (owner === null) candidates.push({ harness: 'openclaw', label: 'OpenClaw' })
    else if (!candidates.some((candidate) => candidate.harness === 'openclaw' && candidate.sessionId === owner.sessionKey)) {
      candidates.push({ harness: 'openclaw', label: 'OpenClaw', sessionId: owner.sessionKey })
    }
  }
  if ((env['CURSOR_AGENT'] ?? '') !== '') {
    const sessionId = env['CURSOR_CONVERSATION_ID']
    candidates.push({
      harness: 'cursor', label: 'Cursor',
      ...(sessionId === undefined || sessionId === '' ? {} : { sessionId }),
    })
  }
  const grokSession = env['GROK_SESSION_ID']?.trim()
  if (grokSession) candidates.push({ harness: 'grok', label: 'Grok', sessionId: grokSession })
  // Antigravity names its conversation in every hook and `run_command` shell.
  const antigravitySession = env['ANTIGRAVITY_CONVERSATION_ID']?.trim()
  if (antigravitySession) candidates.push({ harness: 'antigravity', label: 'Antigravity', sessionId: antigravitySession })
  const hermesSession = env['HERMES_SESSION_ID']
  if (hermesSession !== undefined && hermesSession !== '') {
    const integrationInstance = hermesClassicCliLocalInstance(env)
    candidates.push({
      harness: 'hermes',
      label: 'Hermes',
      sessionId: hermesSession,
      ...(integrationInstance === null ? {} : { integrationInstance }),
    })
  }
  return candidates
}

/**
 * Whether a marker's session plausibly owns this process: its harness host
 * must be this process or one of its ancestors.
 *
 * Markers are inherited by everything a harness starts, including long-lived
 * processes that outlive the command: a tmux server or an editor started from
 * an agent's shell gives every shell opened in it the agent's markers, and an
 * `ask` from there would register on that session and put the answer into its
 * conversation. So a marker is believed only where the tree agrees:
 *
 * - Claude Code names its own process in `CLAUDE_PID`; it must be an
 *   ancestor. A dead or unrelated pid is no evidence at all.
 * - Codex names no process, so the host its hooks recorded for the thread must
 *   be an ancestor, or failing that some Codex process must be.
 *
 * Where nothing names a host (a build that exports no pid, a thread no hook
 * has recorded) or the tree cannot be read (Windows), the marker stands as
 * before: there is no evidence against it.
 */
export function markerInsideItsHost(
  candidate: ActiveHarnessSession,
  env: NodeJS.ProcessEnv,
  chain: readonly AncestorProcess[] | null,
  recordedHost: (sessionId: string) => number | undefined,
): boolean {
  if (chain === null) return true
  if (candidate.harness === 'claude-code') {
    const declared = Number(env['CLAUDE_PID'])
    if (!Number.isInteger(declared) || declared <= 0) return true
    return chain.some((ancestor) => ancestor.pid === declared)
  }
  if (candidate.harness === 'codex' && candidate.sessionId !== undefined) {
    const host = recordedHost(candidate.sessionId)
    if (host === undefined) return true
    return chain.some((ancestor) => ancestor.pid === host || ancestor.name.toLowerCase().startsWith('codex'))
  }
  return true
}

/**
 * Executable names that identify a harness's own process where nothing
 * recorded it: Codex (as `markerInsideItsHost`), the Cursor agent CLI (as
 * `cursor-attendant.ts`) and Antigravity (`agy`, or the app's
 * `language_server`). Other harnesses are placed
 * only by a recorded or declared process; their executables (Node, Python)
 * name no harness.
 */
const HOST_EXECUTABLE: Partial<Record<SourceContextHarness, (name: string) => boolean>> = {
  codex: (name) => name.toLowerCase().startsWith('codex'),
  cursor: (name) => name === 'cursor-agent',
  antigravity: isAntigravityHost,
}

/**
 * How many processes above this one a marker's harness host sits, nearest
 * first; undefined where the tree does not place it.
 *
 * The host is, in order: the process Claude Code names for itself
 * (`CLAUDE_PID`); the process Notifai recorded hosting the marker's session
 * (an attendant's or plugin's record) while that same process still runs;
 * or, for a session nothing recorded, the nearest process of the harness's own
 * executable. A declared or recorded host outside the tree, or one that has
 * exited, places nothing: a process found by name instead may belong to
 * another session, and a reused pid to anything.
 */
function hostDepth(
  candidate: ActiveHarnessSession,
  env: NodeJS.ProcessEnv,
  chain: readonly AncestorProcess[],
  recordedHost: (candidate: ActiveHarnessSession) => ProcessIdentity | undefined,
): number | undefined {
  const at = (pid: number): number | undefined => {
    const depth = chain.findIndex((ancestor) => ancestor.pid === pid)
    return depth < 0 ? undefined : depth
  }
  if (candidate.harness === 'claude-code') {
    const declared = Number(env['CLAUDE_PID'])
    if (Number.isInteger(declared) && declared > 0) return at(declared)
  }
  const recorded = recordedHost(candidate)
  if (recorded !== undefined) return processIdentityLiveness(recorded) === 'alive' ? at(recorded.pid) : undefined
  const named = HOST_EXECUTABLE[candidate.harness]
  if (named === undefined) return undefined
  const depth = chain.findIndex((ancestor) => named(ancestor.name))
  return depth < 0 ? undefined : depth
}

/**
 * The harness that runs this command when one was started from another's
 * shell: the one whose host is nearest in the process tree.
 *
 * A harness started from an agent's shell inherits that agent's markers, so,
 * for example, a Codex run from Claude Code carries both. Both hosts are
 * ancestors, but every process the inner one starts is its own, so the nearer
 * host owns the command, whichever harnesses they are. When any marker has no
 * place in the tree, or two share one, nothing proves an order and the
 * markers stay contested.
 */
export function innermostHost(
  candidates: readonly ActiveHarnessSession[],
  env: NodeJS.ProcessEnv,
  chain: readonly AncestorProcess[] | null,
  recordedHost: (candidate: ActiveHarnessSession) => ProcessIdentity | undefined,
): ActiveHarnessSession | null {
  if (chain === null || candidates.length < 2) return null
  const placed = candidates.map((candidate) => ({ candidate, depth: hostDepth(candidate, env, chain, recordedHost) }))
  if (placed.some(({ depth }) => depth === undefined)) return null
  const depths = placed.map(({ depth }) => depth!)
  if (new Set(depths).size !== depths.length) return null
  return placed.reduce((nearest, next) => (next.depth! < nearest.depth! ? next : nearest)).candidate
}

let callerChain: AncestorProcess[] | null | undefined

function recordedHarnessHost(env: NodeJS.ProcessEnv): (sessionId: string) => number | undefined {
  return (sessionId) => {
    try {
      return readSessionIncarnation(sessionId, env)?.harness_process?.pid
    } catch {
      return undefined
    }
  }
}

/** The process Notifai recorded hosting a marker's session, if any. */
function recordedSessionHost(env: NodeJS.ProcessEnv): (candidate: ActiveHarnessSession) => ProcessIdentity | undefined {
  return (candidate) => {
    if (candidate.sessionId === undefined) return undefined
    try {
      return (candidate.harness === 'opencode' ? recordedOpencodeHost(env, candidate.sessionId) : undefined) ??
        readSessionIncarnation(candidate.sessionId, env)?.harness_process
    } catch {
      return undefined
    }
  }
}

/**
 * The markers whose session this process really runs inside; only the
 * innermost when the process tree orders several.
 */
function verifiedCandidates(env: NodeJS.ProcessEnv): ActiveHarnessSession[] {
  const candidates = harnessEnvCandidates(env)
  if (candidates.length < 2 && !candidates.some((candidate) => candidate.harness === 'claude-code' || candidate.harness === 'codex')) {
    return candidates
  }
  callerChain ??= processAncestry()
  const inside = candidates.filter((candidate) => markerInsideItsHost(candidate, env, callerChain ?? null, recordedHarnessHost(env)))
  const innermost = innermostHost(inside, env, callerChain ?? null, recordedSessionHost(env))
  return innermost === null ? inside : [innermost]
}

interface ActiveHarnessResolution {
  active: ActiveHarnessSession | null
  /**
   * Markers of harnesses that could equally own this shell. Lifecycle activity
   * cannot establish which inherited marker owns the invoking process.
   */
  contested: ActiveHarnessSession[]
}

/**
 * Environment markers identify an uncontested Agent Session. With several
 * inherited markers, neither lifecycle timestamps nor a directory pointer
 * proves which process owns this shell: a parent may resume while its child
 * still works, and activity can come from another concurrent invocation.
 * Only the process tree can say, when it places every marker's host
 * (`innermostHost`); otherwise keep that concrete ambiguity visible instead of
 * routing to the latest writer.
 */
export function resolveActiveHarness(
  env: NodeJS.ProcessEnv,
  _cwd: string,
  _now: number,
): ActiveHarnessResolution {
  return resolution(verifiedCandidates(env))
}

/**
 * The Agent Session a question from this shell belongs to. As
 * `resolveActiveHarness`, except that a Codex or Antigravity subagent running
 * inside its root's live process asks on the root's behalf
 * (`codex-subagent.ts`, `antigravity-subagent.ts`): its question registers
 * there and its answer reaches the root, as a Claude Code subagent's does.
 * Only questions take the root's identity; everything else a subagent runs
 * keeps its own thread or conversation.
 */
export function resolveAskingHarness(
  env: NodeJS.ProcessEnv,
  cwd: string,
  now: number,
  platform: NodeJS.Platform = process.platform,
): ActiveHarnessResolution {
  const resolved = resolveActiveHarness(env, cwd, now)
  const active = resolved.active
  const harness = active?.harness
  if (active === null || (harness !== 'codex' && harness !== 'antigravity') || resolved.contested.length > 0) return resolved
  // Only Codex's markers make `verifiedCandidates` read the tree; read it here for Antigravity's.
  if (platform === process.platform && harness === 'antigravity') callerChain ??= processAncestry()
  const chain = platform === process.platform ? callerChain ?? null : processAncestry(process.pid, platform)
  const root: { rootSessionId: string; rootKey: string; rootHost?: ProcessIdentity } | null =
    harness === 'codex' ? codexSubagentRoot(env, chain) : antigravitySubagentRoot(env, chain)
  return root === null
    ? resolved
    : { active: { ...active, sessionId: root.rootSessionId, worker: true, rootKey: root.rootKey,
      ...(root.rootHost === undefined ? {} : { rootHost: root.rootHost }) }, contested: [] }
}

/**
 * Every marker in the environment, inherited or not. Only for guards that
 * must err towards caution, such as not replacing package files while any
 * session these markers name still owes an answer; never for attribution.
 */
export function inheritedHarnessMarkers(env: NodeJS.ProcessEnv): ActiveHarnessResolution {
  return resolution(harnessEnvCandidates(env))
}

function resolution(candidates: ActiveHarnessSession[]): ActiveHarnessResolution {
  const first = candidates[0]
  if (first === undefined) return { active: null, contested: [] }
  return { active: first, contested: candidates.length > 1 ? candidates : [] }
}

/** Source Context must not attribute a request to a guessed Agent Session. */
export function sourceContextHarnessSession(
  env: NodeJS.ProcessEnv,
  cwd: string,
  now: number,
): ActiveHarnessSession | null {
  const { active, contested } = resolveActiveHarness(env, cwd, now)
  if (contested.length > 1) return null
  if (active?.harness === 'hermes' && active.integrationInstance === undefined) return null
  return active
}

/**
 * The pid of the Claude Code session this hook belongs to.
 *
 * Claude exports `CLAUDE_PID` to its hooks, and that is the authoritative
 * answer. `process.ppid` agrees with it today — the hook command runs through
 * a shell, but the shell `exec`s, so this process's parent *is* the session
 * (probed against a live 2.1.228 session) — and it remains the fallback for a
 * harness build that stops exporting the variable.
 *
 * Preferring the explicit value costs a line and removes a silent failure: if
 * this ever resolved to a shell instead, no session descriptor would match, the
 * route could not prove own-child ownership, and every answer would degrade to
 * hold-for-next-turn with nothing reported as wrong.
 */
/**
 * The Claude Code process that ran this hook.
 *
 * The managed adapter reports its own parent. On POSIX that is Claude Code. On
 * Windows Claude Code runs hooks through a shell, so the adapter's parent is
 * that shell, and only the pid Claude Code names for itself is the session's.
 */
export function claudeHookSourcePid(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): number | undefined {
  const named = Number(env['CLAUDE_PID'])
  if (platform === 'win32' && Number.isInteger(named) && named > 0) return named
  const declared = Number(env['NOTIFAI_HOOK_SOURCE_PID'])
  if (Number.isInteger(declared) && declared > 0) return declared
  return Number.isInteger(named) && named > 0 ? named : undefined
}

export function claudeSessionPid(env: NodeJS.ProcessEnv): number {
  const declared = Number(env['CLAUDE_PID'])
  return Number.isInteger(declared) && declared > 0 ? declared : process.ppid
}
