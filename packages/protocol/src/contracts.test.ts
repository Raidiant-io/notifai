import { describe, expect, it } from 'vitest'
import { Value } from '@sinclair/typebox/value'
import {
  AccountPreferences,
  AGENT_ACKNOWLEDGEMENT_MAX_LENGTH,
  ALPHA_ACCESS_DISTRIBUTION_LANES,
  ALPHA_ACCESS_LANE_QUERY_PARAM,
  ANDROID_CAPABILITIES_V1,
  BODY_MAX_LENGTH,
  BeginPairingRequest,
  CHOICE_DESCRIPTION_MAX_LENGTH,
  QUESTION_DETAIL_MAX_LENGTH,
  QUESTION_TITLE_MAX_LENGTH,
  CAPABILITIES_V1,
  CONTENT_TOKEN_LENGTH,
  PUSHED_BODY_HEADROOM_BYTES,
  withPushedApnsContent,
  withPushedFcmContent,
  DEFAULT_AGENT_ACKNOWLEDGEMENT_TEXT_ENABLED,
  defaultDeliveryPolicy,
  effectiveKind,
  estimateApnsPayloadBytes,
  estimateDeliveredPayloadBytes,
  estimateFcmPayloadBytes,
  IOS_CAPABILITIES_V1,
  projectIdentityPushBytes,
  MACOS_CAPABILITIES_V1,
  WINDOWS_CAPABILITIES_V1,
  LINUX_CAPABILITIES_V1,
  CAPABILITY_DOCUMENTS_V1,
  MEDIA_MAX_ITEMS,
  ACCEPTED_NOTIFICATION_CONTRACT_FINGERPRINTS,
  NOTIFICATION_CONTRACT_FINGERPRINT,
  NOTIFICATION_IMAGE_MAX_BYTES,
  parseAlphaAccessLaneHint,
  PLATFORMS,
  PairingProofRequest,
  PROVIDERS,
  PutRegistrationRequest,
  REPLY_CATEGORY_ID,
  REPLY_CHOICE_CATEGORY_ID,
  REPLY_SOURCES,
  SUMMARY_MAX_LENGTH,
  RegisterInstallationRequest,
  summarizeOverall,
  SubmitFeedbackRequest,
  SubmitNotificationRequest,
  PutAgentAcknowledgementRequest,
  RecordHarnessAnswerRequest,
  UpdateAccountPreferencesRequest,
  validateDraft,
  type ListRepliesResponse,
  type NotificationDraftT,
  type ProjectView,
  type PutAgentAcknowledgementResponse,
  type SubmissionReceipt,
} from './index.js'
import {
  buildApnsEnvelope,
  buildSoundLibrarySyncEnvelope,
  RECEIPT_TOKEN_LENGTH,
} from './apns.js'
import { buildFcmDataEnvelope, buildFcmSoundLibrarySyncEnvelope } from './fcm.js'

function draft(overrides: Partial<NotificationDraftT> = {}): NotificationDraftT {
  const { presentation, ...rest } = overrides
  return {
    schema_version: 1,
    presentation: {
      title: 'Build finished',
      summary: 'All checks passed.',
      body: 'All checks passed.',
      ...presentation,
    },
    targets: { mode: 'all' },
    delivery: defaultDeliveryPolicy(),
    ...rest,
  }
}

const projectViewFixture: ProjectView = {
  project_id: 'prj_example',
  identifier: 'example',
  display_name: 'Example',
  image_media_id: null,
  avatar_revision: 'generated:v1',
  image_url: 'https://example.test/api/v1/projects/prj_example/avatar.png',
  last_seen_at: '2026-08-28T00:00:00.000Z',
}

/** The smallest well-formed reply block: one free-text question. */
function freeTextReply(expiresInSeconds = 86400): NotificationDraftT['reply'] {
  return { expires_in_seconds: expiresInSeconds, questions: [{ id: 'q', text: 'Your call?' }] }
}

describe('Project identity contract', () => {
  it('carries a stable avatar revision separately from its URL', () => {
    expect(projectViewFixture.avatar_revision).toBe('generated:v1')
    expect(projectViewFixture.image_url).toContain('/avatar.png')
  })
})

describe('Sound library sync contract', () => {
  it('emits Android sound-library sync as a silent normal-priority data message', () => {
    expect(buildFcmSoundLibrarySyncEnvelope()).toEqual({
      data: {
        notifai: JSON.stringify({
          schema_version: 1,
          sync: 'sound_library',
        }),
      },
      priority: 'NORMAL',
    })
  })
})

describe('pairing ownership proof contract', () => {
  const begin = {
    machine_name: 'workstation',
    credential_hash: 'a'.repeat(64),
    poll_verifier_hash: 'b'.repeat(64),
    confirmation_hash: 'c'.repeat(64),
  }
  const proof = {
    code: 'KWQ-58C',
    confirmation_secret: 'd'.repeat(43),
  }

  it('requires a distinct confirmation verifier when pairing begins', () => {
    expect(Value.Check(BeginPairingRequest, begin)).toBe(true)
    expect(
      Value.Check(BeginPairingRequest, {
        machine_name: begin.machine_name,
        credential_hash: begin.credential_hash,
        poll_verifier_hash: begin.poll_verifier_hash,
      }),
    ).toBe(false)
    expect(Value.Check(BeginPairingRequest, { ...begin, confirmation_hash: 'c'.repeat(63) })).toBe(
      false,
    )
  })

  it('requires the canonical short code and full one-time secret on every dashboard action', () => {
    expect(Value.Check(PairingProofRequest, proof)).toBe(true)
    expect(Value.Check(PairingProofRequest, { code: proof.code })).toBe(false)
    expect(Value.Check(PairingProofRequest, { ...proof, code: 'OIQ-01I' })).toBe(false)
    expect(
      Value.Check(PairingProofRequest, { ...proof, confirmation_secret: 'd'.repeat(42) }),
    ).toBe(false)
  })
})

describe('account preference and reply capability contracts', () => {
  it('defines an explicit default-true account preference and a closed update shape', () => {
    expect(DEFAULT_AGENT_ACKNOWLEDGEMENT_TEXT_ENABLED).toBe(true)
    expect(Value.Check(AccountPreferences, { agent_acknowledgement_text_enabled: true })).toBe(true)
    expect(Value.Check(AccountPreferences, { agent_acknowledgement_text_enabled: false })).toBe(
      true,
    )
    expect(Value.Check(AccountPreferences, {})).toBe(false)
    expect(
      Value.Check(UpdateAccountPreferencesRequest, { agent_acknowledgement_text_enabled: false }),
    ).toBe(true)
    expect(
      Value.Check(UpdateAccountPreferencesRequest, {
        agent_acknowledgement_text_enabled: true,
        unknown: true,
      }),
    ).toBe(false)
    // The retired name must not survive as a silently accepted alias.
    expect(Value.Check(AccountPreferences, { agent_acknowledgements_enabled: true })).toBe(false)
  })

  it('advertises named capabilities without retaining the reply protocol integer', () => {
    const installation = {
      installation_id: 'ins_abcdefghij',
      platform: 'ios',
      display_name: 'Phone',
      app_version: '2.0.0',
    }
    expect(
      Value.Check(RegisterInstallationRequest, {
        ...installation,
        app_build: '42',
        os_version: '19.0',
        capabilities: ['answer'],
      }),
    ).toBe(true)
    expect(Value.Check(RegisterInstallationRequest, installation)).toBe(true)
    expect(
      Value.Check(RegisterInstallationRequest, { ...installation, reply_protocol_version: 2 }),
    ).toBe(false)
    expect(
      Value.Check(RegisterInstallationRequest, {
        ...installation,
        capabilities: ['answer', 'answer'],
      }),
    ).toBe(false)
    expect(
      Value.Check(RegisterInstallationRequest, {
        ...installation,
        capabilities: ['unknown'],
      }),
    ).toBe(false)
  })
})

describe('platform and provider vocabulary', () => {
  it('publishes Android and FCM as client-visible contract values', () => {
    expect(PLATFORMS).toEqual(['ios', 'macos', 'android', 'windows', 'linux'])
    expect(PROVIDERS).toEqual(['apns', 'fcm', 'stream'])
    expect(REPLY_SOURCES).toContain('remote_input')

    expect(
      Value.Check(RegisterInstallationRequest, {
        installation_id: 'ins_android123',
        platform: 'android',
        display_name: 'Pixel',
        app_version: '1.0.0',
        app_build: '42',
        os_version: '16',
        capabilities: ['answer'],
      }),
    ).toBe(true)
  })

  it('keeps APNs and FCM registration shapes provider-specific', () => {
    const apns = {
      provider: 'apns',
      environment: 'production',
      token: 'ab'.repeat(32),
    }
    const fcm = { provider: 'fcm', fid: 'opaque-firebase-installation-id' }

    expect(Value.Check(PutRegistrationRequest, apns)).toBe(true)
    expect(Value.Check(PutRegistrationRequest, fcm)).toBe(true)
    expect(Value.Check(PutRegistrationRequest, { provider: 'apns', token: apns.token })).toBe(false)
    expect(
      Value.Check(PutRegistrationRequest, {
        ...fcm,
        environment: 'production',
      }),
    ).toBe(false)
    expect(Value.Check(PutRegistrationRequest, { ...fcm, token: apns.token })).toBe(false)
    expect(Value.Check(PutRegistrationRequest, { provider: 'fcm' })).toBe(false)
  })
})

describe('submission wire contract', () => {
  it('accepts a bounded client request id and exposes the committed reply contract', () => {
    const request = {
      request_id: `req_${'a'.repeat(24)}`,
      idempotency_key: 'submission-wire-1',
      draft: draft(),
    }
    expect(Value.Check(SubmitNotificationRequest, request)).toBe(true)
    expect(
      Value.Check(SubmitNotificationRequest, { ...request, request_id: `req_${'a'.repeat(22)}` }),
    ).toBe(true)
    expect(
      Value.Check(SubmitNotificationRequest, { ...request, request_id: `req_${'a'.repeat(21)}` }),
    ).toBe(false)
    expect(
      Value.Check(SubmitNotificationRequest, { ...request, request_id: `req_${'a'.repeat(25)}` }),
    ).toBe(false)

    const receipt: SubmissionReceipt = {
      request_id: request.request_id,
      reply_expires_at: '2026-08-11T12:00:00.000Z',
      agent_acknowledgement_required: true,
      agent_acknowledgement_text_required: false,
      replayed: false,
      overall: 'pending',
      deliveries: [],
      warnings: [],
    }
    expect(receipt.reply_expires_at).toBe('2026-08-11T12:00:00.000Z')
    // The two are independent: a reply request is always acknowledged, and the
    // account decides only whether that acknowledgement carries text.
    expect(receipt.agent_acknowledgement_required).toBe(true)
    expect(receipt.agent_acknowledgement_text_required).toBe(false)
  })
})

