import { Type, type Static } from '@sinclair/typebox'
import { BODY_MAX_LENGTH, SUMMARY_MAX_LENGTH } from './content.js'
import { LIFECYCLE_END_STATES, LIFECYCLE_TIERS } from './lifecycle.js'

/**
 * The common Notification Request envelope, schema_version 1.
 *
 * The public contract never exposes raw provider submission JSON. Provider-owned
 * routing keys, authorization, expiry syntax, and request identifiers remain
 * renderer/implementation concerns and are deliberately absent here.
 */

export const NOTIFICATION_SCHEMA_VERSION = 1

/** Cross-provider collapse identifiers are limited by encoded size, not JavaScript characters. */
export const COLLAPSE_KEY_MAX_BYTES = 64

/** Fixed identifiers registered by the iOS Companion App for inline replies. */
export const REPLY_CATEGORY_ID = 'notifai.reply'
/**
 * Question sets carry their own category so the expanded notification is the
 * answering surface: the content extension renders choices and the secondary
 * typed-answer path.
 */
export const REPLY_CHOICE_CATEGORY_ID = 'notifai.reply.choice'
export const REPLY_ACTION_ID = 'notifai.reply.text'
export const REPLY_MAX_LENGTH = 4000
/** Companion image-attachment ceiling, shared by intake and capabilities. */
export const NOTIFICATION_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const NOTIFICATION_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'video/mp4'] as const
export type NotificationMediaType = (typeof NOTIFICATION_MEDIA_TYPES)[number]
export const NotificationMediaTypeSchema = Type.Union(
  NOTIFICATION_MEDIA_TYPES.map((mediaType) => Type.Literal(mediaType)),
)

/** Device platforms known to the public contract. Delivery support is registry-owned. */
export const PLATFORMS = ['ios', 'macos', 'android', 'windows', 'linux'] as const
export type Platform = (typeof PLATFORMS)[number]
export const PlatformSchema = Type.Union(PLATFORMS.map((platform) => Type.Literal(platform)))

/** Desktop Companion App platforms. They present requests in the app's own Edge. */
export const DESKTOP_PLATFORMS = ['macos', 'windows', 'linux'] as const
export type DesktopPlatform = (typeof DESKTOP_PLATFORMS)[number]
export function isDesktopPlatform(platform: Platform): platform is DesktopPlatform {
  return (DESKTOP_PLATFORMS as readonly string[]).includes(platform)
}

/**
 * Delivery providers known to the public contract. `stream` is the desktop
 * Companion App's own connection to the service: no third-party push service.
 */
export const PROVIDERS = ['apns', 'fcm', 'stream'] as const
export type Provider = (typeof PROVIDERS)[number]
export const ProviderSchema = Type.Union(PROVIDERS.map((provider) => Type.Literal(provider)))

/**
 * One line of plain text, 1 to `maxLength` Unicode code points, not blank.
 *
 * TypeBox's in-process maxLength counts UTF-16 units, while the wire contract
 * is Unicode code points. This pattern counts a valid surrogate pair as one
 * and also excludes line/control characters mechanically.
 */
function plainTextLinePattern(maxLength: number): string {
  return (
    `^(?=.*\\S)(?:(?:[^\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029\\uD800-\\uDFFF])|` +
    `(?:[\\uD800-\\uDBFF][\\uDC00-\\uDFFF])){1,${maxLength}}$`
  )
}

export const ComparisonRole = Type.Union([Type.Literal('before'), Type.Literal('after')])

export const MediaItem = Type.Object(
  {
    media_id: Type.String({ pattern: '^med_[A-Za-z0-9_-]+$' }),
    /** Consecutive before and after items form one comparison. */
    comparison: Type.Optional(ComparisonRole),
    /** Accessibility and fallback text; also the inline-render fallback. */
    alt: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  },
  { additionalProperties: false },
)

export const MEDIA_MAX_ITEMS = 8

