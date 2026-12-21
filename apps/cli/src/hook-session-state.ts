/** Durable per-Agent-Session state, activation bookkeeping, and pruning. */
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { atomicWriteFileSync } from './atomic-file.js'
import { sanitizeSessionId, sessionConfigPath, stateDir } from './config.js'
import { withFileLock } from './file-lock.js'
import { bootstrapLogger } from './logging.js'
import type { HookHarness, PendingQuestion, SessionState } from './hook-types.js'
import { processIdentityLiveness, type ProcessIdentity } from './process-identity.js'
import { systemMonotonicNs } from './monotonic-clock.js'
import { finishBeforeExit } from './exit-work.js'
import type { SendingCodexThread } from './hub-client.js'
export function sessionStatePath(sessionId: string, env: NodeJS.ProcessEnv): string {
  return path.join(stateDir(env), 'sessions', `${sanitizeSessionId(sessionId)}.json`)
}

/**
 * Durable cancellation for observers that can outlive the harness process.
 *
 * Absence of session state is not enough: SessionEnd deliberately deletes it,
 * and an in-flight submit/fence could otherwise recreate it afterwards. The
 * marker shares the session-state lock, giving every racing writer one total
 * order: either its state lands before SessionEnd and is cleaned up there, or
 * it observes this marker and must not write or deliver into the ended session.
 */
function sessionEndMarkerPath(sessionId: string, env: NodeJS.ProcessEnv): string {
  return path.join(stateDir(env), 'sessions', `${sanitizeSessionId(sessionId)}.ended`)
}

export function sessionHasEnded(sessionId: string, env: NodeJS.ProcessEnv): boolean {
  return existsSync(sessionEndMarkerPath(sessionId, env))
}

/**
 * When a lifecycle edge happened, in an order no wall-clock change can alter.
 *
 * `mono` is the system-wide monotonic clock (`systemMonotonicNs`), shared by
 * every process on this machine within one boot. Wall time is kept for people
 * reading the files, never for ordering: an NTP step or a manual change moved
 * it backwards far enough to end a resumed session with its own earlier end.
 */
export interface LifecycleStamp {
  wall: number
  mono: string
}

export function lifecycleStamp(wall: number = Date.now()): LifecycleStamp {
  return { wall, mono: systemMonotonicNs().toString() }
}

function parseStamp(value: unknown): LifecycleStamp | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  return typeof record['wall'] === 'number' &&
    typeof record['mono'] === 'string' &&
    /^\d{1,30}$/.test(record['mono'])
    ? { wall: record['wall'], mono: record['mono'] }
    : null
}

/**
 * Whether `edge` happened before `reference`, a stamp taken by this process.
 * A monotonic value ahead of this process's own clock can only come from an
 * earlier boot, so it is earlier too; an edge without a stamp (an older
 * build's marker) is treated as earlier.
 */
export function happenedBefore(edge: LifecycleStamp | null, reference: LifecycleStamp): boolean {
  if (edge === null) return true
  const mono = BigInt(edge.mono)
  return mono < BigInt(reference.mono) || mono > systemMonotonicNs()
}

/**
 * What SessionEnd recorded: when, which incarnation it ended, and which
 * answers the closed session dropped. This is the local record of a close;
 * the service decides read versus unread from its own records too.
 */
export interface SessionEndMarker {
  stamp: LifecycleStamp | null
  /** `key` of the incarnation current when the session ended, when there was one. */
  ends: string | null
  /** Request ids of answers accepted from a device that the agent never read. */
  dropped_answers?: string[]
}

export function markSessionEnded(sessionId: string, env: NodeJS.ProcessEnv, now: number): SessionEndMarker {
  const stateFile = sessionStatePath(sessionId, env)
  return withFileLock(`${stateFile}.lock`, () => markSessionEndedUnlocked(sessionId, env, now))
}

// Only the observer of this start may end it. A resume can race the
// observer between its last process check and acquisition of the state lock.
export function markCurrentSessionEnded(sessionId: string, env: NodeJS.ProcessEnv, now: number, expectedKey: string): SessionEndMarker | null {
  return withFileLock(`${sessionStatePath(sessionId, env)}.lock`, () =>
    readSessionIncarnation(sessionId, env)?.key === expectedKey && !sessionHasEnded(sessionId, env)
      ? markSessionEndedUnlocked(sessionId, env, now) : null)
}

