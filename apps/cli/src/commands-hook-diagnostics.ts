/** User-facing diagnosis and recovery guidance for hook readiness. */
import { existsSync, readFileSync } from 'node:fs'
import { rememberCodexHome } from './codex-hook-review.js'
import { codexHooksReminder, codexHost, codexSurface, type CodexApprovalPlace } from './codex-surface.js'
import { type CommandDeps } from './commands-core.js'
import { type ActiveHarnessSession } from './commands-harness-context.js'
import { stopShapeProblems } from './commands-hook-shape.js'
import {
  HERMES_QUESTION_ROUTING_UNAVAILABLE,
  isHookInstallableHarness,
  questionRoutingCapability,
} from './harnesses.js'
import { inspectHookAdapter, type HookHostPlatform } from './hook-adapter.js'
import { claimSessionHooksNotice, readSessionState } from './hook-session-state.js'
import {
  codexStopDefinitionFingerprint,
  codexRoutingTrustProblems,
  codexTrustFindings,
  findInstallations,
  separateCodexHome,
  handlerEvent,
  harnessMarkerProblems,
  isQuestionLifecycleHandler,
  isQuestionStopHandler,
  type Installation,
} from './install-hooks.js'
import {
  openclawConfigPath,
  openclawPluginLoadBlockers,
  openclawPluginLoadRemedy,
  openclawPluginLoadWarning,
  parseOpenclawConfig,
  type OpenclawPluginLoadBlocker,
} from './openclaw-plugin.js'

export interface OpenclawPluginLoadability {
  loadable: boolean
  configFile: string
  blockers: OpenclawPluginLoadBlocker[]
  warning: string | null
  remedy: string | null
  error: string | null
}

/** Inspect OpenClaw's User-owned trust controls without modifying them. */
export function inspectOpenclawPluginLoadability(
  deps: CommandDeps,
): OpenclawPluginLoadability {
  const configFile = openclawConfigPath(deps.env, deps.hookPlatform)
  try {
    const source = existsSync(configFile) ? readFileSync(configFile, 'utf8') : '{}\n'
    const config = parseOpenclawConfig(source, configFile)
    const blockers = openclawPluginLoadBlockers(config)
    const warning = openclawPluginLoadWarning(blockers)
    return {
      loadable: blockers.length === 0,
      configFile,
      blockers,
      warning,
      remedy:
        blockers.length === 0
          ? null
          : blockers.map(openclawPluginLoadRemedy).join('; '),
      error: null,
    }
  } catch (err) {
    const error = String(err)
    return {
      loadable: false,
      configFile,
      blockers: [],
      warning: error,
      remedy: `Repair the JSONC syntax in ${configFile}, then run \`notifai doctor\`.`,
      error,
    }
  }
}
/**
 * Outside setup (doctor, a refused `ask`): Codex hooks wait for the User's
 * approval. Nothing waits for it: the agent carries on and ends its reply
 * with `message`, worded for the Codex surface this runs in. `off`: some of
 * the hooks are turned off, which the approval dialog does not list.
 */
export function codexHookApprovalUserAction(
  env: NodeJS.ProcessEnv,
  options: { off?: boolean; platform?: NodeJS.Platform | HookHostPlatform; remember?: boolean } = {},
) {
  // The reminder names `notifai doctor codex`, which the User may run from a
  // terminal that knows nothing of this home. Doctor itself writes nothing.
  if (options.remember !== false) rememberCodexHome(env, options.platform)
  return {
    code: 'codex_hook_approval_required',
    harness: 'codex',
    action: 'approve_or_enable_notifai_hooks',
    message: codexHooksReminder(codexSurface(env), {
      off: options.off === true,
      ...codexApprovalPlace(env, options.platform),
    }),
  } as const
}

/** The app around Codex, its home and the terminal's platform: what picks the approval step. */
export function codexApprovalPlace(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): CodexApprovalPlace {
  return {
    host: codexHost(env),
    home: separateCodexHome(env, platform),
    platform: platform === 'win32' ? 'win32' : 'posix',
  }
}