export const Presentation = Type.Object(
  {
    title: Type.String({ minLength: 1, maxLength: 512 }),
    /** Purpose-written plain text for native banners and notification lists. */
    summary: Type.String({ pattern: plainTextLinePattern(SUMMARY_MAX_LENGTH) }),
    /** Optional standalone focused content. Always interpreted as Markdown. */
    body: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: BODY_MAX_LENGTH,
        pattern: '^(?=[\\s\\S]*\\S)[\\s\\S]+$',
      }),
    ),
    /** Ordered media attachments. Order is meaning: first is representative. */
    media: Type.Optional(Type.Array(MediaItem, { minItems: 1, maxItems: MEDIA_MAX_ITEMS })),
  },
  { additionalProperties: false },
)

export const SESSION_LABEL_MAX_LENGTH = 64

export const SourceContext = Type.Object(
  {
    /** Opaque Agent Session identity. Never rendered in User-facing text. */
    session_id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    /** The only Agent Session string a User-facing surface may display. */
    session_label: Type.Optional(
      Type.String({ minLength: 1, maxLength: SESSION_LABEL_MAX_LENGTH }),
    ),
    /** Provenance used to upgrade a generated fallback when a semantic name arrives. */
    session_label_source: Type.Optional(
      Type.Union([Type.Literal('fallback'), Type.Literal('semantic')]),
    ),
    /** Durable local proof that this machine's stored semantic label replaced a fallback. */
    session_label_previous_source: Type.Optional(Type.Literal('fallback')),
    /** Open harness slug, set only when authoritatively known. */
    harness: Type.Optional(
      Type.String({ minLength: 1, maxLength: 32, pattern: '^[a-z][a-z0-9-]*$' }),
    ),
    /** Git branch name; omitted on detached HEAD and outside Git. */
    branch: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    /** Privacy-safe linked-worktree basename, never a filesystem path. */
    worktree: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  },
  { additionalProperties: false },
)

export const TargetSelector = Type.Union([
  Type.Object({ mode: Type.Literal('all') }, { additionalProperties: false }),
  Type.Object(
    {
      mode: Type.Literal('selected'),
      device_ids: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 64 }),
    },
    { additionalProperties: false },
  ),
])

export const DeliveryPolicy = Type.Object(
  {
    /** 24h default; 0 requests one immediate attempt with no retries. */
    ttl_seconds: Type.Integer({ minimum: 0, maximum: 7 * 24 * 3600, default: 86400 }),
    /** No collapse by default; opting in requests replacement semantics. */
    collapse_key: Type.Union(
      [Type.String({ minLength: 1, maxLength: COLLAPSE_KEY_MAX_BYTES }), Type.Null()],
      { default: null },
    ),
  },
  { additionalProperties: false },
)

/** Longest choice label: it must fit a native notification action button. */
export const CHOICE_LABEL_MAX_LENGTH = 40

/**
 * Longest choice description, in Unicode code points: one or two short
 * sentences, two to four lines under the label on a phone. Measured against
 * real harness question forms, where the median option description is about
 * 100 characters.
 */
export const CHOICE_DESCRIPTION_MAX_LENGTH = 160

/** Multiline plain text shown in a monospace option preview. */
export const CHOICE_PREVIEW_MAX_LENGTH = 4000

/**
 * One answer in a closed question. The id is the agent-facing token — stable,
 * machine-checkable, and never shown to the user; the label is the human text
 * rendered on the button.
 */
export const ReplyChoice = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 32, pattern: '^[a-z0-9][a-z0-9_-]*$' }),
    label: Type.String({ minLength: 1, maxLength: CHOICE_LABEL_MAX_LENGTH }),
    /**
     * What choosing this means, as one line of plain text. Companion Apps show
     * it under the label on the answer control; native notification action
     * buttons keep the label alone.
     */
    description: Type.Optional(
      Type.String({ pattern: plainTextLinePattern(CHOICE_DESCRIPTION_MAX_LENGTH) }),
    ),
    preview: Type.Optional(Type.String({ minLength: 1, maxLength: CHOICE_PREVIEW_MAX_LENGTH })),
    /** The asking agent recommends this answer. At most one choice per question. */
    recommended: Type.Optional(Type.Literal(true)),
  },
  { additionalProperties: false },
)
export type ReplyChoiceT = Static<typeof ReplyChoice>

/** Upper bound on choices in one question. */
export const REPLY_MAX_CHOICES = 6

/** A reply window cannot outlive retained Notification Request content. */
export const REPLY_MAX_WINDOW_SECONDS = 72 * 3600

