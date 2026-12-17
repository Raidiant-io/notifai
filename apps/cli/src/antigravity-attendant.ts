/**
 * The Session Attendant of an Antigravity conversation.
 *
 * Antigravity runs its hooks synchronously and has no session-end event, so a
 * short native hook starts this retained observer, as Grok's does. The hook's
 * parent is the `agy` process that hosts the conversation; the conversation is
 * running while that process lives and still holds it.
 *
 * Two hosts qualify, both verified live on macOS with `agy` 1.5.32:
 *
 * - An Orca chat runs `agy acp` with `ORCA_STRUCTURED_SESSION=1`. Orca must
 *   confirm that the local chat runs this exact provider session. Notes are staged
 *   and the chat gets a content-free Notifai wake as Orca mail: an idle chat
 *   starts a turn, a busy one gets it after its current turn. A `/clear` or a
 *   deleted chat is a definite answer that ends this conversation's presence.
 * - The interactive terminal (`agy`). One conversation is in front at a time;
 *   the latest conversation whose hook ran in a process holds it
 *   (`recordAntigravityHostConversation`). Antigravity offers no supported way
 *   to start a turn in an idle conversation from outside, so notes are taken
 *   only while the conversation works; any model call of that turn hands them
 *   in.
 *
 * In both, the prompt hook hands staged input to the model before every model
 * call (`PreInvocation`), so a busy conversation reads a note at its next model
 * call. A scripted run (`agy -p`), the web UI (`--hub`), remote agents and ACP
 * hosts other than an Orca chat get no attendant: nothing proves which
 * conversation they show.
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
import { acquireClaimFile, claimHolderMayRun, processCommandLine, readClaimFile, releaseClaimFile } from './hook-question-lock.js'
import {
  beginSessionIncarnation, type LifecycleStamp, readSessionIncarnation, readSessionState, refreshSessionMarkers,
  rotateSessionIncarnation, sessionHasEnded, sessionNotified,
} from './hook-session-state.js'
import type { HookEnvelope } from './hook-types.js'
import { launchSelf } from './launch-self.js'
import type { Logger } from './logging.js'
import { processAncestry, type AncestorProcess } from './process-ancestry.js'
import { currentProcessIdentity, processIdentityLiveness, processStartTime } from './process-identity.js'
import { packageVersion } from './release.js'
import { retainSessionRuntime } from './runtime-build-retention.js'
import { runSessionAttendant, systemAttendantClock, type GateResult, type HarnessProbe, type SessionAttendantOptions, type StoppedHold } from './session-attendant.js'
import { attendantClaimPath, attendantStatusPath, readAttendantLease, writeAttendantStatus } from './session-attendant-state.js'
import { GrokHostRouteWatch, grokHostCandidate, sendGrokHostWake, systemGrokHostSystem, verifyGrokHostRoute, type GrokHostRoute, type GrokHostSystem } from './grok-host-route.js'
import { hasSessionInputs, inputWakeDeferred, inputWakeOverdue, inputWakeRetryDeferred, stageSessionMessages, wakeSessionInputs } from './session-inputs.js'
import { markAntigravityInputs } from './antigravity-model-call.js'
import { readDeliveryJournal } from './session-delivery.js'
import type { ApiClient } from './client.js'
import type { MachineCredential } from './credentials.js'

export const ANTIGRAVITY_ATTEND_INPUT_ENV = 'NOTIFAI_INTERNAL_ANTIGRAVITY_ATTEND_INPUT'

/** Why a running terminal conversation takes no notes now. */
export const ANTIGRAVITY_IDLE_NOTES_REASON = 'antigravity-notes-while-working'

export type AntigravityHost = NonNullable<HookEnvelope['antigravity_host']>

/** Command-line options that make `agy` something other than one conversation in front of the User. */
const NOT_ATTENDED = new Set(['-p', '--print', '--prompt', '--hub', '--remote-agent'])

/**
 * The `agy` process that runs this hook: the nearest `agy` ancestor. `acp`
 * when it serves the Agent Client Protocol for an app, `terminal` for the
 * interactive CLI; null for a scripted run, the web UI, remote agents, or a
 * process that cannot be identified.
 */
