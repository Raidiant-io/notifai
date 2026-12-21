/**
 * Antigravity's native lifecycle hooks.
 *
 * Antigravity (the `agy` CLI, the Antigravity IDE and Antigravity 2.0) reads
 * one `hooks.json` per customization root. Its top-level keys are hook names,
 * each mapping lifecycle events to handlers; several tools share the global
 * file (`~/.gemini/config/hooks.json`). Notifai owns exactly the `notifai`
 * key and edits it with minimal JSONC edits, so every other hook keeps its
 * bytes.
 *
 * Verified live against `agy` 1.5.30 and 1.5.31 on macOS:
 *
 * - Hooks run through `sh -c` with the agent process as their parent, receive
 *   camelCase JSON on stdin and `ANTIGRAVITY_CONVERSATION_ID` in their
 *   environment, and so do the agent's `run_command` shells.
 * - SessionStart and PreInvocation output `injectSteps` system messages that
 *   reach the model. Output is parsed strictly: an unknown key voids it.
 * - PreInvocation runs before every model call; `invocationNum` is 0 only for
 *   the first call of a turn the User started (or a wake started). A Stop
 *   continuation's model call is 1 or more. Every one of them can hand a
 *   Session Message in (`antigravity-attendant.ts`).
 * - A Stop handler declaring a long timeout is held for it, and
 *   `{"decision":"continue","reason":...}` re-enters the same conversation
 *   with the reason as a system message; the next Stop reports
 *   `continuationActive`. Messages typed meanwhile queue behind the hook; Esc
 *   kills it.
 * - `agy acp` (the Agent Client Protocol server Orca runs, 1.5.32) runs the
 *   same hooks from the same global file: SessionStart with the first prompt,
 *   PreInvocation, Stop held while the client's `session/prompt` stays open,
 *   and `session/cancel` kills a held hook as Esc does.
 * - A subagent is a child conversation in the same `agy` process: its hooks
 *   carry its own `conversationId` and the root's `rootConversationId`, and
 *   its `run_command` shells carry both (`ANTIGRAVITY_CONVERSATION_ID`,
 *   `ANTIGRAVITY_ROOT_CONVERSATION_ID`).
 * - `ask_question`, Antigravity's own question tool, reaches PreToolUse as
 *   `toolCall {name, args: {questions: [{question, options,
 *   is_multi_select}]}}`, and a `{"decision":"deny","reason":...}` reaches the
 *   model as the tool's error in the terminal and over ACP alike.
 */
import { applyEdits, modify, parse, printParseErrorCode, type ParseError } from 'jsonc-parser'
import type { HookEnvelope } from './hook-types.js'

/** The one top-level key in a shared `hooks.json` that Notifai owns. */
export const ANTIGRAVITY_HOOK_NAME = 'notifai'

/** Native event, Notifai event. Order is the order written. */
export const ANTIGRAVITY_EVENTS = [
  ['SessionStart', 'session-start'],
  ['PreInvocation', 'user-prompt-submit'],
  ['Stop', 'stop'],
  ['PreToolUse', 'pre-tool-use'],
] as const

/**
 * Antigravity's own question tool. Notifai cannot link it (see
 * `docs/architecture/native-question-forms.md`): its PreToolUse handler, the
 * only tool hook Notifai installs, matches exactly this tool and refuses it
 * with the `notifai ask` remedy, so no question bypasses the User's devices.
 */
export const ANTIGRAVITY_QUESTION_TOOL = 'ask_question'

/** Events whose handlers Antigravity groups under a tool `matcher`. */
const TOOL_EVENTS: ReadonlySet<string> = new Set(['PreToolUse', 'PostToolUse'])

export interface AntigravityHookHandler {
  type: 'command'
  command: string
  /** Seconds; Antigravity's default is 30. */
  timeout?: number
}

/** A tool event's handlers, grouped under the tool-name regex they run for. */
export interface AntigravityHookGroup {
  matcher: string
  hooks: AntigravityHookHandler[]
}

/**
 * Notifai's value under `notifai`: flat handler lists for lifecycle events,
 * matcher groups for tool events.
 */
export type AntigravityHookSpec = Record<string, AntigravityHookHandler[] | AntigravityHookGroup[]>