function markSessionEndedUnlocked(sessionId: string, env: NodeJS.ProcessEnv, now: number): SessionEndMarker {
  const current = readSessionIncarnation(sessionId, env)
  const marker = { stamp: lifecycleStamp(now), ends: current?.key ?? null }
  atomicWriteFileSync(
    sessionEndMarkerPath(sessionId, env),
    `${JSON.stringify(marker)}\n`,
  )
  return marker
}

/**
 * A SessionEnd that no hub decides waits here for its end confirmation (see
 * `session-end-confirmation.ts`). It is written, cancelled and concluded under
 * the session-state lock, so a SessionStart and the end it would cancel are
 * ordered.
 */
export function endCandidatePath(sessionId: string, env: NodeJS.ProcessEnv): string {
  return path.join(endCandidatesDir(env), `${sanitizeSessionId(sessionId)}.json`)
}

export function endCandidatesDir(env: NodeJS.ProcessEnv): string {
  return path.join(stateDir(env), 'end-candidates')
}

/** When the waiting end was signalled; undefined when none waits, null when unreadable. */
function endCandidateSince(sessionId: string, env: NodeJS.ProcessEnv): LifecycleStamp | null | undefined {
  let raw: string
  try {
    raw = readFileSync(endCandidatePath(sessionId, env), 'utf8')
  } catch {
    return undefined
  }
  try {
    return parseStamp((JSON.parse(raw) as Record<string, unknown>)['since'])
  } catch {
    return null
  }
}

/**
 * The end confirmation found no restart: end the session, unless a start
 * since cancelled this exact end. Null when it did; the session goes on.
 */
export function concludeEndCandidate(sessionId: string, env: NodeJS.ProcessEnv, since: LifecycleStamp,
  now: number): SessionEndMarker | null {
  return withFileLock(`${sessionStatePath(sessionId, env)}.lock`, () => {
    if (endCandidateSince(sessionId, env)?.mono !== since.mono) return null
    const marker = markSessionEndedUnlocked(sessionId, env, now)
    rmSync(endCandidatePath(sessionId, env), { force: true })
    return marker
  })
}

/** The conversation came back: drop this exact waiting end. False when it was already gone. */
export function withdrawEndCandidate(sessionId: string, env: NodeJS.ProcessEnv, since: LifecycleStamp): boolean {
  return withFileLock(`${sessionStatePath(sessionId, env)}.lock`, () => {
    if (endCandidateSince(sessionId, env)?.mono !== since.mono) return false
    rmSync(endCandidatePath(sessionId, env), { force: true })
    return true
  })
}

/**
 * Adds the answers a close dropped to its end marker. The caller holds the
 * session-state lock and has checked that the marker is still its own.
 */
export function recordDroppedAnswersUnlocked(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  marker: SessionEndMarker,
  requestIds: readonly string[],
): void {
  atomicWriteFileSync(
    sessionEndMarkerPath(sessionId, env),
    `${JSON.stringify({ stamp: marker.stamp, ends: marker.ends, dropped_answers: [...requestIds] })}\n`,
  )
}

/** The end marker, or null when the session carries none. */
export function readSessionEndMarker(sessionId: string, env: NodeJS.ProcessEnv): SessionEndMarker | null {
  let raw: string
  try {
    raw = readFileSync(sessionEndMarkerPath(sessionId, env), 'utf8')
  } catch {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (typeof parsed === 'object' && parsed !== null) {
      const dropped = parsed['dropped_answers']
      return {
        stamp: parseStamp(parsed['stamp']),
        ends: typeof parsed['ends'] === 'string' ? parsed['ends'] : null,
        ...(Array.isArray(dropped) && dropped.every((id) => typeof id === 'string')
          ? { dropped_answers: dropped as string[] }
          : {}),
      }
    }
  } catch {
    // An older build wrote bare milliseconds.
  }
  return { stamp: null, ends: null }
}

/** Whether this marker ended exactly this incarnation. */
export function endsIncarnation(marker: SessionEndMarker | null, incarnation: SessionIncarnation): boolean {
  return marker !== null && marker.ends === incarnation.key
}

/**
 * One start of one Agent Session: the edge from which its end is judged.
 *
 * A harness may start the same session id again — `/resume` in the same
 * process, or `--resume` in a new one — after SessionEnd already marked it
 * ended. SessionEnd names the incarnation it ended, so an end recorded for an
 * earlier incarnation can never end a later one, whatever the wall clock did.
 */
