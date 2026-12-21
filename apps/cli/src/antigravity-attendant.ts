/**
 * The Session Attendant of an Antigravity conversation.
 *
 * Antigravity runs its hooks synchronously and has no session-end event, so a
 * short native hook starts this retained observer, as Grok's does. The hook's
 * parent is the `agy` process that hosts the conversation; the conversation is
 * running while that process lives and still holds it.
 *
 * Orca owns wake and restart for its ACP chats. A terminal holds one
 * foreground conversation at a time. An app or IDE hub hosts many, so its
 * conversations never replace one another. For both, a command run by the
 * root can provide a verified Agent API self-message route. Until then,
 * model calls take notes while working and Stop can wait for answers.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { CommandDeps } from './commands-core.js'
import { makeClient } from './commands-core.js'
import { attendantGates } from './commands-hook-attend.js'
import { atomicWriteFileSync } from './atomic-file.js'
import { stateDir } from './config.js'
import { withFileLock } from './file-lock.js'
import { acquireClaimFile, claimHolderMayRun, processCommandLine, readClaimFile, releaseClaimFile, requestClaimHandoff } from './hook-question-lock.js'
import {
  beginSessionIncarnation, type LifecycleStamp, readSessionIncarnation, readSessionState, refreshSessionMarkers,
  rotateSessionIncarnation, sessionHasEnded, sessionNotified,
} from './hook-session-state.js'
import { handleSessionEnd } from './hook-lifecycle.js'
import type { HookEnvelope, SessionState } from './hook-types.js'
import { launchSelf } from './launch-self.js'
import type { Logger } from './logging.js'
import { processAncestry, type AncestorProcess } from './process-ancestry.js'
import { currentProcessIdentity, processIdentityLiveness, processStartTime } from './process-identity.js'
import { packageVersion } from './release.js'
import { retainSessionRuntime } from './runtime-build-retention.js'
import { runSessionAttendant, systemAttendantClock, type GateResult, type HarnessProbe, type SessionAttendantOptions, type StoppedHold } from './session-attendant.js'
import { attendantClaimPath, attendantStatusPath, readAttendantLease, writeAttendantStatus } from './session-attendant-state.js'
import { GrokHostRouteWatch, grokHostCandidate, sendGrokHostWake, systemGrokHostSystem, verifyGrokHostRoute, type GrokHostRoute, type GrokHostSystem } from './grok-host-route.js'
import { hasSessionInputs, inputWakeDeferred, inputWakeOverdue, inputWakeRetryDeferred, inputWakeStored, stageSessionMessages, wakeSessionInputs } from './session-inputs.js'
import { spawnQuestionSettlement } from './question-settlement-process.js'
import { AntigravityRouteWatch, rootCommandSession, selfMessageRoute } from './antigravity-agent-api.js'
import { isAntigravityHost } from './antigravity-subagent.js'
import { markAntigravityInputs } from './antigravity-model-call.js'
import { readDeliveryJournal } from './session-delivery.js'
import type { ApiClient } from './client.js'
import type { MachineCredential } from './credentials.js'

export const ANTIGRAVITY_ATTEND_INPUT_ENV = 'NOTIFAI_INTERNAL_ANTIGRAVITY_ATTEND_INPUT'

/** A held Stop resumes the same turn without a new User prompt. */
export function antigravityWorking(state: SessionState): boolean {
  return Math.max(state.last_prompt_at ?? 0, state.antigravity_continued_at ?? 0) > (state.last_stop_at ?? 0)
}

/**
 * Esc and an interrupted model request can leave without a Stop callback.
 * A working snapshot is a reason to give the next call first chance, never
 * a reason to strand input indefinitely. Both hosts queue a busy wake.
 */
export function antigravityNeedsWake(state: SessionState, now: number): boolean {
  return !antigravityWorking(state) || (state.input_waiting !== undefined && now - state.input_waiting.since >= 10_000)
}

/** Why a running terminal conversation takes no notes now. */
export const ANTIGRAVITY_IDLE_NOTES_REASON = 'antigravity-notes-while-working'