describe('Agent Acknowledgement wire contract', () => {
  it('accepts explicit bounded harness reports without native identifiers or fabricated devices', () => {
    const report = { session_id: 'session-one', submission_id: 'submission-one',
      answers: [{ question_id: 'q1', text: 'Continue' }] }
    expect(Value.Check(RecordHarnessAnswerRequest, report)).toBe(true)
    for (const extra of [{ device_id: 'dev_fake' }, { native_question_id: 'local-only' }, { transcript: 'private' }]) {
      expect(Value.Check(RecordHarnessAnswerRequest, { ...report, ...extra })).toBe(false)
    }
    for (const answers of [[], [{ question_id: 'q1', text: '' }], Array.from({ length: 11 }, () => report.answers[0])]) {
      expect(Value.Check(RecordHarnessAnswerRequest, { ...report, answers })).toBe(false)
    }
    expect(Value.Check(RecordHarnessAnswerRequest, { ...report, submission_id: 'short' })).toBe(false)
    expect(Value.Check(PutAgentAcknowledgementRequest, { session_id: 'session-one', reply_seq: 2, text: 'Continuing.' })).toBe(true)
    for (const seq of [0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(Value.Check(PutAgentAcknowledgementRequest, { session_id: 'session-one', reply_seq: seq })).toBe(false)
    }
  })

  it('requires bounded non-empty text after service trimming', () => {
    expect(Value.Check(PutAgentAcknowledgementRequest, { text: 'I will deploy staging.' })).toBe(
      true,
    )
    // Text is optional on the wire so a text-free receipt is still recordable;
    // the account's snapshot, not the schema, decides whether text was owed.
    expect(Value.Check(PutAgentAcknowledgementRequest, {})).toBe(true)
    expect(Value.Check(PutAgentAcknowledgementRequest, { text: '' })).toBe(false)
    expect(
      Value.Check(PutAgentAcknowledgementRequest, {
        text: 'x'.repeat(AGENT_ACKNOWLEDGEMENT_MAX_LENGTH + 1),
      }),
    ).toBe(false)
    expect(Value.Check(PutAgentAcknowledgementRequest, { text: '   ' })).toBe(false)
    expect(Value.Check(PutAgentAcknowledgementRequest, { text: '  next step  ' })).toBe(true)
  })

  it('defines pending and recorded reply views plus recorded/replayed PUT results', () => {
    const pending: ListRepliesResponse = {
      request_id: 'req_example',
      reply_expires_at: '2026-08-13T12:00:00.000Z',
      agent_acknowledgement_required: true,
      agent_acknowledgement_text_required: true,
      agent_acknowledgement: null,
      replies: [],
    }
    expect(pending.agent_acknowledgement).toBeNull()

    // Text off is still an acknowledgement: the recorded view carries empty
    // text, which is what a Companion App renders as read-state.
    const textless: PutAgentAcknowledgementResponse = {
      status: 'recorded',
      agent_acknowledgement: { text: '', created_at: '2026-08-13T12:01:00.000Z' },
    }
    expect(textless.agent_acknowledgement.text).toBe('')

    const response: PutAgentAcknowledgementResponse = {
      status: 'recorded',
      agent_acknowledgement: {
        text: 'I will deploy staging.',
        created_at: '2026-08-13T12:01:00.000Z',
      },
    }
    const replayed: PutAgentAcknowledgementResponse = { ...response, status: 'replayed' }
    expect([response.status, replayed.status]).toEqual(['recorded', 'replayed'])
  })
})

describe('feedback wire contract', () => {
  const client = {
    cli_version: '0.5.1',
    cli_channel: 'stable' as const,
    os: 'darwin',
    node: 'v24.0.0',
  }
  const log = {
    encoding: 'gzip+base64' as const,
    bytes: 'H4sIAAAAAAAAA4s=',
    uncompressed_bytes: 0,
    compressed_bytes: 20,
    record_count: 0,
    truncated: false,
    since: '2026-08-13T00:00:00.000Z',
    until: '2026-08-13T01:00:00.000Z',
    schema_version: 1,
  }

  it('accepts a text-only report and a report with a well-shaped log', () => {
    expect(
      Value.Check(SubmitFeedbackRequest, {
        message: 'The send path failed after pairing.',
        include_logs: false,
        client,
      }),
    ).toBe(true)
    expect(
      Value.Check(SubmitFeedbackRequest, {
        message: 'The send path failed after pairing.',
        include_logs: true,
        log,
        client,
      }),
    ).toBe(true)
  })

  it('rejects an empty message, an overlong message, and an unknown log encoding', () => {
    expect(
      Value.Check(SubmitFeedbackRequest, { message: '', include_logs: false, client }),
    ).toBe(false)
    expect(
      Value.Check(SubmitFeedbackRequest, {
        message: 'x'.repeat(4001),
        include_logs: false,
        client,
      }),
    ).toBe(false)
    expect(
      Value.Check(SubmitFeedbackRequest, {
        message: 'ok',
        include_logs: true,
        log: { ...log, encoding: 'plain' },
        client,
      }),
    ).toBe(false)
  })
})

describe('validateDraft', () => {
  it('accepts a minimal valid draft', () => {
    const report = validateDraft(draft())
    expect(report.ok).toBe(true)
    expect(report.errors).toEqual([])
  })

  it('limits collapse keys by UTF-8 bytes rather than JavaScript characters', () => {
    expect(
      validateDraft(
        draft({ delivery: { ttl_seconds: 60, collapse_key: '😀'.repeat(16) } }),
      ).ok,
    ).toBe(true)
    const oversized = validateDraft(
      draft({ delivery: { ttl_seconds: 60, collapse_key: '😀'.repeat(17) } }),
    )
    expect(oversized).toMatchObject({
      ok: false,
      errors: [
        expect.objectContaining({
          path: 'delivery.collapse_key',
          message: expect.stringContaining('64 UTF-8 bytes'),
        }),
      ],
    })
  })

  it('carries Notification Request created_at so companions can order by send time', () => {
    const createdAt = new Date('2026-08-25T12:00:00.000Z')
    const ids = { requestId: 'req_x', deliveryId: 'del_x', createdAt }
    const alert = buildApnsEnvelope(draft(), ids, null)
    expect((alert.payload['notifai'] as Record<string, unknown>)['created_at']).toBe(
      createdAt.toISOString(),
    )
    const fcm = JSON.parse(
      buildFcmDataEnvelope(draft(), ids, null).data.notifai,
    ) as Record<string, unknown>
    expect(fcm['created_at']).toBe(createdAt.toISOString())
    const omitted = buildApnsEnvelope(draft(), { requestId: 'req_x', deliveryId: 'del_x' }, null)
    expect((omitted.payload['notifai'] as Record<string, unknown>)['created_at']).toBeUndefined()
  })

  it('carries the delivery receipt token on both alert and silent pushes', () => {
    // The extension authorizes its receipt with this and nothing else, so a
    // payload without it is an extension that cannot report.
    const ids = { requestId: 'req_x', deliveryId: 'del_x', receiptToken: 'r'.repeat(22) }
    const alert = buildApnsEnvelope(draft(), ids, null)
    expect((alert.payload['notifai'] as Record<string, unknown>)['receipt_token']).toBe(
      'r'.repeat(22),
    )
    // A `done` retirement is a background push assembled by a separate branch;
    // it publishes the same identifiers as the alert it retires.
    const retirement = draft({ lifecycle: { tier: 'done', retires_request_id: 'req_old' } })
    const silent = buildApnsEnvelope(retirement, ids, null)
    expect((silent.payload['notifai'] as Record<string, unknown>)['receipt_token']).toBe(
      'r'.repeat(22),
    )
    // Omitted rather than null when absent — no key earns envelope bytes for
    // saying nothing.
    const without = buildApnsEnvelope(draft(), { requestId: 'req_x', deliveryId: 'del_x' }, null)
    expect((without.payload['notifai'] as Record<string, unknown>)['receipt_token']).toBeUndefined()
  })

  it('accepts a draft with a project identifier and renders it in the envelope', () => {
    const withProject = draft({ project: 'my-app.v2' })
    expect(validateDraft(withProject).ok).toBe(true)
    const envelope = buildApnsEnvelope(withProject, { requestId: 'req_x', deliveryId: 'del_x' }, null)
    expect((envelope.payload['notifai'] as Record<string, unknown>)['project']).toBe('my-app.v2')
    // Project sends must run the NSE so the communication upgrade can apply.
    expect((envelope.payload['aps'] as Record<string, unknown>)['mutable-content']).toBe(1)
    expect((envelope.payload['notifai'] as Record<string, unknown>)['project_image_url']).toBeUndefined()

    const withAvatar = buildApnsEnvelope(
      withProject,
      { requestId: 'req_x', deliveryId: 'del_x' },
      null,
      {
        name: 'My App',
        imageUrl: 'https://signed.example/avatar.png',
        avatarRevision: 'med_custom_avatar',
      },
    )
    const notifai = withAvatar.payload['notifai'] as Record<string, unknown>
    expect(notifai['project_image_url']).toBe('https://signed.example/avatar.png')
    expect(notifai['project_avatar_revision']).toBe('med_custom_avatar')
    expect(notifai['project_name']).toBe('My App')
  })

  it('carries structured source context without using the opaque id as display text', () => {
    const withSource = draft({
      project: 'my-app',
      source: {
        session_id: 'sess_abc123',
        session_label: 'Semantic session names',
        session_label_source: 'semantic',
        harness: 'claude-code',
        branch: 'feature/context',
        worktree: 'context-worktree',
      },
    })
    expect(validateDraft(withSource).ok).toBe(true)
    const envelope = buildApnsEnvelope(withSource, { requestId: 'req_x', deliveryId: 'del_x' }, null)
    const notifai = envelope.payload['notifai'] as Record<string, unknown>
    expect(notifai).toMatchObject({
      session_id: 'sess_abc123',
      session_label: 'Semantic session names',
      harness: 'claude-code',
      branch: 'feature/context',
      worktree: 'context-worktree',
    })
    expect(notifai).not.toHaveProperty('session')
  })

  it('enforces session label bounds in the UTF-16 units used by validation', () => {
    expect(
      validateDraft(
        draft({ source: { session_id: 'sess_emoji', session_label: '😀'.repeat(32) } }),
      ).ok,
    ).toBe(true)
    expect(
      validateDraft(
        draft({ source: { session_id: 'sess_emoji', session_label: '😀'.repeat(33) } }),
      ),
    ).toMatchObject({ ok: false })
  })

  it('rejects a display label with no session identity behind it', () => {
    expect(validateDraft(draft({ source: { session_label: 'Invented Label' } }))).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ path: 'source.session_label' })],
    })
  })

  it('accepts only known provenance attached to an Agent Session label', () => {
    expect(
      validateDraft(
        draft({
          source: {
            session_id: 'sess_exact',
            session_label: 'Generated fallback',
            session_label_source: 'fallback',
          },
        }),
      ).ok,
    ).toBe(true)
    expect(
      validateDraft(
        draft({ source: { session_id: 'sess_exact', session_label_source: 'semantic' } }),
      ),
    ).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ path: 'source.session_label_source' })],
    })
    expect(
      validateDraft(
        draft({
          source: {
            session_id: 'sess_exact',
            session_label: 'Semantic title',
            session_label_source: 'semantic',
            session_label_previous_source: 'fallback',
          },
        }),
      ).ok,
    ).toBe(true)
    expect(
      validateDraft(
        draft({
          source: {
            session_id: 'sess_exact',
            session_label: 'Generated fallback',
            session_label_source: 'fallback',
            session_label_previous_source: 'fallback',
          },
        }),
      ),
    ).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ path: 'source.session_label_previous_source' })],
    })
  })

  it('rejects project identifiers outside the slug alphabet', () => {
    const report = validateDraft(draft({ project: 'My App!' }))
    expect(report.ok).toBe(false)
    expect(report.errors[0]?.code).toBe('invalid_request')
  })

  it('rejects schema violations with invalid_request', () => {
    const report = validateDraft({
      ...draft(),
      presentation: { title: '', summary: 'x', body: 'x' },
    })
    expect(report.ok).toBe(false)
    expect(report.errors[0]?.code).toBe('invalid_request')
  })

  it('rejects unknown top-level fields instead of silently dropping them', () => {
    const report = validateDraft({ ...draft(), icon: 'rocket.png' })
    expect(report.ok).toBe(false)
    expect(report.errors[0]?.code).toBe('invalid_request')
  })

  it('accepts the optional Markdown Body bound and rejects one character more', () => {
    expect(
      validateDraft(
        draft({ presentation: { title: 'Bound', body: 'x'.repeat(BODY_MAX_LENGTH) } }),
      ).ok,
    ).toBe(true)
    expect(
      validateDraft(
        draft({ presentation: { title: 'Bound', body: 'x'.repeat(BODY_MAX_LENGTH + 1) } }),
      ).ok,
    ).toBe(false)
  })

  it('requires a one-line plain-text Summary bounded by Unicode code points', () => {
    expect(
      validateDraft(draft({ presentation: { summary: '😀'.repeat(SUMMARY_MAX_LENGTH) } })).ok,
    ).toBe(true)
    expect(
      validateDraft(draft({ presentation: { summary: '😀'.repeat(SUMMARY_MAX_LENGTH + 1) } })).ok,
    ).toBe(false)
    for (const summary of ['two\nlines', 'tab\tseparated', `hidden${String.fromCodePoint(0x7f)}control`]) {
      expect(validateDraft(draft({ presentation: { summary } })).ok).toBe(false)
    }
    expect(validateDraft(draft({ presentation: { summary: '**literal punctuation**' } })).ok).toBe(
      true,
    )
  })

  it('accepts a Summary-only Notification Request and rejects an empty Body', () => {
    expect(validateDraft(draft({ presentation: { body: undefined } })).ok).toBe(true)
    expect(validateDraft(draft({ presentation: { body: '' } })).ok).toBe(false)
    expect(validateDraft(draft({ presentation: { body: '   \n' } })).ok).toBe(false)
    expect(validateDraft(draft({ presentation: { summary: '   ' } })).ok).toBe(false)
  })

  it('accepts up to eight ordered media items with bounded alt text', () => {
    const media = Array.from({ length: 8 }, (_, index) => ({
      media_id: `med_${index}`,
      alt: `Image ${index + 1}`,
    }))
    expect(validateDraft(draft({ presentation: { title: 'Gallery', body: 'Body', media } })).ok).toBe(
      true,
    )
    expect(
      validateDraft(
        draft({
          presentation: {
            title: 'Gallery',
            body: 'Body',
            media: [...media, { media_id: 'med_ninth' }],
          },
        }),
      ).ok,
    ).toBe(false)
    expect(
      validateDraft(
        draft({
          presentation: {
            title: 'Gallery',
            body: 'Body',
            media: [{ media_id: 'med_one', alt: 'x'.repeat(257) }],
          },
        }),
      ).ok,
    ).toBe(false)
  })

  it.each(['attachment:1', 'https://images.example/result.png', 'media:1'])(
    'rejects an unresolved wire Body image target %s', (target) => {
      const report = validateDraft(draft({
        presentation: { title: 'Result', body: `![Result](${target})` },
      }))
      expect(report).toMatchObject({
        ok: false,
        errors: [expect.objectContaining({ path: 'presentation.body', message: expect.stringContaining(target) })],
      })
    },
  )

  it('accepts remote links and literal image examples in a wire Body', () => {
    expect(validateDraft(draft({ presentation: {
      title: 'Result',
      body: '[Open the result](https://images.example/result.png) and `![sample](attachment:1)`',
    } })).ok).toBe(true)
  })

  it('rejects the deleted detail, singular image, and top-level session shapes', () => {
    const base = draft()
    expect(
      validateDraft({ ...base, presentation: { ...base.presentation, detail: 'legacy' } }).ok,
    ).toBe(false)
    expect(
      validateDraft({
        ...base,
        presentation: { ...base.presentation, image: { media_id: 'med_legacy' } },
      }).ok,
    ).toBe(false)
    expect(validateDraft({ ...base, session: 'legacy-session' }).ok).toBe(false)
  })

  it('reports oversized payloads with payload_too_large', () => {
    const report = validateDraft(
      draft({
        presentation: {
          title: 'T'.repeat(500),
          summary: 'S'.repeat(SUMMARY_MAX_LENGTH),
          body: 'B'.repeat(2000),
        },
        platform: { ios: { custom_data: Object.fromEntries(
          Array.from({ length: 16 }, (_, i) => [`key_${i}`, 'v'.repeat(512)]),
        ) } },
      }),
    )
    expect(report.ok).toBe(false)
    expect(report.errors.some((e) => e.code === 'payload_too_large')).toBe(true)
  })

  it('estimates payload bytes above zero and below the limit for ordinary drafts', () => {
    const bytes = estimateApnsPayloadBytes(draft())
    expect(bytes).toBeGreaterThan(100)
    expect(bytes).toBeLessThan(4096)
  })

  it('adds the fixed APNs reply category and accounts for it in the payload estimate', () => {
    const withoutReply = draft()
    const withReply = draft({ reply: freeTextReply() })
    const envelope = buildApnsEnvelope(withReply, { requestId: 'req_x', deliveryId: 'del_x' }, null)

    expect((envelope.payload['aps'] as Record<string, unknown>)['category']).toBe(REPLY_CATEGORY_ID)
    expect(estimateApnsPayloadBytes(withReply)).toBeGreaterThan(estimateApnsPayloadBytes(withoutReply))
  })

  it('carries the reply window deadline so companions can offer an in-app reply', () => {
    const withReply = draft({ reply: freeTextReply() })
    const deadline = new Date('2026-08-03T09:15:00.000Z')
    const ids = { requestId: 'req_x', deliveryId: 'del_x' }

    const envelope = buildApnsEnvelope(withReply, ids, null, null, deadline)
    expect((envelope.payload['notifai'] as Record<string, unknown>)['reply_expires_at']).toBe(
      '2026-08-03T09:15:00.000Z',
    )

    // No reply requested means no deadline to publish, whatever is passed in.
    const withoutReply = buildApnsEnvelope(draft(), ids, null, null, deadline)
    expect(
      (withoutReply.payload['notifai'] as Record<string, unknown>)['reply_expires_at'],
    ).toBeUndefined()
  })

  it('validates replies on both companion platforms', () => {
    const withReply = draft({ reply: freeTextReply() })

    expect(validateDraft(withReply, IOS_CAPABILITIES_V1).ok).toBe(true)
    // The Mac registers the reply category and answers through the same
    // outbox, so a reply targeted at it is no longer rejected.
    expect(validateDraft(withReply, MACOS_CAPABILITIES_V1).ok).toBe(true)
  })

  it('carries the acknowledgement snapshot on original questions only', () => {
    const ids = { requestId: 'req_x', deliveryId: 'del_x' }
    const question = draft({ reply: freeTextReply() })
    const required = buildApnsEnvelope(question, ids, null, null, new Date(0), null, {
      agentAcknowledgementRequired: true,
    })
    const disabled = buildApnsEnvelope(question, ids, null, null, new Date(0), null, {
      agentAcknowledgementRequired: false,
    })
    const ordinary = buildApnsEnvelope(draft(), ids, null, null, null, null, {
      agentAcknowledgementRequired: true,
    })

    expect(
      (required.payload['notifai'] as Record<string, unknown>)[
        'agent_acknowledgement_required'
      ],
    ).toBe(true)
    expect(
      (disabled.payload['notifai'] as Record<string, unknown>)[
        'agent_acknowledgement_required'
      ],
    ).toBe(false)
    expect(
      (ordinary.payload['notifai'] as Record<string, unknown>)[
        'agent_acknowledgement_required'
      ],
    ).toBeUndefined()
  })

  it('carries acknowledgement availability metadata without its text', () => {
    const sync = draft({
      lifecycle: { tier: 'done', retires_request_id: 'req_original' },
    })
    const envelope = buildApnsEnvelope(
      sync,
      { requestId: 'req_sync', deliveryId: 'del_sync' },
      null,
      null,
      null,
      null,
      null,
      { createdAt: new Date('2026-08-13T12:01:00.000Z'), replyId: 'rpl_native_answer' },
    )
    const notifai = envelope.payload['notifai'] as Record<string, unknown>
    expect(notifai['agent_acknowledgement_available']).toBe(true)
    expect(notifai['agent_acknowledgement_created_at']).toBe('2026-08-13T12:01:00.000Z')
    expect(notifai['agent_acknowledgement_reply_id']).toBe('rpl_native_answer')
    const fcm = buildFcmDataEnvelope(sync, { requestId: 'req_sync', deliveryId: 'del_sync' },
      null, null, null, null, null,
      { createdAt: new Date('2026-08-13T12:01:00.000Z'), replyId: 'rpl_native_answer' })
    expect(JSON.parse(fcm.data.notifai!)).toMatchObject({ agent_acknowledgement_reply_id: 'rpl_native_answer' })
    expect(JSON.stringify(envelope.payload)).not.toContain('I will deploy')
    expect(notifai).not.toHaveProperty('agent_acknowledgement_text')
  })

  it('carries the question set to the device and picks the answering surface', () => {
    const ids = { requestId: 'req_x', deliveryId: 'del_x' }
    const choices = [
      { id: 'staging', label: 'Staging' },
      { id: 'prod', label: 'Production' },
    ]
    const questions = [{ id: 'target', text: 'Deploy where?', choices }]
    const question = draft({ reply: { expires_in_seconds: 3600, questions } })

    const envelope = buildApnsEnvelope(question, ids, null)
    expect((envelope.payload['notifai'] as Record<string, unknown>)['questions']).toEqual(questions)
    // Choices are answered on the content-extension card.
    expect((envelope.payload['aps'] as Record<string, unknown>)['category']).toBe(
      REPLY_CHOICE_CATEGORY_ID,
    )

    // A single free-text question keeps the system inline-reply keyboard, and
    // still carries its question set for the in-app surfaces.
    const text = buildApnsEnvelope(draft({ reply: freeTextReply() }), ids, null)
    expect((text.payload['notifai'] as Record<string, unknown>)['questions']).toHaveLength(1)
    expect((text.payload['aps'] as Record<string, unknown>)['category']).toBe(REPLY_CATEGORY_ID)

    // Several questions are a form, and forms live on the card — even when
    // every question is free text.
    const form = draft({
      reply: {
        expires_in_seconds: 3600,
        questions: [
          { id: 'one', text: 'First?' },
          { id: 'two', text: 'Second?' },
        ],
      },
    })
    const formEnvelope = buildApnsEnvelope(form, ids, null)
    expect((formEnvelope.payload['aps'] as Record<string, unknown>)['category']).toBe(
      REPLY_CHOICE_CATEGORY_ID,
    )
  })

  it('shows the Title and Summary on a closed-choice banner, never the labels or a gesture hint', () => {
    const ids = { requestId: 'req_x', deliveryId: 'del_x' }
    const secretLabel = 'Revoke the leaked production key'
    const questions = [
      {
        id: 'key',
        text: 'The API key in .env.example is live. What now?',
        choices: [
          { id: 'revoke', label: secretLabel },
          { id: 'wait', label: 'Wait for the replacement' },
        ],
      },
    ]
    const questionBody = 'The API key in .env.example is live. What now?'
    const question = draft({
      presentation: { title: 'API key is live', summary: questionBody, body: questionBody },
      reply: { expires_in_seconds: 3600, questions },
    })

    const envelope = buildApnsEnvelope(question, ids, null)
    const alert = (envelope.payload['aps'] as Record<string, unknown>)['alert'] as Record<
      string,
      unknown
    >
    expect(alert).toEqual({ title: 'API key is live', body: questionBody })
    expect(JSON.stringify(alert)).not.toContain(secretLabel)
    expect(JSON.stringify(alert)).not.toContain('Wait for the replacement')
    expect((envelope.payload['aps'] as Record<string, unknown>)['category']).toBe(
      REPLY_CHOICE_CATEGORY_ID,
    )
    expect((envelope.payload['notifai'] as Record<string, unknown>)['questions']).toEqual(questions)
  })

  it('rejects question sets that cannot be answered unambiguously', () => {
    // A reply block with nothing asked is not a question.
    expect(validateDraft(draft({ reply: { expires_in_seconds: 3600 } as never })).ok).toBe(false)

    // Two answers the agent cannot tell apart.
    expect(
      validateDraft(
        draft({
          reply: {
            expires_in_seconds: 3600,
            questions: [
              {
                id: 'q',
                text: 'Yes?',
                choices: [
                  { id: 'yes', label: 'Yes' },
                  { id: 'yes', label: 'Yeah' },
                ],
              },
            ],
          },
        }),
      ),
    ).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ path: 'reply.questions.0.choices' })],
    })

    // Two questions the agent cannot tell apart.
    expect(
      validateDraft(
        draft({
          reply: {
            expires_in_seconds: 3600,
            questions: [
              { id: 'q', text: 'First?' },
              { id: 'q', text: 'Second?' },
            ],
          },
        }),
      ),
    ).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ path: 'reply.questions.1' })],
    })

    // Multi-select needs choices to select between.
    expect(
      validateDraft(
        draft({
          reply: { expires_in_seconds: 3600, questions: [{ id: 'q', text: 'Say more?', multi: true }] },
        }),
      ),
    ).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ path: 'reply.questions.0.multi' })],
    })
  })

  it('rejects the pre-questions reply shape outright', () => {
    // The product is not live and carries no compatibility shims: the old
    // kind/choices reply block is an invalid draft, not a tolerated one.
    const legacy = draft({
      reply: {
        expires_in_seconds: 86400,
        kind: 'choice',
        choices: [
          { id: 'yes', label: 'Yes' },
          { id: 'no', label: 'No' },
        ],
      } as never,
    })
    expect(validateDraft(legacy, IOS_CAPABILITIES_V1).ok).toBe(false)
  })

  it('describes the iOS, Android, and desktop capability contracts', () => {
    expect(CAPABILITIES_V1.describe('ios')?.platform).toBe('ios')
    expect(CAPABILITIES_V1.describe('android')).toBe(ANDROID_CAPABILITIES_V1)
    expect(CAPABILITIES_V1.describe('macos')).toBe(MACOS_CAPABILITIES_V1)
    expect(CAPABILITIES_V1.describe('windows')).toBe(WINDOWS_CAPABILITIES_V1)
    expect(CAPABILITIES_V1.describe('linux')).toBe(LINUX_CAPABILITIES_V1)
    expect(CAPABILITY_DOCUMENTS_V1.map((document) => document.notification_contract_fingerprint))
      .toEqual(CAPABILITY_DOCUMENTS_V1.map(() => NOTIFICATION_CONTRACT_FINGERPRINT))
    for (const document of [MACOS_CAPABILITIES_V1, WINDOWS_CAPABILITIES_V1, LINUX_CAPABILITIES_V1]) {
      expect(document).toMatchObject({ payload_limit_bytes: null, interruption_levels: [] })
      expect(document.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: 'presentation.summary', status: 'supported' }),
          expect.objectContaining({ path: 'presentation.body', status: 'supported' }),
          expect.objectContaining({ path: 'presentation.media', status: 'supported' }),
          expect.objectContaining({ path: 'reply', status: 'supported' }),
          expect.objectContaining({ path: `platform.${document.platform}.sound`, status: 'supported' }),
        ]),
      )
    }
    for (const document of [WINDOWS_CAPABILITIES_V1, LINUX_CAPABILITIES_V1]) {
      expect(document.fields.some((field) => field.path.startsWith(`platform.${document.platform}.`)
        && !field.path.endsWith('.sound'))).toBe(false)
    }
    expect(MACOS_CAPABILITIES_V1.fields.filter((field) => field.path.startsWith('platform.macos.')
      && field.status !== 'supported').map((field) => field.path)).toEqual([
      'platform.macos.badge',
      'platform.macos.thread_id',
      'platform.macos.category',
      'platform.macos.interruption_level',
      'platform.macos.relevance_score',
      'platform.macos.target_content_id',
      'platform.macos.custom_data',
    ])
    expect(ANDROID_CAPABILITIES_V1).toMatchObject({
      platform: 'android',
      payload_limit_bytes: 4096,
      interruption_levels: [],
    })
    expect(ANDROID_CAPABILITIES_V1.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'presentation.media', status: 'downgraded' }),
        expect.objectContaining({ path: 'presentation.body', status: 'supported' }),
        expect.objectContaining({ path: 'reply', status: 'supported' }),
        expect.objectContaining({ path: 'platform.android.sound', status: 'supported' }),
        expect.objectContaining({ path: 'platform.android.thread_id', status: 'downgraded' }),
        expect.objectContaining({ path: 'platform.android.badge', status: 'unsupported' }),
        expect.objectContaining({
          path: 'platform.android.interruption_level',
          status: 'unsupported',
        }),
        expect.objectContaining({ path: 'localization', status: 'unsupported' }),
      ]),
    )
  })

  it('lets the desktop Edge take media and any reply without a provider size limit', () => {
    const rich = draft({
      presentation: {
        title: 'Hi',
        summary: 'Summary',
        body: 'x'.repeat(8000),
        media: [{ media_id: 'med_first' }, { media_id: 'med_second', alt: 'Graph' }],
      },
      reply: {
        expires_in_seconds: 3600,
        questions: [
          { id: 'where', text: 'Deploy where?', choices: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
          { id: 'why', text: 'Why?' },
        ],
      },
      platform: { macos: { sound: 'done' }, windows: { sound: null }, linux: { sound: 'snd_custom' } },
    })

    for (const document of [MACOS_CAPABILITIES_V1, WINDOWS_CAPABILITIES_V1, LINUX_CAPABILITIES_V1]) {
      expect(validateDraft(rich, document)).toEqual({ ok: true, errors: [], warnings: [] })
    }
    // Released CLIs send their iPhone options to macOS too; the Edge ignores them.
    expect(validateDraft(draft({ platform: { macos: { thread_id: 't', interruption_level: 'passive' } } }),
      MACOS_CAPABILITIES_V1)).toEqual({ ok: true, errors: [], warnings: [] })
    expect(validateDraft(draft({ platform: { windows: { thread_id: 't' } } } as never), WINDOWS_CAPABILITIES_V1).ok)
      .toBe(false)
  })

  it('accepts the fingerprint of every earlier schema this one still accepts', () => {
    expect(ACCEPTED_NOTIFICATION_CONTRACT_FINGERPRINTS[0]).toBe(NOTIFICATION_CONTRACT_FINGERPRINT)
    expect(ACCEPTED_NOTIFICATION_CONTRACT_FINGERPRINTS).toContain('notification-draft/e39eb879c1426c91')
    // Before choice descriptions and the recommended choice: those drafts all remain valid.
    expect(ACCEPTED_NOTIFICATION_CONTRACT_FINGERPRINTS).toContain('notification-draft/ef9258bde264376c')
    expect(new Set(ACCEPTED_NOTIFICATION_CONTRACT_FINGERPRINTS).size).toBe(ACCEPTED_NOTIFICATION_CONTRACT_FINGERPRINTS.length)
  })

  it('reports Android native-surface downgrades without rejecting supported in-app behavior', () => {
    const androidDraft = draft({
      presentation: {
        title: 'Choose',
        body: 'Choose a deployment target.',
        media: [{ media_id: 'med_graph' }],
      },
      reply: {
        expires_in_seconds: 3600,
        questions: [
          {
            id: 'target',
            text: 'Deploy where?',
            choices: [
              { id: 'staging', label: 'Staging' },
              { id: 'production', label: 'Production' },
            ],
          },
        ],
      },
      platform: { android: { thread_id: 'deployments' } },
    })

    expect(validateDraft(androidDraft, ANDROID_CAPABILITIES_V1)).toMatchObject({
      ok: true,
      errors: [],
      warnings: expect.arrayContaining([
        expect.objectContaining({
          path: 'reply',
          message: expect.stringContaining('Companion App'),
        }),
        expect.objectContaining({
          path: 'presentation.media',
          message: expect.stringContaining('text notification first'),
        }),
        expect.objectContaining({
          path: 'platform.android.thread_id',
          message: expect.stringContaining('device manufacturer'),
        }),
      ]),
    })
    expect(validateDraft(draft({ reply: freeTextReply() }), ANDROID_CAPABILITIES_V1).warnings).toEqual(
      [],
    )
  })

  it('tells agents which Android builds show a button per choice and which forms open the app', () => {
    expect(ANDROID_CAPABILITIES_V1.fields.find((field) => field.path === 'reply')?.constraints).toMatchObject({
      choice_buttons: { min_app_build: 66, questions: 1, multi_select: false, max_choices: 3, earlier_builds: 'in app' },
      closed_and_multi_question: 'in app',
    })
    const choices = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ id: `c${index}`, label: `Choice ${index}` }))
    const replyWith = (questions: NonNullable<NotificationDraftT['reply']>['questions']) =>
      validateDraft(draft({ reply: { expires_in_seconds: 3600, questions } }), ANDROID_CAPABILITIES_V1).warnings
        .filter((warning) => warning.path === 'reply')
        .map((warning) => warning.message)

    expect(replyWith([{ id: 'q', text: 'Pick', choices: choices(3) }])).toEqual([
      expect.stringContaining('builds before 66'),
    ])
    for (const larger of [
      [{ id: 'q', text: 'Pick', choices: choices(4) }],
      [{ id: 'q', text: 'Pick', choices: choices(2), multi: true }],
      [{ id: 'q', text: 'Pick', choices: choices(2) }, { id: 'w', text: 'Why?' }],
    ]) {
      expect(replyWith(larger)).toEqual([expect.stringContaining('rather than as notification buttons')])
    }
  })

  it('warns when a target requests Time Sensitive behavior without the capability', () => {
    const timeSensitive = draft({
      platform: { ios: { interruption_level: 'time_sensitive' } },
    })
    const active = draft({ platform: { ios: { interruption_level: 'active' } } })

    expect(validateDraft(timeSensitive, IOS_CAPABILITIES_V1)).toMatchObject({
      ok: true,
      warnings: [
        {
          path: 'platform.ios.interruption_level',
          message: expect.stringContaining('Time Sensitive breakthrough is unavailable'),
        },
      ],
    })
    expect(validateDraft(active, IOS_CAPABILITIES_V1).warnings).toEqual([])
  })

  it('uses the same APNs envelope rules for estimation and rendering', () => {
    const withMedia = draft({
      source: {
        session_id: 'sess_example',
        session_label: 'Amber Falcon',
        harness: 'codex',
        branch: 'feature/media',
        worktree: 'media-worktree',
      },
      presentation: {
        title: 'All checks passed',
        summary: 'All checks passed. See the attached graph.',
        body: '**All checks passed.**\n\nSee the attached graph.',
        media: [{ media_id: 'med_example', alt: 'Build graph' }],
      },
      platform: { ios: {} },
    })
    const mediaUrl = 'https://x.invalid/'.padEnd(500, 'a')
    const envelope = buildApnsEnvelope(
      withMedia,
      {
        requestId: 'req_00000000000000000000000000',
        deliveryId: 'del_00000000000000000000000000',
        receiptToken: '0'.repeat(RECEIPT_TOKEN_LENGTH),
        contentToken: '0'.repeat(CONTENT_TOKEN_LENGTH),
        createdAt: new Date(0),
      },
      mediaUrl,
    )
    const aps = envelope.payload['aps'] as Record<string, unknown>
    const alert = aps['alert'] as Record<string, unknown>
    const notifai = envelope.payload['notifai'] as Record<string, unknown>

    expect(alert['body']).toBe('All checks passed. See the attached graph.')
    expect(aps['interruption-level']).toBe('active')
    expect(aps['mutable-content']).toBe(1)
    expect(notifai).toMatchObject({
      summary: 'All checks passed. See the attached graph.',
      has_body: true,
      media_count: 1,
    })
    expect(estimateApnsPayloadBytes(withMedia)).toBe(
      new TextEncoder().encode(JSON.stringify(envelope.payload)).length,
    )
  })

  it('never projects the original 286-character Markdown Body as a broken 256-character prefix', () => {
    const body = `${'A'.repeat(252)}**critical**${'B'.repeat(22)}`
    const brokenPrefix = body.slice(0, 256)
    expect(body).toHaveLength(286)
    expect(brokenPrefix.endsWith('**cr')).toBe(true)

    const rich = draft({
      presentation: {
        title: 'Found the launch issue',
        summary: 'The launch issue is understood and the complete diagnosis is ready.',
        body,
      },
    })
    const identifiers = {
      requestId: 'req_00000000000000000000000000',
      deliveryId: 'del_00000000000000000000000000',
      receiptToken: '0'.repeat(RECEIPT_TOKEN_LENGTH),
      contentToken: '0'.repeat(CONTENT_TOKEN_LENGTH),
      createdAt: new Date(0),
    }
    const apns = buildApnsEnvelope(rich, identifiers)
    const alert = (apns.payload['aps'] as Record<string, unknown>)['alert'] as Record<string, unknown>
    const apnsMetadata = apns.payload['notifai'] as Record<string, unknown>
    const fcmMetadata = JSON.parse(
      buildFcmDataEnvelope(rich, identifiers).data.notifai,
    ) as Record<string, unknown>

    expect(alert['body']).toBe(rich.presentation.summary)
    expect(apnsMetadata).toMatchObject({ summary: rich.presentation.summary, has_body: true })
    expect(fcmMetadata).toMatchObject({ summary: rich.presentation.summary, has_body: true })
    expect(JSON.stringify(apns.payload)).not.toContain(brokenPrefix)
    expect(JSON.stringify(fcmMetadata)).not.toContain(brokenPrefix)
  })

  it('serializes the application-owned Android envelope once inside FCM data', () => {
    const androidDraft = draft({
      kind: 'done',
      project: 'my-app',
      source: {
        session_id: 'sess_example',
        session_label: 'Amber Falcon',
        harness: 'codex',
        branch: 'feature/android',
        worktree: 'android-worktree',
      },
      presentation: {
        title: 'All checks passed',
        summary: 'All checks passed. See the attached graph.',
        body: '**All checks passed.**\n\nSee the attached graph.',
        media: [{ media_id: 'med_example', alt: 'Build graph' }],
      },
      delivery: { ttl_seconds: 3600, collapse_key: 'android-builds' },
      reply: freeTextReply(),
      platform: {
        android: {
          sound: 'done',
          thread_id: 'builds',
          custom_data: { run_id: '42' },
        },
      },
    })
    const envelope = buildFcmDataEnvelope(
      androidDraft,
      {
        requestId: 'req_00000000000000000000000000',
        deliveryId: 'del_00000000000000000000000000',
        receiptToken: '0'.repeat(RECEIPT_TOKEN_LENGTH),
        contentToken: '0'.repeat(CONTENT_TOKEN_LENGTH),
        createdAt: new Date(0),
      },
      'https://x.invalid/'.padEnd(500, 'a'),
      {
        name: 'n'.padEnd(128, 'n'),
        imageUrl: 'https://x.invalid/'.padEnd(500, 'a'),
        avatarRevision: 'a'.repeat(128),
      },
      new Date(0),
      null,
      { agentAcknowledgementRequired: true },
      null,
    )
    const applicationEnvelope = JSON.parse(envelope.data.notifai) as Record<string, unknown>

    expect(envelope.priority).toBe('HIGH')
    expect(envelope.data).toEqual({ notifai: JSON.stringify(applicationEnvelope) })
    expect(applicationEnvelope).toMatchObject({
      schema_version: 1,
      request_id: 'req_00000000000000000000000000',
      delivery_id: 'del_00000000000000000000000000',
      kind: 'question',
      title: 'All checks passed',
      summary: 'All checks passed. See the attached graph.',
      collapse_key: 'android-builds',
      sound: 'done',
      thread_id: 'builds',
      custom_data: { run_id: '42' },
      media_count: 1,
      has_body: true,
      project_avatar_revision: 'a'.repeat(128),
    })
    expect(estimateFcmPayloadBytes(androidDraft)).toBe(
      new TextEncoder().encode(JSON.stringify(envelope.data)).length,
    )
  })

  it('rejects an Android data map above the FCM payload ceiling', () => {
    const oversized = draft({
      presentation: {
        title: 'T'.repeat(512),
        summary: 'S'.repeat(SUMMARY_MAX_LENGTH),
        body: 'B'.repeat(2048),
      },
      platform: {
        android: {
          custom_data: Object.fromEntries(
            Array.from({ length: 16 }, (_, index) => [`key_${index}`, 'v'.repeat(512)]),
          ),
        },
      },
    })

    expect(validateDraft(oversized, ANDROID_CAPABILITIES_V1)).toMatchObject({
      ok: false,
      errors: [
        expect.objectContaining({
          code: 'payload_too_large',
          message: expect.stringContaining('FCM payload'),
        }),
      ],
    })
  })

  it('keeps maximum acknowledgement metadata estimation equal to rendering', () => {
    const maximum = draft({
      presentation: {
        title: 'T'.repeat(512),
        summary: 'S'.repeat(SUMMARY_MAX_LENGTH),
        body: 'B'.repeat(2048),
      },
      lifecycle: { tier: 'done', retires_request_id: 'req_original' },
      delivery: { ttl_seconds: 60, collapse_key: 'c'.repeat(64) },
    })
    const envelope = buildApnsEnvelope(
      maximum,
      {
        requestId: 'req_00000000000000000000000000',
        deliveryId: 'del_00000000000000000000000000',
        receiptToken: '0'.repeat(RECEIPT_TOKEN_LENGTH),
        contentToken: '0'.repeat(CONTENT_TOKEN_LENGTH),
        createdAt: new Date(0),
      },
      null,
      null,
      null,
      null,
      null,
      { createdAt: new Date(0), replyId: 'rpl_00000000000000000000000000' },
    )
    const rendered = new TextEncoder().encode(JSON.stringify(envelope.payload)).length
    expect(estimateApnsPayloadBytes(maximum)).toBe(rendered)
    expect(rendered).toBeLessThanOrEqual(IOS_CAPABILITIES_V1.payload_limit_bytes)
  })
})

