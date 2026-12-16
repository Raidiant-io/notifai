/** Every harness Notifai can name in Source Context when authoritatively known. */
export const SOURCE_CONTEXT_HARNESSES = [
  'claude-code',
  'codex',
  'cursor',
  'opencode',
  'openclaw',
  'hermes',
  'grok',
  'antigravity',
] as const

export type SourceContextHarness = (typeof SOURCE_CONTEXT_HARNESSES)[number]

/**
 * Harnesses whose lifecycle Notifai can install and manage.
 *
 * Source Context is the broader vocabulary. Managed hook installation is a
 * narrower, independently proven cell. Hermes owns a native prompt plugin; its
 * Question Routing is proven only for the attended local classic CLI
 * (`HERMES_CLASSIC_CLI_LOCAL_CAPABILITY`).
 */
export const HOOK_INSTALLABLE_HARNESSES = [
  'claude-code',
  'codex',
  'cursor',
  'opencode',
  'openclaw',
  'hermes',
  'grok',
  'antigravity',
] as const

export type HookInstallableHarness = (typeof HOOK_INSTALLABLE_HARNESSES)[number]

export function isHookInstallableHarness(value: string): value is HookInstallableHarness {
  return (HOOK_INSTALLABLE_HARNESSES as readonly string[]).includes(value)
}

export const HARNESS_LABELS: Record<SourceContextHarness, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  openclaw: 'OpenClaw',
  hermes: 'Hermes',
  grok: 'Grok',
  antigravity: 'Antigravity',
}

export type DeliveryRoute =
  | 'hook-continuation'
  | 'inbox-socket'
  | 'session-queue'
  | 'owned-control-plane'
  | 'hold-for-next-turn'
  | 'unsupported'

export type StopContinuation = 'decision-block' | 'gateway-service' | 'plugin-attendant' | 'unsupported'

export interface HarnessCapability {
  /** How an answer is admitted to another turn in the already-open session. */
  stopContinuation: StopContinuation
  /** Available answer-delivery routes, best current route first. */
  deliveryRoutes: readonly DeliveryRoute[]
  /** Concise, honest readiness text for doctor and installation guidance. */
  deliveryContract: string
  /** Whether this integration can queue Session Notes and post-consumption Answer Edits. */
  sessionMessages?: 'gateway-service' | 'unsupported'
}

const CLAUDE_CODE_CAPABILITY: HarnessCapability = {
  stopContinuation: 'decision-block',
  deliveryRoutes: ['hook-continuation', 'inbox-socket', 'hold-for-next-turn'],
  deliveryContract:
    "the Stop hook returns at once and waits out of band through the complete answer window, then posts the answer into this same open session over its own inbox socket, whether it is idle or busy; open in several places, the most recently opened receives; closing the session ends its questions, while the desktop app pausing it, an app that hosts the conversation stopping it after it sits idle or losing its terminal, or the machine shutting down keeps them and the answer arrives when it comes back",
}

const CODEX_CAPABILITY: HarnessCapability = {
  stopContinuation: 'decision-block',
  deliveryRoutes: ['session-queue', 'hold-for-next-turn'],
  deliveryContract:
    "the Stop hook returns at once and waits out of band through the complete answer window, then queues the answer into this same thread's durable inbox; an idle session consumes it within seconds and a busy one at its next turn boundary; closing the session ends its questions, while its app unloading it, an app that hosts the conversation stopping it after it sits idle or losing its terminal, or the machine shutting down keeps them and the answer waits in the thread until it comes back",
}

/**
 * Cursor activation ceilings (see `cursor-activation-rule.ts`): SessionStart
 * context reaches the editor, the Agents Window and `cursor-agent`; the
 * always-applied rule reaches the editor, the Agents Window and Cursor SDK
 * hosts that load the `user` setting source. An SDK host without that source,
 * an ACP host (no lifecycle hooks) and a cloud agent (no machine
 * configuration) receive neither.
 */
