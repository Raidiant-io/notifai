import { codexHooksSendNotice } from './commands-hook-diagnostics.js'
import {
  CAPABILITIES_V1,
  REPLY_MAX_WINDOW_SECONDS,
  validateDraft,
  type CapabilityDocument,
  type EvidenceSnapshot,
  type ListRepliesResponse,
  type NotificationDraftT,
  type ReplyView,
  type SubmissionReceipt,
} from '@raidiant/notifai-protocol'
import { currentCommandGuidance } from './command-guidance.js'
import { rejectExcludedWorkspace } from './workspace-eligibility.js'
import { quoted, TRANSPORT_LIMIT } from './injection-render.js'
import { ApiCallError, NetworkError, isRetryableReplyPollError, type ApiClient } from './client.js'
import type { FlagOverrides, loadConfig } from './config.js'
import { MIN_REPLY_WINDOW_SECONDS } from './hook-lifecycle.js'
import { inspectQuestionState, type QuestionStateView } from './hook-question-state.js'
import { selectedForClaimedDelivery } from './hook-question-retirement.js'
import { readSessionState, recordSessionNotified } from './hook-session-state.js'
import { questionsAwaitingAnswer } from './native-answer-operation.js'
import { enableProjectNoting, inferredProjectName, projectBinding, projectDisabled, projectNameNudge, projectNameNudgeUnlessNamed } from './project-enablement.js'
import {
  buildDraft,
  contentLengthNotes,
  formatReceipt,
  receiptExitCode,
  rejectAccidentalEscapedNewlines,
  mediaSources,
  validateMediaInputs,
  type SendFlags,
} from './send.js'
import { recordObservedDeliveryProof } from './commands-setup-proof.js'
import {
  EXIT,
  authedClient,
  loadLoggedConfig,
  log,
  reportError,
  type CommandDeps,
} from './commands-core.js'
import { sourceContextHarnessSession } from './commands-harness-context.js'
import { resolveCommandSession } from './command-session.js'
import {
  activeOpenclawGeneration,
  openclawOwnsReply,
  recordOpenclawForegroundReply,
} from './openclaw-session-access.js'
import { currentProcessIdentity } from './process-identity.js'
import { readDeliveryJournal, recordUnclaimedHandOffs } from './session-delivery.js'
import {
  beginSendAttempt,
  semanticMediaIds,
  sendDraftFingerprint,
  settleSendAttempt,
} from './send-attempts.js'
import {
  acknowledgementCommand,
  printAcknowledgementStatus,
  resolveDraftInvocation,
  uploadImage,
  waitForReply,
} from './commands-send-support.js'

// ---------------------------------------------------------------------------
// send / status
// ---------------------------------------------------------------------------

/**
 * Servers from before Notification Request contract fingerprints already
 * accepted Source Context, but did not persist label provenance. Omitting only
 * those server-only provenance markers preserves their exact label behavior;
 * every other contract difference remains an explicit service-skew failure.
 */
export function draftForServerCapabilities(
  draft: NotificationDraftT,
  capabilities: CapabilityDocument,
): NotificationDraftT {
  const source = draft.source
  const acceptsLegacySource = capabilities.fields.some(
    (field) => field.path === 'source' && field.status === 'supported',
  )
  if (
    capabilities.notification_contract_fingerprint !== undefined ||
    !acceptsLegacySource ||
    source === undefined ||
    (source.session_label_source === undefined &&
      source.session_label_previous_source === undefined)
  ) {
    return draft
  }

  const legacySource = { ...source }
  delete legacySource.session_label_source
  delete legacySource.session_label_previous_source
  return { ...draft, source: legacySource }
}

export const SEND_REPLY_DEPRECATED =
  'notifai: `send --reply` is deprecated and will be removed; ask with `notifai ask --wait`, which waits for the answer the way you would without Notifai.'

export const SEND_WAIT_DEPRECATED =
  'notifai: `send --wait` and `--no-wait` are deprecated and will be removed; use `--delivery-timeout <seconds>`, where 0 returns at acceptance.'

export const REPLIES_WAIT_DEPRECATED =
  'notifai: `replies --wait` is deprecated and will be removed; `notifai replies` reads once, and `notifai ask --wait` waits for an answer.'

type SendCommandFlags = SendFlags & {
  json?: boolean
  /** How long to wait for provider outcomes; 0 returns at acceptance. */
  deliveryTimeout?: number
  replyTimeout?: number
  idempotencyKey?: string
  retry?: boolean
  baseUrl?: string
}

/** Advice a send holds back until its outcome is printed, so a send that went out always says so first. */
interface SendAdvice { notes: string[]; projectToName: string | null; printed: boolean }

export async function sendCommand(deps: CommandDeps, flags: SendCommandFlags): Promise<number> {
  const advice: SendAdvice = { notes: [], projectToName: null, printed: false }
  try {
    return await sendOutcome(deps, flags, advice)
  } finally {
    // A send that stopped early still passes on its advice, after its error.
    if (!advice.printed) {
      for (const note of advice.notes) deps.io.err(note)
      if (advice.projectToName !== null) deps.io.err(projectNameNudge(advice.projectToName))
    }
  }
}