describe('question lifecycle (D-A, D-B, D-C)', () => {
  it('renders a done draft as a silent background state sync', () => {
    const retirement = draft({
      lifecycle: { tier: 'done', state: 'answered', retires_request_id: 'req_original' },
      delivery: { ttl_seconds: 60, collapse_key: 'notifai-hook-q1' },
      // Presentation options that would be visible must not survive into the
      // silent form: Apple forbids alert, sound, and badge alongside
      // content-available.
      platform: { ios: { sound: 'done', badge: 2, interruption_level: 'time_sensitive' } },
    })
    const envelope = buildApnsEnvelope(retirement, { requestId: 'req_x', deliveryId: 'del_x' }, null)

    expect(envelope.payload['aps']).toEqual({
      'content-available': 1,
      'mutable-content': 1,
    })
    expect(envelope.pushType).toBe('background')
    // 5 is the only legal priority for a background push.
    expect(envelope.priority).toBe(5)
    const notifai = envelope.payload['notifai'] as Record<string, unknown>
    // The lifecycle and the two correlation ids are the whole message: the
    // collapse key removes the DELIVERED notification, retires_request_id
    // finds the on-device HISTORY entry and marks it done.
    expect(notifai['lifecycle']).toEqual({
      tier: 'done',
      state: 'answered',
      retires_request_id: 'req_original',
    })
    expect(notifai['retires_request_id']).toBe('req_original')
    expect(notifai['collapse_key']).toBe('notifai-hook-q1')
  })

  it('publishes retires_request_id only on a done draft', () => {
    const ids = { requestId: 'req_x', deliveryId: 'del_x' }
    // Schema-valid but meaningless: an end detail on a live tier is rejected.
    expect(
      validateDraft(
        draft({ lifecycle: { tier: 'needs_you', retires_request_id: 'req_original' } }),
      ),
    ).toMatchObject({
      ok: false,
      errors: [
        expect.objectContaining({ code: 'invalid_request', path: 'lifecycle.retires_request_id' }),
      ],
    })
    // An alert never carries the retirement pointer.
    const plain = buildApnsEnvelope(draft(), ids, null)
    expect((plain.payload['notifai'] as Record<string, unknown>)['retires_request_id']).toBeUndefined()
  })

  it('keeps needs-you and lifecycle-less drafts as alerts', () => {
    const ids = { requestId: 'req_x', deliveryId: 'del_x' }
    const question = draft({ lifecycle: { tier: 'needs_you' }, reply: freeTextReply(3600) })
    const envelope = buildApnsEnvelope(question, ids, null)

    expect(envelope.pushType).toBe('alert')
    expect((envelope.payload['aps'] as Record<string, unknown>)['alert']).toBeDefined()
    expect((envelope.payload['notifai'] as Record<string, unknown>)['lifecycle']).toEqual({
      tier: 'needs_you',
    })

    // Absent means new: pre-lifecycle clients change meaning for nothing.
    const plain = buildApnsEnvelope(draft(), ids, null)
    expect(plain.pushType).toBe('alert')
    expect((plain.payload['notifai'] as Record<string, unknown>)['lifecycle']).toBeUndefined()
  })

  it('rejects invalid lifecycle end states', () => {
    expect(
      validateDraft(draft({ lifecycle: { tier: 'needs_you', state: 'answered' } })),
    ).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ code: 'invalid_request', path: 'lifecycle.state' })],
    })
    expect(
      validateDraft(draft({ lifecycle: { tier: 'done', state: 'superseded' } as never })),
    ).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ code: 'invalid_request', path: 'lifecycle.state' })],
    })
  })
})

