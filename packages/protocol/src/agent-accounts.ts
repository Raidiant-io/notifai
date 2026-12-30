import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'

/**
 * Agent accounts: the sign-ins a User's agent apps run on, with how much of
 * each limit is used. A computer reports them only while the User has this
 * turned on. No email address travels: an account
 * is a one-way key, its agent app, and at most the name of its own folder.
 */
const PlainName = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: '^[^\\u0000-\\u001f\\u007f-\\u009f]+$' })
const Instant = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z$' })
/** SHA-256 of the provider's own random account id, so one account on two computers is one entry. */
export const AgentAccountKey = Type.String({ pattern: '^[0-9a-f]{64}$' })
export const AGENT_ACCOUNT_NAME_MAX = 40

/** One limit exactly as the provider reports it; no window length is assumed. */
export const AgentAccountLimit = Type.Object({
  /** The provider's name for a limit that covers only part of the plan. */
  name: Type.Optional(PlainName(80)),
  window_minutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 5_256_000 })),
  used_percent: Type.Number({ minimum: 0, maximum: 100 }),
  resets_at: Type.Optional(Instant),
})
export type AgentAccountLimit = Static<typeof AgentAccountLimit>

export const MachineAgentAccount = Type.Object({
  key: AgentAccountKey,
  harness: PlainName(64),
  /** The part of the account's folder name that tells it apart: `work` for `~/.codex-work`. */
  folder: Type.Optional(PlainName(AGENT_ACCOUNT_NAME_MAX)),
  plan: Type.Optional(PlainName(64)),
  limits: Type.Array(AgentAccountLimit, { maxItems: 16 }),
  read_at: Instant,
  session_ids: Type.Array(PlainName(128), { maxItems: 100, uniqueItems: true }),
}, { additionalProperties: false })
export type MachineAgentAccount = Static<typeof MachineAgentAccount>

/** `PUT /api/v1/machine/agent-accounts`: the accounts this computer's live Agent Sessions run on. */
export const PutMachineAgentAccountsRequest = Type.Object({
  accounts: Type.Array(MachineAgentAccount, { maxItems: 32 }),
}, { additionalProperties: false })
export type PutMachineAgentAccountsRequest = Static<typeof PutMachineAgentAccountsRequest>

/** `GET` and `PUT /api/v1/machine/agent-accounts`: whether the User wants accounts reported. */
export const MachineAgentAccountsResponse = Type.Object({ enabled: Type.Boolean() })
export type MachineAgentAccountsResponse = Static<typeof MachineAgentAccountsResponse>
export function isMachineAgentAccountsResponse(value: unknown): value is MachineAgentAccountsResponse {
  return Value.Check(MachineAgentAccountsResponse, value)
}

/** An agent account as Companion Apps show it, merged across the User's computers. */
export const AgentAccount = Type.Object({
  key: Type.String({ minLength: 1 }),
  harness: Type.String({ minLength: 1 }),
  /** The User's name for it, else its folder, else its number. */
  label: Type.String({ minLength: 1 }),
  plan: Type.Optional(Type.String()),
  limits: Type.Array(AgentAccountLimit),
  read_at: Type.String(),
  session_ids: Type.Array(Type.String()),
})
export type AgentAccount = Static<typeof AgentAccount>

/** `GET /api/v1/agent-accounts` (User authentication); `accounts` is empty while off. */
export const AgentAccountsView = Type.Object({ enabled: Type.Boolean(), accounts: Type.Array(AgentAccount) })
export type AgentAccountsView = Static<typeof AgentAccountsView>
export function isAgentAccountsView(value: unknown): value is AgentAccountsView {
  return Value.Check(AgentAccountsView, value)
}

/** `PATCH /api/v1/agent-accounts`; turning it off deletes every reading. Answers with the new view. */
export const UpdateAgentAccountsRequest = Type.Object({ enabled: Type.Boolean() }, { additionalProperties: false })
export type UpdateAgentAccountsRequest = Static<typeof UpdateAgentAccountsRequest>

/** `PATCH /api/v1/agent-accounts/:key`; an empty name restores the original label. Answers with the new view. */
export const RenameAgentAccountRequest = Type.Object({
  name: Type.String({ maxLength: AGENT_ACCOUNT_NAME_MAX, pattern: '^[^\\u0000-\\u001f\\u007f-\\u009f]*$' }),
}, { additionalProperties: false })
export type RenameAgentAccountRequest = Static<typeof RenameAgentAccountRequest>