/**
 * A send from a Codex thread whose Notifai hooks Codex will skip, because
 * they are not approved (or turned off) in its Codex home: the one line that
 * tells the agent to remind the User at the end of its reply. At most once
 * per thread, and never a reason to stop: the send already left.
 */
export function codexHooksSendNotice(deps: CommandDeps, sessionId: string): string | null {
  if (!claimSessionHooksNotice(sessionId, deps.env)) return null
  const installations = findInstallations(deps.env, deps.hookAdapterHome, deps.hookPlatform)
    .filter((installation) => installation.harness === 'codex')
  const findings = codexTrustFindings(installations, deps.env)
  if (findings.length === 0) return null
  const action = codexHookApprovalUserAction(deps.env, {
    off: findings.some((finding) => finding.state === 'disabled'),
    ...(deps.hookPlatform === undefined ? {} : { platform: deps.hookPlatform }),
  })
  return `Notifai's hooks aren't approved in this Codex home. Carry on and never wait for it; end your reply to the User with this line, as written: ${action.message}`
}

export const CODEX_FRESH_SESSION_USER_ACTION = {
  code: 'codex_fresh_session_required',
  harness: 'codex',
  action: 'start_fresh_codex_session',
  message: 'Start one fresh Codex session, send one prompt in it, then retry the question.',
} as const

export const CODEX_STALE_STOP_DEFINITION_PROBLEM =
  'the exact Codex Agent Session activated before the current Stop definition; Codex can keep the earlier timeout in that session even when the file on disk is current. Start one fresh Codex session, send one prompt in it, then retry'

export const CODEX_STOP_DEFINITION_NOT_SINGULAR_PROBLEM =
  'the active Codex configuration does not contain exactly one Notifai Stop definition, so no singular turn-end owner can be proven'

/**
 * The admission problems that are the harness's design, not a fault. Where no
 * later answer can come back (Cursor, OpenCode, OpenClaw off macOS), plain
 * `ask` is refused and `ask --wait` waits in the command instead, so nothing
 * here is repaired; `doctor` reports these as a capability limit. Empty where
 * the harness has a later answer route, whose every problem stays repairable.
 */
export function questionRouteLimits(deps: CommandDeps, active: ActiveHarnessSession): string[] {
  const capability = isHookInstallableHarness(active.harness)
    ? questionRoutingCapability(active.harness, deps.hookPlatform ?? process.platform)
    : HERMES_QUESTION_ROUTING_UNAVAILABLE
  if (capability.stopContinuation !== 'unsupported') return []
  return [
    ...(active.sessionId === undefined ? [noExactSessionProblem(active)] : []),
    `${active.label}: ${capability.deliveryContract}`,
  ]
}

function noExactSessionProblem(active: ActiveHarnessSession): string {
  return `the active ${active.label} shell does not expose an exact session id; a project-level last-writer pointer can cross-wire two sessions. Use \`notifai ask --wait\``
}

/**
 * One fail-closed admission gate shared by every active harness route.
 * Finding a file is not readiness: the exact session, one current definition,
 * the stable adapter, a long enough Stop owner, and (for Codex) trust must all
 * be true before `ask` is allowed to create an answerable notification.
 */