describe('notification kind', () => {
  const notifaiKeyOf = (d: NotificationDraftT) =>
    buildApnsEnvelope(d, { requestId: 'req_k', deliveryId: 'del_k' }, null).payload[
      'notifai'
    ] as Record<string, unknown>

  it('omits the default so it costs nothing in a 4096-byte envelope', () => {
    expect(notifaiKeyOf(draft({}))).not.toHaveProperty('kind')
    expect(notifaiKeyOf(draft({ kind: 'update' }))).not.toHaveProperty('kind')
    expect(effectiveKind(draft({}))).toBe('update')
  })

  it('carries finished work to the device', () => {
    expect(notifaiKeyOf(draft({ kind: 'done' }))['kind']).toBe('done')
    // The pre-flight size check shares the assembly, so a new key can never be
    // charged to the 4096-byte budget at send time but not at estimate time.
    expect(estimateApnsPayloadBytes(draft({ kind: 'done' }), 'ios')).toBeGreaterThan(
      estimateApnsPayloadBytes(draft({}), 'ios'),
    )
  })

  it('derives question from the reply window rather than trusting the label', () => {
    // A reply block is a question by construction, so the sender cannot get
    // this one wrong — and cannot get it wrong in the other direction either.
    const asked = draft({ reply: freeTextReply(3600) })
    expect(effectiveKind(asked)).toBe('question')
    expect(notifaiKeyOf(asked)['kind']).toBe('question')
    expect(effectiveKind(draft({ kind: 'done', reply: freeTextReply(3600) }))).toBe(
      'question',
    )
  })

  it('rejects a question nobody can answer', () => {
    expect(validateDraft(draft({ kind: 'question' }))).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ code: 'invalid_request', path: 'kind' })],
    })
    expect(validateDraft(draft({ kind: 'question', reply: freeTextReply(3600) })).ok).toBe(
      true,
    )
  })

  it('uses the bundled Update tone while preserving an explicit Device default', () => {
    const envelope = (sound?: 'default' | 'update') => buildApnsEnvelope(
      draft({ kind: 'update', platform: { ios: sound ? { sound } : {} } }),
      { requestId: 'req_update', deliveryId: 'del_update' }, null,
    ).payload['aps'] as Record<string, unknown>
    expect(envelope()['sound']).toBe('update.caf')
    expect(envelope('update')['sound']).toBe('update.caf')
    expect(envelope('default')['sound']).toBe('default')
    const fcm = JSON.parse(buildFcmDataEnvelope(draft({ kind: 'update' }), {
      requestId: 'req_update', deliveryId: 'del_update',
    }).data.notifai) as Record<string, unknown>
    expect(fcm['sound']).toBe('update')
    expect(fcm['sound_fallback']).toBe('update')
  })

  it('carries failed and blocked as closed semantic kinds', () => {
    expect(validateDraft(draft({ kind: 'failed' })).ok).toBe(true)
    expect(validateDraft(draft({ kind: 'blocked' })).ok).toBe(true)
    expect(notifaiKeyOf(draft({ kind: 'failed' }))['kind']).toBe('failed')
    expect(notifaiKeyOf(draft({ kind: 'blocked' }))['kind']).toBe('blocked')
    expect(
      (buildApnsEnvelope(draft({ kind: 'failed' }), { requestId: 'req_k', deliveryId: 'del_k' }, null)
        .payload['aps'] as Record<string, unknown>)['sound'],
    ).toBe('alert.caf')
    expect(
      (buildApnsEnvelope(draft({ kind: 'blocked' }), { requestId: 'req_k', deliveryId: 'del_k' }, null)
        .payload['aps'] as Record<string, unknown>)['sound'],
    ).toBe('attention.caf')
    expect(
      (
        buildApnsEnvelope(
          draft({ platform: { ios: { sound: 'snd_chime' } } }),
          { requestId: 'req_custom_sound', deliveryId: 'del_custom_sound' },
          null,
        ).payload['aps'] as Record<string, unknown>
      )['sound'],
    ).toBe('notifai-snd_chime.wav')
  })

  it('emits a distinct silent sound-library sync without alert, sound, or badge', () => {
    expect(buildSoundLibrarySyncEnvelope()).toEqual({
      payload: {
        aps: { 'content-available': 1 },
        notifai: { sync: 'sound_library' },
      },
      priority: 5,
      pushType: 'background',
    })
  })

  it('rejects a kind outside the closed vocabulary', () => {
    expect(
      validateDraft(draft({ kind: 'progress' } as unknown as Partial<NotificationDraftT>)).ok,
    ).toBe(false)
  })
})

