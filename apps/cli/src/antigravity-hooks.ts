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
 *   the first call of a turn the User started. A Stop continuation's model
 *   call is 1 or more.
 * - A Stop handler declaring a long timeout is held for it, and
 *   `{"decision":"continue","reason":...}` re-enters the same conversation
 *   with the reason as a system message; the next Stop reports
 *   `continuationActive`. Messages typed meanwhile queue behind the hook; Esc
 *   kills it.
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
] as const

export interface AntigravityHookHandler {
  type: 'command'
  command: string
  /** Seconds; Antigravity's default is 30. */
  timeout?: number
}

/** Notifai's value under `notifai`: flat handler lists per event. */
export type AntigravityHookSpec = Record<string, AntigravityHookHandler[]>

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
  handlerIndex: number
  command: string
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
  for (const [event, list] of Object.entries(spec)) {
    if (!Array.isArray(list)) continue
    list.forEach((handler: unknown, handlerIndex) => {
      if (!isObject(handler) || typeof handler['command'] !== 'string') return
      handlers.push({
        event, handlerIndex, command: handler['command'],
        ...(typeof handler['timeout'] === 'number' ? { timeout: handler['timeout'] } : {}),
      })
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
 * Antigravity's camelCase payload in the envelope every handler reads.
 *
 * The conversation is the Agent Session. A child conversation (another
 * `rootConversationId`) reports to its parent and is never routed. The prompt
 * hook acts only on the first model call of a User turn, and Stop only on an
 * ordinary turn end: a cancelled, failed or capped turn cannot continue.
 */
export function antigravityHookEnvelope(event: string, input: HookEnvelope):
  { envelope: HookEnvelope } | { skip: AntigravitySkip } {
  const native = input as HookEnvelope & Record<string, unknown>
  const sessionId = text(native['conversationId'])
  if (sessionId === undefined) return { skip: 'antigravity-session-identity-unavailable' }
  const root = text(native['rootConversationId'])
  if (root !== undefined && root !== sessionId) return { skip: 'antigravity-child-conversation' }
  if (event === 'user-prompt-submit' && native['invocationNum'] !== 0) return { skip: 'antigravity-continuation-model-call' }
  if (event === 'stop' && native['terminationReason'] !== 'NO_TOOL_CALL') return { skip: 'antigravity-stop-cannot-continue' }
  const workspaces = Array.isArray(native['workspacePaths']) ? native['workspacePaths'] : []
  const cwd = text(native['cwd']) ?? workspaces.map(text).find((path) => path !== undefined)
  const prompt = text(native['lastUserInput'])
  const transcript = text(native['transcriptPath'])
  const hookEventName = text(native['hookEventName'])
  return {
    envelope: {
      ...input,
      session_id: sessionId,
      ...(cwd === undefined ? {} : { cwd }),
      ...(hookEventName === undefined ? {} : { hook_event_name: hookEventName }),
      ...(event === 'user-prompt-submit' && prompt !== undefined ? { prompt } : {}),
      ...(transcript === undefined ? {} : { transcript_path: transcript }),
      ...(event === 'stop' ? { stop_hook_active: native['continuationActive'] === true } : {}),
    },
  }
}

/**
 * Re-encode one handler's output for Antigravity's strict schema.
 *
 * Notifai's lifecycle writes one canonical document: `additionalContext` for
 * the model, or a Stop `decision: block`. Antigravity takes an injected
 * system message, and `decision: continue` to re-enter the loop. Anything
 * else would void the whole output, so it is dropped.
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
  if (event !== 'session-start' && event !== 'user-prompt-submit') return undefined
  const specific = value['hookSpecificOutput']
  const context = isObject(specific) ? text(specific['additionalContext']) : undefined
  return context === undefined ? undefined
    : JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] })
}