export interface SessionIncarnation {
  /** Stable local identity of this start; end markers name it. */
  key: string
  /** Opaque identity shown to the service by the Session Attendant. Never a PID. */
  incarnation: string
  start: LifecycleStamp
  /** The OpenClaw plugin generation behind this stable sessionKey. */
  openclaw_generation?: string
  /** The harness process hosting this incarnation, when the starter knew it. */
  harness_process?: ProcessIdentity
  /**
   * The boot this incarnation started in (Linux boot id, macOS boot time).
   * A different boot is close evidence: a reboot or power loss ended it.
   */
  boot?: string
}

function sessionIncarnationPath(sessionId: string, env: NodeJS.ProcessEnv): string {
  return path.join(stateDir(env), 'sessions', `${sanitizeSessionId(sessionId)}.incarnation.json`)
}

export function readSessionIncarnation(
  sessionId: string,
  env: NodeJS.ProcessEnv,
): SessionIncarnation | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(sessionIncarnationPath(sessionId, env), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return null
    const record = parsed as Record<string, unknown>
    const start = parseStamp(record['start'])
    if (
      typeof record['key'] !== 'string' ||
      typeof record['incarnation'] !== 'string' ||
      !/^inc_[A-Za-z0-9_-]{10,64}$/.test(record['incarnation']) ||
      start === null
    ) {
      return null
    }
    const harness = record['harness_process'] as Record<string, unknown> | undefined
    return {
      key: record['key'],
      incarnation: record['incarnation'],
      start,
      ...(typeof record['openclaw_generation'] === 'string'
        ? { openclaw_generation: record['openclaw_generation'] }
        : {}),
      ...(harness !== undefined &&
      typeof harness['pid'] === 'number' &&
      typeof harness['start'] === 'string'
        ? { harness_process: { pid: harness['pid'], start: harness['start'] } }
        : {}),
      ...(typeof record['boot'] === 'string' && record['boot'].length <= 128 ? { boot: record['boot'] } : {}),
    }
  } catch {
    return null
  }
}

export function newIncarnationId(): string {
  return `inc_${randomBytes(12).toString('base64url')}`
}

/**
 * The one shared, idempotent start of an Agent Session incarnation.
 *
 * Every SessionStart handler calls it before anything reads the end marker,
 * stamped with the moment its own invocation began.
 *
 * - The recorded incarnation is joined when it runs in the same harness
 *   process and has not ended — the second handler of one start — or when its
 *   end came *after* this handler began: that end is this start's own, seen by
 *   a delayed handler, and it must stay ended.
 * - Otherwise a new incarnation is minted: no record, another harness
 *   process, or the recorded incarnation ended before this handler began
 *   (in-process `/resume` after `/clear`).
 * - An end marker from before this handler, for any incarnation but the one
 *   joined, is dropped; a later one is kept.
 */
export function beginSessionIncarnation(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  options: {
    stamp: LifecycleStamp
    harnessProcess?: ProcessIdentity
    /**
     * Only a SessionStart may drop an earlier end marker. A re-arm (a later
     * hook finding no incarnation for its harness process) mints one without
     * touching the marker, so shared cancellation stays intact.
     */
    clearEarlierEnd?: boolean
    openclawGeneration?: string
    /** Grok SessionStart always names a fresh actor, even for a resumed id. */
    restart?: boolean
    /** The boot the starter observed; recorded so a later sweep can tell a reboot ended it. */
    boot?: string
  },
): SessionIncarnation {
  const stateFile = sessionStatePath(sessionId, env)
  return withFileLock(`${stateFile}.lock`, () => {
    const marker = readSessionEndMarker(sessionId, env)
    const current = readSessionIncarnation(sessionId, env)
    const differentHarness =
      options.harnessProcess !== undefined &&
      current?.harness_process !== undefined &&
      (current.harness_process.pid !== options.harnessProcess.pid ||
        current.harness_process.start !== options.harnessProcess.start)
    const differentOpenclawGeneration =
      options.openclawGeneration !== undefined &&
      current?.openclaw_generation !== options.openclawGeneration
    const endedEarlier =
      current !== null && endsIncarnation(marker, current) && happenedBefore(marker!.stamp, options.stamp)
    const restarted = options.restart === true && current !== null && happenedBefore(current.start, options.stamp)
    let next: SessionIncarnation
    if (current !== null && !differentHarness && !differentOpenclawGeneration && !endedEarlier && !restarted) {
      next =
        current.harness_process === undefined && options.harnessProcess !== undefined
          ? { ...current, harness_process: options.harnessProcess }
          : current
      if (next.boot === undefined && options.boot !== undefined) next = { ...next, boot: options.boot }
    } else {
      next = {
        key: randomBytes(12).toString('base64url'),
        incarnation: newIncarnationId(),
        start: options.stamp,
        ...(options.openclawGeneration === undefined
          ? {}
          : { openclaw_generation: options.openclawGeneration }),
        ...(options.harnessProcess === undefined ? {} : { harness_process: options.harnessProcess }),
        ...(options.boot === undefined ? {} : { boot: options.boot }),
      }
    }
    if (
      options.clearEarlierEnd !== false &&
      marker !== null &&
      !endsIncarnation(marker, next) &&
      happenedBefore(marker.stamp, options.stamp)
    ) {
      rmSync(sessionEndMarkerPath(sessionId, env), { force: true })
    }
    // The same conversation started again within its end confirmation (a
    // reload, a handoff): the end waiting for that confirmation is cancelled.
    const waitingEnd = options.clearEarlierEnd === false ? undefined : endCandidateSince(sessionId, env)
    if (waitingEnd !== undefined && happenedBefore(waitingEnd, options.stamp)) {
      rmSync(endCandidatePath(sessionId, env), { force: true })
    }
    if (next !== current) {
      atomicWriteFileSync(sessionIncarnationPath(sessionId, env), `${JSON.stringify(next)}\n`)
    }
    return next
  })
}

