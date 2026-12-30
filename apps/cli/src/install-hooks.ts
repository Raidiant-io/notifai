import { detectAgentApps } from './agent-app-detection.js'
import { CURSOR_STOP_TIMEOUT_SECONDS } from './hook-events.js'
import { encodeWindowsCodexCommand, decodeWindowsCodexCommand } from './windows-codex-command.js'
import type { ClaudeHookFormName } from './claude-hook-form.js'
import { sourceIntegrationRevision, stampHookDefinition } from './integration-revision.js'
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml'
import { atomicWriteFileSync } from './atomic-file.js'
import { cursorActivationRuleProblems } from './cursor-activation-rule.js'
import { withTargetFileLock } from './file-lock.js'
import {
  hookAdapterPath,
  hookHostPlatform,
  inspectHookAdapter,
  type HookHostPlatform,
} from './hook-adapter.js'
import {
  OPENCODE_PLUGIN_FILENAME,
  opencodePluginPath,
  opencodePluginTarget,
  type OpencodePluginLine,
} from './opencode-plugin.js'
import {
  legacyOpenclawProjectPluginPath,
  openclawPluginPath,
  openclawPluginTarget,
} from './openclaw-plugin.js'
import { HOOK_INSTALLABLE_HARNESSES, type HookInstallableHarness } from './harnesses.js'
import {
  ANTIGRAVITY_EVENTS,
  ANTIGRAVITY_QUESTION_TOOL,
  antigravityNotifaiHandlers,
  antigravityToolEvent,
  parseAntigravityHooks,
  type AntigravityHookSpec,
} from './antigravity-hooks.js'
import { hermesPluginCurrent, hermesPluginDir, isOurHermesPlugin } from './hermes-plugin.js'
import {
  CLAUDE_PICKER_MATCHER,
  installsClaudePickerHooks,
  attendDocumentEvents,
  HOOK_EVENT_COMMAND_RE,
  HOOK_EVENT_PATTERN,
  HOOK_EVENT_TABLE,
  GROK_DOCUMENT_ALIASES,
  OPENCLAW_EVENTS,
  OPENCODE_EVENTS,
  installsSessionAttendant,
} from './hook-events.js'
import { accountHome } from './platform.js'
import { sameLocalPath } from './local-path.js'
import {
  NON_ROUTING_STOP_TIMEOUT_SECONDS,
  QUESTION_STOP_TIMEOUT_SECONDS,
} from './question-timing.js'

/**
 * Harness hook installation.
 *
 * Notifai owns exactly one lifecycle mechanism per harness, in the current
 * User's account and that harness's active home. There is no second install
 * scope: whether Notifai activates in a Project is Project Enablement's
 * question, and Project-scoped hook files are read only as migration evidence
 * to remove.
 *
 * Claude Code's `settings.json` and Codex's hook files use the same shape —
 * `hooks` maps an event name to matcher groups, each holding command handlers
 * with an optional timeout — so one generator serves both. Only the file
 * location and the event set differ. Codex supports either a dedicated
 * `hooks.json` or inline `[hooks]` tables in the same layer's `config.toml`;
 * a fresh install writes `hooks.json`, except when the User's own hooks already
 * live inline. Notifai-owned inline handlers with no foreign inline neighbours
 * are moved to `hooks.json`. Notifai lives in one of them, never both.
 *
 * Cursor's native format is flat and lower-camel-cased, while OpenCode's
 * extension point is a JavaScript plugin module. Each therefore has a bounded
 * adapter instead of being forced through this shared document shape.
 */

export interface HookHandler {
  type: 'command'
  /** Shell form: the whole command line. Exec form (with `args`): the executable. */
  command: string
  /**
   * Exec form: Claude Code spawns `command` directly with these arguments and
   * no shell, so the hook process is Claude's own child on every platform.
   */
  args?: string[]
  timeout?: number
  async?: boolean
  asyncRewake?: boolean
  statusMessage?: string
  /**
   * Codex-only. Approximate token threshold for spilling `additionalContext`.
   * Unset uses Codex's 2,500-token default; `0` passes the full context.
   */
  additionalContextLimit?: number
}

export interface HookGroup {
  matcher?: string
  hooks: HookHandler[]
}

export type HookConfig = Record<string, HookGroup[]>

export interface HookCommandOptions {
  platform?: NodeJS.Platform | HookHostPlatform
  /** Source/development script interpreter on Windows; native commands omit it. */
  nodePath?: string
  /**
   * Claude Code on macOS and Linux: exec form only where the installed Claude
   * Code is known to support it (`claude-hook-form.ts`). Shell form otherwise,
   * and when unspecified.
   */
  claudeForm?: ClaudeHookFormName
}

/**
 * The command each hook runs. Harness definitions know only the stable
 * user-level adapter. Mutable Node, package-manager, version, and checkout
 * paths live behind that seam and never enter a trusted native hook identity.
 * Source/development Windows adapters explicitly name their interpreter.
 */
export function hookCommand(
  adapterPath: string,
  event: string,
  harness?: HookInstallableHarness,
  options: HookCommandOptions = {},
): string {
  const command = `${hookCommandPrefix(adapterPath, options, harness)}hook ${event} ${OWNER_MARKER}` +
    (harness === undefined ? '' : ` --harness ${harness}`)
  if (harness === 'codex' && hookHostPlatform(options.platform) === 'win32') {
    // Codex uses the selected session shell, normally PowerShell on Windows.
    // Encode a literal invocation so cmd and PowerShell cannot reinterpret a
    // path's spaces, dollars, apostrophes or command syntax on the way in.
    return encodeWindowsCodexCommand(command)
  }
  return command
}

/**
 * Claude Code on macOS and Linux runs Notifai's handlers in exec form when its
 * version supports it: no `sh -c` between Claude and the hook, so the session
 * child is Claude's own child (Ubuntu's dash does not exec its last command).
 * Codex keeps its shell command byte for byte: changed bytes make Codex skip
 * the hook until the User re-trusts it. Windows keeps its form until it is
 * verified there.
 */
export function usesExecForm(
  harness: HookInstallableHarness | undefined,
  platform?: NodeJS.Platform | HookHostPlatform,
  claudeForm?: ClaudeHookFormName,
): boolean {
  return harness === 'claude-code' && hookHostPlatform(platform) === 'posix' && claudeForm === 'exec'
}

/** The `command` (and, in exec form, `args`) fields of one generated handler. */
export function hookCommandFields(
  adapterPath: string,
  event: string,
  harness?: HookInstallableHarness,
  options: HookCommandOptions = {},
): Pick<HookHandler, 'command' | 'args'> {
  // On POSIX the adapter is directly executable (a native launcher, or a script
  // with its own interpreter line), so exec form never needs the Node path.
  if (usesExecForm(harness, options.platform, options.claudeForm)) {
    return { command: adapterPath, args: ['hook', event, ...OWNER_MARKER.split(' '), '--harness', harness!] }
  }
  return { command: hookCommand(adapterPath, event, harness, options) }
}

/**
 * The command line one handler runs, as one string: the shell-form command, or
 * the exec-form executable and arguments written the way the shell form would
 * write them. Ownership, event and drift checks all read this.
 */
/** Whether a settings document already holds Notifai handlers in exec form. */
export function documentHasExecForm(document: { hooks?: Record<string, unknown> }): boolean {
  return Object.values(document.hooks ?? {}).some((groups) => Array.isArray(groups) && groups.some((group) =>
    Array.isArray((group as { hooks?: unknown }).hooks) && ((group as { hooks: unknown[] }).hooks).some((handler) => {
      const h = handler as { command?: unknown; args?: unknown }
      return typeof h.command === 'string' && Array.isArray(h.args) && handlerEvent(handlerCommandLine({ command: h.command, args: h.args })) !== null
    })))
}

export function handlerCommandLine(handler: { command: string; args?: unknown }): string {
  if (!Array.isArray(handler.args)) return handler.command
  return [quote(handler.command), ...handler.args.map((arg) => String(arg))].join(' ')
}