/** Upper bound on questions in one notification. */
export const REPLY_MAX_QUESTIONS = 10

/**
 * One question must be readable in full on the surface that offers the answers,
 * which is a notification the user reads at a glance. It shares the authored
 * Summary bound; longer explanation belongs in the optional Markdown Body.
 */
export const QUESTION_TEXT_MAX_LENGTH = 240

/**
 * Longest question title, in Unicode code points: a word or two naming one
 * question's own decision inside a form, shown above its text.
 */
export const QUESTION_TITLE_MAX_LENGTH = 40

/**
 * Longest question detail, in Unicode code points: a short Markdown paragraph
 * or two explaining one question, read under its text on the answer surface.
 * Longer context, logs and images belong in the request's Markdown Body.
 */
export const QUESTION_DETAIL_MAX_LENGTH = 500

/**
 * Markdown of 1 to `maxLength` Unicode code points, not blank. Like
 * {@link plainTextLinePattern}, a valid surrogate pair counts as one.
 */
function markdownTextPattern(maxLength: number): string {
  return `^(?=[\\s\\S]*\\S)(?:[^\\uD800-\\uDFFF]|[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]){1,${maxLength}}$`
}

/**
 * One question in a reply request. With `choices` it is a closed question
 * answered by id; without, a free-text question. A typed answer remains possible
 * either way, so an agent must be prepared to receive text where it offered a
 * token.
 */