async function sendOutcome(deps: CommandDeps, flags: SendCommandFlags, advice: SendAdvice): Promise<number> {
  const { notes } = advice
  if (rejectExcludedWorkspace(deps, flags.json)) return EXIT.usage
  if (flags.retry === true && flags.idempotencyKey !== undefined) {
    deps.io.err('Pass --retry or --idempotency-key, not both.')
    return EXIT.usage
  }
  // `send --reply` stays for shipped sessions and scripts that still call it,
  // hidden from help and from every guidance text.
  if (flags.reply) deps.io.err(SEND_REPLY_DEPRECATED)
  const hasChoice = Array.isArray(flags.choice)
    ? flags.choice.length > 0
    : flags.choice !== undefined
  if (flags.reply && flags.kind !== undefined && flags.kind !== 'question') {
    deps.io.err(`--kind ${flags.kind} cannot be combined with --reply; a reply request is a question.`)
    return EXIT.usage
  }
  // Kind decides the sound a notification arrives with, so it is asked for at
  // the boundary rather than defaulted silently: an unlabelled send would
  // reach the user as ordinary news whatever actually happened.
  if (!flags.reply && flags.kind === undefined) {
    deps.io.err(
      '--kind is required: say what this notification is. ' +
        'update (news) · done (finished) · failed (terminal failure) · blocked (cannot proceed; no User reply would resume it). ' +
        'A question is `notifai ask`.',
    )
    return EXIT.usage
  }
  if (!flags.reply && flags.kind === 'question') {
    deps.io.err('A notification cannot be answered, so send takes no `--kind question`. Use `notifai ask` for a question the User should answer.')
    return EXIT.usage
  }
  if (
    !flags.reply &&
    (flags.replyTimeout !== undefined || flags.replyWindow !== undefined || hasChoice)
  ) {
    deps.io.err('Use notifai ask for a question, with --choice for its answers; use notifai ask --wait to wait for the answer.')
    return EXIT.usage
  }
  const replyTimeout = flags.replyTimeout ?? 900
  if (flags.reply && !isNonNegativeInteger(replyTimeout)) {
    deps.io.err('--reply-timeout must be a non-negative integer number of seconds.')
    return EXIT.usage
  }
  // Asking while declaring that nothing will wait for the answer. The reply is
  // captured server-side and then unreachable: only a blocking send waits for
  // it, and the hook path drains questions registered by `ask`, never a send's
  // request id. So the user gets a real button, taps it, and nothing happens —
  // worse than a banner that never asked, because it spends their attention
  // and their trust in the channel.
  if (flags.reply && replyTimeout === 0) {
    deps.io.err(
      'A question needs someone to hear the answer, so --reply cannot be combined ' +
        'with --reply-timeout 0.\n' +
        'To ask and continue independent work, use `notifai ask` — Question Routing owns submission and the answer return path.\n' +
        'To announce finished work, drop --reply and its choices.',
    )
    return EXIT.usage
  }
  if (
    flags.reply &&
    flags.replyWindow !== undefined &&
    (!Number.isInteger(flags.replyWindow) ||
      flags.replyWindow < MIN_REPLY_WINDOW_SECONDS ||
      flags.replyWindow > REPLY_MAX_WINDOW_SECONDS)
  ) {
    deps.io.err(
      `--reply-window must be an integer from ${MIN_REPLY_WINDOW_SECONDS} to ${REPLY_MAX_WINDOW_SECONDS} seconds.`,
    )
    return EXIT.usage
  }
  const escapedBody = rejectAccidentalEscapedNewlines(flags.body, flags.literalBackslashN)
  if (escapedBody !== null) {
    deps.io.err(escapedBody)
    return EXIT.usage
  }
  const mediaInputError = validateMediaInputs(flags.image, flags.imageAlt, flags.compare, flags.video)
  if (mediaInputError !== null) {
    deps.io.err(mediaInputError)
    return EXIT.usage
  }
  const config = loadLoggedConfig(deps, {
    cwd: deps.cwd,
    env: deps.env,
    flags: { base_url: flags.baseUrl, wait_seconds: flags.deliveryTimeout } as FlagOverrides,
  })
  if (flags.reply && !config.ask_notifications.value) {
    deps.io.err(
      'question_routing_disabled: The User keeps questions off their devices: "Send questions to my devices" is off ' +
        '(ask_notifications=false). Nothing was sent.\n' +
        'Ask the way you would without Notifai: in the conversation, or in your own question form, which stays in the conversation; ' +
        'change the setting only if the User asks.',
    )
    return EXIT.usage
  }
  const currency = currentCommandGuidance(deps, flags.guidanceToken)
  if (currency !== null) {
    if (flags.json) deps.io.out(JSON.stringify({ ok: false, ...currency }))
    else deps.io.err(`${currency.message}\n${currency.guidance}\n${currency.remedy}`)
    return EXIT.usage
  }
  const noting: CommandDeps = { ...deps, io: Object.create(deps.io, { err: { value: (line: string) => { notes.push(line) } } }) as CommandDeps['io'] }
  const activeSession = sourceContextHarnessSession(deps.env, deps.cwd, (deps.now ?? Date.now)())
  const source = resolveDraftInvocation(
    noting,
    flags,
    activeSession,
  )
  if (!source.ok) {
    deps.io.err(source.error)
    return EXIT.usage
  }
  let semanticImages: string[]
  try {
    semanticImages = semanticMediaIds(flags.image ?? [], deps.cwd, flags.video)
  } catch (err) {
    deps.io.err(`Could not fingerprint an image for safe retry: ${String(err)}`)
    return EXIT.usage
  }
  const semanticBuild = buildDraft(
    config,
    { ...flags, ...(semanticImages.length > 0 ? { image: semanticImages } : {}) },
    source.invocation,
  )
  if (!semanticBuild.ok) {
    deps.io.err(semanticBuild.error)
    return EXIT.usage
  }
  // Omitting request identity never overrides the User's decision for this Project.
  const originProject = semanticBuild.draft.project ?? config.project.value ?? inferredProjectName(deps.cwd, deps.env)
  if (originProject !== null) {
    const binding = projectBinding(deps.cwd, deps.env, originProject)
    const enablement = binding !== null && flags.projectless !== true ? enableProjectNoting(binding) : null
    if (binding !== null && (flags.projectless === true
      ? projectDisabled(binding)
      : enablement?.decision === 'disabled')) {
      deps.io.err(
        `project_disabled: Notifai is disabled for Project "${binding.project}": nothing from it reaches the User's devices. ` +
          'Nothing was sent.\n' +
          'If the User asked for Notifai here, run `notifai project enable`, then run this send again; otherwise do not notify them.',
      )
      return EXIT.usage
    }
    if (binding !== null && enablement?.first === true) advice.projectToName = binding.project
  }
  const authed = authedClient(deps, config)
  if (!authed) return EXIT.auth
  const credential = deps.store.load()!
  const attempt = beginSendAttempt({
    env: deps.env,
    credential,
    fingerprint: sendDraftFingerprint(semanticBuild.draft, credential),
    retry: flags.retry === true,
    ...(flags.idempotencyKey === undefined ? {} : { idempotencyKey: flags.idempotencyKey }),
    now: (deps.now ?? Date.now)(),
  })
  if (!attempt.ok) {
    deps.io.err(`${attempt.code}: ${attempt.message}`)
    return EXIT.usage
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
      settleSendAttempt(deps.env, attempt.attemptId)
      if (uploaded.error !== null) deps.io.err(uploaded.error)
      return uploaded.exit
    }
    mediaIds.push(uploaded.mediaId)
  }
  flags = { ...flags, image: mediaIds }
  const build = buildDraft(config, flags, source.invocation)
  if (!build.ok) {
    settleSendAttempt(deps.env, attempt.attemptId)
    deps.io.err(build.error)
    return EXIT.usage
  }
  const capabilities = CAPABILITIES_V1.describe(build.platform)
  if (!capabilities) {
    settleSendAttempt(deps.env, attempt.attemptId)
    deps.io.err(`No capability contract is available for ${build.platform}.`)
    return EXIT.usage
  }
  const validation = validateDraft(build.draft, capabilities)
  if (!validation.ok) {
    settleSendAttempt(deps.env, attempt.attemptId)
    for (const issue of validation.errors) deps.io.err(`${issue.path}: ${issue.message}`)
    return EXIT.usage
  }
  for (const warning of validation.warnings) {
    notes.push(`Heads up (${warning.path}): ${warning.message}`)
  }
  let serverCapabilities: CapabilityDocument
  try {
    serverCapabilities = await authed.client.capabilities(build.platform)
  } catch (err) {
    settleSendAttempt(deps.env, attempt.attemptId)
    return reportError(deps, err)
  }
  const submissionDraft = draftForServerCapabilities(build.draft, serverCapabilities)
  const foregroundSession = flags.reply && activeSession?.sessionId !== undefined &&
    submissionDraft.source?.session_id === activeSession.sessionId
    ? activeSession.sessionId : null
  const foregroundGeneration = foregroundSession === null ? null
    : activeOpenclawGeneration(foregroundSession, deps.env)
  emitSendWarnings(notes, flags, config)
  if (
    !flags.reply &&
    (flags.title.trim().endsWith('?') || flags.summary.trim().endsWith('?'))
  ) {
    notes.push(
      'Heads up: this notification ends with a question, but it cannot be answered. Use `notifai ask` for a question the User should answer.',
    )
  }
  const waitSeconds = config.wait_seconds.value
  const idempotencyKey = attempt.idempotencyKey
  // Persist the retry identity before entering the ambiguous network boundary.
  // If the process is killed after the server accepts but before a response,
  // this is the only durable way to reconstruct the same Agent Event key.
  log(deps).info('send.attempt', {
    attempt_id: attempt.attemptId,
    idempotency_key: idempotencyKey,
    replay: attempt.replay,
  })
  let receipt: SubmissionReceipt
  const submittedAt = (deps.now ?? Date.now)()
  try {
    receipt = await authed.client.submit(
      { idempotency_key: idempotencyKey, draft: submissionDraft },
      waitSeconds,
    )
  } catch (err) {
    const exit = reportError(deps, err)
    if (exit === EXIT.network) {
      deps.io.err(
        'The server may have accepted this Notification Request before the connection failed. ' +
          'Re-run the exact semantic send with `--retry`; the CLI will reuse its opaque attempt identity.',
      )
    }
    if (err instanceof ApiCallError && err.code === 'no_active_devices') {
      deps.io.err(
        'After setup succeeds, repeat this exact original Notification Request with `--retry`; ' +
          'the setup verification request does not replace this Agent Event.',
      )
    }
    if (!(exit === EXIT.network || (err instanceof ApiCallError && err.code === 'no_active_devices'))) {
      settleSendAttempt(deps.env, attempt.attemptId)
    } else {
      deps.io.err(`Opaque retry attempt: ${attempt.attemptId}. Re-run the exact semantic send with \`--retry\`; do not retry automatically.`)
    }
    return exit
  }
  settleSendAttempt(deps.env, attempt.attemptId)
  if (foregroundSession !== null && foregroundGeneration !== null) {
    let recorded = false
    try {
      recorded = recordOpenclawForegroundReply(
        foregroundSession, receipt.request_id, foregroundGeneration, deps.env,
      )
    } catch (err) {
      deps.io.err(`Could not retain ownership of ${receipt.request_id}: ${String(err)}`)
    }
    if (!recorded) {
      deps.io.err(`The creating OpenClaw generation can no longer own ${receipt.request_id}; inspect the submitted request before acting on a reply.`)
      if (flags.json) deps.io.out(JSON.stringify(unansweredReplyResultJson(receipt, false)))
      return EXIT.failed
    }
  }
  const notifiedSession = submissionDraft.source?.session_id
  if (notifiedSession !== undefined) {
    // Starts attendance: the hub (or, off macOS and Linux, the dormant attendant) begins watching for answers.
    // A send from a Codex thread itself also names where it runs, so the hub can
    // attend it even when Codex never ran its hooks.
    const codexThread = activeSession?.harness === 'codex' && activeSession.sessionId === notifiedSession
      ? { codexHome: nonEmpty(deps.env['CODEX_HOME']), cwd: deps.cwd, originatorOverride: nonEmpty(deps.env['CODEX_INTERNAL_ORIGINATOR_OVERRIDE']) }
      : undefined
    recordSessionNotified(notifiedSession, deps.env, (deps.now ?? Date.now)(), codexThread)
    const hooksNotice = codexThread === undefined ? null : codexHooksSendNotice(deps, notifiedSession)
    if (hooksNotice !== null) notes.push(hooksNotice)
  }
  const receiptExit = receiptExitCode(receipt)
  notes.push(...contentLengthNotes(flags.summary ?? '', flags.body))
  // The single most useful line in the log: it ties the local invocation to
  // the server-side request id, which is what every later question about this
  // notification ("did it arrive?", "which device?") is asked in terms of.
  log(deps).info('send.submitted', {
    request_id: receipt.request_id,
    kind: flags.reply ? 'question' : (flags.kind ?? 'update'),
    title_chars: flags.title.length,
    overall: receipt.overall,
    replayed: receipt.replayed,
    agent_acknowledgement_required: receipt.agent_acknowledgement_required,
    deliveries: receipt.deliveries.length,
    wait_seconds: waitSeconds,
    exit: receiptExit,
  })
  log(deps).info('send.outcome', {
    request_id: receipt.request_id,
    overall: receipt.overall,
    // Per device, because "it said accepted but nothing arrived" is answered
    // by which device reached which state and why the provider said so.
    devices: receipt.deliveries.map((delivery) => ({
      device: delivery.device_name,
      state: delivery.state,
      attempts: delivery.attempts,
      provider_status: delivery.provider_status,
      provider_reason: delivery.provider_reason,
    })),
    ...(receipt.warnings.length > 0 ? { warnings: receipt.warnings } : {}),
  })
  if (receiptExit === EXIT.failed) deps.io.err(`provider_rejected_all: no provider accepted request ${receipt.request_id}; run notifai status ${receipt.request_id} for the rejection reasons.`)
  if (advice.projectToName !== null) {
    const nudge = receiptExit === EXIT.failed ? projectNameNudge(advice.projectToName)
      : await projectNameNudgeUnlessNamed((project) => authed.client.registerProject(project), advice.projectToName)
    if (nudge !== null) notes.push(nudge)
  }
  if (!flags.json) {
    const quietOrdinarySuccess =
      !flags.reply &&
      receipt.overall === 'provider_accepted_all' &&
      receipt.warnings.length === 0
    // An agent reads advice alone as a failure and sends again; the first line settles it.
    if (receiptExit !== EXIT.failed && (!quietOrdinarySuccess || notes.length > 0)) deps.io.out(sentLine(receipt))
    if (!quietOrdinarySuccess) deps.io.out(formatReceipt(receipt))
  }
  for (const note of notes) deps.io.err(note)
  advice.printed = true

  // A zero wait can no longer reach here: --reply guarantees a positive one.
  if (!flags.reply || receiptExit !== EXIT.ok) {
    if (flags.json) {
      deps.io.out(
        flags.reply
          ? JSON.stringify(unansweredReplyResultJson(receipt, false))
          : JSON.stringify(receipt, null, 2),
      )
    }
    return receiptExit
  }

  try {
    const dueAt = replyWindowDue(receipt, submittedAt, submissionDraft.reply?.expires_in_seconds)
    const result = await waitForReply(authed.client, receipt.request_id, {
      timeoutSeconds: replyTimeout,
      afterSeq: 0,
      now: deps.now,
      sleep: deps.sleep,
      ...(Number.isFinite(dueAt) ? { expiresAt: dueAt } : {}),
    })
    let response = result.response
    if (response.replies.length > 0 && !result.degraded) {
      // The poll only says an answer exists. Close under the server's reply
      // fence before exposing an answer to the agent, so a correction racing
      // the close becomes the answer we actually hand off and can edit later.
      try {
        response = await authed.client.closeReplies(receipt.request_id, 'deliver')
      } catch (err) {
        const exit = reportError(deps, err, {
          operation: 'reply_delivery_close',
          request_id: receipt.request_id,
        })
        deps.io.err(
          `Could not confirm the answer handoff for ${receipt.request_id}. ` +
            'No answer was returned; inspect the request before acting on it.',
        )
        if (flags.json) deps.io.out(JSON.stringify(unansweredReplyResultJson(receipt, true)))
        return exit
      }
      if (!selectedForClaimedDelivery(response)) {
        log(deps).error('cli.error', {
          kind: 'reply_delivery_unconfirmed',
          operation: 'reply_delivery_close',
          request_id: receipt.request_id,
          close_disposition: 'close_disposition' in response ? response.close_disposition : null,
        })
        deps.io.err(
          `Could not confirm the answer handoff for ${receipt.request_id}. ` +
            'The question may have been closed elsewhere; no answer was returned.',
        )
        if (flags.json) deps.io.out(JSON.stringify(unansweredReplyResultJson(receipt, true)))
        return EXIT.failed
      }
    }
    recordReplies(deps, receipt.request_id, response.replies)
    if (flags.json) {
      deps.io.out(
        JSON.stringify(replyResultJson(response, result.degraded, receipt)),
      )
    } else if (response.replies.length > 0) {
      printReplies(deps, response.replies)
      printAcknowledgementStatus(deps, response)
    } else {
      printNoReply(deps, receipt.request_id, response.reply_expires_at)
      printAcknowledgementStatus(deps, response)
    }
    if (
      response.replies.length > 0 && !result.degraded &&
      activeSession?.sessionId !== undefined && activeSession.sessionId === notifiedSession
    ) {
      const handoffExit = await reportForegroundAnswer(deps, authed.client, activeSession.sessionId, receipt.request_id)
      if (handoffExit !== EXIT.ok) return handoffExit
    }
    if (result.degraded) {
      log(deps).error('cli.error', {
        kind: 'network',
        operation: 'reply_wait',
        request_id: receipt.request_id,
        degraded: true,
        message: 'the reply wait ended while the server was unreachable or faulting',
      })
      deps.io.err(degradedWaitWarning(receipt.request_id))
      return EXIT.network
    }
    if (result.closed === true) {
      // Closed before it was due with no reply (the User dismissed it): no
      // answer will come, so nothing waits any longer and nothing needs retiring.
      deps.io.err(`No reply: the reply window for ${receipt.request_id} has closed, so no answer will come.`)
      return EXIT.noReply
    }
    if (result.timedOut) {
      deps.io.err(
        `No reply yet. Retrieve it with \`notifai replies ${receipt.request_id}\` or retire the question with ` +
          `\`notifai close ${receipt.request_id}\`. ` +
          `This is a reply-wait timeout, not a Delivery or Companion Receipt failure — check with \`notifai status ${receipt.request_id}\`.`,
      )
    }
    return result.timedOut ? EXIT.noReply : EXIT.ok
  } catch (err) {
    // The send already succeeded durably; a wait fault must not read as "send
    // failed". Permanent poll errors (auth, closed window, not found) still
    // surface, but always name the durable request and point at recovery.
    if (err instanceof ApiCallError || err instanceof NetworkError) {
      log(deps).error('cli.error', {
        kind: err instanceof ApiCallError ? 'api' : 'network',
        operation: 'reply_wait',
        request_id: receipt.request_id,
        ...(err instanceof ApiCallError ? { status: err.status, code: err.code } : {}),
        message: err.message,
      })
      deps.io.err(
        `notifai: reply wait failed for ${receipt.request_id} (${err instanceof ApiCallError ? err.code : 'network'}: ${err.message}). ` +
          `Delivery and Companion Receipt are independent — check with \`notifai status ${receipt.request_id}\` and retry with \`notifai replies ${receipt.request_id}\`.`,
      )
      // JSON callers still get their one object: the durable receipt, no
      // replies, and `degraded: true` — "could not find out", not "no answer".
      if (flags.json) deps.io.out(JSON.stringify(unansweredReplyResultJson(receipt, true)))
      if (err instanceof ApiCallError) {
        if (err.code === 'auth_required' || err.code === 'machine_revoked') return EXIT.auth
        return err.status >= 500 || err.status === 429 || err.status === 408
          ? EXIT.network
          : EXIT.failed
      }
      return EXIT.network
    }
    return reportError(deps, err)
  }
}