export type AntigravityHost = NonNullable<HookEnvelope['antigravity_host']>

/** Command-line options that make `agy` something other than one conversation in front of the User. */
const NOT_ATTENDED = new Set(['-p', '--print', '--prompt', '--remote-agent'])

/**
 * The `agy` process that runs this hook: the nearest `agy` ancestor. `acp`
 * when it serves the Agent Client Protocol for an app, `terminal` for the
 * interactive CLI, hub for the app or IDE. Exclude scripted and remote runs and a
 * process that cannot be identified.
 */
export function antigravityHostOf(
  chain: readonly AncestorProcess[] | null,
  commandLine: (pid: number) => string | null,
  startOf: (pid: number) => string | null,
): AntigravityHost | null {
  const host = chain?.slice(1).find(ancestor => isAntigravityHost(ancestor.name))
  if (host === undefined) return null
  const command = commandLine(host.pid)
  const start = startOf(host.pid)
  if (command === null || start === null) return null
  const args = command.trim().split(/\s+/)
  if (args.some(arg => NOT_ATTENDED.has(arg.split('=')[0]!))) return null
  if (host.name.toLowerCase().startsWith('language_server')) {
    if (!args.includes('--standalone') || !/--override_ide_name[= ]antigravity(?:\s|$)/.test(command) ||
        !/--subclient_type[= ]hub(?:\s|$)/.test(command)) return null
    return { pid: host.pid, start, kind: 'hub' }
  }
  if (args.includes('--hub')) return { pid: host.pid, start, kind: 'hub' }
  return { pid: host.pid, start, kind: args[1] === 'acp' ? 'acp' : 'terminal' }
}

function hostConversationPath(host: Pick<AntigravityHost, 'pid' | 'start'>, env: NodeJS.ProcessEnv): string {
  const identity = createHash('sha256').update(`${host.pid}:${host.start}`).digest('hex')
  return path.join(stateDir(env), 'sessions', `antigravity-host-${identity}.json`)
}

/** The conversation a terminal `agy` process last ran a root hook for. */
export function antigravityHostConversation(host: Pick<AntigravityHost, 'pid' | 'start'>, env: NodeJS.ProcessEnv): string | null {
  try {
    const value = JSON.parse(readFileSync(hostConversationPath(host, env), 'utf8')) as { session_id?: unknown } | null
    return typeof value?.session_id === 'string' ? value.session_id : null
  } catch { return null }
}

/**
 * A root hook of this conversation ran in this terminal process, so it is the
 * one in front: `/clear`, `/resume` or a new conversation in the same terminal
 * moves this record, and the conversation it left stops showing as running.
 */
export function recordAntigravityHostConversation(host: Pick<AntigravityHost, 'pid' | 'start'>, env: NodeJS.ProcessEnv, sessionId: string): void {
  if (antigravityHostConversation(host, env) === sessionId) return
  const file = hostConversationPath(host, env)
  withFileLock(`${file}.lock`, () => atomicWriteFileSync(file, JSON.stringify({ session_id: sessionId })))
}

/** The Orca chat this ACP process says it serves, when its environment names one. */
function orcaChatCandidate(env: NodeJS.ProcessEnv) {
  const candidate = grokHostCandidate(env)
  return candidate?.kind === 'orca-chat' ? candidate : null
}

function selfMessageOwner(sessionId: string, env: NodeJS.ProcessEnv): boolean {
  const record = readSessionIncarnation(sessionId, env)
  const holder = readClaimFile(attendantClaimPath(sessionId, env))
  return record?.harness_process !== undefined && holder?.['incarnation'] === record.incarnation &&
    holder['self_message'] === true && holder['handoff'] !== true && claimHolderMayRun(holder) &&
    processIdentityLiveness(record.harness_process) === 'alive' && !sessionHasEnded(sessionId, env)
}