export function antigravityHostOf(
  chain: readonly AncestorProcess[] | null,
  commandLine: (pid: number) => string | null,
  startOf: (pid: number) => string | null,
): AntigravityHost | null {
  const host = chain?.slice(1).find(ancestor => /^agy(?:\.exe)?$/i.test(ancestor.name))
  if (host === undefined) return null
  const command = commandLine(host.pid)
  const start = startOf(host.pid)
  if (command === null || start === null) return null
  const args = command.trim().split(/\s+/)
  if (args.some(arg => NOT_ATTENDED.has(arg.split('=')[0]!))) return null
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

/**
 * Whether this hook's conversation has an idle wake route: an `agy acp` process
 * in an Orca chat, whose attendant mails the chat to start a turn. There a
 * waiting question never holds the turn; the attendant hands its answer in
 * like a note. A terminal conversation has no such route and keeps the held Stop.
 */
export function antigravityAnswersWake(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, sessionId?: string): boolean {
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
export function startAntigravityAttendant(envelope: HookEnvelope, cwd: string, env: NodeJS.ProcessEnv, invokedAt: LifecycleStamp): void {
  const sessionId = envelope.session_id
  if (!sessionId || sessionHasEnded(sessionId, env)) return
  const host = antigravityHostOf(processAncestry(), processCommandLine, processStartTime)
  if (host === null || (host.kind === 'acp' && orcaChatCandidate(env) === null)) return
  const record = beginSessionIncarnation(sessionId, env, {
    stamp: invokedAt, harnessProcess: { pid: host.pid, start: host.start }, clearEarlierEnd: false,
  })
  if (host.kind === 'terminal') recordAntigravityHostConversation(host, env, sessionId)
  const holder = readClaimFile(attendantClaimPath(sessionId, env))
  if (holder?.['incarnation'] === record.incarnation && claimHolderMayRun(holder)) return
  // Orca kills every process that carries its chat's provider-tree marker the
  // moment the chat stops, with no chance to report. Without the marker the
  // attendant sees its host go and reports the session out of reach itself.
  const attendEnv = { ...env }
  delete attendEnv['ORCA_PROVIDER_TREE']
  launchSelf(['hook', 'attend', '--owner', 'notifai', '--harness', 'antigravity'], {
    cwd,
    env: { ...attendEnv, [ANTIGRAVITY_ATTEND_INPUT_ENV]: JSON.stringify({
      session_id: sessionId, cwd, antigravity_incarnation_key: record.key, antigravity_host: host,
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
  let token = acquireClaimFile(claimFile, { incarnation: record.incarnation }, Date.now())
  // The conversation's previous process may still hold its stopped chat; it
  // steps aside within a moment of seeing this newer incarnation.
  for (let waited = 0; token === null && waited < CLAIM_HANDOVER_WAIT_MS; waited += CLAIM_HANDOVER_POLL_MS) {
    if (readClaimFile(claimFile)?.['incarnation'] === record.incarnation) break
    await new Promise(resolve => setTimeout(resolve, CLAIM_HANDOVER_POLL_MS))
    if (readSessionIncarnation(sessionId, deps.env)?.key !== record.key) return skipped('incarnation-replaced')
    token = acquireClaimFile(claimFile, { incarnation: record.incarnation }, Date.now())
  }
  if (token === null) return skipped('claim-held')
  try {
    const verifyNow = () => verifyGrokHostRoute(candidate!, sessionId, host.pid, deps.env, hostSystem, 'antigravity')
    const started = candidate === null ? null : await GrokHostRouteWatch.start(verifyNow, () => systemAttendantClock.monotonic(),
      ms => systemAttendantClock.sleep(ms, new AbortController().signal).catch(() => undefined), startupMs, 'retry-orca')
    // Orca already says this chat runs another conversation (a `/clear`).
    if (started !== null && !(started instanceof GrokHostRouteWatch) && started.definite) return skipped('session-replaced')
    const watch = started instanceof GrokHostRouteWatch ? started : null
    const ready = (): boolean => watch?.route != null
    const unavailable = host.kind === 'terminal' ? ANTIGRAVITY_IDLE_NOTES_REASON : 'orca-chat-binding-unverified'
    logger.info('attendant.state', ready() ? { messages: 'host-wake', route: 'orca-chat' }
      : host.kind === 'terminal' ? { messages: 'while-working' } : { messages: 'unavailable', reason: unavailable })
    const working = (): boolean => {
      const state = readSessionState(sessionId, deps.env)
      return (state.last_prompt_at ?? 0) > (state.last_stop_at ?? 0)
    }
    const ownProbe = (): HarnessProbe => {
      const liveness = processIdentityLiveness(host)
      if (liveness === 'gone') return { state: 'ended', reason: 'harness-gone' }
      if (liveness === 'unknown') return { state: 'uncertain', reason: 'antigravity-process-unverified' }
      if (host.kind === 'terminal') {
        const current = antigravityHostConversation(host, deps.env)
        if (current === null) return { state: 'uncertain', reason: 'antigravity-terminal-unverified' }
        if (current !== sessionId) return { state: 'ended', reason: 'session-replaced' }
      }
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
    let signal!: () => void
    const signalled = new Promise<void>(resolve => { signal = resolve })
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
          token = acquireClaimFile(claimFile, { incarnation: next.incarnation }, Date.now())
          return token === null ? null : next.incarnation
        },
        probe: () => sessionHasEnded(sessionId, deps.env) ? { state: 'ended', reason: 'session-end-hook' } : ownProbe(),
        claimHeld: () => token !== null && readClaimFile(claimFile)?.['token'] === token,
        notified: () => sessionNotified(sessionId, deps.env),
        gates: gate,
        client: connect,
        serverSupportsAttendance: async api => (await api.compatibility()).server_capabilities.includes('session_attendance'),
        // A terminal conversation is handed notes only by its own model calls.
        acceptsMessages: host.kind === 'terminal' ? working : ready,
        messagesUnavailableReason: unavailable,
        onProbe: observed => {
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
        ...(watch === null ? {} : {
          localInputPending: () => {
            if (!ready() || working()) return false
            const state = readSessionState(sessionId, deps.env)
            const now = systemAttendantClock.wall()
            return (!state.input_wake?.queued || (settledIdle() && inputWakeOverdue(state, now))) && !inputWakeDeferred(state, now) && !inputWakeRetryDeferred(state, now) &&
              hasSessionInputs(sessionId, deps.env, readAttendantLease(sessionId, deps.env))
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
          if (watch === null || !ready() || working() || !hasSessionInputs(sessionId, deps.env, lease)) return 'done'
          await wakeSessionInputs(sessionId, deps.env, async (text, abort) => {
            // Recheck just before Orca accepts anything: the input may have
            // been read since, and the chat may have moved on.
            if (!attendant.mayWrite() || !hasSessionInputs(sessionId, deps.env, lease)) return 'not-attempted'
            // A live `notifai receive` holding a claim is presenting it now.
            if (readDeliveryJournal(sessionId, deps.env).some(entry => entry.stage === 'claimed' && entry.reported === undefined &&
              processIdentityLiveness(entry.writer) === 'alive')) return 'not-attempted'
            const checked = await verifyNow()
            const current = watch.observe(checked)
            if (current === null) {
              logger.info('delivery.handoff', { route: 'input-wake', stage: 'host-unverified',
                reason: 'unavailable' in checked ? checked.unavailable : 'host-route-lost', definite: watch.lost() !== null })
              return 'not-attempted'
            }
            if (abort.aborted || !attendant.mayWrite() || working() || !hasSessionInputs(sessionId, deps.env, lease)) return 'not-attempted'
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
        finalState: async reason => reason === 'harness-gone' && watch !== null && watch.lost() === null &&
          watch.observe(await verifyNow()) !== null ? 'stopped' : undefined,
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
  if (gone) {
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