/** Whether Antigravity groups this native event's handlers under a matcher. */
export function antigravityToolEvent(event: string): boolean {
  return TOOL_EVENTS.has(event)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The whole shared document, refusing anything Notifai cannot edit safely. */
export function parseAntigravityHooks(source: string, file = 'Antigravity hooks.json'): Record<string, unknown> {
  if (source.trim() === '') return {}
  const errors: ParseError[] = []
  const parsed: unknown = parse(source, errors, { allowTrailingComma: true })
  if (errors.length > 0) {
    const problems = errors.map((error) => `${printParseErrorCode(error.error)} at offset ${error.offset}`).join(', ')
    throw new Error(`${file} is not valid JSON (${problems}); refusing to write`)
  }
  if (!isObject(parsed)) throw new Error(`${file} is not a JSON object; refusing to write`)
  return parsed
}

function formattingOptions(source: string) {
  const indentation = /(?:^|\r?\n)([\t ]+)(?=")/.exec(source)?.[1] ?? '  '
  return {
    insertSpaces: !indentation.includes('\t'),
    tabSize: indentation.length,
    eol: source.includes('\r\n') ? '\r\n' : '\n',
  }
}

/**
 * The document with Notifai's key set to `spec` (or removed when `spec` is
 * undefined). Every other byte stays as it was.
 */
export function editAntigravityHooks(source: string, spec: AntigravityHookSpec | undefined, file?: string): string {
  const document = parseAntigravityHooks(source, file)
  if (source.trim() === '') {
    return spec === undefined ? source : `${JSON.stringify({ [ANTIGRAVITY_HOOK_NAME]: spec }, null, 2)}\n`
  }
  if (spec === undefined && !Object.hasOwn(document, ANTIGRAVITY_HOOK_NAME)) return source
  return applyEdits(source, modify(source, [ANTIGRAVITY_HOOK_NAME], spec, { formattingOptions: formattingOptions(source) }))
}

/** One installed Notifai handler, located by its native event. */
export interface AntigravityLocatedHandler {
  event: string
  /** The matcher group's index for a tool event; 0 for a flat list. */
  groupIndex: number
  handlerIndex: number
  command: string
  matcher?: string
  timeout?: number
}

/** Notifai's handlers under its own key, and whether that key is switched off. */
export function antigravityNotifaiHandlers(document: Record<string, unknown>): {
  handlers: AntigravityLocatedHandler[]
  disabled: boolean
} {
  const spec = document[ANTIGRAVITY_HOOK_NAME]
  if (!isObject(spec)) return { handlers: [], disabled: false }
  const handlers: AntigravityLocatedHandler[] = []
  const locate = (event: string, list: unknown[], groupIndex: number, matcher?: string): void => {
    list.forEach((handler: unknown, handlerIndex) => {
      if (!isObject(handler) || typeof handler['command'] !== 'string') return
      handlers.push({
        event, groupIndex, handlerIndex, command: handler['command'],
        ...(matcher === undefined ? {} : { matcher }),
        ...(typeof handler['timeout'] === 'number' ? { timeout: handler['timeout'] } : {}),
      })
    })
  }
  for (const [event, list] of Object.entries(spec)) {
    if (!Array.isArray(list)) continue
    if (!TOOL_EVENTS.has(event)) {
      locate(event, list, 0)
      continue
    }
    list.forEach((group: unknown, groupIndex) => {
      if (!isObject(group) || !Array.isArray(group['hooks'])) return
      locate(event, group['hooks'], groupIndex, typeof group['matcher'] === 'string' ? group['matcher'] : undefined)
    })
  }
  return { handlers, disabled: spec['enabled'] === false }
}

/** Why an Antigravity callback is not Notifai's to act on. */
export type AntigravitySkip =
  | 'antigravity-session-identity-unavailable'
  | 'antigravity-child-conversation'
  | 'antigravity-continuation-model-call'
  | 'antigravity-stop-cannot-continue'

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined

/**
 * Antigravity's camelCase payload in the envelope every handler reads, and
 * the Notifai event it is.
 *
 * The conversation is the Agent Session. A child conversation (a subagent:
 * another `rootConversationId`) is a worker of its root, never an Agent
 * Session of its own: its start is the root's `subagent-start`, which teaches
 * worker ownership, and its question-tool call is the root's, refused with a
 * worker's remedy. Its prompt and Stop callbacks own nothing and are skipped,
 * so a subagent neither activates, holds nor continues anything. The prompt
 * hook acts only on the first model call of a User turn, and Stop only on an
 * ordinary turn end: a cancelled, failed or capped turn cannot continue.
 */
export function antigravityHookEnvelope(event: string, input: HookEnvelope):
  { envelope: HookEnvelope; event: string } | { skip: AntigravitySkip; sessionId?: string } {
  const native = input as HookEnvelope & Record<string, unknown>
  const conversationId = text(native['conversationId'])
  if (conversationId === undefined) return { skip: 'antigravity-session-identity-unavailable' }
  const root = text(native['rootConversationId'])
  const child = root !== undefined && root !== conversationId
  if (child && event !== 'session-start' && event !== 'pre-tool-use') return { skip: 'antigravity-child-conversation' }
  // The conversation's own later model call, or its turn ending without a
  // continuation: no lifecycle, but staged input and activity still apply.
  if (event === 'user-prompt-submit' && native['invocationNum'] !== 0) {
    const n = native['invocationNum']
    return typeof n === 'number' && Number.isSafeInteger(n) && n > 0
      ? { skip: 'antigravity-continuation-model-call', sessionId: conversationId }
      : { skip: 'antigravity-continuation-model-call' }
  }
  if (event === 'stop' && native['terminationReason'] !== 'NO_TOOL_CALL') return { skip: 'antigravity-stop-cannot-continue', sessionId: conversationId }
  const workspaces = Array.isArray(native['workspacePaths']) ? native['workspacePaths'] : []
  const cwd = text(native['cwd']) ?? workspaces.map(text).find((path) => path !== undefined)
  const prompt = text(native['lastUserInput'])
  const transcript = text(native['transcriptPath'])
  const hookEventName = text(native['hookEventName'])
  const toolCall = isObject(native['toolCall']) ? native['toolCall'] : undefined
  const toolName = toolCall === undefined ? undefined : text(toolCall['name'])
  const toolUseId = toolCall === undefined ? undefined : text(toolCall['id'])
  return {
    event: child && event === 'session-start' ? 'subagent-start' : event,
    envelope: {
      ...input,
      session_id: child ? root : conversationId,
      ...(child ? { agent_id: conversationId } : {}),
      ...(cwd === undefined ? {} : { cwd }),
      ...(hookEventName === undefined ? {} : { hook_event_name: child && event === 'session-start' ? 'SubagentStart' : hookEventName }),
      ...(event === 'user-prompt-submit' && prompt !== undefined ? { prompt } : {}),
      ...(transcript === undefined ? {} : { transcript_path: transcript }),
      ...(event === 'stop' ? { stop_hook_active: native['continuationActive'] === true } : {}),
      ...(event === 'pre-tool-use' && toolName !== undefined ? { tool_name: toolName, tool_input: toolCall!['args'] } : {}),
      ...(event === 'pre-tool-use' && toolUseId !== undefined ? { tool_use_id: toolUseId } : {}),
    },
  }
}

/**
 * Re-encode one handler's output for Antigravity's strict schema.
 *
 * Notifai's lifecycle writes one canonical document: `additionalContext` for
 * the model, a Stop `decision: block`, or a PreToolUse `decision: deny`.
 * Antigravity takes an injected system message, `decision: continue` to
 * re-enter the loop, and the same `deny` with its reason. Anything else would
 * void the whole output, so it is dropped: a PreToolUse with no output runs
 * the tool under Antigravity's own permission mode.
 */
export function antigravityHookOutput(event: string, line: string): string | undefined {
  let value: unknown
  try { value = JSON.parse(line) } catch { return undefined }
  if (!isObject(value)) return undefined
  if (event === 'stop') {
    const reason = text(value['reason'])
    return value['decision'] === 'block' && reason !== undefined
      ? JSON.stringify({ decision: 'continue', reason })
      : undefined
  }
  if (event === 'pre-tool-use') {
    const reason = text(value['reason'])
    return value['decision'] === 'deny' && reason !== undefined
      ? JSON.stringify({ decision: 'deny', reason })
      : undefined
  }
  if (event !== 'session-start' && event !== 'subagent-start' && event !== 'user-prompt-submit') return undefined
  const specific = value['hookSpecificOutput']
  const context = isObject(specific) ? text(specific['additionalContext']) : undefined
  return context === undefined ? undefined
    : JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] })
}