describe('summarizeOverall', () => {
  it('is pending while any delivery is unsettled', () => {
    expect(summarizeOverall(['queued', 'provider_accepted'])).toBe('pending')
    expect(summarizeOverall(['retry_scheduled'])).toBe('pending')
  })
  it('classifies settled sets', () => {
    expect(summarizeOverall(['provider_accepted', 'provider_accepted'])).toBe('provider_accepted_all')
    expect(summarizeOverall(['provider_rejected', 'expired'])).toBe('provider_rejected_all')
    expect(summarizeOverall(['provider_accepted', 'outcome_unknown'])).toBe('provider_accepted_partial')
  })
  it('is pending for the empty set', () => {
    expect(summarizeOverall([])).toBe('pending')
  })
})

describe('APNs envelope rendering', () => {
  it('marks every APNs envelope as mutable so the NSE can record history', () => {
    const alert = buildApnsEnvelope(draft(), { requestId: 'req_x', deliveryId: 'del_x' }, null)
    expect((alert.payload['aps'] as Record<string, unknown>)['mutable-content']).toBe(1)

    const retirement = buildApnsEnvelope(
      draft({ lifecycle: { tier: 'done', retires_request_id: 'req_old' } }),
      { requestId: 'req_x', deliveryId: 'del_x' },
      null,
    )
    expect((retirement.payload['aps'] as Record<string, unknown>)['mutable-content']).toBe(1)
  })

  it('carries structured source context without copying opaque ids into the alert', () => {
    const withSource = draft({
      project: 'my-app',
      source: {
        session_id: 'sess_abc123',
        session_label: 'Amber Falcon',
        harness: 'claude-code',
        branch: 'feature/content',
        worktree: 'content-pass',
      },
    })
    expect(validateDraft(withSource).ok).toBe(true)
    const envelope = buildApnsEnvelope(
      withSource,
      { requestId: 'req_x', deliveryId: 'del_x' },
      null,
    )
    const notifai = envelope.payload['notifai'] as Record<string, unknown>
    expect(notifai).toMatchObject({
      session_id: 'sess_abc123',
      session_label: 'Amber Falcon',
      harness: 'claude-code',
      branch: 'feature/content',
      worktree: 'content-pass',
    })
    expect(JSON.stringify((envelope.payload['aps'] as Record<string, unknown>)['alert'])).not.toContain(
      'sess_abc123',
    )
  })

  it('uses the same excerpt, media, and Source Context rules for estimation and rendering', () => {
    const withContent = draft({
      source: {
        session_id: 'sess_exact',
        session_label: 'Amber Falcon',
        harness: 'codex',
        branch: 'feature/content',
        worktree: 'content-pass',
      },
      presentation: {
        title: 'Hi',
        summary: 'Result: all checks passed.',
        body: '# Result\n\nAll **checks** passed.',
        media: [{ media_id: 'med_example' }, { media_id: 'med_second', alt: 'Graph' }],
      },
      platform: { ios: {} },
    })
    const mediaUrl = 'https://x.invalid/'.padEnd(500, 'a')
    const envelope = buildApnsEnvelope(
      withContent,
      {
        requestId: 'req_00000000000000000000000000',
        deliveryId: 'del_00000000000000000000000000',
        // Every real dispatch carries one, so the estimate reserves its width.
        receiptToken: '0'.repeat(RECEIPT_TOKEN_LENGTH),
        contentToken: '0'.repeat(CONTENT_TOKEN_LENGTH),
        createdAt: new Date(0),
      },
      mediaUrl,
    )
    const aps = envelope.payload['aps'] as Record<string, unknown>
    const notifai = envelope.payload['notifai'] as Record<string, unknown>

    expect(aps['interruption-level']).toBe('active')
    expect(aps['mutable-content']).toBe(1)
    expect((aps['alert'] as Record<string, unknown>)['body']).toBe('Result: all checks passed.')
    expect(notifai).toMatchObject({
      session_id: 'sess_exact',
      session_label: 'Amber Falcon',
      harness: 'codex',
      branch: 'feature/content',
      worktree: 'content-pass',
      summary: 'Result: all checks passed.',
      has_body: true,
      media_count: 2,
      media_url: mediaUrl,
    })
    expect(estimateApnsPayloadBytes(withContent)).toBe(
      new TextEncoder().encode(JSON.stringify(envelope.payload)).length,
    )
  })

  it('adds only server-derived answer context to a retirement envelope', () => {
    const envelope = buildApnsEnvelope(
      draft({ lifecycle: { tier: 'done', state: 'answered_elsewhere', retires_request_id: 'req_old' } }),
      { requestId: 'req_x', deliveryId: 'del_x' },
      null,
      null,
      null,
      { answeredVia: 'the paired iPhone', answer: 'Ship it' },
    )
    const notifai = envelope.payload['notifai'] as Record<string, unknown>
    expect(notifai['answered_via']).toBe('the paired iPhone')
    expect(notifai['answer']).toBe('Ship it')
  })

  it('accepts failed and blocked without coupling kind to banner text', () => {
    for (const kind of ['failed', 'blocked'] as const) {
      const typed = draft({ kind })
      expect(validateDraft(typed).ok).toBe(true)
      const envelope = buildApnsEnvelope(
        typed,
        { requestId: 'req_kind', deliveryId: 'del_kind' },
        null,
      )
      expect((envelope.payload['notifai'] as Record<string, unknown>)['kind']).toBe(kind)
      expect((envelope.payload['aps'] as Record<string, unknown>)['alert']).toEqual({
        title: 'Build finished',
        body: 'All checks passed.',
      })
      expect((envelope.payload['aps'] as Record<string, unknown>)['sound']).toBe(
        kind === 'failed' ? 'alert.caf' : 'attention.caf',
      )
      expect(typed.platform).toBeUndefined()
    }
  })

  it('names custom APNs sounds as notifai-<id>.wav', () => {
    const envelope = buildApnsEnvelope(
      draft({ platform: { ios: { sound: 'snd_chime' } } }),
      { requestId: 'req_custom_sound', deliveryId: 'del_custom_sound' },
      null,
    )
    expect((envelope.payload['aps'] as Record<string, unknown>)['sound']).toBe('notifai-snd_chime.wav')
  })
})