/**
 * When the reply window was due to close, for spotting one closed early.
 * Normally the receipt's own deadline. A fresh receipt whose window already
 * ends well before the window asked for was closed while the send waited for
 * Companion Receipts (the User dismissed it at once): then the window asked
 * for is the reference, measured from when the send started.
 */
export function replyWindowDue(receipt: SubmissionReceipt, submittedAt: number, windowSeconds: number | undefined): number {
  const due = receipt.reply_expires_at === null ? NaN : Date.parse(receipt.reply_expires_at)
  if (!Number.isFinite(due) || receipt.replayed || windowSeconds === undefined) return due
  const asked = submittedAt + windowSeconds * 1000
  return due < asked - Math.min(60_000, (windowSeconds * 1000) / 2) ? asked : due
}

/** The first line of any send output once the request went out. */
export function sentLine(receipt: Pick<SubmissionReceipt, 'request_id' | 'replayed'>): string {
  return receipt.replayed
    ? `Already sent as ${receipt.request_id}; this retry sent nothing new.`
    : `Sent ${receipt.request_id}.`
}

function emitSendWarnings(
  notes: string[],
  flags: SendFlags,
  config: ReturnType<typeof loadConfig>,
): void {
  if (flags.title.length > 40) {
    notes.push(
      `Heads up: this title is ${flags.title.length} characters; notification titles work best around 40 characters or fewer.`,
    )
  }
  if (/^(?:update|done|question|failed|blocked)\s*(?:[·:—-]|$)/i.test(flags.title.trim())) {
    notes.push(
      'Heads up: keep the title to the specific substance. Put notification type in --kind; Project identity is inferred separately.',
    )
  }
  if (
    flags.collapseKey === undefined &&
    config.collapse_key.value !== null &&
    config.collapse_key.source.startsWith('global:')
  ) {
    notes.push(
      'Heads up: collapse_key comes from machine-global config, so unrelated notifications may replace each other. Prefer a project or command-specific --collapse-key.',
    )
  }
  if (flags.ttl !== undefined && flags.ttl > 259_200) {
    notes.push(
      'Heads up: this explicit --ttl is longer than 72 hours; stale notifications may arrive after they are useful.',
    )
  }
}