export const Question = Type.Object(
  {
    /** Agent-facing token naming this question inside the set. */
    id: Type.String({ minLength: 1, maxLength: 32, pattern: '^[a-z0-9][a-z0-9_-]*$' }),
    /**
     * A word or two naming this question's own decision, shown above its
     * text. Companion Apps show it on answer surfaces, never on native
     * notification actions.
     */
    title: Type.Optional(Type.String({ pattern: plainTextLinePattern(QUESTION_TITLE_MAX_LENGTH) })),
    text: Type.String({ minLength: 1, maxLength: QUESTION_TEXT_MAX_LENGTH }),
    /**
     * Why this question is asked and what rides on it, as short Markdown.
     * Companion Apps show it under the text in a quieter style on answer
     * surfaces; native notifications keep the request's Summary.
     */
    detail: Type.Optional(Type.String({ pattern: markdownTextPattern(QUESTION_DETAIL_MAX_LENGTH) })),
    choices: Type.Optional(
      Type.Array(ReplyChoice, { minItems: 2, maxItems: REPLY_MAX_CHOICES }),
    ),
    /** The user may select several choices. Only meaningful with `choices`. */
    multi: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)
export type QuestionT = Static<typeof Question>

/** Opt-in reply channel. Presence enables the reply action. */
export const ReplyRequest = Type.Object(
  {
    /** How long the server accepts a reply for this Notification Request. */
    expires_in_seconds: Type.Integer({
      minimum: 60,
      maximum: REPLY_MAX_WINDOW_SECONDS,
      default: 86400,
    }),
    /** What is being asked, in order. */
    questions: Type.Array(Question, { minItems: 1, maxItems: REPLY_MAX_QUESTIONS }),
  },
  { additionalProperties: false },
)

/** Product-owned semantic sound names shared by current Companion Apps. */
export const SEMANTIC_SOUNDS = ['default', 'update', 'done', 'attention', 'alert'] as const
/** Semantic sound names shipped by the iOS Companion App. */
export const IOS_SOUNDS = SEMANTIC_SOUNDS
/** Semantic sound names shipped by the desktop Companion App. */
export const DESKTOP_SOUNDS = SEMANTIC_SOUNDS
/** Semantic sound names shipped by the Android Companion App. */
export const ANDROID_SOUNDS = SEMANTIC_SOUNDS
/** A semantic sound name a Companion App can play. */
export type IosSound = (typeof IOS_SOUNDS)[number]
export type DesktopSound = (typeof DESKTOP_SOUNDS)[number]
export type AndroidSound = (typeof ANDROID_SOUNDS)[number]
/** CLI spelling adds `none` for the contract's explicit silent (`null`) value. */
export const CLI_SOUNDS = [...SEMANTIC_SOUNDS, 'none'] as const

/** User-given custom sound display names. */
export const SOUND_NAME_MAX_LENGTH = 64
/** Semantic name, custom sound id, or custom display name on a send. */
export const SOUND_REF_MAX_LENGTH = 128
/** Client-normalized upload ceiling for one custom sound. */
export const CUSTOM_SOUND_MAX_BYTES = 1 * 1024 * 1024
/** Inclusive duration cap after client-side trim. */
export const CUSTOM_SOUND_MAX_DURATION_MS = 10_000
/** Account-owned custom sound library size. */
export const CUSTOM_SOUND_LIBRARY_LIMIT = 50
/** Opaque custom sound ids minted by the service. */
export const CUSTOM_SOUND_ID_PATTERN = '^snd_[A-Za-z0-9_-]+$'
/** Client-normalized upload media type. */
export const NOTIFICATION_SOUND_MEDIA_TYPE = 'audio/wav'
/** Silent background push that asks a Companion App to refresh custom sounds. */
export const SOUND_LIBRARY_SYNC = 'sound_library' as const
/**
 * Silent background push that asks a Companion App advertising
 * `session_notes` to pull `GET /api/v1/session-messages`.
 */
export const SESSION_MESSAGES_SYNC = 'session_messages' as const
/**
 * Silent background push asking an installation that advertised `read_sync`
 * to recover history, so it takes down the native notifications of requests
 * read on another device. It carries no request ids or content.
 */
export const REQUEST_READS_SYNC = 'request_reads' as const

export const INTERRUPTION_LEVELS = ['passive', 'active', 'time_sensitive'] as const

/** A shipped semantic name, an Account custom sound id/name, or null (silent). */
const SoundChoice = Type.Union([
  Type.String({ minLength: 1, maxLength: SOUND_REF_MAX_LENGTH }),
  Type.Null(),
])

export const IosOptions = Type.Object(
  {
    /** A semantic sound, an Account custom sound id/name, or null (silent). */
    sound: Type.Optional(SoundChoice),
    badge: Type.Optional(Type.Union([Type.Integer({ minimum: 0 }), Type.Null()])),
    thread_id: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()])),
    /** Caller-selected categories are unsupported; companions own their fixed reply categories. */
    category: Type.Optional(Type.Null()),
    interruption_level: Type.Optional(
      Type.Union(INTERRUPTION_LEVELS.map((level) => Type.Literal(level))),
    ),
    relevance_score: Type.Optional(Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()])),
    target_content_id: Type.Optional(
      Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
    ),
    /** Namespaced, size-bounded custom data delivered under the `notifai` key. */
    custom_data: Type.Optional(
      Type.Record(Type.String({ pattern: '^[a-z][a-z0-9_]{0,63}$' }), Type.String({ maxLength: 512 }), {
        maxProperties: 16,
      }),
    ),
  },
  { additionalProperties: false },
)

/** Desktop Companion App options: the Edge owns every other presentation choice. */
export const DesktopOptions = Type.Object(
  {
    /** A semantic sound, an Account custom sound id/name, or null (silent). */
    sound: Type.Optional(SoundChoice),
  },
  { additionalProperties: false },
)

/**
 * macOS desktop options. Released CLIs send their iPhone options here too, so
 * the iPhone-only fields stay accepted; the desktop Companion App honors only
 * `sound` and its capability document marks the rest unsupported.
 */
export const MacosOptions = Type.Object(
  {
    sound: Type.Optional(SoundChoice),
    badge: Type.Optional(Type.Union([Type.Integer({ minimum: 0 }), Type.Null()])),
    thread_id: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()])),
    category: Type.Optional(Type.Null()),
    interruption_level: Type.Optional(
      Type.Union(INTERRUPTION_LEVELS.map((level) => Type.Literal(level))),
    ),
    relevance_score: Type.Optional(Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()])),
    target_content_id: Type.Optional(
      Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
    ),
    custom_data: Type.Optional(
      Type.Record(Type.String({ pattern: '^[a-z][a-z0-9_]{0,63}$' }), Type.String({ maxLength: 512 }), {
        maxProperties: 16,
      }),
    ),
  },
  { additionalProperties: false },
)