/** A root command can upgrade its session's existing hook-only observer. */
export function offerAntigravityWake(cwd: string, env: NodeJS.ProcessEnv): void {
  const sessionId = rootCommandSession(env)
  if (sessionId === null || selfMessageOwner(sessionId, env)) return
  const record = readSessionIncarnation(sessionId, env)
  if (!record?.harness_process || sessionHasEnded(sessionId, env)) return
  const host = antigravityHostOf(processAncestry(), processCommandLine, processStartTime)
  if (host === null || host.kind === 'acp' || host.pid !== record.harness_process.pid ||
      host.start !== record.harness_process.start || readSessionState(sessionId, env).harness !== 'antigravity' ||
      (host.kind === 'terminal' && antigravityHostConversation(host, env) !== sessionId)) return
  launchObserver(sessionId, cwd, env, record.key, host)
}

/** Only an attendant that can start a turn may replace a waiting Stop. */
export function antigravityAnswersWake(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, sessionId?: string): boolean {
  if (sessionId !== undefined && selfMessageOwner(sessionId, env)) return true
  if (platform !== 'darwin' || orcaChatCandidate(env) === null) return false
  const host = antigravityHostOf(processAncestry(), processCommandLine, processStartTime)
  if (host !== null) return host.kind === 'acp'
  // A detached owner (a question's submitter) runs apart from `agy`: ask the
  // conversation's own process, while it still runs.
  const owner = sessionId === undefined ? undefined : readSessionIncarnation(sessionId, env)?.harness_process
  if (owner === undefined || owner.start === undefined || processStartTime(owner.pid) !== owner.start) return false
  const args = processCommandLine(owner.pid)?.trim().split(/\s+/) ?? []
  return /(?:^|\/)agy(?:\.exe)?$/i.test(args[0] ?? '') && args[1] === 'acp' && !args.some(arg => NOT_ATTENDED.has(arg.split('=')[0]!))
}

/**
 * From a root SessionStart, prompt or Stop hook: bind the conversation to its
 * `agy` process and start its attendant unless a live one already serves this
 * incarnation. A new `agy` process for the same conversation (a resume) starts
 * a new incarnation.
 */
export function startAntigravityAttendant(envelope: HookEnvelope, cwd: string, env: NodeJS.ProcessEnv, invokedAt: LifecycleStamp, event: 'session-start' | 'user-prompt-submit' | 'stop'): void {
  const sessionId = envelope.session_id
  if (!sessionId || envelope.agent_id !== undefined) return
  const host = antigravityHostOf(processAncestry(), processCommandLine, processStartTime)
  if (host === null || (host.kind === 'acp' && orcaChatCandidate(env) === null)) return
  // agy --conversation can resume without SessionStart. Its first root
  // invocation is a new start. A Stop is never evidence of a resume.
  if (event === 'stop') {
    const owner = readSessionIncarnation(sessionId, env)?.harness_process
    if (sessionHasEnded(sessionId, env) || (owner && (owner.pid !== host.pid || owner.start !== host.start))) return
  }
  const record = beginSessionIncarnation(sessionId, env, {
    stamp: invokedAt, harnessProcess: { pid: host.pid, start: host.start }, clearEarlierEnd: event === 'user-prompt-submit',
  })
  if (sessionHasEnded(sessionId, env)) return
  if (host.kind === 'terminal') recordAntigravityHostConversation(host, env, sessionId)
  const holder = readClaimFile(attendantClaimPath(sessionId, env))
  if (holder?.['incarnation'] === record.incarnation && claimHolderMayRun(holder)) return
  launchObserver(sessionId, cwd, env, record.key, host)
}

function launchObserver(sessionId: string, cwd: string, env: NodeJS.ProcessEnv, key: string, host: AntigravityHost): void {
  // Orca kills every process that carries its chat's provider-tree marker the
  // moment the chat stops, with no chance to report. Without the marker the
  // attendant sees its host go and reports the session out of reach itself.
  const attendEnv = { ...env }
  delete attendEnv['ORCA_PROVIDER_TREE']
  launchSelf(['hook', 'attend', '--owner', 'notifai', '--harness', 'antigravity'], {
    cwd,
    env: { ...attendEnv, [ANTIGRAVITY_ATTEND_INPUT_ENV]: JSON.stringify({
      session_id: sessionId, cwd, antigravity_incarnation_key: key, antigravity_host: host,
    }) },
    retain: reference => retainSessionRuntime(sessionId, env, reference),
  })
}

