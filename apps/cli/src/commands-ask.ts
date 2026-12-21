/** Validation and durable registration for the agent-facing ask command. */
import {
  CAPABILITIES_V1,
  QUESTION_DETAIL_MAX_LENGTH,
  QUESTION_TEXT_MAX_LENGTH,
  QUESTION_TITLE_MAX_LENGTH,
  REPLY_MAX_QUESTIONS,
  validateDraft,
  type NotificationDraftT,
  type Platform,
  type QuestionT,
} from '@raidiant/notifai-protocol'
import { currentCommandGuidance } from './command-guidance.js'
import { rejectExcludedWorkspace } from './workspace-eligibility.js'
import { EXIT, authedClient, log, makeClient, type CommandDeps } from './commands-core.js'
import type { ServiceIdentity } from './credentials.js'
import { resolveAskingHarness } from './commands-harness-context.js'
import { codexSubagentShell } from './codex-subagent.js'
import { antigravitySubagentConversation, antigravitySubagentShell } from './antigravity-subagent.js'
import { claudeAskingSubagent } from './claude-subagent.js'
import {
  CODEX_FRESH_SESSION_USER_ACTION,
  codexHookApprovalUserAction,
  CODEX_STALE_STOP_DEFINITION_PROBLEM,
  CODEX_STOP_DEFINITION_NOT_SINGULAR_PROBLEM,
  activeQuestionRouteProblems,
} from './commands-hook-diagnostics.js'
import { resolveDraftInvocation, uploadImage } from './commands-send-support.js'
import { loadConfig, type CliConfig } from './config.js'
import { QuestionRegistrationChanged, registerQuestion, type RegisteredQuestion } from './hook-lifecycle.js'
import { captureCandidates, findOpenEqualQuestion } from './question-guard.js'
import { readSessionIncarnation, readSessionState, sessionHasEnded, updateSessionState } from './hook-session-state.js'
import type { PendingQuestion, QuestionAsker } from './hook-types.js'
import { CLAUDE_QUESTION_TOOL } from './claude-question-bindings.js'
import { CLAUDE_PICKER_MATCHER } from './hook-events.js'
import { handBackInput, recordHandBack, type ClaudePickerInput } from './claude-picker-handback.js'
import { processIdentityLiveness, type ProcessIdentity } from './process-identity.js'
import { currentCodexQuestionContext, type NativeQuestionAdmission } from './codex-question-bindings.js'
import { hermesQuestionRouteReady } from './session-attendant-state.js'
import { codexRoutingTrustFindings, findInstallations, hasRetiredClaudeStop, removeRetiredClaudeStop, handlerEvent, summarizeCodexTrustFindings } from './install-hooks.js'
import { cardHandbackInput, cardShown } from './codex-card-handback.js'
import { codexCardHooksReady, codexCardToolOffered } from './codex-card-capability.js'
import { activeOpenclawGeneration } from './openclaw-session-access.js'
import { openclawGatewayReady } from './openclaw-gateway-readiness.js'
import { enableProjectNoting, inferredProjectName, projectBinding, projectDisabled, projectNameNudgeUnlessNamed } from './project-enablement.js'
import { spawnQuestionSettlement } from './question-settlement-process.js'
import { answerCannotReturnRemedy, heldAskWait, heldWaitRoute } from './commands-ask-wait.js'
import { opencodeHandBack } from './opencode-hand-back.js'
import { rememberedProjectIdentityPushBytes } from './project-push-identity.js'
import {
  QUESTION_PUSH_OVERFLOW_REMEDY,
  questionPushOverflow,
  questionPushOverflowMessage,
} from './question-push-budget.js'
import {
  buildDraft,
  parseChoices,
  rejectAccidentalEscapedNewlines,
  slugify,
  mediaSources,
  validateMediaInputs,
  UNTITLED_FORM_TITLE,
  type ChoiceDescriptionInput,
  type ChoiceDetails,
  type DraftInvocation,
} from './send.js'
export interface AskFlags {
  /** Emit the registration and its turn obligation as one JSON object. */
  json?: boolean
  /** Work this answer resumes in the asking Agent Session. Kept locally. */
  resumes?: string
  /** Opaque conversation receipt for hosts without an exact session id. */
  guidanceToken?: string
  /**
   * Wait for the answer the way the agent would without Notifai. Where a
   * later answer can return to this Agent Session the agent ends its turn;
   * where none can, the command itself holds (`commands-ask-wait.ts`).
   */
  wait?: boolean
  /** The question's title: names the decision, as the `titles` guidance says. Always passed by current guidance. */
  title?: string
  choice?: string[]
  /** One-line consequence of each choice, attached to the `--choice` before it. */
  choiceDescription?: ChoiceDescriptionInput[]
  /** Exact label of the choice the agent recommends. */
  recommended?: string[]
  /** The single question is multi-select: several answers may be chosen. */
  multi?: boolean
  /** Optional standalone Markdown Body for focused detail. */
  body?: string
  /** Allow visible backslash-n sequences in `--body`. */
  literalBackslashN?: boolean
  /** Raw JSON for a multi-question form; replaces the positional question. */
  form?: string
  image?: string[]
  imageAlt?: string[]
  compare?: string[]
  video?: string[]
  project?: string
  projectless?: boolean
  sessionLabel?: string
}

export interface AskFailure {
  ok: false
  registered: false
  code: string
  check_id: string
  exit_code: number
  remedy: string
  /** Distinguishes a harness limit from repairable routing while retaining released codes. */
  reason?: 'answer_cannot_return' | 'routing_not_ready'
  message: string
  user_action?: {
    code: string
    harness: string
    action: string
    message: string
  }
  request_user_input_async?: { questions: Array<{ title: string; options?: string[] }> }
}

/** One stable failure contract for every machine-readable ask refusal. */
export function reportAskFailure(
  deps: CommandDeps,
  flags: Pick<AskFlags, 'json'>,
  failure: Omit<AskFailure, 'ok' | 'registered'>,
): number {
  log(deps).error('cli.error', {
    kind: 'ask_admission',
    code: failure.code,
    check_id: failure.check_id,
    exit: failure.exit_code,
  })
  if (flags.json === true) {
    deps.io.out(JSON.stringify({ ok: false, registered: false, ...failure }, null, 2))
  } else {
    deps.io.err(failure.message)
    deps.io.err(`next: ${failure.remedy}`)
    if (failure.user_action !== undefined) deps.io.err(`for the User: ${failure.user_action.message}`)
  }
  return failure.exit_code
}

function askFailure(
  deps: CommandDeps,
  flags: Pick<AskFlags, 'json'>,
  code: string,
  checkId: string,
  message: string,
  remedy: string,
  exitCode: number = EXIT.usage,
  details: Pick<AskFailure, 'user_action' | 'reason'> = {},
): number {
  return reportAskFailure(deps, flags, {
    code,
    check_id: checkId,
    exit_code: exitCode,
    remedy,
    message,
    ...details,
  })
}

/** Questions off keeps every route off the devices: nothing registers, nothing is held. */
function questionsOff(deps: CommandDeps, flags: Pick<AskFlags, 'json'>): number {
  // The code is the shipped one; scripts match it.
  return askFailure(
    deps,
    flags,
    'question_routing_disabled',
    'ask_notifications',
    'The User keeps questions off their devices: "Send questions to my devices" is off (ask_notifications=false). Nothing was registered.',
    'ask the way you would without Notifai: in the conversation, or in your own question form, which stays in the conversation; change the setting only if the User asks',
  )
}

/** One `--form` choice: a bare label, or a label with its consequence and recommendation. */
type AskFormChoice = string | { label: string; description?: string; recommended?: boolean }

/** The `--form` document: what an agent writes to ask several things at once. */
interface AskFormQuestion {
  /** With several questions, a word or two naming this question's own decision: its header in a terminal form. */
  title?: string
  text: string
  /** Short Markdown: why this question is asked and what rides on it, shown under its text. */
  detail?: string
  choices?: AskFormChoice[]
  multi?: boolean
}

const FORM_SHAPE =
  '--form must be JSON: {"title": "...", "summary": "...", "questions": [{"title"?, "text", "detail"?, "choices"?, "multi"?}], "body"?}; ' +
  'a choice is a label or {"label", "description"?, "recommended"?}.'

const TITLE_GUIDANCE = 'it names the decision in a few words and is never the question itself (`notifai guidance`)'

/** A title an older skill or script left out: the question still registers. */
export const MISSING_TITLE_NOTE =
  `notifai: pass --title (a form: its "title"); ${TITLE_GUIDANCE}. Until then the question is titled by the Agent Session name.`
