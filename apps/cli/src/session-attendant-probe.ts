/**
 * Per-harness exact-session probes for the Session Attendant.
 *
 * Each answers one local question every two seconds: is the harness process
 * that started this attendant still running, and does it still host this
 * exact Agent Session? Anything short of proof is `uncertain`, never `running`.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { claudeDescriptorDir, claudeStatusActivity, parseDescriptor } from './claude-wake.js'
import type { HookHarness } from './hook-types.js'
import {
  descriptorStartMatches,
  normalizeProcessStart,
  pidExists,
  processIdentityLiveness,
  processStartTime,
  type ProcessIdentity,
} from './process-identity.js'
import type { HarnessProbe } from './session-attendant.js'
import type { SessionActivity } from '@raidiant/notifai-protocol'
import { readOpenclawGeneration } from './openclaw-generation.js'
import { readSessionIncarnation, sessionHasEnded } from './hook-session-state.js'

/** Whether this build runs a Session Attendant for a harness on a platform, and why not. */
export type AttendantSupport = { supported: true } | { supported: false; reason: string }

export function attendantSupport(
  harness: HookHarness | undefined,
  platform: NodeJS.Platform,
): AttendantSupport {
  if (harness === 'grok') {
    // Capability is conditional on a currently resident session in an owned
    // local leader. Discovery never starts a daemon or loads a saved session.
    return platform === 'darwin' || platform === 'linux'
      ? { supported: true }
      : { supported: false, reason: `grok-${platform}-unproven` }
  }
  if (harness === 'claude-code') {
    // The descriptor and inbox exist on macOS, Linux and native Windows; on
    // Windows the inbox is a named pipe and the session token is the sender check.
    return platform === 'darwin' || platform === 'linux' || platform === 'win32'
      ? { supported: true }
      : { supported: false, reason: `claude-code-${platform}-unproven` }
  }
  if (harness === 'codex') {
    // Codex keeps an async hook for its declared timeout while the thread
    // stays loaded. The hook's parent is the Codex process on macOS and Linux;
    // on Windows it is the PowerShell the hook command starts, and the hook
    // entry replaces it with the Codex process proven above it.
    return platform === 'darwin' || platform === 'linux' || platform === 'win32'
      ? { supported: true }
      : { supported: false, reason: `codex-${platform}-unproven` }
  }
  if (harness === 'cursor') {
    // Only a held native Stop owns a writer; the ordinary attend command is
    // not installed. macOS is the live-proven Cursor TUI surface.
    return platform === 'darwin' ? { supported: true }
      : { supported: false, reason: `cursor-${platform}-unproven` }
  }
  if (harness === 'openclaw') {
    return platform === 'darwin'
      ? { supported: true }
      : { supported: false, reason: `openclaw-${platform}-unproven` }
  }
  if (harness === 'antigravity') {
    // A retained observer started by a native hook watches the `agy` process
    // (`antigravity-attendant.ts`); proven on macOS only.
    return platform === 'darwin'
      ? { supported: true }
      : { supported: false, reason: `antigravity-${platform}-unproven` }
  }
  if (harness === 'hermes') {
    // The local classic CLI plugin owns an in-process writer and its child.
    // Python select() cannot watch that pipe on Windows.
    return platform === 'darwin' || platform === 'linux'
      ? { supported: true }
      : { supported: false, reason: `hermes-${platform}-unproven` }
  }
  return { supported: false, reason: 'harness-has-no-exact-session-probe' }
}

/** The Gateway process plus current CLI-owned generation prove OpenClaw presence. */
export function openclawAttendanceProbe(options: {
  sessionKey: string
  generationId: string
  gateway: ProcessIdentity
  env: NodeJS.ProcessEnv
  endedByHook: () => boolean
  activity?: () => SessionActivity | null
  readStart?: (pid: number) => string | null
  exists?: (pid: number) => boolean
}): () => HarnessProbe {
  const readStart = options.readStart ?? processStartTime
  const exists = options.exists ?? pidExists
  return () => {
    if (options.endedByHook() || sessionHasEnded(options.sessionKey, options.env)) {
      return { state: 'ended', reason: 'session-end-hook' }
    }
    if (processIdentityLiveness(options.gateway, readStart, exists) !== 'alive') {
      return { state: 'ended', reason: 'harness-gone' }
    }
    const current = readOpenclawGeneration(options.sessionKey, options.env)
    const incarnation = readSessionIncarnation(options.sessionKey, options.env)
    if (current === null || current.ended || !current.recorded ||
        current.id !== options.generationId ||
        incarnation?.openclaw_generation !== options.generationId) {
      return { state: 'ended', reason: 'session-replaced' }
    }
    const activity = options.activity?.() ?? null
    return activity === null
      ? { state: 'uncertain', reason: 'gateway-session-unobserved' }
      : { state: 'running', activity }
  }
}

export interface ClaudeProbeAdapters {
  readDescriptor(pid: number): unknown
  pidExists(pid: number): boolean
  readStart(pid: number): string | null
  /** This process's current parent; the kernel updates it when the parent exits. */
  parentPid(): number
}

/** How long one Windows start-time read stands in for the next. */
const WINDOWS_START_REUSE_MS = 60_000

/**
 * On Windows a hook's parent is a shell, never Claude Code, so every probe
 * would start PowerShell to read the harness start time. The descriptor
 * already names that start and is read on every probe, so a fresh PowerShell
 * read is needed only now and then, to catch a killed harness whose stale
 * descriptor and reused PID would otherwise still agree.
 */