describe('unified content and Source Context schema', () => {
  it('accepts the body, media, alt, and source upper bounds', () => {
    const media = Array.from({ length: MEDIA_MAX_ITEMS }, (_, index) => ({
      media_id: `med_${index}`,
      alt: 'a'.repeat(256),
    }))
    expect(
      validateDraft(
        draft({
          presentation: { title: 'T', body: 'b'.repeat(BODY_MAX_LENGTH), media },
          source: {
            session_id: 's'.repeat(128),
            session_label: 'l'.repeat(64),
            session_label_source: 'semantic',
            harness: 'claude-code',
            branch: 'b'.repeat(128),
            worktree: 'w'.repeat(64),
          },
        }),
      ).ok,
    ).toBe(true)
  })

  it('enforces the session label bound for astral characters', () => {
    expect(
      validateDraft(
        draft({ source: { session_id: 'sess_emoji', session_label: '😀'.repeat(32) } }),
      ).ok,
    ).toBe(true)
    expect(
      validateDraft(
        draft({ source: { session_id: 'sess_emoji', session_label: '😀'.repeat(33) } }),
      ).ok,
    ).toBe(false)
  })

  it('rejects every bound just beyond its limit', () => {
    expect(
      validateDraft(
        draft({ presentation: { title: 'T', body: 'b'.repeat(BODY_MAX_LENGTH + 1) } }),
      ).ok,
    ).toBe(false)
    expect(
      validateDraft(
        draft({
          presentation: {
            title: 'T',
            body: 'B',
            media: Array.from({ length: MEDIA_MAX_ITEMS + 1 }, (_, index) => ({
              media_id: `med_${index}`,
            })),
          },
        }),
      ).ok,
    ).toBe(false)
    expect(
      validateDraft(
        draft({
          presentation: {
            title: 'T',
            body: 'B',
            media: [{ media_id: 'med_1', alt: 'a'.repeat(257) }],
          },
        }),
      ).ok,
    ).toBe(false)
    expect(validateDraft(draft({ source: { session_id: 's'.repeat(129) } })).ok).toBe(false)
    expect(
      validateDraft(draft({ source: { session_id: 's', harness: 'Claude Code' } })).ok,
    ).toBe(false)
  })

  it('requires a real session identity behind a human label but permits an id alone', () => {
    expect(validateDraft(draft({ source: { session_id: 'sess_exact' } })).ok).toBe(true)
    expect(validateDraft(draft({ source: { session_label: 'Amber Falcon' } }))).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ path: 'source.session_label' })],
    })
  })

  it('requires label provenance to accompany an Agent Session label', () => {
    expect(
      validateDraft(
        draft({
          source: {
            session_id: 'sess_exact',
            session_label: 'Generated fallback',
            session_label_source: 'fallback',
          },
        }),
      ).ok,
    ).toBe(true)
    expect(
      validateDraft(
        draft({ source: { session_id: 'sess_exact', session_label_source: 'semantic' } }),
      ),
    ).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ path: 'source.session_label_source' })],
    })
    expect(
      validateDraft(
        draft({
          source: {
            session_id: 'sess_exact',
            session_label: 'Semantic title',
            session_label_source: 'semantic',
            session_label_previous_source: 'fallback',
          },
        }),
      ).ok,
    ).toBe(true)
    expect(
      validateDraft(
        draft({
          source: {
            session_id: 'sess_exact',
            session_label: 'Generated fallback',
            session_label_source: 'fallback',
            session_label_previous_source: 'fallback',
          },
        }),
      ),
    ).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ path: 'source.session_label_previous_source' })],
    })
  })

  it('rejects unattached canonical media references and accepts attached ones', () => {
    const unattached = validateDraft(
      draft({
        presentation: {
          title: 'T',
          body: '![Graph](media:med_missing)',
          media: [{ media_id: 'med_other' }],
        },
      }),
    )
    expect(unattached.ok).toBe(false)
    expect(unattached.errors).toEqual([
      expect.objectContaining({
        path: 'presentation.body',
        message: expect.stringContaining('med_missing'),
      }),
    ])

    expect(
      validateDraft(
        draft({
          presentation: {
            title: 'T',
            body: '![Graph](media:med_attached)',
            media: [{ media_id: 'med_attached', alt: 'Graph' }],
          },
        }),
      ).warnings,
    ).toEqual([])
  })

  it('rejects deleted detail, singular image, and top-level session fields', () => {
    for (const legacy of [
      { presentation: { title: 'T', body: 'B', detail: 'legacy' } },
      { presentation: { title: 'T', body: 'B', image: { media_id: 'med_legacy' } } },
      { session: 'sess_legacy' },
    ]) {
      expect(validateDraft({ ...draft(), ...legacy }).ok).toBe(false)
    }
  })

  it('publishes the canonical capability entries and downgrade', () => {
    expect(IOS_CAPABILITIES_V1.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'presentation.summary',
          constraints: expect.objectContaining({
            required: true,
            max_length: SUMMARY_MAX_LENGTH,
            format: 'plain_text',
            surfaces: ['banner', 'list', 'focused_fallback'],
          }),
        }),
        expect.objectContaining({
          path: 'presentation.body',
          constraints: expect.objectContaining({
            required: false,
            max_length: BODY_MAX_LENGTH,
            format: 'markdown',
            surface: 'focused',
            remote_images: 'not fetched',
          }),
        }),
        expect.objectContaining({
          path: 'presentation.media',
          status: 'supported',
          constraints: expect.objectContaining({
            max_items: MEDIA_MAX_ITEMS,
            max_bytes_per_item: NOTIFICATION_IMAGE_MAX_BYTES,
            media_types: ['jpeg', 'png', 'gif', 'mp4'],
            representative: 'first resolvable',
            banner_shows: 'one representative + count',
          }),
        }),
        expect.objectContaining({ path: 'source', status: 'supported' }),
      ]),
    )
    expect(MACOS_CAPABILITIES_V1.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'presentation.media',
          status: 'supported',
          constraints: expect.objectContaining({
            max_items: MEDIA_MAX_ITEMS,
            max_bytes_per_item: NOTIFICATION_IMAGE_MAX_BYTES,
            media_types: ['jpeg', 'png', 'gif', 'mp4'],
            representative: 'first resolvable',
          }),
        }),
        expect.objectContaining({ path: 'source', status: 'supported' }),
      ]),
    )
    expect(IOS_CAPABILITIES_V1.fields.some((field) => field.path === 'presentation.detail')).toBe(
      false,
    )
    expect(IOS_CAPABILITIES_V1.fields.some((field) => field.path === 'presentation.image')).toBe(
      false,
    )
  })
})