const missingQuestionTitlesNote = (numbers: number[]): string =>
  `notifai: give each question of a form its own "title", a word or two naming its decision; ${numbers.map(n => `question ${n}`).join(', ')} ${numbers.length === 1 ? 'has' : 'have'} none.`
const longQuestionTitlesNote = (numbers: number[]): string =>
  `notifai: keep each question's "title" to a word or two (${QUESTION_TITLE_MAX_LENGTH} characters on one line); devices leave out the title of ${numbers.map(n => `question ${n}`).join(', ')}.`

/** A Markdown image: images belong in the form's Body, where the gallery shows them. */
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(/

/** A question's `"detail"`, checked; empty when it has none. */
function questionDetail(detail: unknown): { detail?: string } | { error: string } {
  if (detail === undefined) return {}
  if (typeof detail !== 'string') return { error: '"detail" must be a Markdown string.' }
  const trimmed = detail.trim()
  if (trimmed === '') return { error: '"detail" cannot be empty; leave it out instead.' }
  const length = [...trimmed].length
  if (length > QUESTION_DETAIL_MAX_LENGTH) {
    return {
      error:
        `"detail" is ${length} characters; keep it within ${QUESTION_DETAIL_MAX_LENGTH}, a short paragraph ` +
        'or two on why this question is asked, and put longer context, logs or images in the form "body".',
    }
  }
  if (MARKDOWN_IMAGE.test(trimmed)) return { error: '"detail" cannot hold images; put them in the form "body".' }
  return { detail: trimmed }
}

/** A question title devices can show: one line within the bound. */
function showableTitle(title: string): boolean {
  return [...title].length <= QUESTION_TITLE_MAX_LENGTH && !/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/.test(title)
}

export interface BuiltQuestions {
  resumes?: string
  questions: QuestionT[]
  /**
   * The agent's title for the question, or the form's title for everything it
   * decides. Absent only for a form the agent opened itself, which is titled
   * by its heading, its headers or the Agent Session name (`buildAskDraft`).
   */
  title?: string
  /** With several questions, each question's own short title: its header in a terminal form. */
  headers?: string[]
  /** One line each for a title the agent left out, which current guidance always passes. */
  notes?: string[]
  /** Purpose-written plain text for the collapsed banner and list surfaces. */
  summary: string
  /** Optional standalone Markdown Body for focused detail. */
  body?: string
}

/**
 * Turn ask input into questions plus authored presentation content. Everything is
 * validated at registration because a later hook failure is easy to miss.
 *
 * The guidance has `ask` always pass a title (`--title`, or the form's
 * `"title"`), and a form with several questions a `"title"` per question. An
 * agent session or script from before titles leaves them out, so a missing
 * title is a note, not a usage error: the question takes the Agent Session
 * name, the rule a self-opened form follows, and an untitled question of
 * several is "Question N". A harness form the agent opened itself
 * (`selfOpened`) has no agent-written title: its hook titles it, without a note.
 */
export function buildQuestions(
  flags: AskFlags,
  question: string | undefined,
  options: { selfOpened?: boolean } = {},
): ({ ok: true } & BuiltQuestions) | { ok: false; error: string } {
  const titled = options.selfOpened !== true
  if (flags.form !== undefined) {
    if (question !== undefined || flags.choice?.length || flags.multi ||
        flags.choiceDescription?.length || flags.recommended?.length || flags.title !== undefined) {
      return {
        ok: false,
        error: '--form replaces the positional question, --title, --choice, --choice-description, --recommended, and --multi; the form carries the title in its "title" key.',
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(flags.form)
    } catch {
      return { ok: false, error: FORM_SHAPE }
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: `--form needs a "questions" array (1-${REPLY_MAX_QUESTIONS} entries).` }
    }
    const record = parsed as Record<string, unknown>
    const unknownKeys = Object.keys(record).filter(
      (key) => key !== 'title' && key !== 'summary' && key !== 'questions' && key !== 'body',
    )
    if (unknownKeys.length > 0) {
      return {
        ok: false,
        error: `Unknown --form ${unknownKeys.length === 1 ? 'key' : 'keys'}: ${unknownKeys.join(', ')}.`,
      }
    }
    if (!Array.isArray(record['questions'])) {
      return { ok: false, error: `--form needs a "questions" array (1-${REPLY_MAX_QUESTIONS} entries).` }
    }
    if (typeof record['summary'] !== 'string' || record['summary'].trim() === '') {
      return { ok: false, error: '--form needs a non-empty one-line "summary" string.' }
    }
    if (record['title'] !== undefined && typeof record['title'] !== 'string') {
      return { ok: false, error: '"title" must be a string.' }
    }
    const formQuestions = record['questions']
    if (formQuestions.length < 1 || formQuestions.length > REPLY_MAX_QUESTIONS) {
      return {
        ok: false,
        error: `A form asks 1-${REPLY_MAX_QUESTIONS} questions; this one has ${formQuestions.length}.`,
      }
    }
    if (record['body'] !== undefined && typeof record['body'] !== 'string') {
      return { ok: false, error: '"body" must be a Markdown string.' }
    }
    if (flags.body !== undefined && record['body'] !== undefined) {
      return { ok: false, error: 'Pass the Markdown Body in either --body or the form "body" key, not both.' }
    }
    const questions: QuestionT[] = []
    const headers: string[] = []
    const untitled: number[] = []
    const overlong: number[] = []
    const usedIds = new Set<string>()
    for (const [index, entry] of formQuestions.entries()) {
      if (typeof entry !== 'object' || entry === null || typeof (entry as AskFormQuestion).text !== 'string') {
        return { ok: false, error: `Question ${index + 1} needs a "text" string.` }
      }
      const spec = entry as AskFormQuestion
      if (spec.title !== undefined && typeof spec.title !== 'string') {
        return { ok: false, error: `Question ${index + 1}: "title" must be a string.` }
      }
      const ownTitle = spec.title?.trim() ?? ''
      if (ownTitle !== '') headers.push(ownTitle)
      else if (titled && formQuestions.length > 1) {
        headers.push(`Question ${index + 1}`)
        untitled.push(index + 1)
      }
      const detail = questionDetail(spec.detail)
      if ('error' in detail) return { ok: false, error: `Question ${index + 1}: ${detail.error}` }
      const choices = formChoices(spec.choices)
      if ('error' in choices) return { ok: false, error: `Question ${index + 1}: ${choices.error}` }
      const built = buildOneQuestion(spec.text, choices.labels, choices.details, spec.multi === true, index, usedIds)
      if ('error' in built) return { ok: false, error: `Question ${index + 1}: ${built.error}` }
      // Devices show a question's own title only in a form of several: one
      // question is named by the form's title. An older form's long title
      // still heads the terminal form; devices leave it out.
      const several = formQuestions.length > 1
      const showTitle = several && ownTitle !== '' && showableTitle(ownTitle)
      if (several && ownTitle !== '' && !showTitle) overlong.push(index + 1)
      const { id, ...rest } = built.question
      questions.push({ id, ...(showTitle ? { title: ownTitle } : {}), ...rest, ...detail })
    }
    const body = flags.body ?? (record['body'] as string | undefined)
    const title = typeof record['title'] === 'string' ? record['title'].trim() : undefined
    const notes = [
      ...(titled && (title === undefined || title === '') ? [MISSING_TITLE_NOTE] : []),
      ...(untitled.length > 0 ? [missingQuestionTitlesNote(untitled)] : []),
      ...(overlong.length > 0 ? [longQuestionTitlesNote(overlong)] : []),
    ]
    return {
      ok: true,
      questions,
      ...(title !== undefined && title !== '' ? { title } : {}),
      ...(headers.length === questions.length ? { headers } : {}),
      ...(notes.length > 0 ? { notes } : {}),
      summary: record['summary'],
      ...(body !== undefined ? { body } : {}),
    }
  }

  if (question === undefined || question.trim() === '') {
    return { ok: false, error: 'The question cannot be empty.' }
  }
  const built = buildOneQuestion(question, flags.choice, {
    ...(flags.choiceDescription !== undefined ? { descriptions: flags.choiceDescription } : {}),
    ...(flags.recommended !== undefined ? { recommended: flags.recommended } : {}),
  }, flags.multi === true, 0, new Set())
  if ('error' in built) return { ok: false, error: built.error }
  return {
    ok: true,
    questions: [built.question],
    ...(flags.title !== undefined && flags.title.trim() !== '' ? { title: flags.title.trim() } : titled ? { notes: [MISSING_TITLE_NOTE] } : {}),
    summary: built.question.text,
    ...(flags.body !== undefined ? { body: flags.body } : {}),
  }
}

/** `--form` choices as the same labels and details the flags produce. */
function formChoices(
  choices: unknown,
): { labels: string[] | undefined; details: ChoiceDetails } | { error: string } {
  if (choices === undefined) return { labels: undefined, details: {} }
  if (!Array.isArray(choices)) return { error: FORM_SHAPE }
  const labels: string[] = []
  const descriptions: ChoiceDescriptionInput[] = []
  const recommended: string[] = []
  for (const [index, choice] of choices.entries()) {
    if (typeof choice === 'string') {
      labels.push(choice)
      continue
    }
    if (typeof choice !== 'object' || choice === null || typeof (choice as { label?: unknown }).label !== 'string') {
      return { error: FORM_SHAPE }
    }
    const { label, description, recommended: isRecommended, ...rest } = choice as Record<string, unknown>
    if (Object.keys(rest).length > 0) return { error: `Unknown choice keys: ${Object.keys(rest).join(', ')}.` }
    if (description !== undefined && typeof description !== 'string') return { error: 'A choice "description" must be a string.' }
    if (isRecommended !== undefined && typeof isRecommended !== 'boolean') return { error: 'A choice "recommended" must be true or false.' }
    labels.push(label as string)
    if (description !== undefined) descriptions.push({ after: index + 1, text: description })
    if (isRecommended === true) recommended.push(label as string)
  }
  return { labels, details: { descriptions, recommended } }
}

function buildOneQuestion(
  text: string,
  choiceLabels: string[] | undefined,
  details: ChoiceDetails,
  multi: boolean,
  index: number,
  usedIds: Set<string>,
): { question: QuestionT } | { error: string } {
  const trimmed = text.trim()
  if (trimmed === '') return { error: 'the question text cannot be empty.' }
  if ([...trimmed].length > QUESTION_TEXT_MAX_LENGTH) {
    return {
      error:
        `a question must be readable where it is answered: keep it within ` +
        `${QUESTION_TEXT_MAX_LENGTH} characters and put the longer explanation in --body.`,
    }
  }
  const parsed = parseChoices(choiceLabels, details)
  if (!parsed.ok) return { error: parsed.error }
  const choices = parsed.choices
  if (multi && choices === null) {
    return { error: '--multi needs answers to select between; add --choice.' }
  }
  let id = slugify(trimmed)
  if (id === '' || usedIds.has(id)) id = `q${index + 1}`
  usedIds.add(id)
  return {
    question: {
      id,
      text: trimmed,
      ...(choices !== null ? { choices } : {}),
      ...(multi ? { multi: true } : {}),
    },
  }
}

/**
 * The draft of a registered question. A form the agent opened itself wrote no
 * title: it is titled by its heading or headers (the caller's `built.title`),
 * otherwise by the Agent Session name. No route copies the question into the
 * title; the question is the Summary, shown once beneath it.
 */
export function buildAskDraft(
  config: CliConfig,
  built: BuiltQuestions,
  flags: AskFlags,
  invocation: DraftInvocation,
  mediaIds: string[],
  /** A held wait's window ends at its deadline; every other route keeps `reply_window_seconds`. */
  replyWindowSeconds?: number,
  /** Where the CLI remembers each Project's push identity size. */
  env: NodeJS.ProcessEnv = process.env,
): { ok: true; draft: NotificationDraftT; platform: Platform } | { ok: false; error: string; code?: 'question_too_large'; remedy?: string } {
  const result = buildDraft(
    config,
    {
      title: built.title ?? invocation.source?.session_label ?? UNTITLED_FORM_TITLE,
      summary: built.summary,
      ...(built.body !== undefined ? { body: built.body } : {}),
      ...(flags.project !== undefined ? { project: flags.project } : {}),
      ...(flags.projectless === true ? { projectless: true } : {}),
      ...(mediaIds.length > 0 ? { image: mediaIds } : {}),
      ...(flags.compare ? { compare: flags.compare } : {}),
      ...(flags.imageAlt !== undefined ? { imageAlt: flags.imageAlt } : {}),
      reply: true,
      ...(replyWindowSeconds !== undefined ? { replyWindow: replyWindowSeconds } : {}),
      questions: built.questions,
    },
    invocation,
  )
  if (!result.ok) return result
  const capabilities = CAPABILITIES_V1.describe(result.platform)
  if (capabilities === null) return { ok: false, error: 'No iOS capability contract is available.' }
  // Push size is checked below for every platform, with a remedy.
  const problems = validateDraft(result.draft, capabilities).errors.filter((issue) => issue.code !== 'payload_too_large')
  if (problems.length > 0) {
    return {
      ok: false,
      error: problems.map((issue) => `${issue.path}: ${issue.message}`).join('\n'),
    }
  }
  // The draft validates for one platform; a question routes to every platform.
  const project = result.draft.project
  const overflow = questionPushOverflow(
    result.draft,
    project === undefined ? undefined : rememberedProjectIdentityPushBytes(env, config.base_url.value, project),
  )
  if (overflow !== null) {
    return {
      ok: false,
      code: 'question_too_large',
      error: questionPushOverflowMessage(overflow, built.questions.length),
      remedy: QUESTION_PUSH_OVERFLOW_REMEDY,
    }
  }
  return { ok: true, draft: result.draft, platform: result.platform }
}

function recordRegisteredQuestion(
  deps: CommandDeps,
  sessionId: string,
  built: BuiltQuestions,
  draft: NotificationDraftT,
  service: ServiceIdentity,
  json = false,
  wait = false,
  rootKey?: string,
  asker?: QuestionAsker,
  rootHost?: ProcessIdentity,
): number | Promise<number> {
  const ordinary = () => persistRegisteredQuestion(deps, sessionId, built, draft, service, json, wait,
    undefined, rootKey, rootKey !== undefined || asker !== undefined, asker, rootHost)
  // A wait ends the turn, and Codex drops every open card at turn end, so a
  // waiting ask never links one. Codex offers no subagent the card at all.
  if (wait || rootKey !== undefined || asker !== undefined) return ordinary()
  if (codexCardOwner(deps, sessionId) === null || built.questions.length > 10 || formsDisabledInProject(deps, sessionId)) return ordinary()
  if (built.questions.some(question => question.multi === true)) return ordinary()
  const local = currentCodexQuestionContext(readSessionState(sessionId, deps.env), sessionId, deps.env)
  if (local === null) return ordinary()
  const credential = deps.store.load()
  if (credential === null || credential.machineId !== service.machine_id || credential.baseUrl !== service.base_url) return ordinary()
  // Discovery is optional and bounded. Missing service support must not create
  // a hidden binding or block ordinary question registration. Do not cache it.
  const client = makeClient(deps, service.base_url, `Bearer nfm_${credential.machineId}.${credential.secret}`, { timeoutMs: 1500 })
  const supported = client.compatibility().then(
    support => Array.isArray(support?.server_capabilities) && support.server_capabilities.includes('harness_answers'),
    () => false,
  )
  // The card is handed back whether or not a device answer can close it: the
  // question shows on both ends either way. With a connection to the server
  // that owns the thread, a device answer closes the card (turn/steer);
  // without one it reaches the agent at its next tool call, or by a wake when
  // idle, and Codex clears the card when the turn ends.
  return supported.then(ok => persistRegisteredQuestion(deps, sessionId, built, draft, service, json, false,
    ok ? { owner_key: local.owner_key, turn_id: local.snapshot.latest.id, service, handback: cardShown(built.questions) } : undefined,
    local.owner_key))
}

/**
 * Only trusted card hooks can attach a hand-back to its accepted invocation.
 */
function codexCardOwner(deps: CommandDeps, sessionId: string): string | null {
  if (readSessionState(sessionId, deps.env).harness !== 'codex') return null
  const owner = readSessionIncarnation(sessionId, deps.env)
  if (owner?.harness_process === undefined || sessionHasEnded(sessionId, deps.env) ||
      processIdentityLiveness(owner.harness_process) !== 'alive') return null
  return codexCardHooksReady(deps) ? owner.key : null
}

/**
 * Only a callback under the current model makes the offer unconditional.
 * Preparing exact input alone neither proves tool availability nor holds an
 * answer; the existing pre/post callbacks bind an actual accepted card.
 */
function codexCardAsks(deps: CommandDeps, sessionId: string): boolean {
  const owner = codexCardOwner(deps, sessionId)
  return owner !== null && codexCardToolOffered(readSessionState(sessionId, deps.env), owner, sessionId, deps.env)
}

function codexCardOffer(deps: CommandDeps, sessionId: string, questionId: string) {
  const state = readSessionState(sessionId, deps.env)
  const context = currentCodexQuestionContext(state, sessionId, deps.env)
  if (context === null || !state.pending?.some(question => question.question_id === questionId)) return undefined
  const binding = state.codex_question_bindings?.find(item => item.question_id === questionId &&
    item.card_handback === true && item.ordinary_only !== true && item.terminated !== true &&
    item.card_call_id === undefined && item.owner_key === context.owner_key &&
    item.registration_turn_id === context.snapshot.latest.id)
  return binding === undefined ? undefined : {
    tool: 'request_user_input_async', input: cardHandbackInput(binding),
    ...(codexCardAsks(deps, sessionId) ? {} : { when: 'tool_available' as const }),
  }
}

function codexCardAlreadyPresented(deps: CommandDeps, sessionId: string, questionId: string): boolean {
  const state = readSessionState(sessionId, deps.env)
  const context = currentCodexQuestionContext(state, sessionId, deps.env)
  return context !== null && state.codex_question_bindings?.some(item => item.question_id === questionId &&
    item.owner_key === context.owner_key && item.registration_turn_id === context.snapshot.latest.id &&
    item.terminated !== true && item.dismissed !== true && item.card_call_id !== undefined &&
    item.questions.every(binding => binding.verified === true)) === true
}

const KEEP_SESSION_OPEN = 'Your assignment is incomplete while your question waits: report it as waiting, never done. Closing, clearing or switching this Agent Session ends the question, so keep it open until you have done the work the answer unblocks.'

const ROUTE_NEUTRAL = 'Never say where the answer must arrive; it returns by whatever route the harness supports.'

/**
 * When the agent closes a question itself: the User answered it some other way,
 * or it stopped mattering. Covering only "answered in the conversation" left
 * questions open on the devices for hours after the work they unblocked was done.
 */
const ANSWERED_ANOTHER_WAY = 'another way (in the conversation, elsewhere, or by doing it)'
const STOPS_BEING_RELEVANT = 'the question stops being relevant (its work is done, superseded or cancelled, or a newer question replaces it)'

function closeIt(questionId: string): string {
  return `If they answer ${ANSWERED_ANOTHER_WAY} or ${STOPS_BEING_RELEVANT}, close it with \`notifai close ${questionId}\`.`
}

const ON_ANSWER = 'The answer comes back to this Agent Session, so you act on it: acknowledge it, then do the unblocked work yourself before reporting; reporting the answer is not that work. Do not ask the user to confirm again.'

/**
 * The end-the-turn wait: this Agent Session has a proven return path, so the
 * agent waits as it would without Notifai, by ending its turn, and the answer
 * wakes it.
 */
const END_TURN = 'This question is already registered. Show it once as ordinary conversation text and say what each answer will make you do; do not open another question form for it. Then end your turn: the answer arrives as your next message.'

/**
 * A registered question with no exact native presentation to open. Its one
 * authoring action has happened, so the conversation shows it as text: a
 * question form opened for it would be a second, separately registered
 * question unless its text matched exactly. Not used on Codex, whose plain
 * ask keeps the card path until its first-question offer exists.
 */
const SHOW_ONCE = 'This question is already registered. Show it once as ordinary conversation text and explain what each answer will change; do not open another question form for it.'


const ALREADY_PRESENTED = 'A question form already presents this question: do not open another one or ask it again in prose. Its answer comes back into this Agent Session; continue independent work.'

const KEEP_WORKING = 'Continue independent work; dependent work waits for the answer.'

/** Codex's plain ask without a handed-back card, unchanged until its first-question offer exists. */
const CODEX_ASK_IN_CONVERSATION = 'Ask the question in the conversation and explain what each answer will change.'

/**
 * Every handed-back native form: the question text it carries is the
 * registered one, so a consequence written into it makes a different question.
 */
const CONSEQUENCES_IN_MESSAGE = 'Keep its text exactly as returned: what each answer will make you do goes in your message, never in the form.'

const CODEX_OPEN_FORM_INSTRUCTION = `Open the handed-back card unchanged after saying what each answer will make you do. ${CONSEQUENCES_IN_MESSAGE} It is your question in the conversation; never also ask it in prose. Notifai records a terminal answer itself; acknowledge a device answer with the command it carries.`

/**
 * The instruction for a Codex card offered before this owner has proved the
 * card tool is available (`optional_form`). Opening it presents the registered
 * question; without the tool, the conversation shows it once.
 */
export const CODEX_OPTIONAL_FORM_INSTRUCTION = 'If `request_user_input_async` is one of your tools, say what each answer will make you do, then open it with optional_form.input in this turn: it presents this registered question. ' +
  `${CONSEQUENCES_IN_MESSAGE} Otherwise show the question once as ordinary conversation text and explain what each answer will change. Either way, open no other question form for it.`

/**
 * A Codex subagent asks on its root's behalf (`codex-subagent.ts`): the
 * question is the root's and its answer wakes the root, never the subagent.
 * So the subagent never asks it in its own conversation and never waits for
 * it; it hands the question to its parent and ends its turn. Plain `ask`,
 * `ask --wait` and a duplicate all say the same.
 */
const WORKER_ASK = 'You are a subagent: this question belongs to the root Agent Session that started you, and its answer arrives there, never to you. Do not ask it in your own conversation or wait for it. Tell your parent the question id, what each answer will change, and that your assignment is waiting on it, not done; then end your turn.'

const WORKER_KEEP_ROOT_OPEN = 'The root Agent Session must stay open while the question waits: closing, clearing or switching it ends the question, so never suggest that.'

const WORKER_ON_ANSWER = 'The root Agent Session receives the answer with your question and identity, acknowledges it, and passes it back to you if you can still take messages, so you finish the work; otherwise it does that work itself.'

function workerAnsweredOutside(questionId: string): string {
  return `If the User answers ${ANSWERED_ANOTHER_WAY} or ${STOPS_BEING_RELEVANT}, the root closes it with \`notifai close ${questionId}\`; include that in your report.`
}

/** The `next` block a subagent asking on its root's behalf gets, whatever else happened. */
function workerNext(questionId: string, nextStep?: string) {
  return {
    end_turn: true,
    in_this_turn: nextStep === undefined ? WORKER_ASK : `${WORKER_ASK} ${nextStep}`,
    route_neutral: ROUTE_NEUTRAL,
    keep_session_open: WORKER_KEEP_ROOT_OPEN,
    on_answer: WORKER_ON_ANSWER,
    answered_outside_notifai: workerAnsweredOutside(questionId),
  }
}

/** The human form of `workerNext`. */
function printWorkerNext(deps: CommandDeps, built: BuiltQuestions, questionId: string): void {
  deps.io.out(WORKER_KEEP_ROOT_OPEN)
  deps.io.out(WORKER_ASK)
  deps.io.out(`Tell your parent the question id (${questionId}) and what each answer will change:`)
  for (const [index, entry] of built.questions.entries()) {
    const questionPrefix = built.questions.length > 1 ? `Question ${index + 1}, ` : ''
    if (entry.choices !== undefined) {
      for (const choice of entry.choices) {
        deps.io.out(`- ${questionPrefix}If the answer is ${JSON.stringify(choice.label)}: the work it means.`)
      }
      deps.io.out(`- ${questionPrefix}For an unexpected typed answer: how it will decide the work.`)
    } else {
      deps.io.out(`- ${questionPrefix}For the free-text answer: how its content will decide the work.`)
    }
  }
  deps.io.out(WORKER_ON_ANSWER)
  deps.io.out(workerAnsweredOutside(questionId))
}

/** The human output's last line, after the commitments it asks for. */
const END_TURN_HUMAN = 'Then end your turn: the answer arrives as your next message.'

/** The picker wait: Claude Code's own form asks the registered question and returns its answer. */
const OPEN_FORM = `Say what each answer will make you do, then open ${CLAUDE_QUESTION_TOOL} with open_form.input unchanged, in this turn. ${CONSEQUENCES_IN_MESSAGE} It is your question in the conversation: never also ask it in prose.`

const OPEN_FORM_HUMAN = `Then open ${CLAUDE_QUESTION_TOOL} with this input unchanged, in this turn. ${CONSEQUENCES_IN_MESSAGE} It is your question in the conversation: never also ask it in prose.`

const OPEN_FORM_UNAVAILABLE = `If ${CLAUDE_QUESTION_TOOL} is unavailable, end your turn instead: the answer arrives as your next message.`

/** An explicit Projectless ask can run here, but native forms still follow the cwd Project. */
function formsDisabledInProject(deps: CommandDeps, sessionId: string): boolean {
  const config = loadConfig({ cwd: deps.cwd, env: deps.env, sessionId })
  return projectDisabled(projectBinding(deps.cwd, deps.env, config.project.value))
}

/**
 * The picker `ask --wait` hands back on Claude Code, recorded as this turn's
 * hand-back, or null where the picker cannot carry the question and the agent
 * ends its turn instead. Without the picker hooks (an installation from before
 * they were installed on Windows) a device answer could never return through
 * the picker.
 */
function claudeHandBack(
  deps: CommandDeps,
  sessionId: string,
  question: Pick<PendingQuestion, 'question_id' | 'title' | 'headers' | 'questions'>,
): ClaudePickerInput | null {
  if (readSessionState(sessionId, deps.env).harness !== 'claude-code' || formsDisabledInProject(deps, sessionId)) return null
  if (!claudePickerHooksInstalled(deps)) return null
  const input = handBackInput(question)
  if (input === null) return null
  updateSessionState(sessionId, deps.env, (state) => recordHandBack(state, question.question_id!, (deps.now ?? Date.now)()))
  return input
}

/** Whether Claude Code runs both picker handlers: the one that holds the picker and the one that settles it. */
function claudePickerHooksInstalled(deps: CommandDeps): boolean {
  return findInstallations(deps.env, deps.hookAdapterHome, deps.hookPlatform).some((installation) =>
    installation.harness === 'claude-code' && (installation.problems ?? []).length === 0 &&
    (['permission-request', 'post-tool-use'] as const).every((event) => installation.handlers.some((handler) =>
      handlerEvent(handler.command) === event && handler.matcher === CLAUDE_PICKER_MATCHER)))
}

/**
 * The duplicate guard found this question already open in this Agent Session,
 * or answered with the answer not yet handed to the agent: nothing new was
 * registered, and the earlier registration keeps its own Body and images. A
 * duplicate is success, so an agent retrying after a crash is told nothing to
 * fix; it asks in the conversation and carries on, as after any `ask`.
 */
function reportAlreadyOpen(
  deps: CommandDeps,
  sessionId: string,
  built: BuiltQuestions,
  questionId: string,
  json: boolean,
  wait = false,
  worker = false,
): number {
  log(deps).info('ask.registered', { ok: true, session: sessionId, question_id: questionId, linked: true, questions: built.questions.length })
  const open = captureCandidates(readSessionState(sessionId, deps.env)).find((pending) => pending.question_id === questionId)
  const questions = open?.questions ?? built.questions
  const message = worker
    ? `This question is already open in the root Agent Session as ${questionId}: nothing new was registered, and a new Body or images were not applied. Its answer arrives in the root Agent Session, not to you.`
    : `This question is already open in this Agent Session as ${questionId}: nothing new was registered, and a new Body or images were not applied. Its answer comes back into this Agent Session.`
  const handBack = wait && !worker && open !== undefined ? claudeHandBack(deps, sessionId, open) : null
  const cardOffer = wait || worker ? undefined : codexCardOffer(deps, sessionId, questionId)
  const alreadyPresented = !wait && !worker && codexCardAlreadyPresented(deps, sessionId, questionId)
  const inThisTurn = handBack !== null
    ? `${OPEN_FORM} ${OPEN_FORM_UNAVAILABLE}`
    : wait
      ? END_TURN
      : alreadyPresented ? ALREADY_PRESENTED
        : cardOffer !== undefined
          ? cardOffer.when === 'tool_available' ? CODEX_OPTIONAL_FORM_INSTRUCTION : CODEX_OPEN_FORM_INSTRUCTION
          : readSessionState(sessionId, deps.env).harness === 'codex'
            ? `${CODEX_ASK_IN_CONVERSATION} ${KEEP_WORKING}`
            : `${SHOW_ONCE} ${KEEP_WORKING}`
  const answeredOutside = closeIt(questionId)
  if (json) {
    deps.io.out(JSON.stringify({
      registered: false,
      already_open: { question_id: questionId },
      question_id: questionId,
      message,
      questions: questions.map((entry) => ({
        id: entry.id,
        text: entry.text,
        ...(entry.choices === undefined ? {} : { choices: entry.choices }),
        ...(entry.multi === true ? { multi: true } : {}),
      })),
      ...(handBack === null ? {} : { open_form: { tool: CLAUDE_QUESTION_TOOL, input: handBack } }),
      ...(cardOffer === undefined ? {} : cardOffer.when === 'tool_available'
        ? { optional_form: cardOffer } : { open_form: cardOffer }),
      status: `notifai status ${questionId}`,
      close: `notifai close ${questionId}`,
      next: worker ? workerNext(questionId) : {
        end_turn: wait && handBack === null,
        in_this_turn: inThisTurn,
        route_neutral: ROUTE_NEUTRAL,
        keep_session_open: KEEP_SESSION_OPEN,
        on_answer: ON_ANSWER,
        ...(handBack === null ? { answered_outside_notifai: answeredOutside } : {}),
      },
    }, null, 2))
    return EXIT.ok
  }
  deps.io.out(message)
  if (worker) {
    deps.io.out(`Inspect \`notifai status ${questionId}\` for submission evidence; never register a replacement to check this question.`)
    printWorkerNext(deps, built, questionId)
    return EXIT.ok
  }
  if (handBack !== null) {
    deps.io.out(`Inspect \`notifai status ${questionId}\` for submission evidence; never register a replacement to check this question.`)
    deps.io.out(KEEP_SESSION_OPEN)
    deps.io.out(`Say what each answer will make you do. ${OPEN_FORM_HUMAN}`)
    deps.io.out(JSON.stringify(handBack))
    deps.io.out(OPEN_FORM_UNAVAILABLE)
    return EXIT.ok
  }
  deps.io.out(`${inThisTurn} Inspect \`notifai status ${questionId}\` for submission evidence; never register a replacement to check this question.`)
  deps.io.out(KEEP_SESSION_OPEN)
  deps.io.out(answeredOutside)
  if (cardOffer !== undefined) {
    deps.io.out(cardOffer.when === 'tool_available'
      ? CODEX_OPTIONAL_FORM_INSTRUCTION.replace('optional_form.input', 'this input')
      : CODEX_OPEN_FORM_INSTRUCTION)
    deps.io.out(JSON.stringify(cardOffer.input))
  }
  return EXIT.ok
}

function persistRegisteredQuestion(
  deps: CommandDeps,
  sessionId: string,
  built: BuiltQuestions,
  draft: NotificationDraftT,
  service: ServiceIdentity,
  json = false,
  wait = false,
  nativeAdmission?: NativeQuestionAdmission,
  ownerKey?: string,
  worker = false,
  asker?: QuestionAsker,
  ownerHost?: ProcessIdentity,
): number {
  let registered: RegisteredQuestion
  const credential = deps.store.load()
  if (credential === null || credential.machineId !== service.machine_id || credential.baseUrl !== service.base_url) {
    return askFailure(deps, { json }, 'auth_required', 'credential',
      'The Approved Machine changed before question registration completed.',
      'retry the same ask from the intended signed-in machine', EXIT.auth)
  }
  try {
    registered = registerQuestion(
      sessionId,
      deps.env,
      {
        question: built.questions[0]!.text,
        title: draft.presentation.title,
        ...(built.headers !== undefined ? { headers: built.headers } : {}),
        summary: draft.presentation.summary,
        service_identity: service,
        questions: built.questions,
        ...(draft.presentation.body !== undefined ? { body: draft.presentation.body } : {}),
        ...(draft.project !== undefined ? { project: draft.project } : {}),
        ...(draft.source !== undefined ? { source: draft.source } : {}),
        ...(draft.presentation.media !== undefined ? { media: draft.presentation.media } : {}),
        ...(asker === undefined ? {} : { asked_by: asker }),
        ...(built.resumes === undefined ? {} : { resumes: built.resumes }),
      },
      (deps.now ?? Date.now)(),
      nativeAdmission,
      { ...(ownerKey === undefined ? {} : { owner_key: ownerKey }), ...(ownerHost === undefined ? {} : { owner_host: ownerHost }),
        machineStillMatches: () => {
        const current = deps.store.load()
        return current !== null && current.machineId === service.machine_id && current.baseUrl === service.base_url
      } },
    )
  } catch (err) {
    if (err instanceof QuestionRegistrationChanged) {
      return askFailure(deps, { json }, err.reason === 'credential' ? 'auth_required' : 'session_changed',
        err.reason === 'credential' ? 'credential' : 'question_registration', err.message,
        'retry the same ask from the current Agent Session and intended signed-in machine',
        err.reason === 'credential' ? EXIT.auth : EXIT.failed)
    }
    return askFailure(
      deps,
      { json },
      'registration_failed',
      'question_registration',
      `Could not register the question: ${err instanceof Error ? err.message : String(err)}`,
      'retire an older pending question if the limit was reached, then retry the same ask',
      EXIT.failed,
    )
  }
  if (!registered.registered) return reportAlreadyOpen(deps, sessionId, built, registered.question_id, json, wait, worker)
  const questionId = registered.question_id
  log(deps).info('ask.registered', {
    ok: true,
    session: sessionId,
    question_id: questionId,
    questions: built.questions.length,
    text_chars: built.questions[0]!.text.length,
    choices: built.questions[0]!.choices?.length ?? 0,
    media: draft.presentation.media?.length ?? 0,
  })
  const harness = readSessionState(sessionId, deps.env).harness
  let submission: 'scheduled' | 'launch-failed' = 'scheduled'
  try {
    if (harness === undefined) throw new Error('The admitted Agent Session lost its harness identity')
    ;(deps.spawnQuestionSettlement ?? spawnQuestionSettlement)({
      envelope: { session_id: sessionId, cwd: deps.cwd }, harness, purpose: 'submission',
    })
  } catch (err) {
    submission = 'launch-failed'
    log(deps).error('cli.error', { kind: 'question_submission_launch', session: sessionId, question_id: questionId, outcome: submission,
      message: err instanceof Error ? err.message : String(err) })
  }
  const nextStep = submission === 'scheduled'
    ? wait || worker
      ? 'Background submission is scheduled; this does not confirm submission or delivery, so check status before reporting either.'
      : 'Background submission is scheduled; this does not confirm submission or delivery, so check status before reporting either. Continue independent work: the answer comes back into this Agent Session.'
    : 'Background startup failed. Keep this registration; ordinary lifecycle hooks can recover it. Inspect status before relying on submission.'
  const native = readSessionState(sessionId, deps.env).codex_question_bindings?.find(binding =>
    binding.question_id === questionId && binding.card_handback === true && binding.ordinary_only !== true &&
    binding.owner_key === readSessionIncarnation(sessionId, deps.env)?.key)
  const cardOffer = codexCardOffer(deps, sessionId, questionId)
  const openForm = cardOffer?.when === undefined ? cardOffer : undefined
  const optionalForm = cardOffer?.when === 'tool_available' ? cardOffer : undefined
  const handBack = wait && !worker
    ? claudeHandBack(deps, sessionId, {
      question_id: questionId, title: draft.presentation.title, questions: built.questions,
      ...(built.headers !== undefined ? { headers: built.headers } : {}),
    })
    : null
  // The block below is the densest guidance this CLI prints, and until now it
  // was prose only: an agent could not read back the choice ids it must branch
  // on without asking the server for them. The JSON form carries the same
  // obligation as data.
  if (json) {
    deps.io.out(
      JSON.stringify(
        {
          registered: true,
          question_id: questionId,
          state: 'local',
          submitted: false,
          submission,
          request_id: null,
          provider_acceptance: 'not_available',
          questions: built.questions.map((entry) => ({
            id: entry.id,
            text: entry.text,
            ...(entry.choices === undefined ? {} : { choices: entry.choices }),
            ...(entry.multi === true ? { multi: true } : {}),
          })),
          ...(openForm === undefined ? {} : { open_form: openForm }),
          ...(optionalForm === undefined ? {} : { optional_form: optionalForm }),
          ...(handBack === null ? {} : { open_form: { tool: CLAUDE_QUESTION_TOOL, input: handBack } }),
          status: `notifai status ${questionId}`,
          close: `notifai close ${questionId}`,
          next: worker ? workerNext(questionId, nextStep) : {
            end_turn: wait && handBack === null,
            in_this_turn: handBack !== null
              ? `${OPEN_FORM} ${OPEN_FORM_UNAVAILABLE} ${nextStep}`
              : wait
                ? `${END_TURN} ${nextStep}`
                : `${optionalForm !== undefined ? CODEX_OPTIONAL_FORM_INSTRUCTION : openForm !== undefined ? CODEX_OPEN_FORM_INSTRUCTION : harness === 'codex' ? CODEX_ASK_IN_CONVERSATION : SHOW_ONCE} ${nextStep}`,
            route_neutral: ROUTE_NEUTRAL,
            keep_session_open: KEEP_SESSION_OPEN,
            on_answer: ON_ANSWER,
            ...(handBack !== null ? {} : { answered_outside_notifai: native === undefined
              ? closeIt(questionId)
              : `If the User answers in the card, Notifai records it mechanically. ${closeIt(questionId)}` }),
          },
        },
        null,
        2,
      ),
    )
    return EXIT.ok
  }
  for (const [index, entry] of built.questions.entries()) {
    const prefix = built.questions.length > 1 ? `${index + 1}. ` : ''
    if (entry.choices !== undefined) {
      const kind = entry.multi === true ? 'answers offered (several may be chosen)' : 'answers offered'
      deps.io.out(`${prefix}${entry.text} — ${kind}: ${entry.choices
        .map((choice) => choice.recommended === true ? `${choice.label} (recommended)` : choice.label).join(' / ')}`)
    } else if (built.questions.length > 1) {
      deps.io.out(`${prefix}${entry.text} — free text`)
    }
  }
  deps.io.out(
    built.questions.length > 1
      ? `${built.questions.length} questions registered as one form (${questionId}); background submission is ${submission}. Provider Acceptance is not confirmed yet.`
      : `Question registered (${questionId}); background submission is ${submission}. Provider Acceptance is not confirmed yet.`,
  )
  deps.io.out(
    `${nextStep} Inspect \`notifai status ${questionId}\` for submission evidence; never register a replacement to check this question.`,
  )
  if (worker) {
    printWorkerNext(deps, built, questionId)
    return EXIT.ok
  }
  deps.io.out(KEEP_SESSION_OPEN)
  deps.io.out(handBack !== null
    ? 'Say what each answer will make you do:'
    : wait
      ? 'This question is already registered. Show it once as ordinary conversation text, open no other question form for it, and say what each answer will make you do:'
      : native !== undefined ? 'Before opening the card, explain what each answer will change:'
        : harness === 'codex' ? 'Ask in the conversation and explain what each answer will change:'
          : 'This question is already registered. Show it once as ordinary conversation text, open no other question form for it, and explain what each answer will change:')
  for (const [index, entry] of built.questions.entries()) {
    const questionPrefix = built.questions.length > 1 ? `Question ${index + 1}, ` : ''
    if (entry.choices !== undefined) {
      for (const choice of entry.choices) {
        deps.io.out(
          `- ${questionPrefix}If the answer is ${JSON.stringify(choice.label)}: state the work you will do yourself.`,
        )
      }
      deps.io.out(
        `- ${questionPrefix}For an unexpected typed answer: state how it determines the unblocked work you do yourself before reporting.`,
      )
    } else {
      deps.io.out(
        `- ${questionPrefix}For the free-text answer: state how its content determines the unblocked work you do yourself before reporting.`,
      )
    }
  }
  deps.io.out(
    'The answer comes back to this Agent Session. Do the work it unblocks here before reporting; reporting the answer is not that work. Do not ask the user to confirm again.',
  )
  deps.io.out(
    'A Notifai answer cannot answer a harness permission prompt; leave those to the harness and user.',
  )
  if (handBack !== null) {
    deps.io.out(OPEN_FORM_HUMAN)
    deps.io.out(JSON.stringify(handBack))
    deps.io.out(OPEN_FORM_UNAVAILABLE)
    return EXIT.ok
  }
  if (wait) {
    deps.io.out(closeIt(questionId))
    deps.io.out(END_TURN_HUMAN)
    return EXIT.ok
  }
  if (cardOffer !== undefined) {
    deps.io.out(optionalForm === undefined ? CODEX_OPEN_FORM_INSTRUCTION : CODEX_OPTIONAL_FORM_INSTRUCTION.replace('optional_form.input', 'this input'))
    deps.io.out(optionalForm === undefined ? `Open ${cardOffer.tool} with this input:` : 'If request_user_input_async is one of your tools, open it with this input:')
    deps.io.out(JSON.stringify(cardOffer.input))
  } else {
    deps.io.out(closeIt(questionId))
  }
  return EXIT.ok
}

async function uploadAskMedia(
  deps: CommandDeps,
  config: CliConfig,
  sessionId: string,
  built: BuiltQuestions,
  flags: AskFlags,
  invocation: DraftInvocation,
  service: ServiceIdentity,
  rootKey?: string,
  asker?: QuestionAsker,
  rootHost?: ProcessIdentity,
): Promise<number> {
  const authed = authedClient(deps, config)
  if (!authed) {
    return askFailure(
      deps,
      flags,
      'auth_required',
      'credential',
      'Question routing is not paired on this machine.',
      'run `notifai init --json`',
      EXIT.auth,
    )
  }
  if (authed.service.base_url !== service.base_url || authed.service.machine_id !== service.machine_id) {
    return askFailure(deps, flags, 'machine_changed', 'credential',
      'The Approved Machine changed before the question media upload started.',
      'retry the same ask from the intended signed-in machine', EXIT.auth)
  }
  const mediaIds: string[] = []
  for (const [index, image] of mediaSources(flags).entries()) {
    const video = index >= (flags.image?.length ?? 0)
    if (!video && image.startsWith('med_')) {
      mediaIds.push(image)
      continue
    }
    const uploaded = await uploadImage(deps, authed.client, image, config.media_origins.value, video)
    if (!uploaded.ok) {
      if (uploaded.error !== null) deps.io.err(uploaded.error)
      return askFailure(
        deps,
        flags,
        'media_upload_failed',
        'media',
        uploaded.error ?? 'The image upload failed.',
        'fix the reported image or network problem, then retry the same ask',
        uploaded.exit,
      )
    }
    mediaIds.push(uploaded.mediaId)
  }
  const ready = buildAskDraft(config, built, flags, invocation, mediaIds, undefined, deps.env)
  if (!ready.ok) {
    return askFailure(deps, flags, ready.code ?? 'invalid_draft', 'draft', ready.error, ready.remedy ?? 'fix the reported field and retry')
  }
  return recordRegisteredQuestion(deps, sessionId, built, ready.draft, service, flags.json === true, flags.wait === true, rootKey, asker, rootHost)
}

/**
 * Registers and starts submission immediately, without waiting for turn end.
 * The exact harness keeps ownership of answer delivery while work continues.
 */
export function askCommand(
  deps: CommandDeps,
  question: string | undefined,
  flags: AskFlags,
): number | Promise<number> {
  const naming: { nudge: Promise<string | null> | null } = { nudge: null }
  const result = askCommandOutcome(deps, question, flags, naming)
  if (naming.nudge === null) return result
  // Advice about the Project follows the ask's own outcome, never precedes it.
  const nudge = naming.nudge
  return Promise.resolve(result).then(async (code) => {
    const text = await nudge
    if (text !== null) deps.io.err(text)
    return code
  })
}

function askCommandOutcome(
  deps: CommandDeps,
  question: string | undefined,
  flags: AskFlags,
  naming: { nudge: Promise<string | null> | null },
): number | Promise<number> {
  if (rejectExcludedWorkspace(deps, flags.json)) return EXIT.usage
  // Validate before route discovery. A malformed question belongs to the
  // caller and should not be hidden behind whichever harness setup issue
  // happens to exist on this machine.
  const escapedBody = rejectAccidentalEscapedNewlines(flags.body, flags.literalBackslashN)
  if (escapedBody !== null) {
    return askFailure(deps, flags, 'invalid_input', 'body', escapedBody, 'fix the body and retry')
  }
  if (flags.projectless === true && flags.project !== undefined) {
    return askFailure(deps, flags, 'invalid_input', 'project', 'Choose either --project or --projectless, not both.', 'pass one Project selection and retry')
  }
  const built = buildQuestions(flags, question)
  if (!built.ok) {
    return askFailure(deps, flags, 'invalid_input', 'questions', built.error, 'fix the question input and retry')
  }
  if (flags.resumes !== undefined) {
    if (flags.resumes.trim() === '' || flags.resumes.length > 2000) return askFailure(deps, flags, 'invalid_input', 'resumes', '--resumes must name the work in 1-2000 characters.', 'name the work this Agent Session will do')
    built.resumes = flags.resumes.trim()
  }
  for (const note of built.notes ?? []) deps.io.err(note)
  const mediaInputError = validateMediaInputs(flags.image, flags.imageAlt, flags.compare, flags.video)
  if (mediaInputError !== null) {
    return askFailure(deps, flags, 'invalid_input', 'media', mediaInputError, 'fix the media flags and retry')
  }
  let explicitUseConfig: CliConfig
  try {
    explicitUseConfig = loadConfig({ cwd: deps.cwd, env: deps.env })
  } catch (err) {
    return askFailure(deps, flags, 'config_invalid', 'configuration', `Question routing configuration is invalid: ${String(err)}`, 'fix the reported Notifai configuration and retry')
  }
  const explicitProject = flags.project ?? explicitUseConfig.project.value ?? inferredProjectName(deps.cwd, deps.env)
  const explicitBinding = explicitProject === null ? null : projectBinding(deps.cwd, deps.env, explicitProject)
  let projectToName: string | null = null
  if (explicitBinding !== null) {
    let decision: 'enabled' | 'disabled'
    let firstEnable = false
    try {
      if (flags.projectless === true) {
        decision = projectDisabled(explicitBinding) ? 'disabled' : 'enabled'
      } else {
        const noted = enableProjectNoting(explicitBinding)
        decision = noted.decision
        firstEnable = noted.first
      }
    } catch (err) {
      return askFailure(
        deps,
        flags,
        'project_enablement_failed',
        'project_enablement',
        `Project Enablement could not be saved: ${String(err)}`,
        'check filesystem permissions or sandbox access for the Notifai state directory, then retry the same ask',
        EXIT.failed,
      )
    }
    if (decision === 'disabled') {
      return askFailure(
        deps,
        flags,
        'project_disabled',
        'project_enablement',
        `Notifai is disabled for Project "${explicitBinding.project}": nothing from it reaches the User's devices. Nothing was registered.`,
        'if the User asked for Notifai here, run `notifai project enable`, then ask again; otherwise ask in the conversation, as you would without Notifai',
      )
    }
    if (firstEnable) projectToName = explicitBinding.project
  }
  const credential = deps.store.load()
  if (credential === null) {
    return askFailure(
      deps,
      flags,
      'auth_required',
      'credential',
      'Question routing is not paired on this machine.',
      'run `notifai init --json`',
      EXIT.auth,
    )
  }
  if (projectToName !== null) {
    const authed = authedClient(deps, explicitUseConfig)
    naming.nudge = projectNameNudgeUnlessNamed(authed === null ? null : (project) => authed.client.registerProject(project), projectToName)
  }
  // An agent calling this gets no hook payload. Harness-native environment
  // markers identify the active owner, while UserPromptSubmit adds the hook's
  // canonical id to the directory's concurrent-session index.
  const now = (deps.now ?? Date.now)()
  const { active, contested } = resolveAskingHarness(deps.env, deps.cwd, now, deps.hookPlatform ?? process.platform)
  // Where no later answer can come back (no harness, conflicting markers,
  // Cursor, OpenCode, OpenClaw off macOS, Hermes off its classic CLI), plain
  // `ask` is refused and `ask --wait` holds in this command; an OpenCode root
  // session's `ask --wait` hands back its `question` form instead.
  // Questions off keeps every route off the devices first.
  if (explicitUseConfig.ask_notifications.value) {
    const currency = currentCommandGuidance(deps, flags.guidanceToken)
    if (currency !== null) {
      if (flags.json) deps.io.out(JSON.stringify({ ok: false, registered: false, ...currency }))
      else deps.io.err(`${currency.message}\n${currency.guidance}\n${currency.remedy}`)
      return EXIT.usage
    }
  }
  const held = heldWaitRoute(active, contested, deps.hookPlatform ?? process.platform)
  if (held !== null) {
    if (!explicitUseConfig.ask_notifications.value) return questionsOff(deps, flags)
    if (flags.wait !== true) {
      return askFailure(
        deps, flags, held.code, held.checkId,
        `${held.reason.trim().replace(/[.!?]$/, '')}. Nothing was registered.`,
        answerCannotReturnRemedy(held),
        EXIT.usage,
        { reason: 'answer_cannot_return' },
      )
    }
    const waitInput = { question, built, flags, config: explicitUseConfig, route: held }
    return opencodeHandBack(deps, waitInput) ?? heldAskWait(deps, waitInput)
  }
  // From here the harness has a return path. Its routing must be ready, for
  // `ask` and `ask --wait` alike: a wait is never a way round admission.
  const sessionId = active!.sessionId!
  {
    const installations = findInstallations(deps.env, deps.hookAdapterHome, deps.hookPlatform)
    const activeInstalled = installations.some(
      (installation) => installation.harness === active!.harness,
    )
    if (!activeInstalled) {
      return askFailure(
        deps,
        flags,
        'hooks_not_installed',
        'hook_installation',
        `Notifai ${active!.label} hooks are not installed in this active harness home.`,
        `run \`notifai init --json\` from this ${active!.label} session`,
      )
    }
    const matchingInstallations = installations.filter(
      (installation) => installation.harness === active!.harness,
    )
    if (matchingInstallations.some(hasRetiredClaudeStop)) {
      try { removeRetiredClaudeStop(deps.env, deps.hookAdapterHome, deps.hookPlatform) }
      catch { /* Doctor and update can retry. Registration does not depend on cleanup. */ }
    }
    const trustFindings = active!.harness === 'codex'
      ? codexRoutingTrustFindings(matchingInstallations, deps.env)
      : []
    const trustProblems = summarizeCodexTrustFindings(trustFindings)
    if (trustProblems.length > 0) {
      return askFailure(
        deps,
        flags,
        'codex_hook_approval_required',
        'hook_trust',
        `Question routing is not ready: ${trustProblems.join('; ')}. This question was not registered. Neither \`notifai ask\` nor \`notifai ask --wait\` works until the User approves the hooks.`,
        'ask this question in the conversation instead and carry on; never wait for the approval. End your reply with the line for the User (`user_action.message`), as written',
        EXIT.usage,
        { user_action: codexHookApprovalUserAction(deps.env, { off: trustFindings.some((finding) => finding.state === 'disabled') }) },
      )
    }
    const routeProblems = activeQuestionRouteProblems(deps, active!, installations)
    if (routeProblems.includes(CODEX_STOP_DEFINITION_NOT_SINGULAR_PROBLEM)) {
      return askFailure(
        deps,
        flags,
        'codex_stop_definition_invalid',
        'hook_installation',
        `Question routing is not ready: ${CODEX_STOP_DEFINITION_NOT_SINGULAR_PROBLEM}. This question was not registered.`,
        'run `notifai hooks install --harness codex`, then re-run `notifai doctor`',
      )
    }
    if (routeProblems.includes(CODEX_STALE_STOP_DEFINITION_PROBLEM)) {
      return askFailure(
        deps,
        flags,
        'codex_fresh_session_required',
        'stop_hook',
        `Question routing is not ready: ${CODEX_STALE_STOP_DEFINITION_PROBLEM}. This question was not registered.`,
        'start one fresh Codex session, send one prompt in it, then retry the same ask with the original question and every flag',
        EXIT.usage,
        { user_action: CODEX_FRESH_SESSION_USER_ACTION },
      )
    }
    if (routeProblems.length > 0) {
      return askFailure(
        deps,
        flags,
        'question_routing_unavailable',
        'hook_contract',
        `Question routing is not ready: ${routeProblems.join('; ')}. Nothing was registered.`,
        'run `notifai init --json` and follow its question-routing remedy',
        EXIT.usage,
        { reason: 'routing_not_ready' },
      )
    }
    const state = readSessionState(sessionId, deps.env)
    if (active!.harness === 'openclaw' &&
        activeOpenclawGeneration(sessionId, deps.env) === null) {
      return askFailure(
        deps, flags, 'openclaw_generation_stale', 'exact_session',
        'This OpenClaw tool subprocess cannot prove the current Gateway session generation.',
        'run the same notifai ask from a current OpenClaw turn after the Notifai plugin has recorded it; if it is refused again, ask in the conversation',
      )
    }
    if (active!.harness === 'openclaw' && !openclawGatewayReady(deps.env)) {
      return askFailure(
        deps, flags, 'openclaw_gateway_unready', 'hook_contract',
        'The local OpenClaw Gateway service has not proved a matching CLI, a live process and the installed Notifai plugin generation.',
        'apply the installed plugin with `openclaw plugins reload notifai` (or start the Gateway), then run `notifai doctor`',
      )
    }
    if (state.harness !== active!.harness ||
        (active!.harness !== 'hermes' && state.last_prompt_at === undefined)) {
      // A Codex or Antigravity subagent asks for its root (`codex-subagent.ts`,
      // `antigravity-subagent.ts`). Where that root is not live and activated
      // below this shell, or the process tree cannot be read, it stays
      // refused; it cannot send a prompt of its own, so its parent asks instead.
      if ((active!.harness === 'codex' && codexSubagentShell(deps.env)) ||
          (active!.harness === 'antigravity' && antigravitySubagentShell(deps.env))) {
        return askFailure(
          deps,
          flags,
          'session_not_activated',
          'user_prompt_submit',
          `This ${active!.label} subagent cannot ask the User: Notifai cannot place it inside a live, activated Agent Session that started it.`,
          'give the question to your parent agent, which can ask it',
        )
      }
      return askFailure(
        deps,
        flags,
        'session_not_activated',
        'user_prompt_submit',
        `This exact ${active!.label} Agent Session has not activated question routing. Nothing was registered.`,
        active!.harness === 'hermes'
          ? 'ask in the conversation: this Hermes session has no active classic CLI plugin writer; a background review cannot be activated by another prompt'
          : `send one prompt in this ${active!.label} session, then retry the same notifai ask${flags.wait === true ? ' --wait' : ''} with the original question and every flag; if this harness cannot run that prompt hook, ask in the conversation`,
      )
    }
    if (active!.harness === 'hermes' &&
        !hermesQuestionRouteReady(sessionId, deps.env, now)) {
      return askFailure(
        deps, flags, 'question_routing_unavailable', 'plugin_writer',
        'This exact Hermes classic CLI session has no current attending plugin writer.',
        'ask in the conversation here; in an interactive Hermes classic CLI, enable the Notifai plugin in a fresh session, then retry the same ask with its original question and every flag, including --wait if used',
      )
    }
  }
  let routingConfig: CliConfig
  try {
    routingConfig = loadConfig({ cwd: deps.cwd, env: deps.env, sessionId })
  } catch (err) {
    return askFailure(
      deps,
      flags,
      'config_invalid',
      'configuration',
      `Question routing configuration is invalid: ${String(err)}`,
      'fix the reported Notifai configuration and retry',
    )
  }
  if (!routingConfig.ask_notifications.value) return questionsOff(deps, flags)
  const source = resolveDraftInvocation(deps, flags, active!)
  if (!source.ok) {
    return askFailure(
      deps,
      flags,
      'invalid_source',
      'source_context',
      source.error,
      /session-name store|session's name/u.test(source.error)
        ? 'inspect the named session-name store, isolate or remove the invalid record, and retry'
        : 'remove the conflicting source override and retry',
    )
  }
  if (source.invocation.source?.session_id !== sessionId) {
    return askFailure(
      deps,
      flags,
      'session_identity_mismatch',
      'exact_session',
      `The inferred session does not match the exact active ${active!.label} session.`,
      'remove NOTIFAI_SESSION_ID and retry from the exact active session',
    )
  }

  // Placeholders let every body, source, project, media, and payload limit fail
  // before an upload starts. The real ids replace them only after this passes.
  const placeholders = mediaSources(flags).map((_, index) => `med_pending_${index + 1}`)
  const preflight = buildAskDraft(routingConfig, built, flags, source.invocation, placeholders, undefined, deps.env)
  if (!preflight.ok) {
    return askFailure(deps, flags, preflight.code ?? 'invalid_draft', 'draft', preflight.error, preflight.remedy ?? 'fix the reported field and retry')
  }
  // The duplicate guard runs before any upload, so a repeat of an open question
  // costs no media round trip; registration repeats it under the session lock.
  const open = findOpenEqualQuestion(readSessionState(sessionId, deps.env), built.questions)
  const rootKey = active!.harness === 'codex' || active!.harness === 'antigravity' ? active!.rootKey : undefined
  const rootHost = rootKey === undefined ? undefined : active!.rootHost
  // A subagent asks for its root Agent Session; the root is told which one
  // asked when the answer arrives (`claude-subagent.ts`, `codex-subagent.ts`).
  const asker = askingSubagent(deps, active!.harness, sessionId, rootKey, built)
  if (open !== undefined) {
    return reportAlreadyOpen(deps, sessionId, built, open.question_id!, flags.json === true, flags.wait === true,
      rootKey !== undefined || asker !== undefined)
  }
  if (placeholders.length > 0) {
    return uploadAskMedia(
      deps,
      routingConfig,
      sessionId,
      built,
      flags,
      source.invocation,
      { base_url: credential.baseUrl, machine_id: credential.machineId },
      rootKey,
      asker,
      rootHost,
    )
  }
  return recordRegisteredQuestion(deps, sessionId, built, preflight.draft,
    { base_url: credential.baseUrl, machine_id: credential.machineId }, flags.json === true, flags.wait === true, rootKey, asker, rootHost)
}

/** The subagent asking for this root Agent Session, when the harness's own records name it. */
function askingSubagent(deps: CommandDeps, harness: string, sessionId: string, rootKey: string | undefined,
  built: BuiltQuestions): QuestionAsker | undefined {
  if (rootKey !== undefined) {
    const thread = harness === 'antigravity' ? antigravitySubagentConversation(deps.env) : deps.env['CODEX_THREAD_ID']
    return thread === undefined || thread === '' ? undefined : { agent_id: thread.slice(0, 64) }
  }
  if (harness !== 'claude-code') return undefined
  try {
    return claudeAskingSubagent(sessionId, deps.env, built.questions.map((question) => question.text))
  } catch {
    // Naming the asker is an enrichment; the question is the root's either way.
    return undefined
  }
}