function windowsStartReader(read: (pid: number) => string | null = processStartTime): (pid: number) => string | null {
  let last: { pid: number; start: string; at: number } | null = null
  return (pid) => {
    const now = Date.now()
    if (last !== null && last.pid === pid && now - last.at < WINDOWS_START_REUSE_MS && pidExists(pid)) return last.start
    const start = read(pid)
    last = start === null ? null : { pid, start, at: now }
    return start
  }
}

export function systemClaudeProbeAdapters(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): ClaudeProbeAdapters {
  const dir = claudeDescriptorDir(env)
  return {
    readDescriptor: (pid) => JSON.parse(readFileSync(path.join(dir, `${pid}.json`), 'utf8')) as unknown,
    pidExists,
    readStart: platform === 'win32' ? windowsStartReader() : processStartTime,
    parentPid: () => process.ppid,
  }
}

/**
 * The Claude Code probe. Every call re-establishes the evidence; nothing is
 * carried over from an earlier call, so one failed check can never be
 * followed by `running` without a fresh successful one.
 *
 * - The harness PID is gone, or now belongs to a process with another start
 *   time: `ended` (harness-gone). Checked on every call: a SIGKILLed harness
 *   leaves its descriptor behind, and a reused PID would satisfy the rest.
 *   While the harness is still this process's parent the identity holds
 *   without a lookup — a parent cannot be replaced under a living child;
 *   otherwise (an npx adapter in between, or an orphaned attendant) the start
 *   time is read again.
 * - The start time cannot be read: `uncertain`.
 * - The descriptor for that PID names another session id: `/clear` or
 *   `/resume` replaced this session in the same process: `ended`.
 * - The descriptor is missing: Claude Code 2.1.282 removes it about a second
 *   *before* SessionEnd and exit, so with the process alive this is
 *   `uncertain`.
 * - The descriptor's `procStart` (UTC `ps` text; start ticks on Linux)
 *   differs from the harness start read the same way: the evidence
 *   disagrees, `uncertain`.
 *
 * Activity comes from the descriptor `status`: `idle` is idle, anything else
 * (busy, waiting on a permission prompt) is working.
 */
export function claudeAttendanceProbe(options: {
  sessionId: string
  harness: ProcessIdentity
  /** SessionEnd's marker for exactly this incarnation. */
  endedByHook: () => boolean
  adapters: ClaudeProbeAdapters
}): () => HarnessProbe {
  const { adapters, harness } = options
  const expectedStart = normalizeProcessStart(harness.start)
  return () => {
    if (options.endedByHook()) return { state: 'ended', reason: 'session-end-hook' }
    const alive =
      adapters.parentPid() === harness.pid
        ? 'alive'
        : processIdentityLiveness(harness, adapters.readStart, adapters.pidExists)
    if (alive === 'gone') return { state: 'ended', reason: 'harness-gone' }
    let raw: unknown
    try {
      raw = adapters.readDescriptor(harness.pid)
    } catch {
      return { state: 'uncertain', reason: 'descriptor-missing' }
    }
    const descriptor = parseDescriptor(raw)
    if (descriptor === null || descriptor.pid !== harness.pid) {
      return { state: 'uncertain', reason: 'descriptor-unrecognised' }
    }
    if (normalizeProcessStart(descriptor.procStart) !== expectedStart && !descriptorStartMatches(descriptor.procStart, harness)) {
      // A stale descriptor, or a clock format this build does not know.
      return { state: 'uncertain', reason: 'process-start-mismatch' }
    }
    if (descriptor.sessionId !== options.sessionId) {
      return { state: 'ended', reason: 'session-replaced' }
    }
    if (alive === 'unknown') return { state: 'uncertain', reason: 'process-start-unreadable' }
    return { state: 'running', activity: claudeStatusActivity(descriptor.status) }
  }
}

/**
 * The Codex probe. Codex publishes no session descriptor, so the evidence is
 * the Codex process that started this attendant and the thread's own hooks:
 *
 * - SessionEnd's marker for this incarnation: `ended`. Codex runs SessionEnd
 *   when the thread closes, is archived or deleted, or unloads after idling
 *   with no client, then kills the attendant.
 * - The Codex PID is gone or now names a process with another start time:
 *   `ended` (harness-gone). A crashed or killed Codex never runs SessionEnd
 *   and leaves the attendant behind in its own process group.
 * - The start time cannot be read: `uncertain`.
 *
 * Activity comes from this thread's prompt, trusted tool, and turn-end hooks.
 */
export function codexAttendanceProbe(options: {
  harness: ProcessIdentity
  /** SessionEnd's marker for exactly this incarnation. */
  endedByHook: () => boolean
  /** Working while this thread's latest recorded turn has not ended. */
  activity: () => SessionActivity | null
  adapters: Pick<ClaudeProbeAdapters, 'pidExists' | 'readStart' | 'parentPid'>
}): () => HarnessProbe {
  const { adapters, harness } = options
  return () => {
    if (options.endedByHook()) return { state: 'ended', reason: 'session-end-hook' }
    const alive =
      adapters.parentPid() === harness.pid
        ? 'alive'
        : processIdentityLiveness(harness, adapters.readStart, adapters.pidExists)
    if (alive === 'gone') return { state: 'ended', reason: 'harness-gone' }
    if (alive === 'unknown') return { state: 'uncertain', reason: 'process-start-unreadable' }
    const activity = options.activity()
    return activity === null ? { state: 'uncertain', reason: 'turn-activity-unobserved' } : { state: 'running', activity }
  }
}