/**
 * Replace this incarnation's service identity after the service refused it,
 * keeping its local key and start. Only the holder of `expected` may rotate it.
 */
export function rotateSessionIncarnation(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  expected: string,
): SessionIncarnation | null {
  const stateFile = sessionStatePath(sessionId, env)
  return withFileLock(`${stateFile}.lock`, () => {
    const current = readSessionIncarnation(sessionId, env)
    if (current === null || current.incarnation !== expected) return null
    const next = { ...current, incarnation: newIncarnationId() }
    atomicWriteFileSync(sessionIncarnationPath(sessionId, env), `${JSON.stringify(next)}\n`)
    return next
  })
}

/**
 * Name another process as the one hosting this same incarnation: the
 * conversation moved to another live writer (another terminal, the desktop
 * app) without ending, so its key, service identity and start stay. Only the
 * holder of `key` may do it, and never for an incarnation that has ended.
 */
export function rehostSessionIncarnation(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  key: string,
  harnessProcess: ProcessIdentity,
  boot?: string,
): SessionIncarnation | null {
  const stateFile = sessionStatePath(sessionId, env)
  return withFileLock(`${stateFile}.lock`, () => {
    const current = readSessionIncarnation(sessionId, env)
    if (current === null || current.key !== key || endsIncarnation(readSessionEndMarker(sessionId, env), current)) return null
    const next: SessionIncarnation = { ...current, harness_process: harnessProcess, ...(boot === undefined ? {} : { boot }) }
    atomicWriteFileSync(sessionIncarnationPath(sessionId, env), `${JSON.stringify(next)}\n`)
    return next
  })
}

/**
 * Whether this Agent Session ever had a Notification Request accepted on this
 * machine. Its Session Attendant makes no network call before this marker
 * exists, so sessions that never notified are never reported.
 */
function sessionNotifiedPath(sessionId: string, env: NodeJS.ProcessEnv): string {
  return path.join(stateDir(env), 'sessions', `${sanitizeSessionId(sessionId)}.notified`)
}

/**
 * Claim the one Codex hooks-approval notice an Agent Session gets: true for
 * the first caller only. Exclusive creation, like the notified marker; a
 * failure to record claims nothing, so a notice is never repeated.
 */
export function claimSessionHooksNotice(sessionId: string, env: NodeJS.ProcessEnv): boolean {
  try {
    const file = path.join(stateDir(env), 'sessions', `${sanitizeSessionId(sessionId)}.hooks-notice`)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, '', { mode: 0o600, flag: 'wx' })
    return true
  } catch {
    return false
  }
}

export function sessionNotified(sessionId: string, env: NodeJS.ProcessEnv): boolean {
  return existsSync(sessionNotifiedPath(sessionId, env))
}

/**
 * Write the marker that an Agent Session notified, without telling the hub:
 * true when this call created it. Exclusive creation: of several first sends
 * racing in one session, exactly one records the marker; the rest find it
 * present. The hub calls it for a session the service now holds items for.
 */