const CURSOR_CAPABILITY: HarnessCapability = {
  stopContinuation: 'unsupported',
  deliveryRoutes: ['unsupported'],
  deliveryContract:
    'current Cursor shells identify their conversation for sends and session labels, but no attended asynchronous answer route is implemented; `notifai ask --wait` waits for the answer instead',
}

const OPENCODE_CAPABILITY: HarnessCapability = {
  stopContinuation: 'unsupported',
  deliveryRoutes: ['unsupported'],
  deliveryContract:
    "OpenCode's own question form reaches the User's devices while its turn waits and settles from either side; there is no proven answer continuation after session.idle, so use the question form or `notifai ask --wait`; closing the session ends its questions",
}

const OPENCLAW_CAPABILITY: HarnessCapability = {
  stopContinuation: 'gateway-service',
  deliveryRoutes: ['session-queue'],
  deliveryContract:
    'the Gateway service owns the complete answer window and queues a pointer-only follow-up into the exact current session after claiming the answer; the agent fetches the reply and acknowledges it in that session',
  sessionMessages: 'gateway-service',
}

const OPENCLAW_UNPROVEN_PLATFORM_CAPABILITY: HarnessCapability = {
  stopContinuation: 'unsupported',
  deliveryRoutes: ['unsupported'],
  deliveryContract:
    'OpenClaw asynchronous answer continuation is verified on macOS only; use `notifai ask --wait` on this host',
  sessionMessages: 'unsupported',
}

const GROK_CAPABILITY: HarnessCapability = {
  stopContinuation: 'decision-block',
  deliveryRoutes: ['session-queue', 'hook-continuation', 'hold-for-next-turn'],
  deliveryContract:
    'the Stop hook waits for the answer; an exact shared-leader session receives a claimed interjection, otherwise a native decision block continues the same session within Grok\'s per-turn continuation limit; closing the session ends its questions',
}

/**
 * Antigravity runs hooks synchronously and its Stop contract can re-enter the
 * loop: `{"decision":"continue","reason":...}` injects the reason as a system
 * message into the same conversation. Proven live on the Antigravity CLI
 * (`agy` 1.5.30-1.5.32, macOS).
 *
 * In an Orca chat (`agy acp`) the conversation's Session Attendant can start a
 * turn by mailing the chat, so a waiting question never holds the turn: the
 * Stop returns at once, a background owner waits through the answer window and
 * stages the answer as a Session Input, handed in at the next model call
 * (PreInvocation) while the conversation works, with a wake mail when it is
 * idle or Orca stopped it, or with the User's next prompt if that comes first.
 * In the terminal there is no such wake: a Stop declaring the full answer
 * window holds the turn, messages typed meanwhile queue behind it, and Esc
 * kills the hook; the next prompt then hands a later answer in. Either way the
 * answer is claimed or closed with `deliver` while the attendant holds the
 * lease, so it stays editable; the edit reaches the conversation at its next
 * model call.
 */
const ANTIGRAVITY_CAPABILITY: HarnessCapability = {
  stopContinuation: 'decision-block',
  deliveryRoutes: ['session-queue', 'hook-continuation', 'hold-for-next-turn'],
  deliveryContract:
    'in an Orca chat the Stop hook returns at once and the answer is handed in at the conversation\'s next model call, the attendant waking an idle chat or one Orca stopped, or with the User\'s next prompt if that comes first; in the terminal the Stop hook holds the turn through the complete answer window and returns the answer as a `continue` decision in this same conversation, messages typed meanwhile queue behind it, and Esc ends the wait, after which the answer arrives with the next prompt; a subagent\'s question continues the conversation that started it',
}

export const HERMES_CLASSIC_CLI_QUESTION_CAPABILITY: HarnessCapability = {
  stopContinuation: 'plugin-attendant',
  deliveryRoutes: ['session-queue'],
  deliveryContract:
    'the live classic CLI plugin owns the complete answer window and admits the claimed answer as the next input of that exact session through Hermes\'s public plugin API; closing the session ends its questions',
}