/** How long a newer attendant waits for a stopped chat's holder to step aside. */
const CLAIM_HANDOVER_WAIT_MS = 10_000
const CLAIM_HANDOVER_POLL_MS = 250
/** How often a held stopped chat looks for the conversation's next process. */
const STOPPED_SUCCESSOR_POLL_MS = 500
/**
 * A stopped exchange that comes back sooner with nothing new waits this long
 * before the next: a service that cannot hold it answers at once.
 */
const STOPPED_MIN_EXCHANGE_MS = 15_000
/** How often a held stopped chat asks Orca whether the chat still has this conversation. */
const STOPPED_BINDING_CHECK_MS = 60_000

/** How long a session must sit idle before an accepted but unseen wake counts as lost. */
const IDLE_BEFORE_WAKE_REPLACEMENT_MS = 30_000

export async function antigravityAttendHook(deps: CommandDeps, envelope: HookEnvelope, cwd: string, logger: Logger,
  hostSystem: GrokHostSystem = systemGrokHostSystem(deps.env), startupMs?: number): Promise<number> {
  const sessionId = envelope.session_id
  if (!sessionId) return 0
  const skipped = (reason: string): number => {
    logger.info('hook.end', { hook: 'attend', outcome: 'skipped', reason })
    return 0
  }
  const record = readSessionIncarnation(sessionId, deps.env)
  if (record === null || record.key !== envelope.antigravity_incarnation_key) return skipped('incarnation-replaced')
  if (sessionHasEnded(sessionId, deps.env)) return skipped('session-ended')
  const host = envelope.antigravity_host
  if (host === undefined || record.harness_process?.pid !== host.pid || record.harness_process.start !== host.start ||
      processIdentityLiveness(host) !== 'alive') return skipped('antigravity-host-gone')
  const runningVersion = deps.runningVersion === undefined ? packageVersion() : deps.runningVersion
  const gate = () => attendantGates(deps, cwd, 'antigravity', runningVersion)
  const opened = gate()
  if (!opened.ok) return skipped(opened.reason)
  const writer = currentProcessIdentity()
  if (writer === null) return skipped('writer-identity-unavailable')
  const candidate = host.kind === 'acp' ? orcaChatCandidate(deps.env) : null
  if (host.kind === 'acp' && candidate === null) return skipped('antigravity-acp-host-unverified')
  // Claim first: verifying a starting chat can take a while, and a later
  // prompt must not start a second attendant meanwhile.
  const claimFile = attendantClaimPath(sessionId, deps.env)
  const api = host.kind === 'acp' ? null : selfMessageRoute(sessionId, deps.env)
  if (api !== null) {
    // Don't disturb a working fallback until this shell proves its route.
    if (!await api.verify() || readSessionIncarnation(sessionId, deps.env)?.key !== record.key ||
        sessionHasEnded(sessionId, deps.env) || processIdentityLiveness(host) !== 'alive' ||
        (host.kind === 'terminal' && antigravityHostConversation(host, deps.env) !== sessionId)) return skipped('self-message-unverified')
    const holder = readClaimFile(claimFile)
    if (holder?.['incarnation'] === record.incarnation && holder['self_message'] !== true &&
        typeof holder['token'] === 'string' && !holder['handoff']) requestClaimHandoff(claimFile, holder['token'], record.incarnation)
  }
  const claim = (incarnation: string) => acquireClaimFile(claimFile, { incarnation, self_message: api !== null })
  let token = claim(record.incarnation)
  // The conversation's previous process may still hold its stopped chat; it
  // steps aside within a moment of seeing this newer incarnation.
  for (let waited = 0; token === null && waited < CLAIM_HANDOVER_WAIT_MS; waited += CLAIM_HANDOVER_POLL_MS) {
    const holder = readClaimFile(claimFile)
    if (holder?.['incarnation'] === record.incarnation && !holder['handoff']) break
    await new Promise(resolve => setTimeout(resolve, CLAIM_HANDOVER_POLL_MS))
    if (readSessionIncarnation(sessionId, deps.env)?.key !== record.key) return skipped('incarnation-replaced')
    token = claim(record.incarnation)
  }
  if (token === null) return skipped('claim-held')
  try {
    // The first ask can finish submission before the shell's observer
    // acquires this claim. Cover that race even when Esc skips Stop entirely.
    if (api !== null && readSessionState(sessionId, deps.env).pending?.length) {
      try { (deps.spawnQuestionSettlement ?? spawnQuestionSettlement)({ envelope: { session_id: sessionId, cwd }, harness: 'antigravity' }) }
      catch { logger.info('attendant.state', { reason: 'settlement-launch-failed' }) }
    }
    const verifyNow = () => verifyGrokHostRoute(candidate!, sessionId, host.pid, deps.env, hostSystem, 'antigravity')
    const started = candidate === null ? null : await GrokHostRouteWatch.start(verifyNow, () => systemAttendantClock.monotonic(),
      ms => systemAttendantClock.sleep(ms, new AbortController().signal).catch(() => undefined), startupMs, 'retry-orca')
    // Orca already says this chat runs another conversation (a `/clear`).
    if (started !== null && !(started instanceof GrokHostRouteWatch) && started.definite) return skipped('session-replaced')
    const watch = started instanceof GrokHostRouteWatch ? started : null
    let signal!: () => void
    const signalled = new Promise<void>(resolve => { signal = resolve })
    const apiWatch = api && new AntigravityRouteWatch(() => systemAttendantClock.monotonic(), host.kind === 'hub', signal)
    const ready = (): boolean => apiWatch?.ready() === true || watch?.route != null
    const unavailable = host.kind !== 'acp' ? ANTIGRAVITY_IDLE_NOTES_REASON : 'orca-chat-binding-unverified'
    logger.info('attendant.state', ready() ? { messages: 'host-wake', route: api ? 'agentapi' : 'orca-chat' }
      : host.kind !== 'acp' ? { messages: 'while-working' } : { messages: 'unavailable', reason: unavailable })
    const working = (): boolean => antigravityWorking(readSessionState(sessionId, deps.env))
    const needsWake = () => antigravityNeedsWake(readSessionState(sessionId, deps.env), systemAttendantClock.wall())
    const ownProbe = (): HarnessProbe => {
      const liveness = processIdentityLiveness(host)
      if (liveness === 'gone') return { state: 'ended', reason: 'harness-gone' }
      if (liveness === 'unknown') return { state: 'uncertain', reason: 'antigravity-process-unverified' }
      if (host.kind === 'terminal') {
        const current = antigravityHostConversation(host, deps.env)
        if (current === null) return { state: 'uncertain', reason: 'antigravity-terminal-unverified' }
        if (current !== sessionId) return { state: 'ended', reason: 'session-replaced' }
      }
      // A shared server can outlive every conversation it used to host.
      if (host.kind === 'hub' && !ready() && !working()) return { state: 'uncertain', reason: 'antigravity-conversation-unverified' }
      // The chat moved on to another conversation while `agy` runs on.
      if (watch?.lost() != null) return { state: 'ended', reason: 'session-replaced' }
      return { state: 'running', activity: working() ? 'working' : 'idle' }
    }
    let client: ApiClient | null = null
    let credential: MachineCredential | null = null
    const connect = (): ApiClient | null => {
      const next = deps.store.load()
      if (next?.machineId === credential?.machineId && next?.baseUrl === credential?.baseUrl && next?.secret === credential?.secret) return client
      credential = next
      client = next ? makeClient(deps, next.baseUrl, `Bearer nfm_${next.machineId}.${next.secret}`) : null
      return client
    }
    let idleSince: number | null = null
    let lostLogged = false
    const settledIdle = (): boolean => idleSince !== null && systemAttendantClock.monotonic() - idleSince >= IDLE_BEFORE_WAKE_REPLACEMENT_MS
    const onSignal = (): void => signal()
    for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(name, onSignal)
    try {
      const result = await runSessionAttendant({
        sessionId,
        labelContext: { env: deps.env, harness: 'antigravity' },
        incarnation: record.incarnation,
        incarnationNow: () => readSessionIncarnation(sessionId, deps.env)?.incarnation ?? null,
        rotateIncarnation: expected => {
          const next = rotateSessionIncarnation(sessionId, deps.env, expected)
          if (next === null) return null
          releaseClaimFile(claimFile, token!)
          token = claim(next.incarnation)
          return token === null ? null : next.incarnation
        },
        probe: () => sessionHasEnded(sessionId, deps.env) ? { state: 'ended', reason: 'session-end-hook' } : ownProbe(),
        claimHeld: () => token !== null && readClaimFile(claimFile)?.['token'] === token,
        notified: () => sessionNotified(sessionId, deps.env),
        gates: gate,
        client: connect,
        serverSupportsAttendance: async api => (await api.compatibility()).server_capabilities.includes('session_attendance'),
        acceptsMessages: () => ready() || (host.kind !== 'acp' && working()),
        messagesUnavailableReason: unavailable,
        onProbe: observed => {
          if (observed.state !== 'ended' && api) void apiWatch?.poll(api.verify)
          if (observed.state === 'running' && observed.activity === 'idle') idleSince ??= systemAttendantClock.monotonic()
          else idleSince = null
          if (observed.state === 'running') void watch?.poll().then(() => {
            const lost = watch.lost()
            if (lost !== null && !lostLogged) { lostLogged = true; logger.info('attendant.state', { messages: 'host-route-lost', reason: lost }) }
          })
        },
        overdue: { env: deps.env, harness: 'antigravity', cwd, heldAnswers: true },
        // An answer staged while the chat sits idle gets a fresh exchange,
        // whose hand-off wakes the chat, unless a wake is already on its way.
        ...(watch === null && api === null ? {} : {
          localInputPending: () => {
            if (!ready()) return false
            const state = readSessionState(sessionId, deps.env)
            const now = systemAttendantClock.wall()
            if (!antigravityNeedsWake(state, now) || inputWakeDeferred(state, now) || inputWakeRetryDeferred(state, now)) return false
            const lease = readAttendantLease(sessionId, deps.env)
            if (!lease || (inputWakeStored(state, lease.incarnation) && !(settledIdle() && inputWakeOverdue(state, now)))) return false
            return hasSessionInputs(sessionId, deps.env, lease)
          },
        }),
        onMessages: async (messages, attendant) => {
          const generation = attendant.generation()
          if (generation === null || !attendant.mayWrite()) return 'retry-soon'
          const lease = { incarnation: attendant.incarnation(), generation }
          stageSessionMessages(sessionId, deps.env, lease, messages)
          // Later model calls end in the native launcher unless marked.
          if (hasSessionInputs(sessionId, deps.env, lease)) markAntigravityInputs(sessionId, deps.env)
          // A working conversation takes them at its next model call; if the
          // turn ends first, going idle cuts the exchange and this runs again.
          if (!ready() || !needsWake() || !hasSessionInputs(sessionId, deps.env, lease)) return 'done'
          await wakeSessionInputs(sessionId, deps.env, async (text, abort) => {
            // Recheck just before the host accepts anything: the input may have
            // been read since, and the chat may have moved on.
            if (!attendant.mayWrite() || !hasSessionInputs(sessionId, deps.env, lease)) return 'not-attempted'
            // A live `notifai receive` holding a claim is presenting it now.
            if (readDeliveryJournal(sessionId, deps.env).some(entry => entry.stage === 'claimed' && entry.reported === undefined &&
              processIdentityLiveness(entry.writer) === 'alive')) return 'not-attempted'
            if (api !== null) {
              const verified = await api.verify(abort)
              if (!abort.aborted) apiWatch?.observe(verified)
              if (!verified) return 'failed'
              if (abort.aborted || !attendant.mayWrite() || !needsWake() || !hasSessionInputs(sessionId, deps.env, lease)) return 'not-attempted'
              return api.send(text, abort)
            }
            if (watch === null) return 'not-attempted'
            const checked = await verifyNow()
            const current = watch.observe(checked)
            if (current === null) {
              logger.info('delivery.handoff', { route: 'input-wake', stage: 'host-unverified',
                reason: 'unavailable' in checked ? checked.unavailable : 'host-route-lost', definite: watch.lost() !== null })
              return 'not-attempted'
            }
            if (abort.aborted || !attendant.mayWrite() || !needsWake() || !hasSessionInputs(sessionId, deps.env, lease)) return 'not-attempted'
            return sendGrokHostWake(current, text, deps.env, hostSystem, abort, logger)
          }, logger, { unique: true, replaceLost: settledIdle, now: () => systemAttendantClock.wall() })
          return 'done'
        },
        clock: systemAttendantClock, logger, signalled,
        writeStatus: status => writeAttendantStatus(sessionId, deps.env, status),
        heartbeat: () => refreshSessionMarkers(sessionId, deps.env, Date.now(), [claimFile, attendantStatusPath(sessionId, deps.env),
          ...(host.kind === 'terminal' ? [hostConversationPath(host, deps.env)] : [])]),
        // Orca stops an idle chat's `agy` and starts it again for the chat's
        // next message, mail included. While Orca still names this
        // conversation's chat, the session is stopped, not ended.
        finalState: async reason => {
          if (reason !== 'harness-gone' && reason !== 'session-replaced') return undefined
          if (reason === 'harness-gone' && watch !== null && watch.lost() === null) {
            if (watch.observe(await verifyNow()) !== null) return 'stopped'
            if (watch.lost() === null) return 'withdrawn'
          }
          // Allow a reload to bind its successor before expiring questions.
          await new Promise(resolve => setTimeout(resolve, 1_500))
          if (readSessionIncarnation(sessionId, deps.env)?.key !== record.key ||
              readClaimFile(claimFile)?.['token'] !== token) return 'withdrawn'
          handleSessionEnd(deps.env, { session_id: sessionId, cwd }, Date.now(), undefined, record.key)
          return sessionHasEnded(sessionId, deps.env) ? 'ended' : 'withdrawn'
        },
      } satisfies SessionAttendantOptions)
      if (result.held !== undefined && watch !== null) {
        await holdStoppedChat(result.held, { sessionId, env: deps.env, key: record.key, gate, logger, signalled,
          verify: async () => watch.observe(await verifyNow()) ?? (watch.lost() !== null ? 'gone' : null),
          send: (route, text, abort) => sendGrokHostWake(route, text, deps.env, hostSystem, abort, logger),
          heartbeat: () => refreshSessionMarkers(sessionId, deps.env, Date.now(), [claimFile, attendantStatusPath(sessionId, deps.env)]) })
      }
    } finally {
      for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.removeListener(name, onSignal)
    }
  } finally {
    if (token !== null) releaseClaimFile(claimFile, token)
  }
  return 0
}