export function markSessionNotified(sessionId: string, env: NodeJS.ProcessEnv, now: number): boolean {
  const file = sessionNotifiedPath(sessionId, env)
  if (existsSync(file)) return false
  mkdirSync(path.dirname(file), { recursive: true })
  try {
    writeFileSync(file, `${now}\n`, { mode: 0o600, flag: 'wx' })
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    return false
  }
}

/**
 * Record an accepted Notification Request of an Agent Session. Never throws.
 *
 * `codex`: the send came from that Codex thread itself. Its hooks may never
 * have run (Codex skips handlers not approved in its active home), and then
 * this hint is the only way the hub learns of it, so it is repeated on every
 * send until a hub attends the thread.
 */
export function recordSessionNotified(sessionId: string, env: NodeJS.ProcessEnv, now: number, codex?: SendingCodexThread): void {
  try {
    const first = markSessionNotified(sessionId, env, now)
    if (!first && codex === undefined) return
    // The hub attends a session only once it notified; tell it now.
    finishBeforeExit(import('./hub-client.js').then(({ hubRunsSession, notifyHubSessionNotified }) =>
      first || !hubRunsSession(sessionId, env) ? notifyHubSessionNotified(env, sessionId, codex) : undefined))
  } catch {
    // The marker and hub hint only start attendance; the notification already left.
  }
}

/**
 * Keep a long-running session's small files younger than the abandoned-state
 * prune, including any extra files its owner names (the attendant's claim).
 */
export function refreshSessionMarkers(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  now: number,
  extra: readonly string[] = [],
): void {
  const at = new Date(now)
  for (const file of [sessionIncarnationPath(sessionId, env), sessionNotifiedPath(sessionId, env), ...extra]) {
    try {
      utimesSync(file, at, at)
    } catch {
      // Missing is fine; the prune only removes what is old.
    }
  }
}

export function readSessionState(sessionId: string, env: NodeJS.ProcessEnv): SessionState {
  return readSessionStateForEnd(sessionId, env) ?? {}
}

/** Closing distinguishes no saved work (ENOENT) from unreadable or corrupt evidence. */
export function readSessionStateForEnd(sessionId: string, env: NodeJS.ProcessEnv): SessionState | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(sessionStatePath(sessionId, env), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    const state = { ...(parsed as SessionState & { session_id?: unknown }) }
    delete state.session_id
    return state
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    return null
  }
}

/**
 * Resolve a stable question or request id to the one exact session that owns it.
 *
 * This deliberately searches lifecycle state, not checkout pointers: question
 * identity is global on this machine, while a linked worktree is only where a
 * command happened to run. Ambiguous or corrupt matches fail closed.
 */
export function findOwningSession(
  id: string,
  env: NodeJS.ProcessEnv,
): { sessionId: string | null; ambiguous: boolean } {
  const directory = path.join(stateDir(env), 'sessions')
  if (!existsSync(directory)) return { sessionId: null, ambiguous: false }
  const matches: string[] = []
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.json')) continue
    let persisted: (SessionState & { session_id?: unknown }) | null = null
    try {
      const parsed: unknown = JSON.parse(readFileSync(path.join(directory, name), 'utf8'))
      if (typeof parsed === 'object' && parsed !== null) {
        persisted = parsed as SessionState & { session_id?: unknown }
      }
    } catch {
      // Corrupt lifecycle state is not identity evidence.
    }
    if (persisted === null || typeof persisted.session_id !== 'string') continue
    const sessionId = persisted.session_id
    const state = persisted
    const pendingMatch = pendingList(state).some(
      (entry) => entry.question_id === id || entry.request_id === id,
    )
    const retiringMatch = (state.retiring ?? []).some(
      (entry) => entry.question_id === id || entry.request_id === id,
    )
    const historyMatch = (state.question_history ?? []).some(
      (entry) => entry.question_id === id || entry.request_id === id,
    )
    const acknowledgementMatch =
      (state.acknowledgement_due ?? []).some((entry) => entry.request_id === id) ||
      (state.message_acknowledgement_due ?? []).some((entry) => entry.message_id === id) ||
      (state.openclaw_foreground_replies ?? []).some((entry) => entry.request_id === id)
    const acceptedMatch = state.accepted?.answers.some(
      ({ pending }) => pending.question_id === id || pending.request_id === id,
    ) ?? false
    const deliveredMatch = state.delivered_answers?.some(
      ({ pending }) => pending.question_id === id || pending.request_id === id,
    ) ?? false
    const nativeMatch = state.native_answer_operations?.some(
      entry => entry.question_id === id || entry.request_id === id,
    ) || state.codex_question_bindings?.some(entry => entry.question_id === id || entry.confirmed_request_id === id) || false
    if (pendingMatch || retiringMatch || historyMatch || acknowledgementMatch || acceptedMatch || deliveredMatch || nativeMatch) {
      matches.push(sessionId)
      if (matches.length > 1) return { sessionId: null, ambiguous: true }
    }
  }
  return { sessionId: matches[0] ?? null, ambiguous: false }
}