/** Android options the first native Companion App actually honors. */
export const AndroidOptions = Type.Object(
  {
    /** A semantic sound, an Account custom sound id/name, or null for the quiet channel. */
    sound: Type.Optional(SoundChoice),
    /** Explicit notification group key; final grouping remains Android/OEM-owned. */
    thread_id: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()])),
    /** Namespaced, size-bounded custom data inside the application-owned FCM envelope. */
    custom_data: Type.Optional(
      Type.Record(Type.String({ pattern: '^[a-z][a-z0-9_]{0,63}$' }), Type.String({ maxLength: 512 }), {
        maxProperties: 16,
      }),
    ),
  },
  { additionalProperties: false },
)

/** Sender-chosen Project identifier slug. */
export const PROJECT_IDENTIFIER_PATTERN = '^[a-z0-9][a-z0-9._-]{0,63}$'

/** Sender-declared position on the lifecycle axis. */
export const Lifecycle = Type.Object(
  {
    tier: Type.Union(LIFECYCLE_TIERS.map((tier) => Type.Literal(tier))),
    state: Type.Optional(Type.Union(LIFECYCLE_END_STATES.map((state) => Type.Literal(state)))),
    /** The request id of the question this `done` draft retires. */
    retires_request_id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  },
  { additionalProperties: false },
)
export type LifecycleT = Static<typeof Lifecycle>

/**
 * What kind of thing this notification is. Kept closed so Companion Apps can
 * treat each value semantically rather than printing a sender-invented word.
 */
export const NOTIFICATION_KINDS = [
  /** Ordinary news. The default, and the honest answer most of the time. */
  'update',
  /** Asks the user something. Implied by a `reply` block. */
  'question',
  /** A body of work finished successfully. */
  'done',
  /** Work reached a terminal unsuccessful outcome. */
  'failed',
  /** Work cannot proceed, and no User reply would resume it. */
  'blocked',
] as const
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

/** Absent means `update`: a send that says nothing about itself is news. */
export const DEFAULT_NOTIFICATION_KIND: NotificationKind = 'update'

/** A reply block is a question by construction, whatever kind was supplied. */
export function effectiveKind(draft: NotificationDraftT): NotificationKind {
  if (draft.reply !== undefined) return 'question'
  return draft.kind ?? DEFAULT_NOTIFICATION_KIND
}

/**
 * The sound each kind arrives with when nobody chose one.
 *
 * Kind states what happened; this table turns that truth into the attention it
 * deserves, so an honest sender gets the right sound without reasoning about
 * audio. A caller's explicit sound and the user's saved preference both outrank
 * it — this is the floor, not a ceiling.
 *
 * It also closes the abuse this vocabulary used to invite: when kind drove
 * nothing, an agent could keep a failure quiet by calling it `done`. Now that
 * kind carries attention, the only rule an agent needs is to declare the kind
 * that is true.
 */
export const DEFAULT_SOUND_BY_KIND: Readonly<Record<NotificationKind, IosSound>> = {
  update: 'update',
  question: 'attention',
  done: 'done',
  failed: 'alert',
  blocked: 'attention',
}

/** The sound a kind arrives with absent an explicit choice. */
export function defaultSoundForKind(kind: NotificationKind): IosSound {
  return DEFAULT_SOUND_BY_KIND[kind]
}

export function isSemanticSound(value: string): value is IosSound {
  return (SEMANTIC_SOUNDS as readonly string[]).includes(value)
}

export function isCustomSoundId(value: string): boolean {
  return /^snd_[A-Za-z0-9_-]+$/.test(value)
}

/**
 * Sparse per-kind sound map. Missing keys inherit the next resolution layer.
 * Values are semantic names or custom sound ids.
 */
export const KindSoundMap = Type.Object(
  {
    update: Type.Optional(Type.String({ minLength: 1, maxLength: SOUND_REF_MAX_LENGTH })),
    question: Type.Optional(Type.String({ minLength: 1, maxLength: SOUND_REF_MAX_LENGTH })),
    done: Type.Optional(Type.String({ minLength: 1, maxLength: SOUND_REF_MAX_LENGTH })),
    failed: Type.Optional(Type.String({ minLength: 1, maxLength: SOUND_REF_MAX_LENGTH })),
    blocked: Type.Optional(Type.String({ minLength: 1, maxLength: SOUND_REF_MAX_LENGTH })),
  },
  { additionalProperties: false },
)
export type KindSoundMapT = Static<typeof KindSoundMap>