export async function repliesCommand(
  deps: CommandDeps,
  requestedId: string | undefined,
  flags: {
    /** Hidden and deprecated: a bounded poll kept for callers that still pass it. */
    wait?: number
    after?: number
    json?: boolean
    pending?: boolean
    handoff?: boolean
  },
): Promise<number> {
  if (deps.env['NOTIFAI_ACTIVE_HARNESS'] === 'openclaw') {
    const sessionKey = deps.env['NOTIFAI_ACTIVE_SESSION_ID'] ?? ''
    if (activeOpenclawGeneration(sessionKey, deps.env) === null ||
        (requestedId !== undefined && !openclawOwnsReply(sessionKey, requestedId, deps.env))) {
      deps.io.err('This reply pointer does not belong to the current OpenClaw session generation.')
      return EXIT.usage
    }
  }
  if (flags.wait !== undefined) deps.io.err(REPLIES_WAIT_DEPRECATED)
  const waitSeconds = flags.wait ?? 0
  const afterSeq = flags.after ?? 0
  if (!isNonNegativeInteger(waitSeconds)) {
    deps.io.err('--wait must be a non-negative integer number of seconds.')
    return EXIT.usage
  }
  if (!isNonNegativeInteger(afterSeq)) {
    deps.io.err('--after must be a non-negative integer sequence number.')
    return EXIT.usage
  }

  if (flags.pending === true && requestedId !== undefined) {
    deps.io.err('Pass a request id or --pending, not both.')
    return EXIT.usage
  }
  if (flags.handoff === true) {
    if (requestedId === undefined || flags.pending === true || waitSeconds !== 0 || afterSeq !== 0) {
      deps.io.err('--handoff needs one request id without --pending or --after.')
      return EXIT.usage
    }
    const active = sourceContextHarnessSession(deps.env, deps.cwd, (deps.now ?? Date.now)())
    if (active?.sessionId === undefined) {
      deps.io.err('--handoff needs an unambiguous exact Agent Session in this harness.')
      return EXIT.usage
    }
    const config = loadLoggedConfig(deps, { cwd: deps.cwd, env: deps.env, sessionId: active.sessionId })
    const authed = authedClient(deps, config)
    if (!authed) return EXIT.auth
    try {
      const response = await authed.client.closeReplies(requestedId, 'deliver')
      if (!selectedForClaimedDelivery(response)) {
        deps.io.err(`No selected answer for ${requestedId} can be handed to this Agent Session.`)
        return EXIT.failed
      }
      recordReplies(deps, requestedId, response.replies)
      if (flags.json) deps.io.out(JSON.stringify(replyResultJson(response, false)))
      else {
        printReplies(deps, response.replies)
        printAcknowledgementStatus(deps, response)
      }
      return await reportForegroundAnswer(deps, authed.client, active.sessionId, requestedId)
    } catch (err) {
      return reportError(deps, err, { operation: 'reply_handoff', request_id: requestedId })
    }
  }
  let requestIds = requestedId === undefined ? [] : [requestedId]
  let lifecycleSessionId: string | undefined
  if (flags.pending === true) {
    const session = resolveCommandSession(deps)
    if (session === null) {
      deps.io.err('No active session pointer is available in this directory.')
      return EXIT.noReply
    }
    const sessionId = session.sessionId
    lifecycleSessionId = sessionId
    // Every delivered question in the session's queue, in registration order —
    // an agent may have several outstanding at once.
    const state = readSessionState(sessionId, deps.env)
    const pending = Array.isArray(state.pending) ? state.pending : []
    // A question the Agent already answered natively stays registered only so a
    // device can correct it; it is not pending.
    requestIds = questionsAwaitingAnswer(state)
      .map((entry) => entry.request_id)
      .filter((id): id is string => id !== undefined)
    const unsent = pending.filter((entry) => entry.request_id === undefined)
    if (requestIds.length === 0) {
      // `--json` is a promise about stdout, and an empty result is still a
      // result: a caller that asked for machine-readable output must not have
      // to parse an English sentence to learn there was nothing pending.
      if (flags.json === true) {
        deps.io.out(
          JSON.stringify(
            {
              session_id: sessionId,
              pending: unsent.map((entry) => ({
                question: entry.question,
                ...(entry.question_id === undefined ? {} : { question_id: entry.question_id }),
              })),
              replies: [],
            },
            null,
            2,
          ),
        )
      } else if (unsent.length > 0) {
        for (const entry of unsent) {
          deps.io.out(
            entry.question_id === undefined
              ? `unpushed question: ${entry.question}`
              : `unpushed question ${entry.question_id}: ${entry.question}`,
          )
        }
        deps.io.out('Retire one with `notifai close <question_id>` so a later Stop will not send it.')
      } else {
        deps.io.err(`Session ${sessionId} has no pushed question pending.`)
      }
      return unsent.length > 0 ? EXIT.ok : EXIT.noReply
    }
    if (unsent.length > 0 && flags.json !== true) {
      for (const entry of unsent) {
        deps.io.out(
          entry.question_id === undefined
            ? `unpushed question: ${entry.question}`
            : `unpushed question ${entry.question_id}: ${entry.question}`,
        )
      }
    }
  }
  if (requestIds.length === 0) {
    deps.io.err('Pass a request id or --pending.')
    return EXIT.usage
  }

  const config = loadLoggedConfig(deps, {
    cwd: deps.cwd,
    env: deps.env,
    ...(lifecycleSessionId === undefined ? {} : { sessionId: lifecycleSessionId }),
  })
  const authed = authedClient(deps, config)
  if (!authed) return EXIT.auth
  try {
    let anyReplies = false
    const degradedRequestIds: string[] = []
    let allTimedOut = true
    const jsonBodies: object[] = []
    for (const requestId of requestIds) {
      try {
        const result = await waitForReply(authed.client, requestId, {
          timeoutSeconds: waitSeconds,
          afterSeq,
          now: deps.now,
          sleep: deps.sleep,
        })
        recordReplies(deps, requestId, result.response.replies)
        if (flags.json) {
          jsonBodies.push(replyResultJson(result.response, result.degraded))
        } else if (result.response.replies.length > 0) {
          if (flags.pending === true) deps.io.out(`pending request ${requestId}`)
          printReplies(deps, result.response.replies)
          printAcknowledgementStatus(deps, result.response)
        } else {
          printNoReply(deps, requestId, result.response.reply_expires_at)
          printAcknowledgementStatus(deps, result.response)
        }
        anyReplies ||= result.response.replies.length > 0
        if (result.degraded) degradedRequestIds.push(requestId)
        allTimedOut &&= result.timedOut || result.closed === true
      } catch (err) {
        // One read, so a transient fault leaves this request unread rather
        // than ending the queue: it is "could not find out", named below.
        if (isRetryableReplyPollError(err)) {
          degradedRequestIds.push(requestId)
          if (flags.json) jsonBodies.push(unansweredReadJson(requestId))
          allTimedOut = false
          continue
        }
        recordDegradedReplyWaits(deps, degradedRequestIds)
        return reportError(deps, err, { operation: 'reply_wait', request_id: requestId })
      }
    }
    if (flags.json) {
      // One request keeps the response shape agents already parse; several
      // (only possible via --pending) arrive as an array in queue order.
      deps.io.out(JSON.stringify(jsonBodies.length === 1 ? jsonBodies[0] : jsonBodies, null, 2))
    }
    if (degradedRequestIds.length > 0) {
      recordDegradedReplyWaits(deps, degradedRequestIds)
      // Name a request whose polls actually degraded, not merely the first item
      // in a multi-request queue that may have completed cleanly.
      deps.io.err(degradedWaitWarning(degradedRequestIds[0]!))
      return EXIT.network
    }
    if (anyReplies) return EXIT.ok
    return allTimedOut ? EXIT.noReply : EXIT.ok
  } catch (err) {
    return reportError(deps, err)
  }
}