export const HERMES_QUESTION_ROUTING_UNAVAILABLE: HarnessCapability = {
  stopContinuation: 'unsupported',
  deliveryRoutes: ['unsupported'],
  deliveryContract: 'The Hermes plugin can return an answer after the turn only in an attended local classic CLI session. With a gateway-owned turn or another Hermes surface, use `notifai ask --wait` to receive the answer in the command.',
}

/**
 * The one Hermes integration instance proven by the pinned vertical probe.
 *
 * This is evidence-bearing capability data, not an adapter. Unsupported and
 * deferred surfaces intentionally have no empty implementation object here.
 */
export const HERMES_CLASSIC_CLI_LOCAL_CAPABILITY = {
  instance: {
    harness: 'hermes',
    surface: 'classic-cli',
    terminalBackend: 'local',
  },
  setup: 'hermes-plugin',
  activation: 'project-enabled-system-prompt-section',
  sourceContext: 'hermes-session-id-and-invocation-cwd',
  continuation: 'plugin-attendant-exact-session-injection',
  sessionPresence: 'plugin-owned-attendant',
  sessionMessages: 'in-process-exact-session-injection',
} as const

export type HermesClassicCliLocalInstance =
  (typeof HERMES_CLASSIC_CLI_LOCAL_CAPABILITY)['instance']

/**
 * Resolve only the Hermes instance whose complete marker envelope was proven.
 *
 * `HERMES_SESSION_ID` is also bridged by deferred gateway, TUI, API, ACP, and
 * remote-backend paths. Their first-party routing/source/backend markers keep
 * those cells distinct. Missing source/backend values are the pinned classic
 * CLI defaults; a gateway key is never part of that instance.
 */
export function hermesClassicCliLocalInstance(
  env: NodeJS.ProcessEnv,
): HermesClassicCliLocalInstance | null {
  const sessionId = (env['HERMES_SESSION_ID'] ?? '').trim()
  const sessionKey = (env['HERMES_SESSION_KEY'] ?? '').trim()
  const platform = (env['HERMES_SESSION_PLATFORM'] ?? '').trim().toLowerCase()
  const source = (env['HERMES_SESSION_SOURCE'] ?? '').trim().toLowerCase()
  const terminalBackend = (env['TERMINAL_ENV'] ?? '').trim().toLowerCase()
  if (sessionId === '' || sessionKey !== '' || platform !== '') return null
  if (source !== '' && source !== 'cli') return null
  if (terminalBackend !== '' && terminalBackend !== 'local') return null
  return HERMES_CLASSIC_CLI_LOCAL_CAPABILITY.instance
}

/**
 * Question-routing contract for hook-installable harnesses.
 *
 * Hermes Question Routing is scoped to its proved local classic CLI instance.
 */
export const HARNESS_CAPABILITIES: Record<HookInstallableHarness, HarnessCapability> = {
  'claude-code': CLAUDE_CODE_CAPABILITY,
  codex: CODEX_CAPABILITY,
  cursor: CURSOR_CAPABILITY,
  opencode: OPENCODE_CAPABILITY,
  openclaw: OPENCLAW_CAPABILITY,
  hermes: HERMES_CLASSIC_CLI_QUESTION_CAPABILITY,
  grok: GROK_CAPABILITY,
  antigravity: ANTIGRAVITY_CAPABILITY,
}

/** Question-routing capability for the active harness integration on this host. */
export function questionRoutingCapability(
  harness: HookInstallableHarness,
  platform: NodeJS.Platform = process.platform,
): HarnessCapability {
  if (harness === 'hermes' && platform !== 'darwin' && platform !== 'linux') {
    return HERMES_QUESTION_ROUTING_UNAVAILABLE
  }
  if (harness === 'openclaw' && platform !== 'darwin') {
    return OPENCLAW_UNPROVEN_PLATFORM_CAPABILITY
  }
  return HARNESS_CAPABILITIES[harness]
}