/** Treat malformed keys as absent so a stored map cannot break delivery. */
export function normalizeKindSoundMap(value: unknown): KindSoundMapT {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const raw = value as Record<string, unknown>
  const map: KindSoundMapT = {}
  for (const kind of NOTIFICATION_KINDS) {
    const ref = raw[kind]
    if (typeof ref === 'string' && ref.length >= 1 && ref.length <= SOUND_REF_MAX_LENGTH) {
      map[kind] = ref
    }
  }
  return map
}

export const NotificationDraft = Type.Object(
  {
    schema_version: Type.Literal(NOTIFICATION_SCHEMA_VERSION),
    /** What this notification is. Absent means `update`. */
    kind: Type.Optional(Type.Union(NOTIFICATION_KINDS.map((kind) => Type.Literal(kind)))),
    /** What this notification wants from the user. Absent means `new`. */
    lifecycle: Type.Optional(Lifecycle),
    /** Optional Project identity; lazily recorded server-side. */
    project: Type.Optional(Type.String({ pattern: PROJECT_IDENTIFIER_PATTERN })),
    /** Structured provenance; opaque ids remain machine-only. */
    source: Type.Optional(SourceContext),
    presentation: Presentation,
    targets: TargetSelector,
    delivery: DeliveryPolicy,
    reply: Type.Optional(ReplyRequest),
    platform: Type.Optional(
      Type.Object(
        {
          ios: Type.Optional(IosOptions),
          macos: Type.Optional(MacosOptions),
          android: Type.Optional(AndroidOptions),
          windows: Type.Optional(DesktopOptions),
          linux: Type.Optional(DesktopOptions),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
)

/**
 * Retained feed output, not a new submission. The service removes the body and
 * may retain older content limits and identifiers. Validate every known field's
 * shape, preserve additions, and leave submission policy in NotificationDraft.
 */
const nullableOutputString = Type.Union([Type.String(), Type.Null()])
const outputSound = Type.Optional(nullableOutputString)
const outputCustomData = Type.Optional(Type.Record(Type.String(), Type.String()))
const outputIosFields = {
  sound: outputSound,
  badge: Type.Optional(Type.Union([Type.Integer(), Type.Null()])),
  thread_id: Type.Optional(nullableOutputString),
  category: Type.Optional(Type.Null()),
  interruption_level: Type.Optional(Type.Union(INTERRUPTION_LEVELS.map(value => Type.Literal(value)))),
  relevance_score: Type.Optional(Type.Union([Type.Number(), Type.Null()])),
  target_content_id: Type.Optional(nullableOutputString),
  custom_data: outputCustomData,
}
/** Questions read from retained content: preserve additions and older authoring limits. */
export const QuestionView = Type.Object({
  id: Type.String(), text: Type.String(), multi: Type.Optional(Type.Boolean()),
  title: Type.Optional(Type.String()), detail: Type.Optional(Type.String()),
  choices: Type.Optional(Type.Array(Type.Object({
    id: Type.String(), label: Type.String(), description: Type.Optional(Type.String()),
    preview: Type.Optional(Type.String()),
    recommended: Type.Optional(Type.Literal(true)),
  }))),
})
export type QuestionView = Static<typeof QuestionView>

export const NotificationDraftView = Type.Object({
  schema_version: Type.Literal(NOTIFICATION_SCHEMA_VERSION),
  kind: Type.Optional(Type.Union(NOTIFICATION_KINDS.map(value => Type.Literal(value)))),
  lifecycle: Type.Optional(Type.Object({
    tier: Type.Union(LIFECYCLE_TIERS.map(value => Type.Literal(value))),
    state: Type.Optional(Type.Union(LIFECYCLE_END_STATES.map(value => Type.Literal(value)))),
    retires_request_id: Type.Optional(Type.String()),
  })),
  project: Type.Optional(Type.String()),
  source: Type.Optional(Type.Object({
    session_id: Type.Optional(Type.String()), session_label: Type.Optional(Type.String()),
    session_label_source: Type.Optional(Type.Union([Type.Literal('fallback'), Type.Literal('semantic')])),
    session_label_previous_source: Type.Optional(Type.Literal('fallback')),
    harness: Type.Optional(Type.String()), branch: Type.Optional(Type.String()), worktree: Type.Optional(Type.String()),
  })),
  presentation: Type.Object({
    title: Type.String(), summary: Type.String(), body: Type.Optional(Type.String()),
    media: Type.Optional(Type.Array(Type.Object({ media_id: Type.String(), comparison: Type.Optional(ComparisonRole), alt: Type.Optional(Type.String()) }))),
  }),
  targets: Type.Union([
    Type.Object({ mode: Type.Literal('all') }),
    Type.Object({ mode: Type.Literal('selected'), device_ids: Type.Array(Type.String()) }),
  ]),
  delivery: Type.Object({ ttl_seconds: Type.Integer(), collapse_key: nullableOutputString }),
  reply: Type.Optional(Type.Object({
    expires_in_seconds: Type.Integer(),
    questions: Type.Array(QuestionView),
  })),
  platform: Type.Optional(Type.Object({
    ios: Type.Optional(Type.Object(outputIosFields)),
    macos: Type.Optional(Type.Object(outputIosFields)),
    android: Type.Optional(Type.Object({ sound: outputSound, thread_id: Type.Optional(nullableOutputString), custom_data: outputCustomData })),
    windows: Type.Optional(Type.Object({ sound: outputSound })),
    linux: Type.Optional(Type.Object({ sound: outputSound })),
  })),
})
export type NotificationDraftView = Static<typeof NotificationDraftView>

export type MediaItemT = Static<typeof MediaItem>
export type SourceContextT = Static<typeof SourceContext>
export type DeliveryPolicyT = Static<typeof DeliveryPolicy>
export type ReplyRequestT = Static<typeof ReplyRequest>
export type IosOptionsT = Static<typeof IosOptions>
export type DesktopOptionsT = Static<typeof DesktopOptions>
export type MacosOptionsT = Static<typeof MacosOptions>
export type AndroidOptionsT = Static<typeof AndroidOptions>
export type NotificationDraftT = Static<typeof NotificationDraft>

/**
 * Opaque deployment identity for the complete Notification Request schema.
 *
 * This is compatibility negotiation, not authentication or integrity. It is
 * derived from the schema itself so an added, removed, or constrained field
 * cannot silently keep the same identity. This is the only copy of the
 * schema: the private contracts package re-exports it rather than mirroring it.
 */
function fnv1a64(value: string): string {
  let hash = 0xcbf29ce484222325n
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index))
    hash = BigInt.asUintN(64, hash * 0x100000001b3n)
  }
  return hash.toString(16).padStart(16, '0')
}

export const NOTIFICATION_CONTRACT_FINGERPRINT =
  'notification-draft/' + fnv1a64(JSON.stringify(NotificationDraft))

export const PRE_COMPARISON_CONTRACT_FINGERPRINT = 'notification-draft/f659b64aa811ca23'

/** Last schema before optional choice previews; valid for every previewless draft. */
export const PRE_CHOICE_PREVIEW_CONTRACT_FINGERPRINT = 'notification-draft/485faedfc93f7bcf'

/**
 * Every fingerprint a service on this schema accepts: its own, then each
 * earlier schema whose every draft this one still accepts. A client sending
 * any other fingerprint is newer than the service and waits for it.
 */
export const ACCEPTED_NOTIFICATION_CONTRACT_FINGERPRINTS: readonly string[] = [
  NOTIFICATION_CONTRACT_FINGERPRINT,
  // Before optional comparison roles.
  PRE_COMPARISON_CONTRACT_FINGERPRINT,
  PRE_CHOICE_PREVIEW_CONTRACT_FINGERPRINT,
  // Before question titles and details.
  'notification-draft/bc248d61f2da3bcd',
  // Before choice descriptions and the recommended choice.
  'notification-draft/ef9258bde264376c',
  // Before the Windows and Linux desktop platforms (CLI 11.x).
  'notification-draft/e39eb879c1426c91',
]

export function defaultDeliveryPolicy(): DeliveryPolicyT {
  return { ttl_seconds: 86400, collapse_key: null }
}