/** The stdout write is the foreground harness hand-off; report only afterwards. */
export async function reportForegroundAnswer(
  deps: CommandDeps,
  client: ApiClient,
  sessionId: string,
  requestId: string,
): Promise<number> {
  const writer = currentProcessIdentity()
  if (writer === null) {
    deps.io.err(`Answer printed for ${requestId}, but its hand-off could not be journaled for recovery.`)
    return EXIT.failed
  }
  let recorded: boolean
  try {
    recorded = await recordUnclaimedHandOffs({
      sessionId,
      env: deps.env,
      client,
      monotonic: () => performance.now(),
      wall: deps.now ?? Date.now,
      sleep: deps.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))),
      writer,
      log: log(deps),
    }, [requestId])
  } catch (err) {
    deps.io.err(`Answer printed for ${requestId}, but its hand-off journal failed: ${String(err)}. Re-present it with \`notifai replies ${requestId} --handoff\` in this Agent Session.`)
    return EXIT.failed
  }
  if (!recorded) {
    const entry = readDeliveryJournal(sessionId, deps.env).find((candidate) =>
      candidate.attempt_id === `unclaimed:${requestId}`,
    )
    deps.io.err(entry?.reported === 'released'
      ? `Answer printed for ${requestId}, but the service refused its hand-off report (${entry.refused ?? 'unknown reason'}).`
      : `Answer printed for ${requestId}; its hand-off report is pending journal recovery.`)
    return entry?.reported === 'released' ? EXIT.failed : EXIT.network
  }
  return EXIT.ok
}