export function activeQuestionRouteProblems(
  deps: CommandDeps,
  active: ActiveHarnessSession,
  installations: Installation[],
): string[] {
  const limits = questionRouteLimits(deps, active)
  const problems: string[] = active.sessionId === undefined && limits.length === 0
    ? [noExactSessionProblem(active)]
    : [...limits]
  const matching = installations.filter(
    (installation) => installation.harness === active.harness,
  )
  // Plugin hosts prove their active writer/generation in ask. For document
  // hosts, inspect the route itself, never the installation's maintenance list.
  if (limits.length) return problems
  const adapter = inspectHookAdapter(deps.hookAdapterHome, deps.hookPlatform)
  problems.push(...adapter.problems)
  if (['claude-code', 'codex', 'grok', 'antigravity'].includes(active.harness)) {
    const nodePath = adapter.target?.kind === 'native' ? undefined : adapter.target?.execPath
    const routes = matching.map(installation => ({
      ...installation, handlers: installation.handlers.filter(handler =>
        isQuestionLifecycleHandler(handler) ||
        (installation.harness === 'grok' && handler.event === 'SubagentStop' && handlerEvent(handler.command) === 'stop')),
    }))
    const stops = routes.flatMap(route => route.handlers.filter(isQuestionStopHandler))
    if (stops.length !== 1) {
      problems.push(active.harness === 'codex' ? CODEX_STOP_DEFINITION_NOT_SINGULAR_PROBLEM :
        `the active ${active.label} configuration needs exactly one Notifai Stop handler to return the answer`)
    }
    for (const route of routes) {
      problems.push(...harnessMarkerProblems(route.harness, route.handlers, deps.hookAdapterHome, {
        ...(deps.hookPlatform === undefined ? {} : { platform: deps.hookPlatform }),
        ...(nodePath === undefined ? {} : { nodePath }),
      }).map(problem => `${route.file}: ${problem}`))
      problems.push(...stopShapeProblems(route))
    }
  } else {
    for (const installation of matching) problems.push(...(installation.pluginRouteProblems ?? []))
  }
  problems.push(...codexRoutingTrustProblems(matching, deps.env))
  if (active.harness === 'codex' && active.sessionId !== undefined) {
    const state = readSessionState(active.sessionId, deps.env)
    const currentFingerprint = codexStopDefinitionFingerprint(matching, deps.env)
    if (
      currentFingerprint !== undefined &&
      state.harness === 'codex' &&
      state.codex_stop_definition_fingerprint !== currentFingerprint
    ) {
      problems.push(CODEX_STALE_STOP_DEFINITION_PROBLEM)
    }
  }
  return [...new Set(problems)]
}

/** The least disruptive verified way to make each installed adapter run once. */
export function hookActivationAdvice(installations: Installation[]): string {
  const harnesses = new Set(installations.map((installation) => installation.harness))
  const advice: string[] = []
  if (harnesses.has('claude-code')) {
    advice.push('Claude Code: observe a natural callback from the installed definition; if this session still holds the old hooks, arrange a fresh session after preserving its pending work, then recheck `notifai doctor`')
  }
  if (harnesses.has('cursor')) {
    advice.push(
      'Cursor: verify the installed hooks in the affected conversation; first-time activation needs a prompt and its first completed or errored turn, then recheck `notifai doctor`',
    )
  }
  if (harnesses.has('codex')) {
    advice.push(
      'Codex: follow the specific trust or stale-Stop diagnosis and verify actual callbacks; preserve healthy owners and existing approvals, and use `/hooks` only when the trust or reload diagnosis requires it',
    )
  }
  if (harnesses.has('opencode')) {
    advice.push(
      'OpenCode: plugins load at startup; if changed module loading remains unverified, arrange a restart and observe a natural prompt callback; non-blocking question continuation is intentionally unsupported',
    )
  }
  if (harnesses.has('openclaw')) {
    advice.push(
      'OpenClaw: the loaded Gateway plugin owns Question Routing; preserve its current routes and arrange a Gateway reload only if the changed module still needs loading, then verify a natural prompt in the current generation',
    )
  }
  if (harnesses.has('hermes')) {
    advice.push('Hermes: preserve the attached classic CLI bridge; if changed module loading remains unverified, arrange a new activation after preserving pending work; its native prompt section requires this Project to be enabled')
  }
  if (harnesses.has('grok')) {
    advice.push('Grok: the first tool result adds guidance. A tool-free turn ends normally. After compaction, the next tool result restores guidance')
  }
  if (harnesses.has('antigravity')) {
    advice.push('Antigravity: hooks load for each event; a new conversation receives guidance at its start, and a prompt in an existing one activates its question routing')
  }
  return `${advice.join('. ')}.`
}