describe('Alpha access Distribution Lane query hint', () => {
  it('names the singular dashboard query key', () => {
    expect(ALPHA_ACCESS_LANE_QUERY_PARAM).toBe('distribution_lane')
  })

  it('accepts only the two active lanes', () => {
    expect(parseAlphaAccessLaneHint('iphone_testflight')).toBe('iphone_testflight')
    expect(parseAlphaAccessLaneHint('android_firebase')).toBe('android_firebase')
    expect(ALPHA_ACCESS_DISTRIBUTION_LANES).toEqual(['iphone_testflight', 'android_firebase'])
  })

  it('rejects unknown, empty, and absent values', () => {
    expect(parseAlphaAccessLaneHint('mac_testflight')).toBeNull()
    expect(parseAlphaAccessLaneHint('IPHONE_TESTFLIGHT')).toBeNull()
    expect(parseAlphaAccessLaneHint('iphone_testflight,android_firebase')).toBeNull()
    expect(parseAlphaAccessLaneHint('')).toBeNull()
    expect(parseAlphaAccessLaneHint(null)).toBeNull()
    expect(parseAlphaAccessLaneHint(undefined)).toBeNull()
  })
})

describe('Body in the push', () => {
  const ids = {
    requestId: 'req_00000000000000000000000000',
    deliveryId: 'del_00000000000000000000000000',
    receiptToken: '0'.repeat(RECEIPT_TOKEN_LENGTH),
    contentToken: 'c'.repeat(CONTENT_TOKEN_LENGTH),
    createdAt: new Date(0),
  }
  const LIMIT = 4096
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
  const notifaiOf = (payload: Record<string, unknown>) => payload['notifai'] as Record<string, unknown>

  it('carries a Body that fits and drops the content token when nothing else is left to fetch', () => {
    const body = '## Result\n\nAll **12** checks passed — see `ci.yml`.'
    const rendered = buildApnsEnvelope(draft({ presentation: { title: 'Build', summary: 'Green.', body } }), ids, null)
    expect(notifaiOf(rendered.payload)['content_token']).toBe(ids.contentToken)

    const pushed = withPushedApnsContent(rendered.payload, draft({ presentation: { title: 'Build', summary: 'Green.', body } }), LIMIT)
    expect(notifaiOf(pushed)).toMatchObject({ body, has_body: true })
    expect(notifaiOf(pushed)['content_token']).toBeUndefined()
    // Only the custom key changes; the banner still shows the Summary.
    expect(pushed['aps']).toEqual(rendered.payload['aps'])
  })

  it('keeps the content token beside a pushed Body when the request has images to fetch', () => {
    const withMedia = draft({ presentation: { title: 'Shots', summary: 'Two screenshots.', body: 'Before and after.', media: [{ media_id: 'med_a' }, { media_id: 'med_b' }] } })
    const rendered = buildApnsEnvelope(withMedia, ids, 'https://x.invalid/preview.webp')
    const pushed = withPushedApnsContent(rendered.payload, withMedia, LIMIT)
    expect(notifaiOf(pushed)).toMatchObject({ body: 'Before and after.', content_token: ids.contentToken, media_count: 2 })
  })

  it('omits a Body that would leave less than the headroom, and keeps has_body and the token', () => {
    const base = draft({ presentation: { title: 'Build', summary: 'Green.', body: 'x' } })
    const baseBytes = bytes(withPushedApnsContent(buildApnsEnvelope(base, ids, null).payload, base, LIMIT))
    // Grow the Body until the pushed payload sits exactly on the budget, then one byte past it.
    const fitting = 'x'.repeat(1 + LIMIT - PUSHED_BODY_HEADROOM_BYTES - baseBytes)
    const atBudget = draft({ presentation: { title: 'Build', summary: 'Green.', body: fitting } })
    const pushedAtBudget = withPushedApnsContent(buildApnsEnvelope(atBudget, ids, null).payload, atBudget, LIMIT)
    expect(bytes(pushedAtBudget)).toBe(LIMIT - PUSHED_BODY_HEADROOM_BYTES)
    expect(notifaiOf(pushedAtBudget)['body']).toBe(fitting)

    const over = draft({ presentation: { title: 'Build', summary: 'Green.', body: `${fitting}x` } })
    const rendered = buildApnsEnvelope(over, ids, null)
    const notPushed = withPushedApnsContent(rendered.payload, over, LIMIT)
    expect(notPushed).toBe(rendered.payload)
    expect(notifaiOf(notPushed)).toMatchObject({ has_body: true, content_token: ids.contentToken })
    expect(notifaiOf(notPushed)['body']).toBeUndefined()
  })

  it('never adds a Body to a silent retirement or to a request without one', () => {
    const retirement = draft({ lifecycle: { tier: 'done', state: 'answered', retires_request_id: 'req_original' } })
    const silent = buildApnsEnvelope(retirement, ids, null)
    expect(withPushedApnsContent(silent.payload, retirement, LIMIT)).toBe(silent.payload)

    const summaryOnly = draft({ presentation: { title: 'Build', summary: 'Green.', body: undefined } })
    const plain = buildApnsEnvelope(summaryOnly, ids, null)
    expect(notifaiOf(plain.payload)['content_token']).toBeUndefined()
    expect(withPushedApnsContent(plain.payload, summaryOnly, LIMIT)).toBe(plain.payload)
  })

  it('carries a Body that fits inside the Android envelope, counting its escaping', () => {
    const body = 'Line one\n"quoted" — ünïcode'
    const android = draft({ presentation: { title: 'Build', summary: 'Green.', body } })
    const data = buildFcmDataEnvelope(android, ids, null).data
    const pushed = withPushedFcmContent(data, android, LIMIT)
    const envelope = JSON.parse(pushed['notifai']!) as Record<string, unknown>
    expect(envelope).toMatchObject({ body, has_body: true })
    expect(envelope['content_token']).toBeUndefined()

    const huge = draft({ presentation: { title: 'Build', summary: 'Green.', body: '"'.repeat(2000) } })
    const hugeData = buildFcmDataEnvelope(huge, ids, null).data
    // 2,000 quotes are 4,000 bytes once escaped inside the envelope string, and 8,000 inside the map.
    expect(withPushedFcmContent(hugeData, huge, LIMIT)).toBe(hugeData)
  })

  it('reserves the content token in the estimate only for requests with a Body or media', () => {
    const withBody = draft()
    const tokenBytes = bytes({ content_token: '0'.repeat(CONTENT_TOKEN_LENGTH) }) - bytes({}) + 1
    const withoutBody = { ...withBody, presentation: { ...withBody.presentation, body: undefined } }
    expect(estimateApnsPayloadBytes(withBody) - estimateApnsPayloadBytes(withoutBody)).toBe(
      tokenBytes + bytes({ has_body: true }) - bytes({}) + 1,
    )
  })
})