function recordDegradedReplyWaits(deps: CommandDeps, requestIds: readonly string[]): void {
  if (requestIds.length === 0) return
  log(deps).error('cli.error', {
    kind: 'network',
    operation: 'reply_wait',
    request_ids: requestIds,
    degraded: true,
    message: 'the reply wait ended while the server was unreachable or faulting',
  })
}

/**
 * Shared by every surface that waits: "the user did not answer" and "I could
 * not find out" must not look the same, because agents branch on the exit code
 * and one of those two branches is safe to proceed from.
 *
 * Delivery / Companion Receipt / OS presentation are separate facts — a wait
 * fault is not evidence that the push failed.
 */
export function degradedWaitWarning(requestId: string): string {
  return (
    `notifai: the wait for ${requestId} ended while the server was unreachable or faulting, ` +
    `so this is "could not find out", not "no answer" — the request is still durable and the ` +
    `reply may already be waiting (Provider Acceptance and Companion Receipt are independent). ` +
    `Retry with \`notifai replies ${requestId}\`.`
  )
}
function isNonNegativeInteger(value: number): boolean {
  return Number.isInteger(value) && value >= 0
}

/**
 * `replies --json` and `send --reply --json` print `reply_result`, which
 * shipped callers parse; a held `ask --wait --json` prints `answer_result`.
 */