export function writeSessionState(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  state: SessionState,
): void {
  const file = sessionStatePath(sessionId, env)
  withFileLock(`${file}.lock`, () => writeSessionStateUnlocked(file, sessionId, state))
}

export function clearSessionState(sessionId: string, env: NodeJS.ProcessEnv): void {
  const file = sessionStatePath(sessionId, env)
  withFileLock(`${file}.lock`, () => {
    clearSessionStateUnlocked(sessionId, env)
  })
}

/** Caller owns the session lock. Completed keys remain non-reusable until the
 * whole abandoned session is pruned; unfinished operations pin that boundary.
 */
export function clearSessionStateUnlocked(sessionId: string, env: NodeJS.ProcessEnv): void {
  const file = sessionStatePath(sessionId, env)
  const current = readSessionState(sessionId, env)
  if ((current.native_answer_operations?.length ?? 0) > 0 || (current.codex_question_bindings?.length ?? 0) > 0) {
    writeSessionStateUnlocked(file, sessionId, {
      ...(current.native_answer_operations === undefined ? {} : { native_answer_operations: current.native_answer_operations }),
      ...(current.codex_question_bindings === undefined ? {} : { codex_question_bindings: current.codex_question_bindings }),
      ...(current.codex_question_marker_counter === undefined ? {} : { codex_question_marker_counter: current.codex_question_marker_counter }),
      ...(current.question_history === undefined ? {} : { question_history: current.question_history }),
      ...(current.runtime_builds === undefined ? {} : { runtime_builds: current.runtime_builds }),
    })
  } else rmSync(file, { force: true })
  // The session override lives in a sibling file; leaving it behind meant a
  // later session reusing the id silently inherited `ask_notifications = false`.
  rmSync(sessionConfigPath(sessionId, env), { force: true })
}

export function writeSessionStateUnlocked(file: string, sessionId: string, state: SessionState): void {
  atomicWriteFileSync(file, `${JSON.stringify({ ...state, session_id: sessionId }, null, 2)}\n`)
}

/**
 * Remove settled obligations from a session's state even after it ended.
 *
 * The ended-session fence in `updateSessionState` keeps observers from
 * recreating state; it must not also keep authenticated, completed debt on
 * the books. This path only edits a file that exists, never creates one, and
 * accepts only an update that removes entries.
 */
export function settleSessionState(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  settle: (current: SessionState) => SessionState,
): void {
  const file = sessionStatePath(sessionId, env)
  withFileLock(`${file}.lock`, () => {
    if (!existsSync(file)) return
    const current = readSessionState(sessionId, env)
    const next = settle(current)
    if (next === current) return
    writeSessionStateUnlocked(file, sessionId, next)
    logQuestionEnds(sessionId, env, current, next)
  })
}

export function updateSessionState(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  update: (current: SessionState) => SessionState,
): SessionState {
  const file = sessionStatePath(sessionId, env)
  return withFileLock(`${file}.lock`, () => {
    const current = readSessionState(sessionId, env)
    // SessionEnd and every asynchronous writer share this lock. Once the
    // durable marker exists, no observer may recreate state for that session.
    if (sessionHasEnded(sessionId, env)) return current
    const next = update(current)
    // An updater that changed nothing returns the state it was given: the file
    // is not rewritten and flushed again. A missing file is still created.
    if (next === current && existsSync(file)) return current
    writeSessionStateUnlocked(file, sessionId, next)
    logQuestionEnds(sessionId, env, current, next)
    return next
  })
}

/**
 * Log each question that this write ended unanswered as `ask.retired`, with
 * its reason. Every retirement and withdrawal lands in `question_history`
 * through a session-state write, so logging here misses none of them.
 */