export interface StoppedChatContext {
  sessionId: string
  env: NodeJS.ProcessEnv
  /** The incarnation key of the process that stopped. */
  key: string
  gate(): GateResult
  logger: Logger
  signalled: Promise<void>
  /** Orca's current answer: the route, `gone` when it no longer has this conversation, null when it could not say. */
  verify(): Promise<GrokHostRoute | 'gone' | null>
  send(route: GrokHostRoute, text: string, abort: AbortSignal): Promise<'written' | 'failed'>
  heartbeat(): void
}

/**
 * Hold an Orca chat whose `agy` Orca stopped while idle. The service holds
 * Session Notes and post-read Answer Edits for it; when one arrives, a wake
 * mailed to the chat makes Orca start `agy` again, and the new process's own
 * attendant hands the input in. The hold ends when that process starts, when
 * Orca no longer has this conversation in the chat (then the session ended),
 * or when the attendant has to stop.
 */
export async function holdStoppedChat(held: StoppedHold, ctx: StoppedChatContext): Promise<void> {
  const { sessionId, env, logger } = ctx
  let stopping = false
  void ctx.signalled.then(() => { stopping = true })
  const succeeded = (): boolean => stopping || sessionHasEnded(sessionId, env) ||
    readSessionIncarnation(sessionId, env)?.key !== ctx.key
  // Every pause ends as soon as the next process starts: its attendant waits for this claim.
  const pause = async (ms: number): Promise<void> => {
    const until = systemAttendantClock.monotonic() + ms
    while (!succeeded() && systemAttendantClock.monotonic() < until) {
      await new Promise(resolve => setTimeout(resolve, STOPPED_SUCCESSOR_POLL_MS))
    }
  }
  let response = held.response
  let checkedAt = systemAttendantClock.monotonic()
  let gone = false
  let failures = 0
  // A local answer interrupts a quiet exchange. Recheck it on each response:
  // a lookup failure sends nothing. wakeSessionInputs owns deduplication,
  // transport backoff and the single replacement for an unseen wake.
  const localPending = (): boolean => hasSessionInputs(sessionId, env, null)
  logger.info('attendant.state', { phase: 'stopped', generation: held.generation })
  while (!succeeded() && ctx.gate().ok) {
    ctx.heartbeat()
    const local = localPending()
    if (response.messages.length > 0 || local) {
      await wakeSessionInputs(sessionId, env, async (text, abort) => {
        if (succeeded()) return 'not-attempted'
        const route = await ctx.verify()
        if (route === 'gone') gone = true
        if (route === null || route === 'gone' || abort.aborted) {
          logger.info('delivery.handoff', { route: 'input-wake', stage: 'host-unverified', reason: 'stopped-chat', definite: route === 'gone' })
          return 'not-attempted'
        }
        if (succeeded() || (response.messages.length === 0 && !localPending())) return 'not-attempted'
        return ctx.send(route, text, abort)
      }, logger, { unique: true, replaceLost: () => true, now: () => systemAttendantClock.wall() })
      if (gone || succeeded()) break
    }
    if (systemAttendantClock.monotonic() - checkedAt >= STOPPED_BINDING_CHECK_MS) {
      checkedAt = systemAttendantClock.monotonic()
      if (await ctx.verify() === 'gone') { gone = true; break }
    }
    // Held open while nothing newer is held; cut short when the next process starts.
    const cut = new AbortController()
    const watcher = setInterval(() => { if (succeeded() || (!local && localPending())) cut.abort() }, STOPPED_SUCCESSOR_POLL_MS)
    const startedAt = systemAttendantClock.monotonic()
    try {
      const next = await held.client.attend(sessionId,
        { incarnation: held.incarnation, generation: held.generation, state: 'stopped', message_cursor: response.message_cursor },
        { waitSeconds: 25, signal: cut.signal })
      if (next.status !== 'stopped') break
      // Nothing new, answered early: never spin on the service.
      const early = next.message_cursor === response.message_cursor &&
        systemAttendantClock.monotonic() - startedAt < STOPPED_MIN_EXCHANGE_MS
      response = next
      failures = 0
      if (early) await pause(STOPPED_MIN_EXCHANGE_MS)
    } catch {
      if (cut.signal.aborted) continue
      failures += 1
      await pause(Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5)))
    } finally {
      clearInterval(watcher)
    }
  }
  if (gone && !succeeded()) {
    handleSessionEnd(env, { session_id: sessionId }, Date.now(), undefined, ctx.key)
    // Orca no longer runs this conversation in that chat: it was deleted or
    // cleared, so nothing can reach this session again.
    try {
      const confirmed = (await held.client.compatibility()).server_capabilities.includes('session_confirmed_end')
      await held.client.attend(sessionId, { incarnation: held.incarnation, generation: held.generation, state: 'ended',
        ...(confirmed ? { end_reason: 'closed' as const } : {}) }, { waitSeconds: 0, signal: AbortSignal.timeout(3_000) })
    } catch {
      // The hold lapses on its own; presence then reads out of reach.
    }
  }
  logger.info('attendant.exit', { reason: gone ? 'session-replaced' : succeeded() ? 'superseded' : 'stopped-hold-ended', reported: gone ? 'ended' : 'stopped' })
}