export type AnswerResultType = 'reply_result' | 'answer_result'

/**
 * The one JSON object a foreground wait prints, whatever happens after the
 * durable submit. Embedding the receipt keeps stdout a single parseable line;
 * `replies` omits it because there is no submission to report.
 */
export function replyResultJson(
  response: ListRepliesResponse,
  degraded: boolean,
  receipt?: SubmissionReceipt,
  type: AnswerResultType = 'reply_result',
): object {
  return {
    type,
    ...(receipt !== undefined ? { receipt } : {}),
    request_id: response.request_id,
    reply_expires_at: response.reply_expires_at,
    replies: response.replies,
    agent_acknowledgement_required: response.replies.length > 0 || response.agent_acknowledgement_required,
    agent_acknowledgement: response.agent_acknowledgement,
    agent_acknowledgement_text_required: response.agent_acknowledgement_text_required,
    acknowledgement_command: acknowledgementCommand(
      response.request_id,
      response.agent_acknowledgement_text_required,
      response.agent_acknowledgement,
      response.replies.length > 0,
    ),
    degraded,
  }
}

/**
 * The result for a foreground wait that has no answer to report — a receipt
 * failure, an unanswered end, or a wait that faulted. Same shape, same single
 * line; `degraded` distinguishes "the wait could not find out" from the rest.
 */
export function unansweredReplyResultJson(
  receipt: SubmissionReceipt,
  degraded: boolean,
  type: AnswerResultType = 'reply_result',
): object {
  return {
    type,
    receipt,
    request_id: receipt.request_id,
    replies: [],
    agent_acknowledgement_required: receipt.agent_acknowledgement_required,
    agent_acknowledgement_text_required: receipt.agent_acknowledgement_text_required,
    agent_acknowledgement: null,
    acknowledgement_command: null,
    degraded,
  }
}

/** The read that could not reach the service: the same shape, no answer, `degraded: true`. */
function unansweredReadJson(requestId: string): object {
  return {
    type: 'reply_result',
    request_id: requestId,
    reply_expires_at: null,
    replies: [],
    agent_acknowledgement_required: false,
    agent_acknowledgement_text_required: false,
    agent_acknowledgement: null,
    acknowledgement_command: null,
    degraded: true,
  }
}

export function recordReplies(deps: CommandDeps, requestId: string, replies: readonly ReplyView[]): void {
  const logger = log(deps)
  for (const reply of replies) {
    logger.info('reply.received', {
      request_id: requestId,
      sequence: reply.seq,
      device: reply.device_name,
      text_chars: reply.text.length,
      answers_count: reply.answers?.length ?? 0,
      source: reply.source,
    })
  }
}

export function printReplies(deps: CommandDeps, replies: ReplyView[]): void {
  for (const reply of replies) deps.io.out(`User reply: ${quoted(reply.text)}`)
  if (replies.length > 0) deps.io.out(TRANSPORT_LIMIT.trim())
  const contradiction = contradictingAnswer(replies)
  if (contradiction !== null) deps.io.err(contradiction)
}

/** Distinct text replies stay in send order; the agent interprets extension or correction. */
export function contradictingAnswer(replies: ReplyView[]): string | null {
  const latest = replies.at(-1)
  if (latest === undefined || replies.length < 2) return null
  const key = (reply: ReplyView) => reply.answers.length > 0 ? JSON.stringify(reply.answers) : reply.text
  if (replies.every(reply => key(reply) === key(latest))) return null
  return 'Read every reply above in send order: later parts may extend or correct earlier ones. Clarify conflicting separate submissions before dependent work.'
}

function printNoReply(deps: CommandDeps, requestId: string, expiresAt?: string | null): void {
  // A harness hook may have retired this question, in which case promising an
  // open window would send the caller back to wait for an answer the server
  // will now refuse.
  const closed = expiresAt != null && Date.parse(expiresAt) <= Date.now()
  deps.io.out(
    closed
      ? `no reply for request ${requestId}; the reply window has closed`
      : `no reply yet for request ${requestId}; the reply window remains open`,
  )
}

export async function statusCommand(
  deps: CommandDeps,
  id: string,
  flags: { json?: boolean },
): Promise<number> {
  const local = id.startsWith('q_') ? inspectQuestionState(id, deps.env) : null
  if (local?.found === true) {
    return questionStatusCommand(deps, local.session_id, local.question, flags)
  }
  if (local?.found === false) {
    deps.io.err(
      local.ambiguous
        ? `Question ${id} appears in more than one local Agent Session; refusing to guess.`
        : `No local registration state exists for ${id}. Inspect or close the original identity instead of registering a replacement.`,
    )
    return EXIT.failed
  }

  const config = loadLoggedConfig(deps, { cwd: deps.cwd, env: deps.env })
  const authed = authedClient(deps, config)
  if (!authed) return EXIT.auth
  try {
    const snapshot = await authed.client.evidence(id)
    recordObservedDeliveryProof(deps, snapshot)
    if (flags.json) {
      deps.io.out(JSON.stringify(snapshot, null, 2))
      return EXIT.ok
    }
    printEvidenceSnapshot(deps, snapshot)
    return EXIT.ok
  } catch (err) {
    return reportError(deps, err)
  }
}

async function questionStatusCommand(
  deps: CommandDeps,
  sessionId: string,
  local: QuestionStateView,
  flags: { json?: boolean },
): Promise<number> {
  if (local.request_id === null) {
    const output = questionStatusOutput(local, null)
    if (flags.json) deps.io.out(JSON.stringify(output, null, 2))
    else printLocalQuestionStatus(deps, local)
    return EXIT.ok
  }

  const config = loadLoggedConfig(deps, { cwd: deps.cwd, env: deps.env, sessionId })
  const authed = authedClient(deps, config)
  if (!authed) return EXIT.auth
  try {
    const snapshot = await authed.client.evidence(local.request_id)
    recordObservedDeliveryProof(deps, snapshot)
    const answered = snapshot.deliveries.some((delivery) =>
      delivery.events.some((event) => event.stage === 'reply_received'),
    )
    const question = answered && local.state === 'live'
      ? { ...local, state: 'answered' as const }
      : local
    if (flags.json) {
      deps.io.out(JSON.stringify(questionStatusOutput(question, snapshot), null, 2))
      return EXIT.ok
    }
    deps.io.out(`question ${question.question_id} — ${question.state} as ${question.request_id}`)
    if (question.state === 'retired') deps.io.out(`  Reason: ${describeQuestionEnd(question)}`)
    printEvidenceSnapshot(deps, snapshot)
    deps.io.out(
      `  Recovery: inspect or close ${question.question_id}; do not register a replacement for the same question.`,
    )
    return EXIT.ok
  } catch (err) {
    return reportError(deps, err, { question_id: local.question_id, request_id: local.request_id })
  }
}