export function logQuestionEnds(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  before: SessionState,
  after: SessionState,
): void {
  const prior = new Map((before.question_history ?? []).map((entry) => [entry.question_id, entry.state]))
  const ended = (after.question_history ?? []).filter((entry) =>
    (entry.state === 'retired' || entry.state === 'withdrawn') && prior.get(entry.question_id) !== entry.state)
  if (ended.length === 0) return
  try {
    const logger = bootstrapLogger({ env })
    for (const entry of ended) {
      logger.info('ask.retired', {
        session: sessionId,
        question_id: entry.question_id,
        state: entry.state,
        reason: entry.reason ?? 'not_recorded',
        ...(entry.detail === undefined ? {} : { detail: entry.detail }),
        submitted: entry.request_id !== undefined ? true : entry.frozen_request_id !== undefined ? null : false,
        ...(entry.request_id === undefined ? {} : { request_id: entry.request_id }),
        ...(entry.frozen_request_id === undefined ? {} : { frozen_request_id: entry.frozen_request_id }),
      })
    }
  } catch {
    // A log that cannot be written never fails the state change it describes.
  }
}

/** Record the current installation when an owner session starts. */
export function recordSessionStart(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  harness?: HookHarness,
  cwd?: string,
  codexStopDefinitionFingerprint?: string,
  stamp: LifecycleStamp = lifecycleStamp(),
  openclawGeneration?: string,
  codexHandlerFingerprints?: Record<string, string>,
): void {
  // Harnesses may reuse a session id only by explicitly starting that session
  // again. That lifecycle edge is the sole authority for clearing cancellation,
  // and it clears only an end recorded before this handler started.
  beginSessionIncarnation(sessionId, env, {
    stamp,
    ...(harness === 'grok' ? { restart: true } : {}),
    ...(openclawGeneration === undefined ? {} : { openclawGeneration }),
  })
  updateSessionState(sessionId, env, (current) => {
    const next: SessionState = {
      ...current,
      ...(harness === undefined ? {} : { harness }),
      ...(cwd === undefined
        ? {}
        : { activation_cwd: harness === 'codex' ? cwd : current.activation_cwd ?? cwd }),
    }
    // A Codex SessionStart materializes one new runtime generation. Absence of
    // singular proof must replace prior proof too; retaining it would let a
    // resumed session borrow the definition loaded by an earlier runtime.
    if (harness === 'codex') {
      delete next.codex_stop_definition_fingerprint
      delete next.codex_handler_fingerprints
      if (codexStopDefinitionFingerprint !== undefined) {
        next.codex_stop_definition_fingerprint = codexStopDefinitionFingerprint
      }
      if (codexHandlerFingerprints !== undefined) next.codex_handler_fingerprints = codexHandlerFingerprints
    }
    return next
  })
}

/**
 * Session state a crashed harness left behind.
 *
 * `SessionEnd` removes session state and leaves a short-lived cancellation
 * marker; a harness that crashes or is killed never reaches it. At roughly a
 * hundred sessions a day that is tens of thousands of files a year, none of
 * which anything reads.
 *
 * It runs in the detached daily hook maintenance process (`hook-maintenance.ts`),
 * never inside a hook's harness timeout: the walk has no useful bound. It is
 * also rate-limited by its own stamp file.
 */
const SESSION_PRUNE_AFTER_MS = 7 * 24 * 3600 * 1000

const SESSION_PRUNE_INTERVAL_MS = 24 * 3600 * 1000

/**
 * How long a gone session's Session Message debt stays on this computer:
 * 30 days, then it is dropped. Until then its exact
 * records stay, so a resumed session can still be handed them. After it they
 * are dropped without acknowledging anything: the Companion App already shows
 * such a note as not delivered.
 */
export const DORMANT_MESSAGE_DEBT_MS = 30 * 24 * 3600 * 1000

/** Text-free trail of dropped debt, so a drop is never mistaken for a delivery. */
export function droppedMessagesPath(env: NodeJS.ProcessEnv): string {
  return path.join(stateDir(env), 'dropped-session-messages.jsonl')
}

/**
 * Whether the session behind `stem` can never present or acknowledge again:
 * it ended, or the exact harness process it recorded is gone.
 */