describe('choice descriptions and the recommended choice', () => {
  const ids = {
    requestId: 'req_00000000000000000000000000',
    deliveryId: 'del_00000000000000000000000000',
    receiptToken: '0'.repeat(RECEIPT_TOKEN_LENGTH),
    contentToken: 'c'.repeat(CONTENT_TOKEN_LENGTH),
    createdAt: new Date(0),
  }
  const LIMIT = 4096
  const notifaiOf = (payload: Record<string, unknown>) => payload['notifai'] as Record<string, unknown>
  const choices = [
    { id: 'now', label: 'Deploy now', description: 'Ships 0007 to production; about two minutes of downtime.', recommended: true as const },
    { id: 'later', label: 'Wait for off-peak', description: 'Deploys at 02:00 UTC with no visible downtime.' },
    { id: 'hold', label: 'Hold' },
  ]
  const asking = (questionChoices: NonNullable<NotificationDraftT['reply']>['questions'][number]['choices'] = choices,
    body?: string) =>
    draft({
      presentation: { title: 'Deploy 0007?', summary: 'Deploy migration 0007 to production?', body },
      reply: { expires_in_seconds: 86400, questions: [{ id: 'deploy', text: 'Deploy migration 0007?', choices: questionChoices }] },
    })

  it('accepts multiline option previews and fetches them when they exceed the push budget', () => {
    const preview = '┌─────┐\n│ A B │\n└─────┘'
    const withPreview = asking([{ id: 'a', label: 'Grid', preview }, { id: 'b', label: 'List' }])
    expect(validateDraft(withPreview).ok).toBe(true)
    const compact = buildApnsEnvelope(withPreview, ids)
    expect(notifaiOf(withPushedApnsContent(compact.payload, withPreview, LIMIT))).toMatchObject({ has_choice_descriptions: true, questions: [{ choices: [{ preview }, {}] }] })
    const wordy = asking(Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, label: `Choice ${i}`, preview: 'x'.repeat(4000) })))
    expect(validateDraft(wordy).ok).toBe(true)
    const large = buildApnsEnvelope(wordy, ids)
    expect(new TextEncoder().encode(JSON.stringify(large.payload)).length).toBeLessThanOrEqual(LIMIT)
    expect(notifaiOf(large.payload)).toMatchObject({ has_choice_descriptions: true, content_token: ids.contentToken })
    expect(JSON.stringify(notifaiOf(large.payload)['questions'])).not.toContain('preview')
    expect(validateDraft(asking([{ id: 'a', label: 'A', preview: 'x'.repeat(4001) }, { id: 'b', label: 'B' }])).ok).toBe(false)
  })

  it('accepts one plain-text line per choice and at most one recommended choice', () => {
    expect(validateDraft(asking())).toEqual({ ok: true, errors: [], warnings: [] })
    const longest = 'é'.repeat(CHOICE_DESCRIPTION_MAX_LENGTH)
    expect(validateDraft(asking([{ id: 'a', label: 'A', description: longest }, { id: 'b', label: 'B' }])).ok).toBe(true)
    // Code points, not UTF-16 units: an astral character counts once.
    expect(validateDraft(asking([{ id: 'a', label: 'A', description: '🚀'.repeat(CHOICE_DESCRIPTION_MAX_LENGTH) }, { id: 'b', label: 'B' }])).ok).toBe(true)
    for (const description of [`${longest}x`, 'Two\nlines', '   ', '']) {
      expect(validateDraft(asking([{ id: 'a', label: 'A', description }, { id: 'b', label: 'B' }])).ok).toBe(false)
    }
    expect(validateDraft(asking([{ id: 'a', label: 'A', recommended: false as never }, { id: 'b', label: 'B' }])).ok).toBe(false)
    const twice = validateDraft(asking([{ id: 'a', label: 'A', recommended: true }, { id: 'b', label: 'B', recommended: true }]))
    expect(twice.errors).toEqual([{ code: 'invalid_request', path: 'reply.questions.0.choices', message: 'Recommend at most one choice per question.' }])
  })

  it('pushes the recommended marker always and the descriptions only when they fit, before the Body', () => {
    const asked = asking(choices, 'Context for the deploy.')
    const rendered = buildApnsEnvelope(asked, ids, null)
    const base = notifaiOf(rendered.payload)
    expect(base['has_choice_descriptions']).toBe(true)
    expect(base['questions']).toEqual([{ id: 'deploy', text: 'Deploy migration 0007?', choices: [
      { id: 'now', label: 'Deploy now', recommended: true },
      { id: 'later', label: 'Wait for off-peak' },
      { id: 'hold', label: 'Hold' },
    ] }])
    expect(base['content_token']).toBe(ids.contentToken)

    const pushed = notifaiOf(withPushedApnsContent(rendered.payload, asked, LIMIT))
    expect(pushed['questions']).toEqual(asked.reply!.questions)
    expect(pushed).toMatchObject({ body: 'Context for the deploy.', has_choice_descriptions: true })
    // Everything arrived, so nothing is left to fetch.
    expect(pushed['content_token']).toBeUndefined()
  })

  it('keeps the descriptions out of the size estimate, so they never make a question too large to send', () => {
    const without = asking(choices.map(({ description: _d, ...choice }) => choice))
    const flag = new TextEncoder().encode(',"has_choice_descriptions":true').length
    const token = new TextEncoder().encode(`,"content_token":"${'0'.repeat(CONTENT_TOKEN_LENGTH)}"`).length
    expect(estimateApnsPayloadBytes(asking()) - estimateApnsPayloadBytes(without)).toBe(flag + token)
    expect(estimateFcmPayloadBytes(asking()) - estimateFcmPayloadBytes(without)).toBe(
      new TextEncoder().encode(JSON.stringify(',"has_choice_descriptions":true')).length - 2,
    )
  })

  it('leaves descriptions to the content fetch when they do not fit, keeping the token', () => {
    const wordy = 'w'.repeat(CHOICE_DESCRIPTION_MAX_LENGTH)
    const questions = Array.from({ length: 4 }, (_, index) => ({
      id: `q${index}`,
      text: `Question ${index}?`,
      choices: Array.from({ length: 6 }, (_, position) => ({ id: `c${position}`, label: `Choice ${position}`, description: wordy })),
    }))
    const big = draft({ presentation: { title: 'Form', summary: 'Four questions.', body: 'Short.' },
      reply: { expires_in_seconds: 86400, questions } })
    expect(validateDraft(big).ok).toBe(true)
    const rendered = buildApnsEnvelope(big, ids, null)
    const pushed = notifaiOf(withPushedApnsContent(rendered.payload, big, LIMIT))
    expect(JSON.stringify(pushed['questions'])).not.toContain(wordy)
    // The Body still fits on its own, and the token stays for the descriptions.
    expect(pushed).toMatchObject({ body: 'Short.', has_choice_descriptions: true, content_token: ids.contentToken })

    const data = buildFcmDataEnvelope(big, ids, null).data
    const envelope = JSON.parse(withPushedFcmContent(data, big, LIMIT)['notifai']!) as Record<string, unknown>
    expect(JSON.stringify(envelope['questions'])).not.toContain(wordy)
    expect(envelope).toMatchObject({ body: 'Short.', has_choice_descriptions: true })
  })

  it('carries descriptions that fit inside the Android envelope', () => {
    const asked = asking()
    const data = buildFcmDataEnvelope(asked, ids, null).data
    expect(JSON.parse(data['notifai']!)['questions'][0].choices[0]).toEqual({ id: 'now', label: 'Deploy now', recommended: true })
    const envelope = JSON.parse(withPushedFcmContent(data, asked, LIMIT)['notifai']!) as Record<string, unknown>
    expect(envelope['questions']).toEqual(asked.reply!.questions)
  })
})

describe("push size with the Project's real identity", () => {
  const identity = {
    name: 'Notifai',
    imageUrl: 'https://notifai.invalid/api/v1/projects/proj_AAAAAAAAAAAAAAAAAAAAAA/avatar.png?rev=generated%3Av1',
    avatarRevision: 'generated:v1',
  }
  const inProject = draft({
    project: 'notifai',
    source: { session_id: 'session-1', session_label: 'Gentle Salmon' },
    reply: { expires_in_seconds: 3600, questions: [{ id: 'q1', text: 'Ship it?', choices: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }] },
  })

  it('estimates the exact envelope for the identity given', () => {
    const ids = {
      requestId: 'req_00000000000000000000000000',
      deliveryId: 'del_00000000000000000000000000',
      receiptToken: '0'.repeat(RECEIPT_TOKEN_LENGTH),
      contentToken: '0'.repeat(CONTENT_TOKEN_LENGTH),
      createdAt: new Date(0),
    }
    const fcm = buildFcmDataEnvelope(inProject, ids, null, identity, new Date(0), null, { agentAcknowledgementRequired: true })
    expect(estimateFcmPayloadBytes(inProject, { projectIdentity: identity })).toBe(
      new TextEncoder().encode(JSON.stringify(fcm.data)).length,
    )
    const apns = buildApnsEnvelope(inProject, ids, null, identity, new Date(0), null, { agentAcknowledgementRequired: true })
    expect(estimateApnsPayloadBytes(inProject, { projectIdentity: identity })).toBe(
      new TextEncoder().encode(JSON.stringify(apns.payload)).length,
    )
  })

  it('reserves the longest identity when none is given, as older callers expect', () => {
    expect(estimateFcmPayloadBytes(inProject) - estimateFcmPayloadBytes(inProject, { projectIdentity: identity })).toBeGreaterThan(600)
    expect(validateDraft(inProject, IOS_CAPABILITIES_V1, { projectIdentity: identity }).ok).toBe(true)
  })

  it.each(['ios', 'android'] as const)('adds the identity bytes reported for %s to an estimate without one', (platform) => {
    const bytes = projectIdentityPushBytes(inProject, platform, identity)
    expect(bytes).toBeGreaterThan(0)
    expect(estimateDeliveredPayloadBytes(inProject, platform, { projectIdentity: null }) + bytes).toBe(
      estimateDeliveredPayloadBytes(inProject, platform, { projectIdentity: identity }),
    )
  })

  it.each(['ios', 'android'] as const)('reserves on %s what the service adds after accepting a draft', (platform) => {
    const plain = platform === 'ios'
      ? estimateApnsPayloadBytes(inProject, { projectIdentity: identity })
      : estimateFcmPayloadBytes(inProject, { projectIdentity: identity })
    // The device id stamp, a custom sound (and its hash on Android) and a label of the longest length.
    expect(estimateDeliveredPayloadBytes(inProject, platform, { projectIdentity: identity }) - plain).toBeGreaterThan(
      platform === 'ios' ? 100 : 180,
    )
  })
})

describe('question titles and details', () => {
  const ids = {
    requestId: 'req_00000000000000000000000000',
    deliveryId: 'del_00000000000000000000000000',
    receiptToken: '0'.repeat(RECEIPT_TOKEN_LENGTH),
    contentToken: 'c'.repeat(CONTENT_TOKEN_LENGTH),
    createdAt: new Date(0),
  }
  const LIMIT = 4096
  const notifaiOf = (payload: Record<string, unknown>) => payload['notifai'] as Record<string, unknown>
  type Asked = NonNullable<NotificationDraftT['reply']>['questions'][number]
  const form = (questions: Asked[], body?: string) =>
    draft({
      presentation: { title: 'Release plan', summary: 'Two decisions before the release.', body },
      reply: { expires_in_seconds: 86400, questions },
    })
  const detailed: Asked[] = [
    { id: 'day', title: 'Ship day', text: 'Ship on Friday?', detail: 'Friday has **no** on-call cover.\n\nMonday is safe.',
      choices: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] },
    { id: 'notes', text: 'Anything to add to the notes?' },
  ]

  it('accepts a one-line title and a short Markdown detail, both optional', () => {
    expect(validateDraft(form(detailed))).toEqual({ ok: true, errors: [], warnings: [] })
    const title = 'é'.repeat(QUESTION_TITLE_MAX_LENGTH)
    const detail = '🚀'.repeat(QUESTION_DETAIL_MAX_LENGTH)
    expect(validateDraft(form([{ id: 'a', title, text: 'A?', detail }])).ok).toBe(true)
    for (const bad of [{ title: `${title}x` }, { title: 'Two\nlines' }, { title: ' ' }, { detail: `${detail}x` }, { detail: '\n \n' }, { detail: '' }]) {
      expect(validateDraft(form([{ id: 'a', text: 'A?', ...bad }])).ok, JSON.stringify(bad)).toBe(false)
    }
  })

  it('still accepts every draft of the previous schema', () => {
    expect(ACCEPTED_NOTIFICATION_CONTRACT_FINGERPRINTS).toContain('notification-draft/bc248d61f2da3bcd')
    expect(ACCEPTED_NOTIFICATION_CONTRACT_FINGERPRINTS).toContain('notification-draft/485faedfc93f7bcf')
    expect(ACCEPTED_NOTIFICATION_CONTRACT_FINGERPRINTS[0]).toBe(NOTIFICATION_CONTRACT_FINGERPRINT)
  })

  it('pushes them when they fit, with no flag and no byte cost before they are added', () => {
    const asked = form(detailed, 'Context.')
    const base = notifaiOf(buildApnsEnvelope(asked, ids, null).payload)
    expect(base['has_question_details']).toBeUndefined()
    const withoutDetails = form(detailed.map(({ title: _t, detail: _d, ...question }) => question), 'Context.')
    expect(estimateApnsPayloadBytes(asked)).toBe(estimateApnsPayloadBytes(withoutDetails))
    expect(estimateFcmPayloadBytes(asked)).toBe(estimateFcmPayloadBytes(withoutDetails))
    expect(base['questions']).toEqual([
      { id: 'day', text: 'Ship on Friday?', choices: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] },
      { id: 'notes', text: 'Anything to add to the notes?' },
    ])
    expect(base['content_token']).toBe(ids.contentToken)
    const pushed = notifaiOf(withPushedApnsContent(buildApnsEnvelope(asked, ids, null).payload, asked, LIMIT))
    expect(pushed['questions']).toEqual(asked.reply!.questions)
    expect(pushed['has_question_details']).toBeUndefined()
    expect(pushed['content_token']).toBeUndefined()

    const data = buildFcmDataEnvelope(asked, ids, null).data
    const envelope = JSON.parse(withPushedFcmContent(data, asked, LIMIT)['notifai']!) as Record<string, unknown>
    expect(envelope['questions']).toEqual(asked.reply!.questions)
  })

  it('leaves details that do not fit to the content fetch, keeping the token', () => {
    const wordy = 'w'.repeat(QUESTION_DETAIL_MAX_LENGTH)
    const questions = Array.from({ length: 8 }, (_, index) => ({ id: `q${index}`, title: `Part ${index}`, text: `Question ${index}?`, detail: wordy }))
    const big = form(questions, 'Short.')
    expect(validateDraft(big).ok).toBe(true)
    const pushed = notifaiOf(withPushedApnsContent(buildApnsEnvelope(big, ids, null).payload, big, LIMIT))
    expect(JSON.stringify(pushed['questions'])).not.toContain(wordy)
    expect(pushed).toMatchObject({ body: 'Short.', has_question_details: true, content_token: ids.contentToken })
  })

  it('sends no flag and keeps the old shape when no question has one', () => {
    const plain = form([{ id: 'a', text: 'A?' }])
    expect(notifaiOf(withPushedApnsContent(buildApnsEnvelope(plain, ids, null).payload, plain, LIMIT))['has_question_details']).toBeUndefined()
  })
})