function questionStatusOutput(local: QuestionStateView, evidence: EvidenceSnapshot | null) {
  const receipt = evidence === null
    ? 'not_available'
    : evidence.deliveries.some((delivery) => delivery.companion_receipt.state === 'observed')
      ? 'observed'
      : 'unknown'
  return {
    question_id: local.question_id,
    state: local.state,
    submitted: local.submitted,
    request_id: local.request_id,
    frozen_request_id: local.frozen_request_id,
    provider_acceptance: evidence?.overall ?? 'not_available',
    companion_receipt: receipt,
    ...(local.state === 'retired' || local.state === 'withdrawn'
      ? { end_reason: local.reason ?? 'not_recorded', ...(local.detail === undefined ? {} : { end_detail: local.detail }) }
      : {}),
    evidence,
    recovery: {
      inspect: `notifai status ${local.question_id}`,
      close: `notifai close ${local.question_id}`,
      register_replacement: false,
    },
  }
}

function printLocalQuestionStatus(deps: CommandDeps, local: QuestionStateView): void {
  deps.io.out(`question ${local.question_id} — ${local.state}`)
  if (local.state === 'local') {
    deps.io.out('  Submission: not submitted — this is only a local registration until question settlement runs')
    deps.io.out('  Provider Acceptance: not available — no Notification Request exists yet')
  } else if (local.state === 'frozen') {
    deps.io.out(
      `  Submission: frozen under reserved identity ${local.frozen_request_id}; service acceptance is not proven locally`,
    )
    deps.io.out('  Provider Acceptance: not available until the frozen identity is promoted locally')
  } else if (local.state === 'withdrawn') {
    deps.io.out('  Submission: not submitted — the local registration was withdrawn')
    deps.io.out('  Provider Acceptance: not available — no Notification Request was created')
    deps.io.out(`  Reason: ${describeQuestionEnd(local)}`)
  } else if (local.reason === 'rejected_by_service') {
    deps.io.out('  Submission: refused by the service — the User never saw this question')
    deps.io.out('  Provider Acceptance: not available — no Notification Request was created')
    deps.io.out(`  Reason: ${describeQuestionEnd(local)}`)
  } else {
    deps.io.out('  Submission: retired before local promotion; service acceptance is not proven locally')
    deps.io.out('  Provider Acceptance: not available')
    deps.io.out(`  Reason: ${describeQuestionEnd(local)}`)
  }
  deps.io.out(
    `  Recovery: inspect or close ${local.question_id}; do not register a replacement for the same question.`,
  )
}

/** Why a retired or withdrawn question ended, in a status line. */
function describeQuestionEnd(local: QuestionStateView): string {
  switch (local.reason) {
    case 'closed': return 'closed with `notifai close`'
    case 'answered_elsewhere': return 'the User answered in the conversation'
    case 'answered_in_terminal': return "the User answered in the harness's own form"
    case 'form_closed': return 'the harness question form closed without an answer'
    case 'expired': return 'nobody answered before the question stopped being live'
    case 'session_ended': return 'the Agent Session ended first'
    case 'rejected_by_service':
      return `the service refused it${local.detail === undefined ? '' : ` (${local.detail})`}`
    case undefined: return 'not recorded (ended before this CLI recorded reasons)'
    // A reason a newer CLI recorded in the same state file.
    default: return local.reason
  }
}

function printEvidenceSnapshot(deps: CommandDeps, snapshot: EvidenceSnapshot): void {
  deps.io.out(`request ${snapshot.request_id} — ${snapshot.overall}`)
  let anyReplyReceived = false
  for (const d of snapshot.deliveries) {
    deps.io.out(`  ${d.device_name}:`)
    deps.io.out(`    Delivery: ${d.state} after ${d.attempts} attempt(s)`)
    deps.io.out(
      `    Provider Acceptance: ${d.state === 'provider_accepted' ? 'accepted' : 'not recorded'}`,
    )
    if (d.companion_receipt.state === 'observed') {
      const latency = d.companion_receipt.latency_ms
      deps.io.out(
        `    Companion Receipt (the app's delivery confirmation): observed at ${d.companion_receipt.observed_at}` +
          (latency === null ? '' : ` (${formatElapsed(latency)} after Provider Acceptance)`),
      )
    } else {
      deps.io.out(
        "    Companion Receipt (the app's delivery confirmation): unknown — not observed; this is not a failure or proof of non-receipt",
      )
    }
    deps.io.out(
      '    OS presentation: not observed by Notifai — Provider Acceptance and Companion Receipt do not prove a banner was shown',
    )
    const replyEvent = d.events.find((e) => e.stage === 'reply_received')
    if (replyEvent) {
      anyReplyReceived = true
      deps.io.out(`    Reply received: yes (first at ${replyEvent.occurred_at})`)
    } else {
      deps.io.out('    Reply received: not yet recorded on this delivery')
    }
    for (const e of d.events) {
      deps.io.out(`      ${e.occurred_at}  ${e.stage}${e.reason ? ` (${e.reason})` : ''}`)
    }
  }
  deps.io.out(
    anyReplyReceived
      ? `  Reply wait: answers are on the server — collect with \`notifai replies ${snapshot.request_id}\` (a local wait fault does not erase them)`
      : `  Reply wait: no answer stored yet — a wait that lost the network is independent of Delivery above; read again with \`notifai replies ${snapshot.request_id}\``,
  )
}

function formatElapsed(milliseconds: number): string {
  const totalSeconds = Math.floor(milliseconds / 1_000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes === 0 ? `${seconds}s` : `${minutes}m ${seconds}s`
}

function nonEmpty(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? null : trimmed
}