function sessionGone(directory: string, stem: string): boolean {
  if (existsSync(path.join(directory, `${stem}.ended`))) return true
  try {
    const record = JSON.parse(readFileSync(path.join(directory, `${stem}.incarnation.json`), 'utf8')) as Record<string, unknown>
    const harness = record['harness_process'] as Record<string, unknown> | undefined
    return typeof harness?.['pid'] === 'number' && harness['pid'] > 0 && typeof harness['start'] === 'string' &&
      harness['start'].length > 0 && processIdentityLiveness({ pid: harness['pid'], start: harness['start'] }) === 'gone'
  } catch {
    return false
  }
}

/** Caller holds the state lock. Returns the state with old dormant message debt dropped, or the same object. */
function dropDormantMessageDebt(
  env: NodeJS.ProcessEnv,
  directory: string,
  stem: string,
  stateFile: string,
  state: SessionState,
  now: number,
): SessionState {
  const due = state.message_acknowledgement_due ?? []
  // The file names its session; without that name it is left as it is rather than rewritten under a guess.
  const sessionId = (state as SessionState & { session_id?: unknown }).session_id
  if (due.length === 0 || typeof sessionId !== 'string' || !sessionGone(directory, stem)) return state
  const dropped = due.filter((entry) => Number.isFinite(entry.recorded_at) && now - entry.recorded_at > DORMANT_MESSAGE_DEBT_MS)
  if (dropped.length === 0) return state
  const next: SessionState = { ...state }
  const kept = due.filter((entry) => !dropped.includes(entry))
  if (kept.length > 0) next.message_acknowledgement_due = kept
  else delete next.message_acknowledgement_due
  const trail = dropped.map((entry) => JSON.stringify({
    session_file: stem, message_id: entry.message_id, recorded_at: entry.recorded_at, dropped_at: now,
    presented: entry.queued_context === undefined, reason: 'session_gone_30_days',
  })).join('\n')
  writeFileSync(droppedMessagesPath(env), `${trail}\n`, { flag: 'a', mode: 0o600 })
  writeSessionStateUnlocked(stateFile, sessionId, next)
  return next
}

export function pruneAbandonedSessions(
  env: NodeJS.ProcessEnv,
  now: number = Date.now(),
  maxAgeMs: number = SESSION_PRUNE_AFTER_MS,
): number {
  const directory = path.join(stateDir(env), 'sessions')
  const stamp = path.join(stateDir(env), 'last-prune')
  try {
    if (existsSync(stamp) && now - statSync(stamp).mtimeMs < SESSION_PRUNE_INTERVAL_MS) return 0
    mkdirSync(path.dirname(stamp), { recursive: true })
    writeFileSync(stamp, '', { mode: 0o600 })
    if (!existsSync(directory)) return 0

    let removed = 0
    for (const name of readdirSync(directory)) {
      const file = path.join(directory, name)
      try {
        if (!statSync(file).isFile()) continue
        // Every sibling of an unfinished native operation shares the same
        // lifecycle fence. Keep the state, incarnation and end marker together.
        const stem = name.replace(/\..*$/, '')
        const stateFile = path.join(directory, `${stem}.json`)
        const prune = (): void => {
          if (existsSync(stateFile)) {
            const state = dropDormantMessageDebt(env, directory, stem, stateFile,
              JSON.parse(readFileSync(stateFile, 'utf8')) as SessionState, now)
            if (state.native_answer_operations?.some(op => op.acknowledgement === undefined)) return
            // A durable native owner must never lose its build pin merely
            // because no prompt has refreshed an mtime. SessionEnd and the
            // owner's normal settlement path own release, not file age.
            if (state.runtime_builds !== undefined && (!Array.isArray(state.runtime_builds) || state.runtime_builds.length > 0)) return
            if (state.pending?.length || state.retiring?.length || state.accepted || state.waiting_answers?.length ||
                state.acknowledgement_due?.length || state.message_acknowledgement_due?.length) return
          }
          const age = now - statSync(file).mtimeMs
          // A negative age means the clock moved, not that the file is old.
          // Deleting live session state on an NTP correction would lose a
          // question already on the user's phone.
          if (age <= maxAgeMs) return
          rmSync(file, { force: true })
          removed += 1
        }
        withFileLock(`${stateFile}.lock`, prune)
      } catch {
        // A file that vanished under us, or one we may not read. Neither is
        // worth failing a hook for, and the next pass will see it again.
      }
    }
    return removed
  } catch {
    // Housekeeping must never be the reason a turn fails.
    return 0
  }
}

/** The registered-question queue. Anything but the current shape reads as empty. */
export function pendingList(state: SessionState): PendingQuestion[] {
  return Array.isArray(state.pending) ? state.pending : []
}
