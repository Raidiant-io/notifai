/**
 * Antigravity grants its command shell a supported self-message route. Hooks
 * don't have it. Only a descendant of the recorded root host can offer it to
 * the attendant, by ordinary inheritance. Never look up a daemon, persist a
 * connection, target a parent/sibling, or send user content through this API.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { osAccountHome } from './os-account-home.js'
import path from 'node:path'
import { promisify } from 'node:util'
import { inputWakeToken } from './session-inputs.js'

const execute = promisify(execFile)

export function rootCommandSession(env: NodeJS.ProcessEnv): string | null {
  const id = env['ANTIGRAVITY_CONVERSATION_ID']
  const root = env['ANTIGRAVITY_ROOT_CONVERSATION_ID']
  return id && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id) && (!root || root === id) &&
    env['ANTIGRAVITY_LS_ADDRESS'] && env['ANTIGRAVITY_CSRF_TOKEN'] ? id : null
}

type Run = (args: string[], signal?: AbortSignal) => Promise<string>

function installedCli(env: NodeJS.ProcessEnv): Run {
  // The account's installation, never a workspace binary or PATH lookup.
  const home = osAccountHome()
  const cli = path.join(home, '.local', 'bin', 'agy')
  const agy = existsSync(cli) ? cli : path.join(home, '.gemini', 'bin', 'agy')
  return async (args, signal) => {
    const { stdout } = await execute(agy, ['agentapi', ...args], {
      cwd: home, timeout: 5_000, signal, maxBuffer: 512 * 1024,
      env: {
        HOME: home, PATH: '/usr/bin:/bin', AGY_CLI_DISABLE_AUTO_UPDATE: '1',
        ANTIGRAVITY_CONVERSATION_ID: env['ANTIGRAVITY_CONVERSATION_ID'],
        ANTIGRAVITY_ROOT_CONVERSATION_ID: env['ANTIGRAVITY_ROOT_CONVERSATION_ID'],
        ANTIGRAVITY_LS_ADDRESS: env['ANTIGRAVITY_LS_ADDRESS'],
        ANTIGRAVITY_CSRF_TOKEN: env['ANTIGRAVITY_CSRF_TOKEN'],
      },
    })
    return stdout
  }
}

/** A successful lookup alone isn't proof. Check the returned root and depth. */
export function selfMessageRoute(id: string, env: NodeJS.ProcessEnv, run?: Run) {
  if (rootCommandSession(env) !== id) return null
  const invoke = run ?? installedCli(env)
  return {
    async verify(signal?: AbortSignal): Promise<boolean> {
      try {
        const response = JSON.parse(await invoke(['get-conversation-metadata', id], signal))
        const metadata = response?.response?.conversationMetadata?.metadata
        return metadata?.rootConversationId === id && metadata.nestingDepth === 0 && !metadata.parentConversationId
      } catch { return false }
    },
    async send(text: string, signal: AbortSignal): Promise<'written' | 'failed'> {
      if (inputWakeToken(text) === null || signal.aborted) return 'failed'
      try {
        await invoke(['send-message', id, text], signal)
        return 'written'
      } catch { return 'failed' }
    },
  }
}

/**
 * A shared server can outlive a conversation. Withdraw on two spaced
 * misses, without expiring pending questions on a connection failure.
 * A fresh check before a wake supersedes a slower background probe.
 */
export class AntigravityRouteWatch {
  private checkedAt: number
  private failures = 0
  private revision = 0
  private checking = false

  constructor(private readonly now: () => number, private readonly shared: boolean, private readonly withdraw: () => void) {
    this.checkedAt = now()
  }

  ready(): boolean { return this.failures === 0 }

  observe(verified: boolean): void {
    this.revision++
    this.checkedAt = this.now()
    this.failures = verified ? 0 : this.failures + 1
    if (this.failures === 2) this.withdraw()
  }

  async poll(verify: () => Promise<boolean>): Promise<void> {
    if (this.checking || (this.ready() && !this.shared)) return
    if (this.now() - this.checkedAt < (this.ready() ? 60_000 : 10_000)) return
    this.checking = true
    const revision = this.revision
    try {
      const verified = await verify()
      if (revision === this.revision) this.observe(verified)
    } finally { this.checking = false }
  }
}
