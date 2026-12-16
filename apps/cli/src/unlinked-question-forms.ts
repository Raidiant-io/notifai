/** Unlinked form guidance and the before-open question gates of Grok and
 * Antigravity. Codex's synchronous form is warned after it returns; Grok and
 * Antigravity can deny first.
 */
import type { CommandDeps } from './commands-core.js'
import { buildQuestions } from './commands-ask.js'
import { readSessionState } from './hook-session-state.js'
import { findOpenEqualQuestion } from './question-guard.js'
import { withoutRecommendedSuffix } from './claude-question-bindings.js'
import { loadConfig } from './config.js'
import type { HookEnvelope, HookHarness } from './hook-types.js'
import { ANTIGRAVITY_QUESTION_TOOL } from './antigravity-hooks.js'
import { projectBinding, projectDisabled } from './project-enablement.js'

const UNLINKED_FORMS: Partial<Record<HookHarness, readonly string[]>> = {
  codex: ['request_user_input'],
  // `AskQuestion` is the same card under Grok's Cursor preset.
  grok: ['ask_user_question', 'AskQuestion'],
}

const CONTEXT: Partial<Record<HookHarness, string>> = {
  codex: 'Notifai does not carry request_user_input to the User\'s devices, so that question reached this terminal only. ' +
    'Ask your next question with notifai ask, so an away User sees it too, and follow what it hands back.',
  grok: 'Notifai does not carry Grok\'s question card to the User\'s devices. If the card closed without an answer and ' +
    'the work still needs one and it is not already registered, register that question with notifai ask and ask it in plain conversation. ' +
    'Ask every later question the same way.',
}

/**
 * Context for the root agent that just used an unlinked form, only where
 * Notifai would otherwise have carried the question: a signed-in machine, a
 * Project the User has not disabled, and question notifications on.
 */
export function unlinkedQuestionFormContext(
  deps: Pick<CommandDeps, 'env' | 'store'>, envelope: HookEnvelope, harness: HookHarness | undefined, cwd: string,
): string | undefined {
  if (harness === undefined || typeof envelope.tool_name !== 'string' ||
      !(UNLINKED_FORMS[harness] ?? []).includes(envelope.tool_name)) return undefined
  if (envelope.agent_id !== undefined || envelope.agent_type !== undefined ||
      (typeof envelope.subagentType === 'string' && envelope.subagentType !== '')) return undefined
  const config = loadConfig({ cwd, env: deps.env, sessionId: envelope.session_id })
  if (projectDisabled(projectBinding(cwd, deps.env, config.project.value)) || !config.ask_notifications.value) return undefined
  return deps.store.load() === null ? undefined : CONTEXT[harness]
}

/** Refuse an unlinked Grok card before it opens; an exact registered question stays local. */
export function grokQuestionFormGate(
  deps: Pick<CommandDeps, 'env' | 'store' | 'io'>, envelope: HookEnvelope, cwd: string,
): void {
  if (unlinkedQuestionFormContext(deps, envelope, 'grok', cwd) === undefined) return
  const raw = envelope.tool_input
  if (typeof raw === 'object' && raw !== null && envelope.session_id !== undefined) {
    const record = raw as Record<string, unknown>
    const entries = Array.isArray(record['questions']) ? record['questions'] : [record]
    const questions = entries.map(entry => {
      if (typeof entry !== 'object' || entry === null) return null
      const item = entry as Record<string, unknown>
      const options = item['options']
      return { text: item['question'], ...(Array.isArray(options) && options.length > 0 ? {
        choices: options.map(option => {
          const label = typeof option === 'string' ? option : (option as { label?: unknown })?.label
          return typeof label === 'string' ? (withoutRecommendedSuffix(label) ?? label) : label
        }),
      } : {}), ...(item['multiSelect'] === true || item['multiple'] === true ? { multi: true } : {}) }
    })
    const built = buildQuestions({ form: JSON.stringify({ summary: 'Grok question', questions }) }, undefined)
    if (built.ok && findOpenEqualQuestion(readSessionState(envelope.session_id, deps.env), built.questions) !== undefined) return
  }
  deps.io.out(JSON.stringify({ decision: 'deny', reason:
    "Notifai cannot carry Grok's question card to the User's devices. Register this question with notifai ask and ask it in the conversation; if it is already registered, do not ask it again." }))
}

/** Why Antigravity's own question tool is refused, for the conversation the User started. */
export const ANTIGRAVITY_QUESTION_TOOL_REASON =
  "Notifai cannot carry Antigravity's ask_question to the User's devices, so an away User would never see it. " +
  'Ask with notifai ask instead, following the Notifai skill, and end your turn; the answer continues this conversation. ' +
  'If this question is already registered, do not ask it again.'

/** Why it is refused for a subagent: questions are its root conversation's to ask. */
export const ANTIGRAVITY_SUBAGENT_QUESTION_TOOL_REASON =
  "This is a subagent conversation, and Antigravity's ask_question here would bypass the User's devices. " +
  'Do not ask the User yourself: report the question, with the choices you would offer, to the conversation that started you; it asks the User through Notifai. ' +
  'Ask with notifai ask only if your brief explicitly delegates questions to you.'

/**
 * Refuse Antigravity's own `ask_question` before it opens, wherever Notifai
 * would otherwise have carried the question to the User's devices: a
 * signed-in machine, a Project the User has not disabled, question
 * notifications on. Notifai cannot link the form. In the terminal it waits on
 * screen with no hook running until someone answers there; over ACP it ends
 * the turn without a Stop and only the client's next prompt answers it. A
 * device answer can close neither (`native-question-forms.md`). Unlike Grok's
 * gate, an equal registered question is refused too: opened beside it, an
 * answer given there would leave the device question open and the next Stop
 * waiting for it. True when the tool was refused.
 */
export function antigravityQuestionToolGate(
  deps: Pick<CommandDeps, 'env' | 'store' | 'io'>, envelope: HookEnvelope, cwd: string,
): boolean {
  if (envelope.tool_name !== ANTIGRAVITY_QUESTION_TOOL) return false
  const config = loadConfig({ cwd, env: deps.env, sessionId: envelope.session_id })
  if (projectDisabled(projectBinding(cwd, deps.env, config.project.value)) || !config.ask_notifications.value) return false
  if (deps.store.load() === null) return false
  deps.io.out(JSON.stringify({
    decision: 'deny',
    reason: envelope.agent_id === undefined ? ANTIGRAVITY_QUESTION_TOOL_REASON : ANTIGRAVITY_SUBAGENT_QUESTION_TOOL_REASON,
  }))
  return true
}