/** The leading argv that every Notifai handler must start with. */
export function hookCommandPrefix(
  adapterPath: string,
  options: HookCommandOptions = {},
  harness?: HookInstallableHarness,
): string {
  const host = hookHostPlatform(options.platform)
  if (host === 'win32' && harness === 'codex') {
    const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`
    return options.nodePath === undefined ? `& ${literal(adapterPath)} `
      : `& ${literal(options.nodePath)} ${literal(adapterPath)} `
  }
  if (host === 'win32') {
    return options.nodePath === undefined ? `${quoteWindowsArg(adapterPath)} `
      : `${quoteWindowsArg(options.nodePath)} ${quoteWindowsArg(adapterPath)} `
  }
  return `${quote(adapterPath)} `
}

/**
 * Says "Notifai installed this" without saying which checkout did.
 *
 * Ownership used to be matched on the absolute script path, so installing from
 * a second checkout did not recognise the first one's handlers as ours. Both
 * stayed, the harness ran both, and one question produced two notifications;
 * uninstalling the second silently left the first running. A marker that every
 * Notifai build writes and no build's path appears in fixes that by making
 * ownership a property of the handler rather than of the machine it was
 * installed from.
 *
 * It is a real (ignored) CLI flag rather than a comment because not every
 * harness runs the command through a shell.
 */
export const OWNER_MARKER = '--owner notifai'

/**
 * POSIX single-quoting. Double quotes were wrong: they still expand `$(...)`
 * and backticks, so a checkout path containing shell syntax became command
 * execution on every hook event. Single quotes suppress all expansion; the
 * only escape needed is for a literal single quote.
 */
function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/**
 * Quote one Windows argv element so CommandLineToArgvW / CreateProcess keep
 * it as a single argument. Always used for the Node and adapter paths, which
 * routinely contain spaces (`Program Files`) and must not use POSIX quotes
 * inside JSON or TOML harness documents.
 */
export function quoteWindowsArg(value: string): string {
  let out = '"'
  let slashes = 0
  for (const ch of value) {
    if (ch === '\\') {
      slashes += 1
      continue
    }
    if (ch === '"') {
      out += '\\'.repeat(slashes * 2 + 1) + '"'
      slashes = 0
      continue
    }
    out += '\\'.repeat(slashes) + ch
    slashes = 0
  }
  return `${out}${'\\'.repeat(slashes * 2)}"`
}

export interface BuildOptions {
  integrationScope?: string
  /**
   * Codex: the revision the owned handlers already carry (`installedHookRevision`).
   * Absent for Codex, nothing is stamped: Codex approves each handler by its
   * exact bytes, so a revision cannot say which definition a session loaded
   * without asking the User to approve everything again. Its SessionStart
   * records that instead (`codexHandlerFingerprints`).
   */
  integrationRevision?: string
  /** Stable user-level executable installed by the hook adapter module. */
  adapterPath: string
  /** The installed adapter stamps its exact harness into project pointers. */
  harness?: HookInstallableHarness
  platform?: NodeJS.Platform | HookHostPlatform
  /** Source/development Windows interpreter; omitted for native commands. */
  nodePath?: string
  /** Claude Code on macOS and Linux: see `HookCommandOptions.claudeForm`. */
  claudeForm?: ClaudeHookFormName
}

/**
 * Harnesses without asynchronous Question Routing use this short Stop budget.
 * Claude Code and Codex use `QUESTION_STOP_TIMEOUT_SECONDS` instead.
 */
export const NON_ROUTING_BLOCKING_STOP_TIMEOUT_SECONDS = NON_ROUTING_STOP_TIMEOUT_SECONDS
export { QUESTION_STOP_TIMEOUT_SECONDS } from './question-timing.js'

/**
 * Codex's Session Attendant lifetime. Codex kills an async hook at its
 * declared timeout, so the attendant declares the same complete window a
 * question owner does; the next prompt or turn end starts another.
 */
export const CODEX_ATTEND_TIMEOUT_SECONDS = QUESTION_STOP_TIMEOUT_SECONDS

/** Codex clamps an Interrupt hook to three seconds; declaring it keeps the definition honest. */
export const CODEX_INTERRUPT_TIMEOUT_SECONDS = 3

/**
 * Whether this harness's Stop handler runs detached from the turn.
 *
 * The installer and doctor share this predicate so they agree which harnesses
 * run out of band. Owner lifetime is route-neutral and lives in
 * `question-timing.ts`.
 *
 * Codex is detached on every platform because its delivery route is a write to
 * the thread's own durable inbox rather than this hook's stdout: there is no
 * continuation to keep a turn open for, and the queue has no platform
 * dependency to gate on. Claude Code is detached on every platform too: its
 * session inbox is a socket on macOS and Linux and a named pipe on Windows.
 */
export function stopHandlerIsDetached(harness: HookInstallableHarness | undefined): boolean {
  return harness === 'codex' || harness === 'claude-code'
}

/**
 * Whether this harness's Stop handler holds the turn and prints the answer as
 * its own continuation: Grok and Antigravity have no out-of-band route, so
 * their blocking handler declares the complete answer window.
 */
export function stopHandlerHoldsTurn(harness: HookInstallableHarness | undefined): boolean {
  return harness === 'grok' || harness === 'antigravity'
}

/**
 * The turn-end handler, whose shape is the whole per-harness difference.
 *
 * Claude Code takes the answer over its own inbox socket and Codex takes it
 * through its thread's durable inbox, so both Stop hooks are `async: true`:
 * they return immediately, the terminal is never held, and the waiter finishes
 * out of band. Only Grok still blocks and prints a continuation to stdout,
 * because it has no out-of-band route. Every Question Routing owner
 * declares the same complete-window timeout, because the detached waiter must
 * outlive the answer window in every case; what changed for Codex is that a
 * short or missing timeout no longer truncates a held *turn*.
 */
function stopHandler(
  adapterPath: string,
  harness: HookInstallableHarness | undefined,
  options: HookCommandOptions,
): HookHandler {
  const command = hookCommandFields(adapterPath, 'stop', harness, options)
  if (stopHandlerIsDetached(harness)) {
    return { type: 'command', ...command, timeout: QUESTION_STOP_TIMEOUT_SECONDS, async: true }
  }
  if (harness === 'grok') {
    return { type: 'command', ...command, timeout: QUESTION_STOP_TIMEOUT_SECONDS }
  }
  return { type: 'command', ...command, timeout: NON_ROUTING_BLOCKING_STOP_TIMEOUT_SECONDS }
}

function commandOptionsFrom(options: BuildOptions): HookCommandOptions {
  return {
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    ...(options.nodePath === undefined ? {} : { nodePath: options.nodePath }),
    ...(options.claudeForm === undefined ? {} : { claudeForm: options.claudeForm }),
  }
}

/**
 * Harnesses that show a handler's `statusMessage` to the User. Codex titles
 * each row of `/hooks` and the ChatGPT app's hook review with it, and Claude
 * Code shows it as the spinner text while the handler runs. Grok 1.0.70
 * records a load error for a non-empty `statusMessage`, so it never gets one.
 * Older Codex and Claude Code versions ignore the field.
 */
export function writesHookStatusMessages(harness: HookInstallableHarness | undefined): boolean {
  return harness === 'claude-code' || harness === 'codex'
}

/**
 * The User-facing name of one Notifai handler. Hook lists do not say who owns
 * a hook, so each name says Notifai.
 */
export function hookStatusMessage(
  harness: HookInstallableHarness | undefined,
  documentEvent: string,
  event: string | null,
): string | undefined {
  if (!writesHookStatusMessages(harness)) return undefined
  switch (event) {
    case 'session-start': return 'Loading Notifai for this session'
    case 'subagent-start': return 'Loading Notifai for this subagent'
    case 'user-prompt-submit': return 'Updating Notifai session'
    // Codex's Interrupt copy only records that the turn ended.
    case 'attend': return documentEvent === 'Interrupt' ? 'Recording the interrupt for Notifai' : 'Keeping Notifai connected'
    case 'stop': return 'Sending questions and answers through Notifai'
    case 'pre-tool-use': return 'Sending this question to Notifai'
    case 'post-tool-use':
      return harness === 'claude-code' ? 'Recording your answer for Notifai' : 'Checking Notifai for notes and answers'
    case 'permission-request': return 'Waiting for your answer in Notifai'
    case 'session-end': return 'Closing Notifai session'
    default: return undefined
  }
}

function withStatusMessages(hooks: HookConfig, harness: HookInstallableHarness | undefined): HookConfig {
  for (const [event, groups] of Object.entries(hooks)) {
    for (const handler of groups.flatMap(group => group.hooks)) {
      const message = hookStatusMessage(harness, event, handlerEvent(handlerCommandLine(handler)))
      if (message !== undefined) handler.statusMessage = message
    }
  }
  return hooks
}

export function buildHookConfig(options: BuildOptions): HookConfig {
  const { adapterPath } = options
  const commandOptions = commandOptionsFrom(options)
  const hooks: HookConfig = Object.create(null)
  for (const row of HOOK_EVENT_TABLE) {
    if (row.document === null) continue
    if (row.notifai === 'pre-tool-use') {
      if (options.harness !== 'grok' && options.harness !== 'codex') continue
      hooks[row.document] = [{ matcher: options.harness === 'codex' ? 'request_user_input_async' : '.*', hooks: [{
        type: 'command', ...hookCommandFields(adapterPath, row.notifai, options.harness, commandOptions), timeout: row.timeoutSeconds,
      }] }]
      continue
    }
    if (row.notifai === 'post-compact' && options.harness !== 'grok') continue
    // Grok's SubagentStart fires in the parent and discards output. The child's
    // own tool hook is the place that can teach its Notification Request role.
    if (row.notifai === 'subagent-start' && options.harness === 'grok') continue
    if (row.notifai === 'permission-request' || (row.notifai === 'post-tool-use' && options.harness === 'claude-code')) {
      if (!installsClaudePickerHooks(options.harness)) continue
      // The waiting handler owns the picker for the complete answer window,
      // exactly as a held Stop does; the settling handler only records.
      hooks[row.document] = [{
        matcher: CLAUDE_PICKER_MATCHER,
        hooks: [{
          type: 'command',
          ...hookCommandFields(adapterPath, row.notifai, options.harness, commandOptions),
          timeout: row.notifai === 'permission-request' ? QUESTION_STOP_TIMEOUT_SECONDS : row.timeoutSeconds,
        }],
      }]
      continue
    }
    if (row.notifai === 'post-tool-use' && options.harness !== 'grok' &&
        (options.harness !== 'codex' || !installsSessionAttendant(options.harness))) continue
    if (row.notifai === 'stop') {
      hooks[row.document] = [{ hooks: [stopHandler(adapterPath, options.harness, commandOptions)] }]
      continue
    }
    hooks[row.document] = [
      {
        hooks: [
          {
            type: 'command',
            ...hookCommandFields(adapterPath, row.notifai, options.harness, commandOptions),
            timeout: row.timeoutSeconds,
          },
        ],
      },
    ]
  }
  if (options.harness === 'grok') {
    for (const [alias, event] of Object.entries(GROK_DOCUMENT_ALIASES)) {
      hooks[alias] = structuredClone(hooks[event]!)
    }
  }
  if (installsSessionAttendant(options.harness)) {
    // A second handler in the same group, never folded into the first. The
    // harness waits for the synchronous handler, so the resident must be an
    // async handler of its own. A process that a synchronous handler leaves
    // behind cannot stand in for it (Codex 0.163.0 and Claude Code 2.1.305,
    // macOS): it is reparented to init, so the hub refuses its registration
    // as not the harness's child, and Codex, which ends a session by killing
    // its async hooks (on exit, and when its shared server unloads a thread
    // while the server runs on), never kills it. Claude Code kills neither
    // and does not time out a backgrounded hook, so its attendant declares no
    // timeout and ends itself with its session. Codex enforces every async
    // timeout, and its 600-second default would kill the attendant: it
    // declares the complete answer window and a later prompt or turn end
    // re-arms it after that. Codex caps Interrupt at three seconds; that copy
    // only records the turn's end.
    for (const event of attendDocumentEvents(options.harness)) {
      const attend: HookHandler = {
        type: 'command',
        ...hookCommandFields(adapterPath, 'attend', options.harness, commandOptions),
        async: true,
        ...(options.harness !== 'codex'
          ? {}
          : { timeout: event === 'Interrupt' ? CODEX_INTERRUPT_TIMEOUT_SECONDS : CODEX_ATTEND_TIMEOUT_SECONDS }),
      }
      const group = hooks[event]?.[0]
      if (group === undefined) hooks[event] = [{ hooks: [attend] }]
      else group.hooks.push(attend)
    }
  }
  // An install that already carries a revision keeps it, so every handler
  // Codex approved keeps its exact bytes: a name would make Codex ask for
  // approval again. Fresh Codex installs carry no revision and get names.
  if (options.harness === 'codex') {
    return options.integrationRevision === undefined
      ? withStatusMessages(hooks, options.harness)
      : stampHookDefinition(hooks, options.integrationScope ?? '', options.integrationRevision)
  }
  return stampHookDefinition(withStatusMessages(hooks, options.harness), options.integrationScope ?? '', options.integrationRevision)
}

export interface CursorHookHandler {
  command: string
  timeout?: number
  loop_limit?: number | null
}

export type CursorHookConfig = Record<string, CursorHookHandler[]>

interface CursorSettingsDocument {
  version?: number
  hooks?: CursorHookConfig
  [key: string]: unknown
}

/** Cursor's native schema is flat and uses lower-camel lifecycle event names. */
/**
 * Notifai's value under the `notifai` key of Antigravity's shared
 * `hooks.json`: flat handler lists for SessionStart (activation),
 * PreInvocation (the prompt hook; it acts only on a turn's first model call)
 * and Stop (held through the complete answer window), and one PreToolUse
 * group matching only Antigravity's own question tool, which it refuses.
 */
export function buildAntigravityHookSpec(options: BuildOptions): AntigravityHookSpec {
  const commandOptions = commandOptionsFrom(options)
  const spec: AntigravityHookSpec = Object.create(null)
  for (const [document, event] of ANTIGRAVITY_EVENTS) {
    const row = HOOK_EVENT_TABLE.find((candidate) => candidate.notifai === event)!
    const handler = {
      type: 'command' as const,
      command: hookCommand(options.adapterPath, event, 'antigravity', commandOptions),
      timeout: event === 'stop' ? QUESTION_STOP_TIMEOUT_SECONDS : row.timeoutSeconds,
    }
    spec[document] = antigravityToolEvent(document)
      ? [{ matcher: `^${ANTIGRAVITY_QUESTION_TOOL}$`, hooks: [handler] }]
      : [handler]
  }
  return stampHookDefinition(spec, options.integrationScope ?? '', options.integrationRevision)
}

export function buildCursorHookConfig(options: BuildOptions): CursorHookConfig {
  const commandOptions = commandOptionsFrom(options)
  const hooks: CursorHookConfig = Object.create(null)
  for (const row of HOOK_EVENT_TABLE) {
    if (row.cursor === null) continue
    const handler: CursorHookHandler = {
      command: hookCommand(options.adapterPath, row.notifai, 'cursor', commandOptions),
      timeout:
        row.notifai === 'stop' ? CURSOR_STOP_TIMEOUT_SECONDS : row.timeoutSeconds,
    }
    if ('cursorLoopLimit' in row) handler.loop_limit = row.cursorLoopLimit
    hooks[row.cursor] = [...(hooks[row.cursor] ?? []), handler]
  }
  return stampHookDefinition(hooks, options.integrationScope ?? '')
}

/**
 * The one file each harness reads Notifai's lifecycle wiring from: the current
 * User's account, in that harness's active home.
 */
export function settingsFile(
  harness: HookInstallableHarness,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string {
  switch (harness) {
    // OpenCode has no settings document to merge into — its adapter is a
    // generated plugin module, so it owns a whole file instead.
    case 'opencode':
      return opencodePluginPath(env, platform)
    case 'openclaw':
      return openclawPluginPath(env, platform)
    case 'hermes':
      return path.join(hermesPluginDir(env), '__init__.py')
    case 'cursor':
      return path.join(harnessAccountHome(env, platform), '.cursor', 'hooks.json')
    case 'claude-code':
      return path.join(configHome(env, 'CLAUDE_CONFIG_DIR', '.claude', platform), 'settings.json')
    case 'grok':
      return path.join(configHome(env, 'GROK_HOME', '.grok', platform), 'hooks', 'notifai.json')
    case 'antigravity':
      // The global customization root shared by the agy CLI, the IDE and
      // Antigravity 2.0. Notifai owns only the `notifai` key inside it.
      return path.join(harnessAccountHome(env, platform), '.gemini', 'config', 'hooks.json')
    case 'codex':
      return inspectCodexLayer(codexMachineLayerPaths(env, platform)).writeTarget
    default:
      return assertNeverHarness(harness)
  }
}

/**
 * Files an older build may have left inside this Project, which Notifai now
 * only ever reads in order to remove.
 *
 * Nothing installs here any more. Every path is still enumerated because a
 * leftover Project-scoped handler keeps firing beside the Machine one, and
 * silently leaving it would be exactly the duplicate-routing defect dropping
 * the second scope was meant to end.
 */
export function legacyProjectHookFiles(
  harness: HookInstallableHarness,
  cwd: string,
): string[] {
  switch (harness) {
    case 'opencode':
      return [path.join(cwd, '.opencode', 'plugins', OPENCODE_PLUGIN_FILENAME)]
    case 'openclaw':
      return [legacyOpenclawProjectPluginPath(cwd)]
    case 'cursor':
      return [path.join(cwd, '.cursor', 'hooks.json')]
    case 'claude-code':
      return [path.join(cwd, '.claude', 'settings.local.json')]
    case 'grok':
    case 'antigravity':
      return []
    case 'hermes':
      return []
    case 'codex':
      return codexLegacyProjectLayers(cwd).flatMap((paths) => [paths.hooksJson, paths.configToml])
    default:
      return assertNeverHarness(harness)
  }
}

/**
 * The account home harness config roots are resolved against.
 *
 * Delegates to the shared process/path `accountHome` so Cursor, OpenCode,
 * Claude, and Codex follow the same Windows USERPROFILE / MSYS HOME rules.
 */
export function harnessAccountHome(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string {
  return accountHome(env, hookHostPlatform(platform) === 'win32' ? 'win32' : 'linux')
}

function assertNeverHarness(harness: never): never {
  throw new Error(`Unsupported harness: ${String(harness)}`)
}

/**
 * Where Codex looks for a project's hooks — the **main** repository, not the
 * working directory.
 *
 * Run from a linked git worktree, Codex reads `<main repo>/.codex/config.toml`
 * (or a leftover `hooks.json`) and never looks at the worktree's own. Proven 2026-08-03 in an isolated
 * `CODEX_HOME`: with cwd set to a worktree, a handler at the main repo root
 * fired and an identical one at the worktree root did not; removing the main
 * one left nothing firing at all. Writing to cwd therefore produces a silent
 * no-op for anyone whose agent runs in a worktree, which is the normal case
 * under tooling like Orca.
 *
 * Claude Code does not share this behaviour — it reads the worktree's own
 * `.claude/settings.local.json` — so this deliberately applies to Codex only.
 */
export function codexProjectRoot(cwd: string): string {
  const entry = findGitEntry(cwd)
  if (entry === null) return cwd
  try {
    if (statSync(entry).isDirectory()) return path.dirname(entry)
    return linkedWorktreeMainRoot(entry) ?? cwd
  } catch {
    // An unreadable or exotic checkout is not worth failing an install over;
    // cwd is what we used to do and is right for every non-worktree case.
    return cwd
  }
}

/** The nearest `.git` at or above `from`, or null outside a repository. */
function findGitEntry(from: string): string | null {
  let dir = path.resolve(from)
  for (;;) {
    const entry = path.join(dir, '.git')
    if (existsSync(entry)) return entry
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * Resolve the main checkout only from Git's reciprocal linked-worktree
 * metadata. A repository can contain an arbitrary `.git` file, so its one-way
 * `gitdir`/`commondir` claims are not authority to write outside the Project.
 */
function linkedWorktreeMainRoot(gitFile: string): string | null {
  if (!isOwnedRegularFile(gitFile)) return null

  const gitdirClaim = readPathMarker(gitFile, /^gitdir:[ \t]+([^\r\n]+)\r?\n?$/)
  if (gitdirClaim === null) return null
  const gitDir = path.resolve(path.dirname(gitFile), gitdirClaim)
  if (!isOwnedDirectory(gitDir)) return null

  const commonClaim = readPathMarker(path.join(gitDir, 'commondir'), /^([^\r\n]+)\r?\n?$/)
  const backlinkClaim = readPathMarker(path.join(gitDir, 'gitdir'), /^([^\r\n]+)\r?\n?$/)
  if (commonClaim === null || backlinkClaim === null) return null

  const commonDir = path.resolve(gitDir, commonClaim)
  const backlink = path.resolve(gitDir, backlinkClaim)
  const worktreesDir = path.join(commonDir, 'worktrees')
  if (
    path.basename(commonDir).toLowerCase() !== '.git' ||
    !isOwnedDirectory(commonDir) ||
    !isOwnedDirectory(worktreesDir) ||
    !sameLocalPath(path.dirname(realpathSync(gitDir)), realpathSync(worktreesDir)) ||
    !sameLocalPath(backlink, gitFile)
  ) {
    return null
  }

  const mainRoot = path.dirname(commonDir)
  return isOwnedDirectory(mainRoot) ? mainRoot : null
}

function readPathMarker(file: string, pattern: RegExp): string | null {
  if (!isOwnedRegularFile(file)) return null
  const match = pattern.exec(readFileSync(file, 'utf8'))
  const claim = match?.[1]?.trim()
  return claim === undefined || claim === '' ? null : claim
}

function isOwnedRegularFile(file: string): boolean {
  return isOwnedEntry(file, 'file')
}

function isOwnedDirectory(file: string): boolean {
  return isOwnedEntry(file, 'directory')
}

function isOwnedEntry(file: string, kind: 'file' | 'directory'): boolean {
  const metadata = lstatSync(file)
  if (metadata.isSymbolicLink()) return false
  if (kind === 'file' ? !metadata.isFile() : !metadata.isDirectory()) return false
  const uid = process.getuid?.()
  return uid === undefined || metadata.uid === uid
}

/**
 * Harness-specific home variables relocate the whole active harness home.
 * This matters under session managers that give each Codex account its own
 * `CODEX_HOME`: writing to the OS account's ~/.codex would configure a
 * different Codex installation than the one running the command.
 */
export function configHome(
  env: NodeJS.ProcessEnv,
  variable: string,
  fallback: string,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string {
  const override = env[variable]
  if (override !== undefined && override !== '') return override
  const home = harnessAccountHome(env, platform)
  return path.join(home, fallback)
}

/**
 * User-global Codex config directory for the *running* Codex installation.
 *
 * `CODEX_HOME` replaces the home; it does not shadow it. `codex doctor` with
 * the variable set reports that directory for every path it resolves and never
 * consults `~/.codex` at all. So a session manager that points Codex at its own
 * home makes `~/.codex` inert for those sessions, and installing there would
 * write hooks the running agent never reads while reporting success.
 *
 * Following the variable is therefore correct even though it means install and
 * doctor resolve different homes when run from different shells. Doctor names
 * the home it inspected for exactly that reason — see `codexHomeNote`.
 */
export function codexGlobalDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string {
  return configHome(env, 'CODEX_HOME', '.codex', platform)
}

/** Resolve only User-selected Machine configuration, never repository residue.
 * Keep the logical name for harness identity/trust; use this target for IO and
 * locking so shared files retain their links and concurrent writers share a lock.
 * The ordinary readers/writers still enforce current-user ownership and regular
 * files. A dangling link is an error, not permission to replace that link.
 */
export function machineConfigTarget(file: string): string {
  try { return realpathSync.native(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    try {
      if (lstatSync(file).isSymbolicLink()) throw new Error(`Dangling harness configuration symlink: ${file}`)
    } catch (entryError) {
      if ((entryError as NodeJS.ErrnoException).code !== 'ENOENT') throw entryError
    }
    const parent = path.dirname(file)
    return parent === file ? file : path.join(machineConfigTarget(parent), path.basename(file))
  }
}

/** Physical write targets, distinct from Codex's logical hook trust identity. */
export function codexMachineWriteLayerPaths(env: NodeJS.ProcessEnv, platform: NodeJS.Platform | HookHostPlatform = process.platform): CodexLayerPaths {
  const paths = codexMachineLayerPaths(env, platform)
  return { dir: machineConfigTarget(paths.dir), hooksJson: machineConfigTarget(paths.hooksJson), configToml: machineConfigTarget(paths.configToml) }
}

export interface CodexLayerPaths {
  dir: string
  hooksJson: string
  configToml: string
}

function codexLayerPathsIn(dir: string): CodexLayerPaths {
  return {
    dir,
    hooksJson: path.join(dir, 'hooks.json'),
    configToml: path.join(dir, 'config.toml'),
  }
}

/** The two files Codex will look at in the Machine layer Notifai installs into. */
export function codexMachineLayerPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): CodexLayerPaths {
  return codexLayerPathsIn(codexGlobalDir(env, platform))
}

/**
 * Project layers an older build may have written into, for removal only.
 *
 * Codex resolves a project hook file against the main repository, so a linked
 * worktree has two candidate directories: the main checkout's `.codex`, which
 * Codex reads, and the worktree's own, which older builds sometimes created and
 * Codex never reads. Both are legacy residue and both are enumerated here.
 */
export function codexLegacyProjectLayers(cwd: string): CodexLayerPaths[] {
  const dirs = [path.join(codexProjectRoot(cwd), '.codex')]
  const entry = findGitEntry(cwd)
  if (entry !== null) {
    const worktreeLayer = path.join(path.dirname(entry), '.codex')
    if (!dirs.some((dir) => path.resolve(dir) === path.resolve(worktreeLayer))) {
      dirs.push(worktreeLayer)
    }
  }
  return dirs.map(codexLayerPathsIn)
}

export interface CodexLayerInspection {
  paths: CodexLayerPaths
  /** Every event this file defines a handler for, whoever owns it. */
  jsonEvents: string[]
  tomlEvents: string[]
  /** The subset of those events whose handlers are Notifai's own. */
  ourJsonEvents: string[]
  ourTomlEvents: string[]
  /** Whether `config.toml` holds at least one hook handler Notifai does not own. */
  foreignTomlHooks: boolean
  writeTarget: string
}

/**
 * Where Notifai writes in this Codex layer.
 *
 * `config.toml` is the User's whole Codex configuration and Codex rewrites it
 * itself for `[hooks.state]`; keeping Notifai out of it bounds the blast radius
 * to hooks, removes a second writer racing those trust records, and replaces
 * TOML splicing with the same JSON merge Claude Code uses. Joining an inline
 * layer that already has the User's handlers is the one exception, and it
 * exists only so Codex never prints its dual-representation warning.
 *
 * A fresh installation uses `hooks.json` unless foreign inline handlers make
 * `config.toml` the layer's established representation. Notifai-owned inline
 * handlers with no foreign inline neighbours are moved to `hooks.json`. Codex
 * keys approval by source path, so that move is a User-owned `/hooks` review,
 * not a silent identity-preserving refresh. `[hooks.state]` is the trust store
 * rather than a hook definition, so it never counts as a representation and is
 * preserved through every write.
 */
export function inspectCodexLayer(paths: CodexLayerPaths): CodexLayerInspection {
  const jsonDocument = tryLoadMachineSettings(paths.hooksJson)
  const tomlDocument = tryLoadMachineSettings(paths.configToml)
  const ourJsonEvents = ourHandlerEvents(jsonDocument)
  const ourTomlEvents = ourHandlerEvents(tomlDocument)
  const foreignTomlHooks =
    tomlDocument !== null &&
    locateAllHandlers(tomlDocument).some((handler) => !isNotifaiCommand(handler.command))
  return {
    paths,
    jsonEvents: hookEventNames(jsonDocument?.hooks),
    tomlEvents: hookEventNames(tomlDocument?.hooks),
    ourJsonEvents,
    ourTomlEvents,
    foreignTomlHooks,
    writeTarget:
      foreignTomlHooks && !(ourJsonEvents.length > 0 && ourTomlEvents.length === 0)
        ? paths.configToml
        : paths.hooksJson,
  }
}

/**
 * Serialize one Notifai transaction across both representations in a Codex
 * layer, then inspect that layer only after acquiring the shared anchor.
 */
export function withCodexLayerTransaction<T>(
  paths: CodexLayerPaths,
  action: (inspection: CodexLayerInspection) => T,
): T {
  return withTargetFileLock(paths.configToml, () => action(inspectCodexLayer(paths)))
}

/** Every Machine-layer file this harness might already be reading hooks from. */
export function machineHookFiles(
  harness: HookInstallableHarness,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string[] {
  if (harness === 'grok') {
    const target = settingsFile('grok', env, platform)
    const directory = path.dirname(target)
    let names: string[]
    try {
      names = readdirSync(directory).filter((name) => name.endsWith('.json')).sort()
    } catch {
      return [target]
    }
    return [target, ...names.map((name) => path.join(directory, name)).filter((file) => file !== target)]
  }
  if (harness !== 'codex') return [settingsFile(harness, env, platform)]
  const paths = codexMachineLayerPaths(env, platform)
  return [paths.hooksJson, paths.configToml]
}

/**
 * The Machine layer with *Notifai* installed in both Codex representations.
 *
 * A layer that uses `hooks.json` and inline `[hooks]` at once is not by itself
 * a Notifai fault: Codex supports both, loads both, runs every matching
 * handler, and already prints its own "prefer a single representation" warning
 * at startup. Foreign handlers in the other file are the user's — often written
 * by another tool that manages that file — and repeating Codex's warning as a
 * Notifai failure demanded an edit to configuration Notifai does not own, for a
 * condition where every handler still fires exactly once.
 *
 * What is ours to diagnose is Notifai in both files. Then one event really does
 * send two Notification Requests per turn, and the copy outside the write
 * target keeps firing an older definition after the next install refreshes only
 * the other one. Uninstall strips Notifai from both files, so the remedy is
 * exact — and it never touches a foreign handler.
 */
export function codexRepresentationProblems(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string[] {
  const layer = inspectCodexLayer(codexMachineLayerPaths(env, platform))
  if (layer.ourJsonEvents.length === 0 || layer.ourTomlEvents.length === 0) return []
  const doubled = layer.ourJsonEvents.filter((event) => layer.ourTomlEvents.includes(event))
  const consequence =
    doubled.length > 0
      ? `Codex runs every matching handler, so this layer notifies twice per turn for ${doubled.join(', ')}`
      : `Codex runs both files, so this layer's Notifai handlers are split between them (${[...new Set([...layer.ourJsonEvents, ...layer.ourTomlEvents])].join(', ')}) and the next install refreshes only one file`
  return [
    `Notifai hooks are installed in both ${layer.paths.hooksJson} and ${layer.paths.configToml}; ${consequence}. Run \`notifai hooks uninstall --harness codex\` and then \`notifai hooks install --harness codex\` to leave exactly one copy; foreign hooks in either file are left alone.`,
  ]
}

/**
 * The Machine layer where Notifai and someone else each own one Codex
 * representation.
 *
 * This is not a fault and never fails a check. Codex loads `hooks.json` and
 * inline `[hooks]` together and runs every matching handler, so both sets fire
 * exactly once — but Codex also prints "prefer one representation per layer"
 * at startup, and a user who sees that warning deserves to know which file is
 * Notifai's, which is not, and that Notifai will not touch the one it does not
 * own. Saying nothing here is what made the warning look like Notifai's bug.
 */
export function codexCoexistenceNotes(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string[] {
  const layer = inspectCodexLayer(codexMachineLayerPaths(env, platform))
  const inJson = layer.ourJsonEvents.length > 0
  const inToml = layer.ourTomlEvents.length > 0
  if (inJson === inToml) return []
  const ours = inJson ? layer.paths.hooksJson : layer.paths.configToml
  const theirs = inJson ? layer.paths.configToml : layer.paths.hooksJson
  const theirEvents = inJson ? layer.tomlEvents : layer.jsonEvents
  if (theirEvents.length === 0) return []
  return [
    `Notifai's Codex hooks are in ${ours}. ${theirs} defines hooks Notifai does not own (${theirEvents.join(', ')}) and Notifai will not modify it. Codex loads both files and runs every matching handler, so each set fires exactly once; its "prefer one representation per layer" startup warning is reporting that, not a Notifai fault.`,
  ]
}

/**
 * The active `CODEX_HOME` when it is not the account's default `~/.codex`,
 * as when a User or an app runs each Codex account in its own home; null
 * otherwise. Codex keys hook approval by this path, so hooks approved in the
 * default home are not approved here.
 */
export function separateCodexHome(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string | null {
  const effective = codexGlobalDir(env, platform)
  return effective === path.join(harnessAccountHome(env, platform), '.codex') ? null : effective
}

/**
 * What `CODEX_HOME` is doing to this shell, when it is doing anything.
 *
 * Codex replaces its whole home when the variable is set, so hooks installed
 * from a shell without it are simply absent here, and its trust store is keyed
 * by absolute file path — a config copied between homes arrives untrusted.
 * Both facts turn into "Notifai is not wired" reports that look like a bug in
 * the installer, so doctor names the home it actually inspected.
 */
export function codexHomeNote(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string | null {
  const effective = separateCodexHome(env, platform)
  if (effective === null) return null
  const accountDefault = path.join(harnessAccountHome(env, platform), '.codex')
  return `CODEX_HOME points Codex at ${effective}, instead of ${accountDefault}. This home may share configuration through symlinks, but Codex keys hook trust by the active home path. Approve Notifai in this home: \`notifai doctor codex\` in a terminal opens Codex's own hook review here (or type /hooks in a Codex session using this home); approval in another home does not approve these hooks.`
}

function tryLoadMachineSettings(file: string): SettingsDocument | null {
  if (!existsSync(file)) return null
  try {
    return loadSettings(machineConfigTarget(file))
  } catch {
    return null
  }
}

function hookEventNames(hooks: SettingsDocument['hooks']): string[] {
  return Object.entries(hooks ?? {})
    .filter(([, value]) => Array.isArray(value))
    .map(([event]) => event)
}

/** Events this document defines a Notifai handler for, by their event key. */
function ourHandlerEvents(document: SettingsDocument | null): string[] {
  if (document === null) return []
  return [...new Set(locateHandlers(document).map((handler) => handler.event))]
}

/**
 * Harnesses this machine shows evidence of, in the account homes they use.
 *
 * Lifecycle wiring is installed for the whole machine, so only the machine
 * decides it. A repository's own folders (`.cursor/`, `.codex/`, `CLAUDE.md`
 * and the like) are content the repository controls, and content cannot
 * choose what Notifai installs for every Project on the machine.
 */
export function detectedHarnesses(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): HookInstallableHarness[] {
  return detectAgentApps(env, platform === 'posix' ? 'linux' : platform)
}

/**
 * The one harness this machine shows evidence of, for a caller that cannot
 * take a list (uninstall), or null when there are none or several.
 */
export function detectHarness(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): HookInstallableHarness | null {
  const found = detectedHarnesses(env, platform)
  return found.length === 1 ? found[0]! : null
}

export interface SettingsDocument {
  hooks?: HookConfig
  [key: string]: unknown
}

function readCursorSettings(file: string): CursorSettingsDocument {
  if (!existsSync(file)) return { version: 1 }
  const source = readOwnedRegularFile(file)
  try {
    const parsed: unknown = JSON.parse(source)
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as CursorSettingsDocument)
      : { version: 1 }
  } catch {
    throw new Error(`Could not parse ${file}; fix or move it before installing hooks.`)
  }
}

function isOurCommand(command: string, scriptPath: string): boolean {
  command = (decodeWindowsCodexCommand(command) ?? command)
  if (command.includes(OWNER_MARKER)) return true
  return (
    command.includes(`${scriptPath}' hook `) ||
    command.includes(`${scriptPath}" hook `) ||
    command.includes(`${scriptPath} hook `) ||
    isLegacyNotifaiCommand(command)
  )
}

/** Cleanup-only recognition for unmistakable pre-marker Notifai commands. */
function isLegacyNotifaiCommand(command: string): boolean {
  const hook = `['"]?\\s+hook (?:${HOOK_EVENT_PATTERN})\\b`
  return (
    new RegExp(`(?:^|[\\s'"])notifai(?:\\.cmd)?${hook}`).test(command) ||
    new RegExp(
      `(?:^|[/\\\\])(?:notifai-public|notifai)[/\\\\]apps[/\\\\]cli[/\\\\]dist[/\\\\]main\\.js${hook}`,
      'i',
    ).test(command) ||
    new RegExp(
      `[/\\\\]node_modules[/\\\\]@raidiant[/\\\\]notifai[/\\\\]dist[/\\\\]main\\.js${hook}`,
      'i',
    ).test(command)
  )
}

export function mergeCursorHooks(
  existing: CursorSettingsDocument,
  incoming: CursorHookConfig,
  scriptPath: string,
): { document: CursorSettingsDocument; added: string[]; replaced: string[]; removed: string[] } {
  const hooks: CursorHookConfig = Object.create(null)
  const added: string[] = []
  const replaced: string[] = []
  const removed: string[] = []

  for (const [event, handlers] of Object.entries(existing.hooks ?? {})) {
    const foreign = handlers.filter((handler) => !isOurCommand(handler.command, scriptPath))
    if (foreign.length !== handlers.length) {
      if (event in incoming) replaced.push(event)
      else removed.push(event)
    }
    if (foreign.length > 0) hooks[event] = foreign
  }
  for (const [event, handlers] of Object.entries(incoming)) {
    if (!replaced.includes(event)) added.push(event)
    hooks[event] = [...(hooks[event] ?? []), ...handlers]
  }
  return { document: { ...existing, version: 1, hooks }, added, replaced, removed }
}

export function removeCursorHooks(
  existing: CursorSettingsDocument,
  scriptPath: string,
): { document: CursorSettingsDocument; added: string[]; replaced: string[]; removed: string[] } {
  const hooks: CursorHookConfig = Object.create(null)
  const replaced: string[] = []
  for (const [event, handlers] of Object.entries(existing.hooks ?? {})) {
    const foreign = handlers.filter((handler) => !isOurCommand(handler.command, scriptPath))
    if (foreign.length !== handlers.length) replaced.push(event)
    if (foreign.length > 0) hooks[event] = foreign
  }
  const document: CursorSettingsDocument = { ...existing }
  if (Object.keys(hooks).length > 0) document.hooks = hooks
  else delete document.hooks
  // `version` is Cursor's schema marker, which Notifai writes only because it
  // is writing hooks. Alone it is residue, not settings.
  if (Object.keys(document).length === 1 && document.version !== undefined) delete document.version
  return { document, added: [], replaced, removed: [] }
}

function readSettings(file: string): SettingsDocument {
  if (!existsSync(file)) return {}
  const source = readOwnedRegularFile(file)
  try {
    const parsed: unknown = JSON.parse(source)
    return typeof parsed === 'object' && parsed !== null ? (parsed as SettingsDocument) : {}
  } catch {
    throw new Error(`Could not parse ${file}; fix or move it before installing hooks.`)
  }
}

/**
 * True when a single handler is ours. Deliberately per-handler, not per-group:
 * removing a whole group destroyed a user's own handler if they had added one
 * beside ours inside the same matcher group.
 */
function isOurHandler(handler: HookHandler, scriptPath: string): boolean {
  return isOurCommand(handlerCommandLine(handler), scriptPath)
}

/**
 * The one revision every owned handler in this document carries, or undefined.
 * A Codex refresh stamps it again, so a handler whose definition did not
 * change keeps the exact bytes Codex approved and only a new or changed
 * handler needs review.
 */
export function installedHookRevision(handlers: ReadonlyArray<{ command: string; args?: unknown }>): string | undefined {
  return handlers.length === 0 ? undefined : sourceIntegrationRevision(JSON.stringify(handlers)) ?? undefined
}

export function ownedHandlers(document: SettingsDocument, scriptPath: string): HookHandler[] {
  return Object.values(document.hooks ?? {}).flatMap(groups => Array.isArray(groups)
    ? groups.flatMap(group => group.hooks.filter(handler => isOurHandler(handler, scriptPath))) : [])
}

/** Drops only our handlers, keeping the group and anyone else's handlers. */
function withoutOurs(groups: HookGroup[], scriptPath: string): { groups: HookGroup[]; removed: boolean } {
  let removed = false
  const kept: HookGroup[] = []
  for (const group of groups) {
    const hooks = group.hooks.filter((handler) => {
      const ours = isOurHandler(handler, scriptPath)
      if (ours) removed = true
      return !ours
    })
    if (hooks.length > 0) kept.push({ ...group, hooks })
  }
  return { groups: kept, removed }
}

export interface MergeResult {
  document: SettingsDocument
  added: string[]
  replaced: string[]
  /** Events an older build installed that this one no longer serves. */
  removed: string[]
}

/**
 * Refresh owned handlers in their existing slots. Codex's approval identity
 * includes group and handler indices, so stripping then appending an unchanged
 * handler can revoke its approval and stale an active session's Stop definition.
 * Missing handlers append after existing slots; foreign handlers and matcher
 * metadata stay in place.
 *
 * Retired handlers are considered in every event. Hosts without index-based
 * approval can remove them; strict Codex repair refuses ambiguous removal so
 * an explicit migration can account for native trust and active sessions.
 */
export function mergeHooks(
  existing: SettingsDocument,
  incoming: HookConfig,
  scriptPath: string,
  options: { preserveIdentities?: boolean } = {},
): MergeResult {
  const hooks: HookConfig = Object.create(null)
  const added: string[] = []
  const replaced: string[] = []
  const removed: string[] = []

  for (const [event, groups] of Object.entries(existing.hooks ?? {})) {
    if (!Array.isArray(groups)) {
      // Codex keeps `[hooks.state]` beside event tables. It is not a matcher list.
      ;(hooks as Record<string, unknown>)[event] = groups
      continue
    }
    const desired = (incoming[event] ?? []).map(group => ({ ...group, hooks: [...group.hooks] }))
    const refreshed: HookGroup[] = []
    let hadOurs = false
    for (const group of groups) {
      const next: HookHandler[] = []
      for (const handler of group.hooks) {
        if (!isOurHandler(handler, scriptPath)) {
          next.push(handler)
          continue
        }
        hadOurs = true
        const replacementGroup = desired.find(candidate => candidate.hooks.some(replacement =>
          handlerEvent(handlerCommandLine(replacement)) === handlerEvent(handlerCommandLine(handler))))
        const index = replacementGroup?.hooks.findIndex(replacement =>
          handlerEvent(handlerCommandLine(replacement)) === handlerEvent(handlerCommandLine(handler))) ?? -1
        if (replacementGroup !== undefined && index >= 0) {
          next.push(replacementGroup.hooks.splice(index, 1)[0]!)
        } else if (options.preserveIdentities === true) {
          throw new Error(`Cannot preserve Codex hook identities for ${event}: duplicate or retired owned handlers require explicit migration. Review the existing hooks before retrying; the hook document was not changed.`)
        }
      }
      // Empty native groups also occupy an approval index.
      if (next.length > 0 || options.preserveIdentities === true) refreshed.push({ ...group, hooks: next })
    }
    for (const group of desired.filter(candidate => candidate.hooks.length > 0)) {
      // Append to a matching owned group without inserting before a foreign
      // handler. An omitted matcher and '*' both cover the complete event.
      const target = refreshed.find(candidate => (candidate.matcher ?? '*') === (group.matcher ?? '*') &&
        candidate.hooks.some(handler => isOurHandler(handler, scriptPath)))
      if (target === undefined) refreshed.push(group)
      else target.hooks.push(...group.hooks)
    }
    if (hadOurs) {
      if (event in incoming) replaced.push(event)
      else removed.push(event)
    }
    if (refreshed.length > 0) hooks[event] = refreshed
  }

  for (const [event, groups] of Object.entries(incoming)) {
    if (!replaced.includes(event)) added.push(event)
    if (!(event in (existing.hooks ?? {}))) hooks[event] = groups
  }

  return { document: { ...existing, hooks }, added, replaced, removed }
}

export function removeHooks(existing: SettingsDocument, scriptPath: string): MergeResult {
  const hooks: HookConfig = Object.create(null)
  const replaced: string[] = []
  for (const [event, groups] of Object.entries(existing.hooks ?? {})) {
    if (!Array.isArray(groups)) {
      ;(hooks as Record<string, unknown>)[event] = groups
      continue
    }
    const { groups: foreign, removed } = withoutOurs(groups, scriptPath)
    if (removed) replaced.push(event)
    if (foreign.length > 0) hooks[event] = foreign
  }
  const remaining = Object.keys(hooks).length > 0 ? hooks : undefined
  const document = { ...existing }
  if (remaining === undefined) delete document.hooks
  else document.hooks = remaining
  return { document, added: [], replaced, removed: [] }
}

/**
 * Writes the settings file the way a tool that does not own it should.
 *
 * Truncating in place lost the user's whole harness configuration if the write
 * failed halfway, and clobbered a concurrent editor's changes; following a
 * symlink wrote through to a target they never named. So: refuse
 * anything that is not a regular file, write a sibling temp file, fsync it, and
 * rename over the original — atomic within a directory on every platform we
 * support.
 */
export function applyPlan(file: string, document: SettingsDocument | CursorSettingsDocument): void {
  preparePlan(file, document)()
}

/** Validate a proposed document before any file in a multi-file edit changes. */
export function preparePlan(
  file: string,
  document: SettingsDocument | CursorSettingsDocument,
  previous: string | null = readOptionalOwnedRegularFile(file),
): () => void {
  const body = isTomlSettingsPath(file)
    ? tomlBody(file, document as SettingsDocument, previous)
    : `${JSON.stringify(document, null, 2)}\n`
  const empty = isTomlSettingsPath(file) ? body.trim() === '' : isEmptyJsonDocument(body)
  return prepareFileWrite(file, previous, empty ? null : body)
}

function readOptionalOwnedRegularFile(file: string): string | null {
  try {
    return readOwnedRegularFile(file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

function prepareFileWrite(file: string, previous: string | null, next: string | null): () => void {
  return () => {
    const current = readOptionalOwnedRegularFile(file)
    if (current !== previous) throw new Error(`Configuration changed while preparing ${file}; retry.`)
    if (current === next) return
    if (next === null) rmSync(file, { force: true })
    else atomicWriteFileSync(file, next, { requireCurrentUserOwner: true,
      expectedContentsSha256: previous === null ? null : createHash('sha256').update(previous).digest('hex') })
  }
}

function isEmptyJsonDocument(body: string): boolean {
  try {
    const parsed: unknown = JSON.parse(body)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) && Object.keys(parsed).length === 0
  } catch {
    return false
  }
}

/** Delete an emptied Codex hooks.json and a now-empty layer directory. */
export function cleanupEmptiedCodexLayer(paths: CodexLayerPaths): void {
  if (existsSync(paths.hooksJson)) {
    try {
      const document = loadSettings(paths.hooksJson)
      const keys = Object.keys(document)
      const hooksEmpty = document.hooks === undefined || Object.keys(document.hooks).length === 0
      if (keys.every((key) => key === 'hooks') && hooksEmpty) {
        rmSync(paths.hooksJson, { force: true })
      }
    } catch {
      // Leave a file uninstall could not parse; the caller already reported it.
    }
  }
  if (!existsSync(paths.dir)) return
  try {
    if (readdirSync(paths.dir).length === 0) rmdirSync(paths.dir)
  } catch {
    // A concurrently replaced directory is not ours to fight.
  }
}

/**
 * A TOML file rewritten around its `[hooks]` tables, not over them.
 *
 * `config.toml` is the user's, and for most of them it is hand-written: model
 * choices, sandbox settings, MCP servers, and the comments explaining why. A
 * parse-and-restringify write returns all of that as data and none of it as
 * the document they wrote — comments gone, order normalized, spacing theirs no
 * longer. Notifai adds three hook handlers; it has no business reflowing the
 * rest.
 *
 * So everything outside `[hooks...]` is carried across as the exact bytes it
 * came in as, and only the hooks tables are regenerated — re-emitted at the end
 * of the file, because TOML does not care where a table sits and splicing into
 * the middle would mean reasoning about a region line by line. If the result
 * cannot be proven to parse back to the document asked for, refuse the write.
 */
function tomlBody(file: string, document: SettingsDocument, previous: string | null): string {
  if (previous === null) return `${stringifyToml(document)}\n`
  if (sameTomlValue(parseToml(previous), document)) return previous
  const next = spliceTomlHooks(previous, document)
  if (next === null) throw new Error(`Cannot preserve unrelated TOML configuration in ${file}; no changes written.`)
  return next
}

interface TomlStatement {
  start: number
  end: number
  table: boolean
  path: string[]
  comments: { start: number; end: number }[]
}

/** Only locate syntax; smol-toml owns validity and decoded key identity. */
function tomlStatements(source: string): TomlStatement[] {
  parseToml(source)
  const statements: TomlStatement[] = []
  let offset = 0
  while (offset < source.length) {
    if (/\s/.test(source[offset]!)) { offset++; continue }
    if (source[offset] === '#') {
      while (offset < source.length && source[offset] !== '\n') offset++
      continue
    }
    const start = offset
    let depth = 0
    let equals = -1
    const comments: TomlStatement['comments'] = []
    while (offset < source.length) {
      const char = source[offset]!
      if (char === '"' || char === "'") {
        const multiline = source.slice(offset, offset + 3) === char.repeat(3)
        offset += multiline ? 3 : 1
        while (offset < source.length) {
          if (char === '"' && source[offset] === '\\') { offset += 2; continue }
          if (source[offset] === char) {
            let count = 1
            while (source[offset + count] === char) count++
            if (!multiline || count >= 3) {
              offset += multiline ? count : 1
              break
            }
            offset += count
          } else offset++
        }
        continue
      }
      if (char === '#') {
        if (depth === 0) break
        const commentStart = offset
        while (offset < source.length && source[offset] !== '\n') offset++
        comments.push({ start: commentStart, end: offset })
        continue
      }
      if (char === '\n' && depth === 0) break
      if (char === '[' || char === '{') depth++
      if (char === ']' || char === '}') depth--
      if (char === '=' && depth === 0 && equals === -1) equals = offset
      offset++
    }
    const table = source[start] === '['
    const syntax = source.slice(start, offset).trim()
    // A standalone table or a dummy assignment decodes dotted/quoted/escaped
    // keys without interpreting brackets, dots or quotes inside a key as syntax.
    let decoded: unknown = parseToml(table ? syntax : `${source.slice(start, equals)} = 0`)
    const keys: string[] = []
    while (decoded !== null && typeof decoded === 'object') {
      if (Array.isArray(decoded)) { decoded = decoded[0]; continue }
      const entries = Object.entries(decoded)
      if (entries.length !== 1) break
      const [key, value] = entries[0]!
      keys.push(key)
      decoded = value
    }
    statements.push({ start, end: offset, table, path: keys, comments })
  }
  return statements
}

/** Splice syntax spans only; even comments inside removed arrays survive. */
function omitTomlStatements(source: string, removed: TomlStatement[]): string {
  let next = ''
  let offset = 0
  for (const statement of removed) {
    next += source.slice(offset, statement.start)
    for (const comment of statement.comments) next += `${source.slice(comment.start, comment.end)}\n`
    offset = statement.end
  }
  return next + source.slice(offset)
}

/** Replace hook syntax only, validating all unrelated parsed values. */
function spliceTomlHooks(source: string, document: SettingsDocument): string | null {
  try {
    let table: string[] = []
    const removed = tomlStatements(source).filter((statement) => {
      if (statement.table) table = statement.path
      return (statement.table ? table : [...table, ...statement.path])[0] === 'hooks'
    })
    const head = omitTomlStatements(source, removed)
    const body = document.hooks === undefined ? '' : stringifyToml({ hooks: document.hooks })
    const spliced = body === '' ? head : `${head}${head === '' || head.endsWith('\n') ? '' : '\n'}${body}\n`
    return sameTomlValue(parseToml(spliced), document) ? spliced : null
  } catch {
    return null
  }
}

/** Structural equality for parsed TOML, which carries dates as well as data. */
function sameTomlValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => sameTomlValue(item, b[index]))
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => Object.hasOwn(right, key) && sameTomlValue(left[key], right[key]))
}

export function loadSettings(file: string): SettingsDocument {
  return isTomlSettingsPath(file) ? readTomlSettings(file) : readSettings(file)
}

export function isTomlSettingsPath(file: string): boolean {
  return file.endsWith('.toml')
}

function readTomlSettings(file: string): SettingsDocument {
  if (!existsSync(file)) return {}
  const source = readOwnedRegularFile(file)
  try {
    const parsed: unknown = parseToml(source)
    return typeof parsed === 'object' && parsed !== null ? (parsed as SettingsDocument) : {}
  } catch {
    throw new Error(`Could not parse ${file}; fix or move it before installing hooks.`)
  }
}

export function loadCursorSettings(file: string): CursorSettingsDocument {
  return readCursorSettings(file)
}

// ---------------------------------------------------------------------------
// Discovery — answering "will my hooks actually run?" without a live test
// ---------------------------------------------------------------------------

/** One of our handlers as it sits in a settings file, with its position. */
export interface InstalledHandler {
  event: string
  matcher?: string
  /** Index of the matcher group within the event, as the harness sees it. */
  groupIndex: number
  /** Index of the handler within its group. */
  handlerIndex: number
  command: string
  /** Written in exec form (`command` plus `args`). */
  execForm?: boolean
  /** Declared process lifetime, used to detect config/install drift. */
  timeout?: number
  async?: boolean
  asyncRewake?: boolean
  statusMessage?: string
  additionalContextLimit?: number
}

export interface Installation {
  harness: HookInstallableHarness
  file: string
  handlers: InstalledHandler[]
  /** Structural defects that require reinstalling this generated adapter. */
  problems?: string[]
  /** Plugin-owned route cannot prove its adapter or continuation wiring. */
  pluginRouteProblems?: string[]
  /** OpenCode only: the OpenCode major the generated plugin is written for. */
  opencodeLine?: OpencodePluginLine
}

/** Codex's canonical event spelling inside its persisted trust keys. */
function codexEventName(event: string): string {
  return event.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
}

/** Recursively sort object keys before hashing, matching Codex's canonical JSON. */
function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, canonicalValue(child)]),
  )
}

/**
 * Best-effort mirror of the identity current Codex builds compare with
 * `hooks.state.*.trusted_hash`. Codex hashes `type`, `command`, `timeout`,
 * `async`, `statusMessage`, and `additionalContextLimit` (omitting the 2,500
 * default). This persisted format is diagnostic evidence, not an API: Codex's
 * `/hooks` UI remains authoritative and Notifai never writes the trust store.
 */
/**
 * Codex's default additionalContext spill threshold, in approximate tokens.
 * Codex strips this value before hashing, so an explicit 2,500 matches omit.
 */
const CODEX_DEFAULT_ADDITIONAL_CONTEXT_LIMIT = 2_500

export function codexHookIdentityHash(handler: InstalledHandler): string {
  const command = {
    type: 'command',
    command: handler.command,
    timeout: Math.max(1, handler.timeout ?? 600),
    async: handler.async ?? false,
    ...(handler.statusMessage === undefined ? {} : { statusMessage: handler.statusMessage }),
    ...(
      handler.additionalContextLimit === undefined
      || handler.additionalContextLimit === CODEX_DEFAULT_ADDITIONAL_CONTEXT_LIMIT
        ? {}
        : { additionalContextLimit: handler.additionalContextLimit }
    ),
  }
  const normalized = canonicalValue({
    event_name: codexEventName(handler.event),
    ...(handler.matcher === undefined ? {} : { matcher: handler.matcher }),
    hooks: [command],
  })
  return `sha256:${createHash('sha256').update(JSON.stringify(normalized)).digest('hex')}`
}

function codexTrustState(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const file = path.join(codexGlobalDir(env), 'config.toml')
  if (!existsSync(file)) return {}
  try {
    const parsed = parseToml(readFileSync(file, 'utf8')) as Record<string, unknown>
    const hooks = parsed['hooks']
    if (typeof hooks !== 'object' || hooks === null) return {}
    const state = (hooks as Record<string, unknown>)['state']
    return typeof state === 'object' && state !== null ? state as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** Best-effort mirror of current Codex's persisted key for one handler. */
export function codexTrustKey(
  installation: Installation,
  handler: InstalledHandler,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return `${codexTrustSource(installation.file, env)}:${codexEventName(handler.event)}:${handler.groupIndex}:${handler.handlerIndex}`
}

/**
 * The file path Codex writes into a trust key. Codex canonicalizes its home
 * only when `CODEX_HOME` is set; an unset one is the logical `~/.codex`, so a
 * symlinked `~/.codex` keeps the link's path in every key.
 */
function codexTrustSource(file: string, env: NodeJS.ProcessEnv): string {
  const override = env['CODEX_HOME']
  if ((override === undefined || override === '') && path.dirname(file) === codexGlobalDir(env)) return file
  try {
    // Codex canonicalizes with the OS. On Windows only the native call expands
    // 8.3 short names (`RUNNER~1`) the way Codex's key spells them.
    const canonical = process.platform === 'win32' ? realpathSync.native : realpathSync
    return path.join(canonical(path.dirname(file)), path.basename(file))
  } catch {
    // Codex falls back to the logical source path when canonicalization fails,
    // so the diagnostic must do the same.
    return file
  }
}

/**
 * Stable identity of the one Codex Stop definition an Agent Session loaded.
 *
 * Codex materializes hook handlers into the session runtime. A later config
 * change can therefore make the file on disk current while an older session
 * keeps executing the definition it loaded at activation. Include Codex's
 * source key as well as the normalized handler identity so moving an otherwise
 * byte-identical definition between project and global layers also requires a
 * fresh session.
 */
export function codexStopDefinitionFingerprint(
  installations: Installation[],
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const candidates = installations
    .filter((installation) => installation.harness === 'codex')
    .flatMap((installation) =>
      installation.handlers
        // The attend handler shares the Stop group; it is not the Stop definition.
        .filter(isQuestionStopHandler)
        .map((handler) => ({ installation, handler })),
    )
  if (candidates.length !== 1) return undefined
  const candidate = candidates[0]
  if (candidate === undefined) return undefined
  const { installation, handler } = candidate
  return createHash('sha256')
    .update(`${codexTrustKey(installation, handler, env)}\0${codexHookIdentityHash(handler)}`)
    .digest('hex')
}

/**
 * The Notifai handlers of the active Codex definition, each by a readable name
 * and a fingerprint of what Codex holds for it: its trust key (file, event and
 * position) and its approval identity. A SessionStart records this map for its
 * session, because Codex reads the definition when a thread starts and keeps
 * it; comparing that record with the current map names exactly the handlers
 * the session lacks or holds an older copy of. Nothing is stamped into the
 * commands, so the comparison never changes what the User approved.
 */
export function codexHandlerFingerprints(
  installations: Installation[],
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const fingerprints: Record<string, string> = {}
  for (const installation of installations.filter((entry) => entry.harness === 'codex')) {
    for (const handler of installation.handlers) {
      const name = codexHandlerName(handler)
      const fingerprint = createHash('sha256')
        .update(`${codexTrustKey(installation, handler, env)}\0${codexHookIdentityHash(handler)}`)
        .digest('hex')
      // Two definitions naming the same handler can never both be current.
      fingerprints[name] = fingerprints[name] === undefined ? fingerprint : `${fingerprints[name]}+${fingerprint}`
    }
  }
  return fingerprints
}

/** A handler's name as the User sees it in `/hooks`: event, matcher, role. */
export function codexHandlerName(handler: Pick<InstalledHandler, 'event' | 'matcher' | 'command'>): string {
  const role = handlerEvent(handler.command)
  return `${handler.event}${handler.matcher === undefined || handler.matcher === '' ? '' : ` (${handler.matcher})`}${role === 'attend' ? ' attendant' : ''}`
}

/** One Notifai handler Codex will skip until the User acts in `/hooks`. */
export interface CodexTrustFinding {
  file: string
  event: string
  /** `new`: never approved; `changed`: differs from what was approved; `disabled`: turned off in Codex. */
  state: 'new' | 'changed' | 'disabled'
}

/**
 * Trust defects that make installed Codex handlers look present while Codex
 * skips them, one per handler. Trust is user-owned; the supported repair is
 * Codex's `/hooks` review UI, never writing the trust store on the user's
 * behalf. Because the persisted shape is not a public Codex contract, this
 * diagnosis can drift; `/hooks` remains the source of truth.
 */
export function codexTrustFindings(
  installations: Installation[],
  env: NodeJS.ProcessEnv = process.env,
): CodexTrustFinding[] {
  const state = codexTrustState(env)
  return installations
    .filter((installation) => installation.harness === 'codex')
    .flatMap((installation) =>
      installation.handlers.flatMap((handler): CodexTrustFinding[] => {
        const entry = state[codexTrustKey(installation, handler, env)]
        const record = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : undefined
        if (record?.['enabled'] === false) return [{ file: installation.file, event: handler.event, state: 'disabled' }]
        const trustedHash = record?.['trusted_hash']
        if (trustedHash === codexHookIdentityHash(handler)) return []
        return [{ file: installation.file, event: handler.event, state: typeof trustedHash === 'string' ? 'changed' : 'new' }]
      }),
    )
}

/**
 * The same defects as one plain line per hooks file: how many handlers wait
 * and the one thing to do. Codex installs one handler per event and matcher,
 * so a sentence per handler repeats itself a dozen times; the per-handler
 * list stays in `codexTrustFindings` for technical detail.
 */
export function codexTrustProblems(
  installations: Installation[],
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return summarizeCodexTrustFindings(codexTrustFindings(installations, env))
}

export function summarizeCodexTrustFindings(findings: readonly CodexTrustFinding[]): string[] {
  const files = [...new Set(findings.map((finding) => finding.file))]
  return files.map((file) => {
    const own = findings.filter((finding) => finding.file === file)
    const pending = own.filter((finding) => finding.state !== 'disabled').length
    const disabled = own.length - pending
    const handlers = (count: number) => `${count} Notifai ${count === 1 ? 'handler' : 'handlers'}`
    const verb = (count: number) => (count === 1 ? 'is' : 'are')
    if (disabled === 0) {
      return `${handlers(pending)} in ${file} ${verb(pending)} new or changed since Codex last approved ${pending === 1 ? 'it' : 'them'}; approve Notifai's handlers in Codex (Review hooks in the ChatGPT app or IDE, /hooks in the CLI, or \`notifai doctor codex\` in a terminal)`
    }
    if (pending === 0) {
      return `${handlers(disabled)} in ${file} ${verb(disabled)} turned off in Codex; turn Notifai's handlers on in Codex (Settings → Hooks in the ChatGPT app or IDE, /hooks in the CLI, or \`notifai doctor codex\` in a terminal)`
    }
    return `${handlers(pending)} in ${file} ${verb(pending)} new or changed since Codex last approved ${pending === 1 ? 'it' : 'them'} and ${disabled} ${verb(disabled)} turned off; approve Notifai's handlers in Codex and turn them on (Settings → Hooks in the ChatGPT app or IDE, /hooks in the CLI, or \`notifai doctor codex\` in a terminal)`
  })
}

/**
 * Trust defects in the handlers Question Routing runs. The Session Attendant
 * is presence, and the card hooks are optional native integration. Their
 * pending approvals are reported by doctor/init and never refuse an ordinary question.
 */
export function codexRoutingTrustProblems(
  installations: Installation[],
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return summarizeCodexTrustFindings(codexRoutingTrustFindings(installations, env))
}

/** The same defects, one per handler. */
export function codexRoutingTrustFindings(
  installations: Installation[],
  env: NodeJS.ProcessEnv = process.env,
): CodexTrustFinding[] {
  return codexTrustFindings(
    installations.map((installation) => ({
      ...installation,
      handlers: installation.handlers.filter(isQuestionLifecycleHandler),
    })),
    env,
  )
}

/**
 * Any Notifai handler, whatever checkout wrote it.
 *
 * Deliberately looser than `isOurHandler`: this answers "has Notifai been set
 * up here at all", and a handler installed from a second checkout is still
 * evidence that it has (and is itself worth reporting).
 */
function isNotifaiCommand(command: string): boolean {
  return HOOK_EVENT_COMMAND_RE.test((decodeWindowsCodexCommand(command) ?? command))
}

/**
 * Native plugin ids that would fire beside document hooks if left enabled.
 *
 * Notifai no longer wires through harness plugins. A leftover enablement from
 * a trial or an older experiment still runs the same adapter command, so
 * document handlers plus that plugin fire every event twice. Matching is the
 * plugin name `notifai` with an optional `@marketplace` suffix — never a
 * substring of someone else's plugin id.
 */
function isNotifaiNativePluginKey(key: string): boolean {
  const id = key.split('@')[0]?.trim() ?? ''
  return id.toLowerCase() === 'notifai'
}

function pluginEntryIsEnabled(value: unknown): boolean {
  if (value === false) return false
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return (value as Record<string, unknown>)['enabled'] !== false
  }
  return true
}

export function notifaiNativePluginEnablementKeys(value: unknown): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return []
  return Object.entries(value as Record<string, unknown>)
    .filter(([key, enabled]) => isNotifaiNativePluginKey(key) && pluginEntryIsEnabled(enabled))
    .map(([key]) => key)
}

export function stripObsoleteNotifaiPluginEnablement(document: SettingsDocument): {
  document: SettingsDocument
  removed: string[]
} {
  const next: SettingsDocument = { ...document }
  const removed: string[] = []
  for (const field of ['enabledPlugins', 'plugins'] as const) {
    const value = next[field]
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
    const record = { ...(value as Record<string, unknown>) }
    let changed = false
    for (const key of Object.keys(record)) {
      if (!isNotifaiNativePluginKey(key) || !pluginEntryIsEnabled(record[key])) continue
      delete record[key]
      removed.push(key)
      changed = true
    }
    if (!changed) continue
    if (Object.keys(record).length === 0) delete next[field]
    else next[field] = record
  }
  return { document: next, removed }
}

/**
 * Remove enabled Notifai plugin tables only after lexical ownership and full
 * semantic preservation are proven. Unsupported dotted/inline definitions
 * fail before mutation, rather than silently leaving a second firing path.
 */
export function spliceOutNotifaiPluginTables(source: string): { next: string; removed: string[] } {
  const expected = parseToml(source) as Record<string, unknown>
  const plugins = expected['plugins']
  const removed = notifaiNativePluginEnablementKeys(plugins)
  if (removed.length === 0) return { next: source, removed }
  const remaining = { ...(plugins as Record<string, unknown>) }
  for (const key of removed) delete remaining[key]
  expected['plugins'] = remaining
  let dropping = false
  const omitted = tomlStatements(source).filter((statement) => {
    if (statement.table) {
      dropping = statement.path[0] === 'plugins' && removed.includes(statement.path[1] ?? '')
    }
    return dropping
  })
  const next = omitTomlStatements(source, omitted)
  const parsed = parseToml(next)
  // Removing the last child table may also remove its implicit parent.
  for (const value of [expected, parsed]) {
    const entries = value['plugins']
    if (entries && typeof entries === 'object' && !Array.isArray(entries) && Object.keys(entries).length === 0) {
      delete value['plugins']
    }
  }
  if (!sameTomlValue(parsed, expected)) {
    throw new Error('Cannot safely remove obsolete native plugin wiring from this TOML form; disable the Notifai plugin or use [plugins."notifai"] table form and retry. No changes written.')
  }
  return { next, removed }
}

export interface ObsoleteNativePluginWiring {
  harness: 'claude-code' | 'codex'
  file: string
  keys: string[]
}

/**
 * Leftover native plugin enablement that would fire beside document hooks.
 *
 * Reads only harness settings files this installer already owns inspecting.
 * It never shells out to a plugin CLI and never writes a plugin.
 */
export function findObsoleteNotifaiPluginWiring(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): ObsoleteNativePluginWiring[] {
  const found: ObsoleteNativePluginWiring[] = []
  const claudeFile = settingsFile('claude-code', env, platform)
  if (existsSync(claudeFile)) {
    try {
      const keys = notifaiNativePluginEnablementKeys(loadSettings(claudeFile)['enabledPlugins'])
      if (keys.length > 0) found.push({ harness: 'claude-code', file: claudeFile, keys })
    } catch {
      // Unreadable settings are reported by the ordinary install/doctor path.
    }
  }
  const codexToml = codexMachineLayerPaths(env, platform).configToml
  if (existsSync(codexToml)) {
    try {
      const keys = notifaiNativePluginEnablementKeys(loadSettings(codexToml)['plugins'])
      if (keys.length > 0) found.push({ harness: 'codex', file: codexToml, keys })
    } catch {
      // Same: leave diagnosis to the settings reader that already ran.
    }
  }
  return found
}

/**
 * Plan native plugin retirement without changing configuration. The caller
 * validates every destination before applying this plan under the layer lock.
 */
export function prepareCodexPluginCleanup(file: string): {
  source: string | null
  removed: string[]
  apply: () => void
} {
  const previous = readOptionalOwnedRegularFile(file)
  if (previous === null) return { source: null, removed: [], apply: prepareFileWrite(file, null, null) }
  const { next, removed } = spliceOutNotifaiPluginTables(previous)
  return { source: next, removed, apply: prepareFileWrite(file, previous, next) }
}

/**
 * The one Machine installation each harness would read a Notifai handler from.
 */
export function findInstallations(
  env: NodeJS.ProcessEnv = process.env,
  adapterHome?: string,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
  problems?: string[],
): Installation[] {
  return HOOK_INSTALLABLE_HARNESSES.flatMap((harness) =>
    collectInstallations(harness, machineHookFiles(harness, env, platform), adapterHome, platform, env, problems, true),
  )
}

/**
 * Notifai handlers a previous build left in Project-scoped files.
 *
 * These are never an install target and never a fallback: they are residue to
 * report and remove once the Machine installation is proven current. Foreign
 * handlers sharing those files are not returned and are never touched.
 */
export function findLegacyProjectInstallations(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  adapterHome?: string,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
  problems?: string[],
): Installation[] {
  const machine = new Set(
    HOOK_INSTALLABLE_HARNESSES.flatMap((harness) =>
      machineHookFiles(harness, env, platform).map((file) => path.resolve(file)),
    ),
  )
  return HOOK_INSTALLABLE_HARNESSES.flatMap((harness) =>
    collectInstallations(
      harness,
      // A Project checkout that happens to be the harness home would otherwise
      // report the Machine installation as legacy residue and delete it.
      legacyProjectHookFiles(harness, cwd).filter((file) => !machine.has(path.resolve(file))),
      adapterHome,
      platform,
      env,
      problems,
    ),
  )
}

function collectInstallations(
  harness: HookInstallableHarness,
  files: readonly string[],
  adapterHome: string | undefined,
  platform: NodeJS.Platform | HookHostPlatform,
  env: NodeJS.ProcessEnv,
  inspectionProblems?: string[],
  machine = false,
): Installation[] {
  const adapter = inspectHookAdapter(adapterHome, platform).target
  const nodePath = adapter?.kind === 'native' ? undefined : adapter?.execPath
  const commandOptions: HookCommandOptions = {
    platform,
    ...(nodePath === undefined ? {} : { nodePath }),
  }
  const found: Installation[] = []
  for (const file of files) {
    // Waiting setup asks this every few seconds, and most files are absent. A caller
    // that collects problems still resolves them, to report a dangling link.
    if (!inspectionProblems && !existsSync(file)) continue
    let readTarget: string
    try { readTarget = machine ? machineConfigTarget(file) : file } catch {
      inspectionProblems?.push(`Cannot inspect harness wiring: ${file}`)
      continue
    }
    if (inspectionProblems) {
      try {
        const stat = lstatSync(readTarget)
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Not a regular file')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') inspectionProblems.push(`Cannot inspect harness wiring: ${file}`)
        continue
      }
    }
    if (harness === 'hermes') {
      if (!isOurHermesPlugin(path.dirname(file))) {
        inspectionProblems?.push(`Unrecognized Notifai plugin contents: ${file}`)
        continue
      }
      const problems = hermesPluginCurrent(adapterHome, env) ? [] :
        ['Hermes plugin does not match the current Notifai adapter; rerun `notifai hooks install --harness hermes`']
      found.push({ harness, file, handlers: [], ...(problems.length ? { problems, pluginRouteProblems: problems } : {}) })
      continue
    }
    // OpenCode's adapter is a plugin module, not a settings document, so it
    // is reported as one installation covering all three events rather than
    // parsed for handlers.
    if (harness === 'opencode' || harness === 'openclaw') {
      let source: string
      try {
        source = readOwnedRegularFile(readTarget)
      } catch {
        inspectionProblems?.push(`Cannot inspect harness wiring: ${file}`)
        continue
      }
      const target =
        harness === 'openclaw' ? openclawPluginTarget(source) : opencodePluginTarget(source)
      if (target === null) {
        inspectionProblems?.push(`Unrecognized Notifai plugin contents: ${file}`)
        continue
      }
      const label = harness === 'openclaw' ? 'OpenClaw' : 'OpenCode'
      const problems = [
        ...(!target.current
          ? [`obsolete ${label} event wiring; rerun \`notifai hooks install --harness ${harness}\``]
          : []),
        ...(target.adapter !== hookAdapterPath(adapterHome, platform)
          ? [
              `${label} still names a mutable CLI or runtime path; rerun \`notifai hooks install --harness ${harness}\``,
            ]
          : []),
      ]
      const events = harness === 'openclaw' ? OPENCLAW_EVENTS : OPENCODE_EVENTS
      found.push({
        harness,
        file,
        ...(problems.length > 0 ? { problems } : {}),
        ...(harness === 'openclaw' && problems.length ? { pluginRouteProblems: problems } : {}),
        ...(harness === 'opencode' && 'line' in target ? { opencodeLine: target.line as OpencodePluginLine } : {}),
        handlers: events.map(([event, hookEvent]) => ({
          event,
          groupIndex: 0,
          handlerIndex: 0,
          command: hookCommand(target.adapter, hookEvent, harness, {
            ...commandOptions,
            ...(target.nodePath === undefined ? {} : { nodePath: target.nodePath }),
          }),
          ...(target.timeoutSeconds === undefined ? {} : { timeout: target.timeoutSeconds }),
        })),
      })
      continue
    }
    if (harness === 'antigravity') {
      let located: ReturnType<typeof antigravityNotifaiHandlers>
      try {
        located = antigravityNotifaiHandlers(parseAntigravityHooks(readOwnedRegularFile(readTarget), file))
      } catch {
        inspectionProblems?.push(`Cannot inspect harness wiring: ${file}`)
        continue
      }
      const handlers: InstalledHandler[] = located.handlers
        .filter((handler) => isNotifaiCommand(handler.command))
      if (handlers.length > 0) {
        const problems = [
          ...harnessMarkerProblems(harness, handlers, adapterHome, commandOptions),
          ...(located.disabled ? [`the \`notifai\` hook in ${file} is switched off (\`"enabled": false\`); remove that line or rerun \`notifai hooks install --harness antigravity\``] : []),
        ]
        found.push({ harness, file, handlers, ...(problems.length > 0 ? { problems } : {}) })
      }
      continue
    }
    if (harness === 'cursor') {
      let document: CursorSettingsDocument
      try {
        document = readCursorSettings(readTarget)
      } catch {
        inspectionProblems?.push(`Cannot inspect harness wiring: ${file}`)
        continue
      }
      const handlers = locateCursorHandlers(document)
      if (handlers.length > 0) {
        const problems = [
          ...harnessMarkerProblems(harness, handlers, adapterHome, commandOptions),
          // Only the Machine installation owns the activation rule; a legacy
          // Project file is residue to remove, not wiring to complete.
          ...(sameLocalPath(file, settingsFile('cursor', env, platform)) ? cursorActivationRuleProblems(env, platform) : []),
        ]
        found.push({ harness, file, handlers, ...(problems.length > 0 ? { problems } : {}) })
      }
      continue
    }
    let document: SettingsDocument
    try {
      document = loadSettings(readTarget)
    } catch {
      inspectionProblems?.push(`Cannot inspect harness wiring: ${file}`)
      continue
    }
    const handlers = locateHandlers(document)
    if (handlers.length > 0) {
      const problems = harnessMarkerProblems(harness, handlers, adapterHome, commandOptions)
      found.push({ harness, file, handlers, ...(problems.length > 0 ? { problems } : {}) })
    }
  }
  return found
}

/** Only these native event/command pairs activate the session, submit or return
 * its answers, or retire them at session end. Other handlers can be repaired
 * independently, even when installed beside these in the same matcher group. */
export function isQuestionLifecycleHandler(handler: InstalledHandler): boolean {
  const role = handlerEvent(handler.command)
  return isQuestionStopHandler(handler) ||
    (handler.event === 'SessionStart' && role === 'session-start') ||
    ((handler.event === 'UserPromptSubmit' || handler.event === 'PreInvocation') && role === 'user-prompt-submit') ||
    (handler.event === 'SessionEnd' && role === 'session-end')
}

export function isQuestionStopHandler(handler: InstalledHandler): boolean {
  return handler.event === 'Stop' && handlerEvent(handler.command) === 'stop'
}

export function harnessMarkerProblems(
  harness: HookInstallableHarness,
  handlers: InstalledHandler[],
  adapterHome?: string,
  options: HookCommandOptions = {},
): string[] {
  const problems: string[] = []
  if (!handlers.every((handler) => (decodeWindowsCodexCommand(handler.command) ?? handler.command).includes(`--harness ${harness}`))) {
    problems.push(
      `installed commands do not stamp the ${harness} routing identity; rerun \`notifai hooks install --harness ${harness}\``,
    )
  }
  const expected = `${hookCommandPrefix(hookAdapterPath(adapterHome, options.platform), options, harness)}hook `
  if (!handlers.every((handler) => (decodeWindowsCodexCommand(handler.command) ?? handler.command).startsWith(expected))) {
    problems.push(
      'installed commands still name a mutable CLI or runtime path; rerun `notifai hooks install` to migrate to the stable adapter',
    )
  }
  return problems
}

function locateCursorHandlers(document: CursorSettingsDocument): InstalledHandler[] {
  const handlers: InstalledHandler[] = []
  for (const [event, eventHandlers] of Object.entries(document.hooks ?? {})) {
    eventHandlers.forEach((handler, handlerIndex) => {
      if (isNotifaiCommand(handler.command)) {
        handlers.push({
          event,
          groupIndex: 0,
          handlerIndex,
          command: handler.command,
          ...(handler.timeout === undefined ? {} : { timeout: handler.timeout }),
        })
      }
    })
  }
  return handlers
}

function locateAllHandlers(document: SettingsDocument): InstalledHandler[] {
  const handlers: InstalledHandler[] = []
  for (const [event, groups] of Object.entries(document.hooks ?? {})) {
    if (!Array.isArray(groups)) continue
    groups.forEach((group, groupIndex) => {
      group.hooks?.forEach((handler, handlerIndex) => {
        if (typeof handler?.command !== 'string') return
        handlers.push({
          event,
          ...(group.matcher === undefined ? {} : { matcher: group.matcher }),
          groupIndex,
          handlerIndex,
          command: handlerCommandLine(handler),
          ...(Array.isArray(handler.args) ? { execForm: true } : {}),
          ...(handler.timeout === undefined ? {} : { timeout: handler.timeout }),
          ...(handler.async === undefined ? {} : { async: handler.async }),
          ...(handler.asyncRewake === undefined ? {} : { asyncRewake: handler.asyncRewake }),
          ...(handler.statusMessage === undefined ? {} : { statusMessage: handler.statusMessage }),
          ...(typeof handler.additionalContextLimit === 'number'
            ? { additionalContextLimit: handler.additionalContextLimit }
            : {}),
        })
      })
    })
  }
  return handlers
}

function locateHandlers(document: SettingsDocument): InstalledHandler[] {
  return locateAllHandlers(document).filter((handler) => isNotifaiCommand(handler.command))
}

/** The old child callback used the same command as Stop, on a different event. */
export function hasRetiredClaudeStop(installation: Installation): boolean {
  return installation.harness === 'claude-code' && installation.handlers.some(handler =>
    handler.event === 'SubagentStop' && isRetiredClaudeCommand(handler.command))
}

function isRetiredClaudeCommand(command: string): boolean {
  return / hook stop --owner notifai --harness claude-code(?: --integration-revision [a-f0-9]{64})?$/.test(command)
}

/** Migrate only the selected home. Compare against the exact bytes read so a
 * concurrent settings edit wins. A busy or unwritable file can wait for update. */
export function removeRetiredClaudeStop(env: NodeJS.ProcessEnv, adapterHome?: string, platform: NodeJS.Platform | HookHostPlatform = process.platform): void {
  const file = machineConfigTarget(settingsFile('claude-code', env, platform))
  const adapterPath = hookAdapterPath(adapterHome, platform)
  const target = inspectHookAdapter(adapterHome, platform).target
  const nodePath = target?.kind === 'native' ? undefined : target?.execPath
  const expected = hookCommand(adapterPath, 'stop', 'claude-code', {
    platform, ...(nodePath === undefined ? {} : { nodePath }),
  })
  withTargetFileLock(file, () => {
    const previous = readOptionalOwnedRegularFile(file)
    if (previous === null) return
    const document = JSON.parse(previous) as SettingsDocument
    const groups = document.hooks?.['SubagentStop']
    if (!Array.isArray(groups)) return
    let changed = false
    const kept = groups.flatMap(group => {
      if (!Array.isArray(group.hooks)) return [group]
      const hooks = group.hooks.filter(handler => {
        if (handler.type !== 'command' || typeof handler.command !== 'string') return true
        const command = handlerCommandLine(handler).replace(/ --integration-revision [a-f0-9]{64}$/, '')
        return command !== expected
      })
      if (hooks.length === group.hooks.length) return [group]
      changed = true
      return hooks.length ? [{ ...group, hooks }] : []
    })
    if (!changed) return
    if (kept.length) document.hooks!['SubagentStop'] = kept
    else delete document.hooks!['SubagentStop']
    preparePlan(file, document, previous)()
  }, { waitMs: 0 })
}

/** The hook event a handler's command actually invokes, e.g. `stop`. */
export function handlerEvent(command: string): string | null {
  return / hook ([a-z-]+)/.exec((decodeWindowsCodexCommand(command) ?? command))?.[1] ?? null
}

function readOwnedRegularFile(file: string): string {
  const stat = lstatSync(file)
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${file} is not a regular file${stat.isSymbolicLink() ? ' (symlink)' : ''}; refusing to read it.`)
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  if (uid !== undefined && stat.uid !== uid) {
    throw new Error(`${file} is owned by uid ${stat.uid}, not the current user.`)
  }
  return readFileSync(file, 'utf8')
}
