import { isFeaturesResponse, isMachineAgentAccountsResponse, type MachineAgentAccount } from '@raidiant/notifai-protocol'
import { ApiCallError, type ApiClient } from './client.js'
import { readCodexUsage, type AgentAccountReading, type ReadCodexUsage } from './codex-usage.js'

const FEATURES_MS = 10 * 60_000
/** How soon a computer notices that the User turned usage on or off. */
const ENABLED_MS = 60_000
const READ_MS = 5 * 60_000
const REQUEST_MS = 5_000

export interface AgentAccountSession { id: string; home: string; env: NodeJS.ProcessEnv }

export interface AgentAccountsHost {
  now(): number
  wall(): number
  connection(): { client: Pick<ApiClient, 'features' | 'machineAgentAccounts' | 'putMachineAgentAccounts'>; key: string; signal: AbortSignal } | null
  /** The live Codex sessions, each with the account folder it runs in now. */
  sessions(): AgentAccountSession[]
  read?: ReadCodexUsage
}

interface Home { reading: AgentAccountReading | null; readAt: string; dueAt: number }

/**
 * Reports the agent accounts live Agent Sessions run on, only while the User
 * has usage turned on. One pass at a time and one Codex asked at a time; with
 * usage off, no Codex is asked and nothing is sent.
 */
export class HubAgentAccounts {
  private readonly homes = new Map<string, Home>()
  private key: string | null = null
  private supported = false
  private enabled = false
  private featuresAt = -Infinity
  private enabledAt = -Infinity
  private lastSent = '[]'
  private running: Promise<void> | null = null
  private readonly abort = new AbortController()

  constructor(private readonly host: AgentAccountsHost) {}

  tick(): void {
    if (this.running !== null || this.abort.signal.aborted) return
    if (this.lastSent === '[]' && this.host.sessions().length === 0) return
    // Any failure leaves the service's last reading, which carries its own time.
    this.running = this.pass().catch((err: unknown) => {
      if (err instanceof ApiCallError && (err.status === 404 || err.status === 405)) this.supported = false
    }).finally(() => { this.running = null })
  }

  private async pass(): Promise<void> {
    const connection = this.host.connection()
    if (connection === null) return
    if (this.key !== connection.key) {
      this.key = connection.key
      this.featuresAt = -Infinity
      this.forget()
    }
    const signal = () => AbortSignal.any([connection.signal, this.abort.signal, AbortSignal.timeout(REQUEST_MS)])
    if (this.host.now() >= this.featuresAt) {
      // Before the answer: a service that fails is asked again later, not on every tick.
      this.featuresAt = this.host.now() + FEATURES_MS
      this.enabledAt = -Infinity
      this.supported = false
      const response = await connection.client.features({ signal: signal() })
      this.supported = isFeaturesResponse(response) && response.features.includes('agent_accounts')
    }
    if (!this.supported) return
    if (this.host.now() >= this.enabledAt) {
      this.enabledAt = this.host.now() + ENABLED_MS
      this.heard(await connection.client.machineAgentAccounts({ signal: signal() }))
    }
    if (!this.enabled) return
    await this.readDue(connection.signal)
    if (this.abort.signal.aborted || connection.signal.aborted || this.host.connection()?.key !== this.key) return
    const accounts = this.snapshot()
    const snapshot = JSON.stringify(accounts)
    if (snapshot === this.lastSent) return
    const response = await connection.client.putMachineAgentAccounts({ accounts }, { signal: signal() })
    this.lastSent = snapshot
    this.heard(response)
  }

  private heard(response: unknown): void {
    this.enabled = isMachineAgentAccountsResponse(response) && response.enabled
    if (!this.enabled) this.forget()
  }

  private forget(): void {
    this.enabled = false
    this.homes.clear()
    this.lastSent = '[]'
  }

  private async readDue(connected: AbortSignal): Promise<void> {
    const live = new Map(this.host.sessions().map((session) => [session.home, session.env]))
    for (const home of this.homes.keys()) if (!live.has(home)) this.homes.delete(home)
    for (const [home, env] of live) {
      if (this.abort.signal.aborted || connected.aborted) return
      const known = this.homes.get(home)
      if (known !== undefined && this.host.now() < known.dueAt) continue
      const reading = await (this.host.read ?? readCodexUsage)(home, env).catch(() => null)
      this.homes.set(home, {
        // A failed read keeps the last one, with its own time.
        ...(reading === null && known !== undefined ? known : { reading, readAt: new Date(this.host.wall()).toISOString() }),
        dueAt: this.host.now() + READ_MS,
      })
    }
  }

  /** One entry per account: two folders signed in to one account are one account. */
  private snapshot(): MachineAgentAccount[] {
    const accounts = new Map<string, MachineAgentAccount>()
    for (const { id, home } of this.host.sessions()) {
      const known = this.homes.get(home)
      if (known === undefined || known.reading === null || id.length === 0 || id.length > 128 || /[\u0000-\u001f\u007f-\u009f]/.test(id)) continue
      const { reading, readAt } = known
      const seen = accounts.get(reading.key)
      const newest = seen === undefined || readAt > seen.read_at ? { ...reading, read_at: readAt } : seen
      const folder = seen?.folder ?? reading.folder
      accounts.set(reading.key, { ...newest, ...(folder === undefined ? {} : { folder }),
        session_ids: [...new Set([...(seen?.session_ids ?? []), id])].sort().slice(0, 100) })
    }
    return [...accounts.values()].sort((a, b) => a.key < b.key ? -1 : 1).slice(0, 32)
  }

  async stop(): Promise<void> {
    this.abort.abort()
    // A Codex being asked ends by itself within its own time limit; leaving does not wait for it.
    await Promise.race([this.running, new Promise<void>((resolve) => { setTimeout(resolve, 200).unref() })])
  }
}
