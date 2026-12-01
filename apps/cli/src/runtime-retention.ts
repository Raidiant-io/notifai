import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { atomicWriteFileSync } from './atomic-file.js'
import { installationAccess, type InstallationAccess } from './installation-access.js'
import { withFileLock } from './file-lock.js'
import { canonicalPath } from './local-path.js'
import { isSessionFileStem, sanitizeSessionId } from './config.js'
import { processIdentityLiveness, type ProcessIdentity } from './process-identity.js'
import { isDeepStrictEqual } from 'node:util'
import { isRecordHarnessAnswerRequest, LIFECYCLE_END_STATES } from '@raidiant/notifai-protocol'
import { validRuntimeBuildReference, type RuntimeBuildReference } from './launch-self.js'
import { inspectOpenclawHosts } from './openclaw-host-state.js'
import { recoveredOutcome } from './session-delivery.js'

export interface RuntimeOwnerInspection {
  status: 'clear' | 'waiting_for_questions' | 'uncertain'
  reason?: string
  stateRoots: string[]
  hosts: ProcessIdentity[]
  residents: Array<{ file: string; identity: ProcessIdentity; runtime: RuntimeBuildReference | null }>
  sessions: Array<{ file: string; sessionId: string; builds: string[]; references: RuntimeBuildReference[]; pending: boolean; digest: string }>
  unattributedPending: boolean
}

const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
function present(file: string): boolean {
  try { lstatSync(file); return true } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error }
}

/** These records contain no answer to deliver. Bootstrap leaves them byte-for-
 * byte intact for the next runtime's idempotent retirement drain. Uninstall
 * cannot defer them because it would remove that runtime. */
function deferredRetirement(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record['request_id'] === 'string' && /^req_[A-Za-z0-9_-]+$/.test(record['request_id']) &&
    (record['question_id'] === undefined || typeof record['question_id'] === 'string' && /^q_[A-Za-z0-9_-]+$/.test(record['question_id'])) &&
    typeof record['collapse_key'] === 'string' && typeof record['question'] === 'string' &&
    Array.isArray(record['device_ids']) && record['device_ids'].every(id => typeof id === 'string') &&
    LIFECYCLE_END_STATES.some(state => state === record['state'])
}

function goneProcess(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const writer = value as ProcessIdentity
  return Number.isSafeInteger(writer.pid) && writer.pid > 0 && typeof writer.start === 'string' &&
    writer.start.length > 0 && writer.start.length <= 128 && processIdentityLiveness(writer) === 'gone'
}

function abandonedWake(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const wake = value as Record<string, unknown>
  return typeof wake['incarnation'] === 'string' && wake['incarnation'].length > 0 &&
    typeof wake['token'] === 'string' && wake['token'].length > 0 && typeof wake['queued'] === 'boolean' &&
    goneProcess(wake['writer'])
}

function knownReply(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const reply = value as Record<string, unknown>
  return typeof reply['reply_id'] === 'string' && /^rpl_[A-Za-z0-9_-]+$/.test(reply['reply_id']) &&
    Number.isSafeInteger(reply['seq']) && (reply['seq'] as number) > 0 && typeof reply['text'] === 'string' &&
    Array.isArray(reply['answers']) && reply['answers'].every(answer => answer !== null && typeof answer === 'object' &&
      typeof answer.question_id === 'string' && Array.isArray(answer.choice_ids) && answer.choice_ids.every((id: unknown) => typeof id === 'string') &&
      (answer.text === null || typeof answer.text === 'string')) &&
    typeof reply['created_at'] === 'string' && Number.isFinite(Date.parse(reply['created_at']))
}

function knownRequestDebt(field: string, value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  if (field === 'acknowledgement_due') return typeof item['request_id'] === 'string' && /^req_[A-Za-z0-9_-]+$/.test(item['request_id']) &&
    Number.isFinite(item['recorded_at']) && (item['text_required'] === undefined || typeof item['text_required'] === 'boolean')
  if (!['waiting_answers', 'delivered_answers'].includes(field)) return false
  const pending = item['pending'] as Record<string, unknown> | undefined
  return !!pending && typeof pending['request_id'] === 'string' && /^req_[A-Za-z0-9_-]+$/.test(pending['request_id']) &&
    typeof pending['question'] === 'string' && Number.isFinite(pending['asked_at']) && knownReply(item['reply']) &&
    Array.isArray(item['replies']) && item['replies'].length > 0 && item['replies'].every(knownReply)
}

function knownStamp(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const stamp = value as Record<string, unknown>
  return Number.isFinite(stamp['wall']) && typeof stamp['mono'] === 'string' && /^\d{1,30}$/.test(stamp['mono'])
}

const windowsBoot = (value: unknown): value is string => typeof value === 'string' && /^windows:[0-9a-f]{8}$/.test(value)
const bootId = (value: unknown): value is string => uuid(value) || windowsBoot(value)
const sameBootFormat = (value: unknown, boot: string) => windowsBoot(boot) ? windowsBoot(value) : uuid(value)
let observedBoot: string | null = null

/** All three sources are OS boot identifiers. Cache successful observations
 * for this process's lifetime. Clock changes never grant deletion authority. */
export function osBootIdentity(): string | null {
  if (observedBoot !== null) return observedBoot
  try {
    let value: string
    if (process.platform === 'linux') value = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
    else if (process.platform === 'darwin') {
      value = execFileSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8', timeout: 2_000 }).trim().toLowerCase()
    } else if (process.platform === 'win32') {
      value = execFileSync(path.join(path.dirname(process.execPath), 'notifai.exe'), ['--internal-boot-identity'],
        { encoding: 'utf8', timeout: 2_000, windowsHide: true }).trim()
      if (windowsBoot(value)) observedBoot = value
      return observedBoot
    } else return null
    if (uuid(value)) observedBoot = value
    return observedBoot
  } catch { return null }
}

/** Indexes existing durable owners, including owners using another state root.
 * The session record remains the authority. No PID leases or installation lock
 * are added to ordinary hooks; owner registration uses their existing lock. */
export class RuntimeRetention {
  constructor(private readonly root: string, private readonly installationId: string,
    private readonly access: InstallationAccess = installationAccess(), private readonly boot: () => string | null = osBootIdentity) {
    if (!path.isAbsolute(root) || !uuid(installationId)) throw new Error('Invalid runtime retention identity')
  }
  private file(build: string, name: string): string {
    if (!/^[a-f0-9]{64}$/.test(build)) throw new Error('Invalid retained build')
    return path.join(this.root, 'runtime-retention', build, name)
  }
  private parents(file: string, create = false): void {
    const relative = path.relative(this.root, path.dirname(file))
    if (relative.startsWith('..') || path.isAbsolute(relative)) return // Durable state may use another state root.
    let directory = this.root
    for (const part of ['', ...relative.split(path.sep).filter(Boolean)]) {
      if (part) directory = path.join(directory, part)
      if (!present(directory)) { if (create) this.access.directory(directory); else return }
      const stat = lstatSync(directory)
      if (!stat.isDirectory() || stat.isSymbolicLink() || (typeof process.getuid === 'function' &&
          (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0))) throw new Error('Unsafe runtime retention directory')
      this.access.check(directory, true)
    }
  }
  private checkState(file: string, directory: boolean): void {
    const relative = path.relative(this.root, file)
    if ((relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) && this.access.checkState) this.access.checkState(file, directory)
    else this.access.check(file, directory)
  }
  private readValue(file: string, limit = 256 * 1024): unknown {
    this.parents(file)
    if (!present(file)) return undefined
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit ||
        (typeof process.getuid === 'function' && (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0))) throw new Error('Uncertain runtime retention record')
    this.checkState(file, false)
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  }
  private read(file: string, limit = 256 * 1024): Record<string, unknown> | null {
    const value = this.readValue(file, limit)
    if (value === undefined) return null
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid runtime retention record')
    return value as Record<string, unknown>
  }
  private save(file: string, value: Record<string, unknown>): void {
    this.parents(file, true)
    atomicWriteFileSync(file, JSON.stringify({ schema: 1, installation_id: this.installationId, ...value }) + '\n', {
      requireCurrentUserOwner: true, prepareTemporary: temporary => this.access.beforePublish(temporary),
    })
  }
  private ownedRecord(record: Record<string, unknown> | null): record is Record<string, unknown> {
    return record?.['schema'] === 1 && record['installation_id'] === this.installationId
  }
  private goneIncarnation(file: string, state: Record<string, unknown>): Record<string, unknown> | null {
    if (!['codex', 'claude-code'].includes(String(state['harness']))) return null
    const incarnation = this.read(file.slice(0, -5) + '.incarnation.json')
    return typeof incarnation?.['key'] === 'string' && incarnation['key'].length > 0 &&
      typeof incarnation['incarnation'] === 'string' && /^inc_[A-Za-z0-9_-]{10,64}$/.test(incarnation['incarnation']) &&
      knownStamp(incarnation['start']) && goneProcess(incarnation['harness_process']) ? incarnation : null
  }
  private endedIncarnation(file: string, incarnation: Record<string, unknown>): boolean {
    const ended = this.read(file.slice(0, -5) + '.ended')
    return ended?.['ends'] === incarnation['key'] && knownStamp(ended?.['stamp'])
  }
  /** Dormant debt belongs to its original session, not the update.
   * Carry understood records unchanged; neither their age nor a remote 404
   * settles them. A live or unprovable harness lifetime cannot use this exception.
   * All independent residents, input sidecars and delivery claims still count. */
  private dormantDebt(file: string, state: Record<string, unknown>, field: string, records: unknown[]): boolean {
    if (!['codex', 'claude-code'].includes(String(state['harness']))) return false
    const messages = field === 'message_acknowledgement_due'
    if (!(messages ? records.every(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false
      const message = value as Record<string, unknown>
      return typeof message['message_id'] === 'string' && /^sm_[A-Za-z0-9_-]+$/.test(message['message_id']) &&
        Number.isFinite(message['recorded_at']) && typeof message['text_required'] === 'boolean' &&
        (message['queued_context'] === undefined || typeof message['queued_context'] === 'string') &&
        message['openclaw_generation'] === undefined
    }) : records.every(value => knownRequestDebt(field, value)))) return false
    const incarnation = this.goneIncarnation(file, state)
    return incarnation !== null && (messages || this.endedIncarnation(file, incarnation))
  }
  private currentBoot(): string | null {
    const value = this.boot()
    return bootId(value) ? value : null
  }
  /** Caller holds installation.lock. Recovery deliberately retires again in
   * the recovery boot, conservatively retaining a partially committed update. */
  activate(from: string | null, to: string, signedInventory?: string): void {
    if (from === to) return
    if (from !== null) this.save(this.file(from, 'retired.json'), { boot: this.currentBoot(), ...(signedInventory ? { signed_inventory: signedInventory } : {}) })
    const file = this.file(to, 'retired.json')
    this.parents(file)
    rmSync(file, { force: true })
  }
  retirement(build: string): { signedInventory?: string } {
    const record = this.read(this.file(build, 'retired.json'))
    if (!this.ownedRecord(record) || !(record['boot'] === null || bootId(record['boot'])) ||
        !(record['signed_inventory'] === undefined || typeof record['signed_inventory'] === 'string')) {
      throw new Error('Unverified runtime retirement')
    }
    return typeof record['signed_inventory'] === 'string' ? { signedInventory: record['signed_inventory'] } : {}
  }
  /** Caller holds the referenced session's existing state lock. Publish the
   * index and current boot BEFORE the reference can be released or handed off. */
  retain(build: string, sessionFile: string): void {
    const file = canonicalPath(sessionFile)
    const key = createHash('sha256').update(file).digest('hex')
    const ownerFile = this.file(build, `owners/${key}.json`), owner = this.read(ownerFile)
    if (!this.ownedRecord(owner) || owner['session_file'] !== file) this.save(ownerFile, { session_file: file })
    this.resume(build)
  }
  /** Resumption does not add an owner. The durable reference and its index
   * already exist, and the caller holds that owner's state lock. */
  resume(build: string): void {
    const boot = this.currentBoot()
    if (boot === null) return // Unknown-boot generations cannot be reclaimed.
    const resumedFile = this.file(build, 'resumed.json')
    const recorded = () => { const record = this.read(resumedFile); return this.ownedRecord(record) && record['boot'] === boot }
    if (!recorded()) {
      try { this.save(resumedFile, { boot }) }
      catch (error) { if (!recorded()) throw error } // Two owners may publish the same boot concurrently.
    }
  }
  /** Sidecars have independent persistence; a missing main state file cannot
   * erase an unreported handoff or a cached input. Caller holds state lock. */
  private pendingSidecars(file: string, hasState: boolean): boolean {
    return withFileLock(`${file.slice(0, -5)}.deliveries.lock`, () => this.pendingSidecarsLocked(file, hasState))
  }
  /** Caller holds the session and delivery journal locks, in that order. */
  private pendingSidecarsLocked(file: string, hasState: boolean): boolean {
    const stem = file.slice(0, -5), journalFile = `${stem}.deliveries`
    const settledMessages = new Set<string>()
    let pending = false
    const journal = this.read(journalFile, 16 * 1024 * 1024)
    if (journal !== null) {
      if (typeof journal['session_id'] !== 'string' ||
          sanitizeSessionId(journal['session_id']) !== path.basename(stem) || !Array.isArray(journal['entries'])) {
        throw new Error('Uncertain delivery journal')
      }
      for (const entry of journal['entries']) {
        if (!entry || typeof entry.attempt_id !== 'string' ||
            !['claimed', 'writing', 'written', 'failed', 'released'].includes(entry.stage) ||
            !entry.writer || !Number.isSafeInteger(entry.writer.pid) || entry.writer.pid <= 0 ||
            typeof entry.writer.start !== 'string' || !entry.subject ||
            !(entry.subject.type === 'answer' && typeof entry.subject.request_id === 'string' ||
              entry.subject.type === 'session_message' && typeof entry.subject.message_id === 'string')) {
          throw new Error('Uncertain delivery attempt')
        }
        if (entry.reported === undefined) pending = true
        else {
          if (!['handed_off', 'unconfirmed', 'released'].includes(entry.reported) ||
              !Number.isFinite(entry.reported_at)) throw new Error('Uncertain delivery receipt')
          // A released attempt wrote nothing. The cached input still needs
          // a runtime until an attempt reaches a non-retryable outcome.
          if (entry.subject.type === 'session_message' && entry.reported !== 'released' &&
              entry.reported === recoveredOutcome(entry.stage)) settledMessages.add(entry.subject.message_id)
        }
      }
    }
    const inputs = this.read(`${stem}.inputs.json`, 16 * 1024 * 1024)
    if (inputs !== null) {
      if (typeof inputs['session_id'] !== 'string' || sanitizeSessionId(inputs['session_id']) !== path.basename(stem) ||
          typeof inputs['incarnation'] !== 'string' || !Number.isSafeInteger(inputs['generation']) ||
          !Array.isArray(inputs['messages'])) throw new Error('Uncertain input cache')
      for (const message of inputs['messages']) {
        if (!message || typeof message.message_id !== 'string' || !/^sm_[A-Za-z0-9_-]+$/.test(message.message_id) ||
            typeof message.created_at !== 'string' || typeof message.agent_acknowledgement_text_required !== 'boolean' ||
            !(message.kind === 'note' && typeof message.body === 'string' || message.kind === 'answer_edit' &&
              typeof message.request_id === 'string' && typeof message.text === 'string' && Array.isArray(message.answers))) {
          throw new Error('Uncertain cached message')
        }
        // Settled messages leave their separate acknowledgement debt in the
        // main state. Without that state, do not assume the debt was settled.
        if (!hasState || !settledMessages.has(message.message_id)) pending = true
      }
    }
    return pending
  }
  /** Caller holds installation.lock in the removing phase, has closed launch
   * admission and proved host/resident/native-file absence. Release only these
   * installation references under each existing session lock. No lifecycle or
   * question fields are changed; an intervening writer makes the retry explicit. */
  releaseReferences(inspection: RuntimeOwnerInspection): void {
    if (inspection.status !== 'clear') throw new Error('Pending work cannot release runtime references')
    for (const session of inspection.sessions) {
      if (session.builds.length === 0) continue
      withFileLock(`${session.file}.lock`, () => {
        const state = this.read(session.file, 16 * 1024 * 1024)
        if (state === null || createHash('sha256').update(readFileSync(session.file)).digest('hex') !== session.digest ||
            this.pendingSidecars(session.file, true)) throw new Error('Session work changed before reference release')
        const references = state['runtime_builds']
        if (!Array.isArray(references)) throw new Error('Runtime references changed')
        atomicWriteFileSync(session.file, JSON.stringify({ ...state,
          runtime_builds: references.filter(reference => reference.installation_id !== this.installationId),
        }) + '\n', { expectedContentsSha256: session.digest, requireCurrentUserOwner: true,
          prepareTemporary: temporary => this.access.beforePublish(temporary) })
      }, { waitMs: 5_000, strictRelease: true })
    }
  }
  private sessionPending(file: string, state: Record<string, unknown>, purpose: 'uninstall' | 'activation' | 'cleanup' | 'handoff',
    sessionPending: boolean, ended = false): boolean {
    for (const field of ['pending', 'retiring', 'waiting_answers', 'delivered_answers', 'acknowledgement_due',
      'message_acknowledgement_due', 'openclaw_foreground_replies']) {
      const value = state[field]
      if (value !== undefined && !Array.isArray(value)) throw new Error('Uncertain pending work')
      if (Array.isArray(value) && value.length > 0 && !((purpose === 'activation' || purpose === 'handoff') &&
          (field === 'retiring' && value.every(deferredRetirement) ||
           this.dormantDebt(file, state, field, value)))) sessionPending = true
    }
    if (state['accepted'] !== undefined) sessionPending = true
    const native = state['native_answer_operations']
    if (native !== undefined && (!Array.isArray(native) || native.some(item => item === null || typeof item !== 'object'))) {
      throw new Error('Uncertain native answer state')
    }
    if (Array.isArray(native)) for (const item of native) {
      const acknowledgement = item.acknowledgement
      if (acknowledgement === undefined) {
        const registrations = state['codex_question_bindings']
        const terminated = ended && item.request_id === undefined && item.report === undefined &&
          typeof item.acknowledgement_text === 'string' && typeof item.question_id === 'string' && /^q_[A-Za-z0-9_-]+$/.test(item.question_id) &&
          typeof item.operation_id === 'string' && typeof item.service_identity?.machine_id === 'string' &&
          typeof item.service_identity.base_url === 'string' &&
          isRecordHarnessAnswerRequest({ session_id: state['session_id'], submission_id: item.submission_id, answers: item.answers }) &&
          Array.isArray(registrations) && registrations.some(registration => registration?.terminated === true &&
            registration.question_id === item.question_id && registration.confirmed_request_id === undefined &&
            isDeepStrictEqual(registration.service_identity, item.service_identity))
        if (!terminated) sessionPending = true
        continue
      }
      if (!acknowledgement || typeof acknowledgement !== 'object' ||
          typeof acknowledgement.text !== 'string' || typeof acknowledgement.created_at !== 'string' ||
          !Number.isFinite(Date.parse(acknowledgement.created_at)) ||
          !item.report || !Number.isSafeInteger(item.report.reply_seq) || item.report.reply_seq < 1 ||
          typeof item.report.reply_id !== 'string' || !/^rpl_[A-Za-z0-9_-]+$/.test(item.report.reply_id) ||
          typeof item.request_id !== 'string' || !/^req_[A-Za-z0-9_-]+$/.test(item.request_id)) throw new Error('Uncertain native acknowledgement')
    }
    // A dead writer's content-free wake cannot keep a quiet upgrade
    // pending forever. Input caches, delivery journals and serving
    // answer/acknowledgement debt above remain independent barriers.
    if (state['input_wake'] !== undefined && !((purpose === 'activation' || purpose === 'handoff') &&
        abandonedWake(state['input_wake']))) sessionPending = true
    if (purpose === 'cleanup' || purpose === 'handoff') {
      // Foreground handoffs can outlive their entry in the pending queue.
      for (const field of ['claude_picker', 'claude_picker_presented', 'claude_picker_cancelled',
        'claude_picker_closed']) if (state[field] !== undefined) sessionPending = true
      const timer = state['input_waiting'] as Record<string, unknown> | undefined
      if (timer !== undefined && !(purpose === 'handoff' && timer && Number.isFinite(timer['since']) &&
          Object.entries(timer).every(([key, value]) => ['since', 'checked_at', 'notified_at', 'free_since'].includes(key) && Number.isFinite(value)))) sessionPending = true
      for (const field of ['claude_handbacks', 'codex_terminal_observations']) {
        if (state[field] !== undefined && !(Array.isArray(state[field]) && state[field].length === 0)) sessionPending = true
      }
      for (const field of ['orca_chat_sent', 'codex_terminal_conflicts']) {
        const entries = state[field]
        if (entries !== undefined && (!Array.isArray(entries) || entries.some(entry => entry?.shown !== true))) sessionPending = true
      }
      const blocking = state['orca_blocking']
      if (blocking !== undefined && (!Array.isArray(blocking) || blocking.some(entry =>
        !(entry?.ended === true || entry?.presented === true) || entry.ack !== undefined && entry.ack?.shown !== true))) sessionPending = true
    }
    return sessionPending
  }
  /** The session and delivery locks are held. Portable debt stays byte-for-byte
   * intact. An unresolved writer, stale incarnation evidence or unknown work
   * never authorizes switching its executable owner. */
  private transferableLocked(file: string, state: Record<string, unknown>): boolean {
    const incarnation = this.goneIncarnation(file, state)
    if (!incarnation) return false
    const ended = this.endedIncarnation(file, incarnation)
    if (this.sessionPending(file, state, 'handoff', false, ended)) return false
    // A gone harness can leave a timer for a cached note. Until the session
    // ends, the matching cache and attendance lease below must account for it.
    if (!this.pendingSidecarsLocked(file, true)) return ended || state['input_waiting'] === undefined
    const stem = file.slice(0, -5)
    const journal = this.read(stem + '.deliveries', 16 * 1024 * 1024)
    if (Array.isArray(journal?.['entries']) && journal['entries'].some(entry => entry.reported === undefined)) return false
    const inputs = this.read(stem + '.inputs.json', 16 * 1024 * 1024)
    const attendance = this.read(stem + '.attendance.json')
    return inputs !== null && inputs['incarnation'] === incarnation['incarnation'] &&
      Array.isArray(inputs['messages']) && inputs['messages'].every(message => message.kind === 'note' && Number.isFinite(Date.parse(message.created_at))) &&
      attendance?.['phase'] === 'exited' && attendance['session_id'] === state['session_id'] &&
      attendance['incarnation'] === inputs['incarnation'] && Number.isSafeInteger(inputs['generation']) &&
      (inputs['generation'] === attendance['generation'] || ended && attendance['generation'] === null && attendance['accepts_messages'] === false)
  }
  canTransfer(session: RuntimeOwnerInspection['sessions'][number]): boolean {
    return withFileLock(session.file + '.lock', () => {
      const state = this.read(session.file, 16 * 1024 * 1024)
      if (!state || createHash('sha256').update(readFileSync(session.file)).digest('hex') !== session.digest) return false
      return withFileLock(session.file.slice(0, -5) + '.deliveries.lock', () => this.transferableLocked(session.file, state))
    })
  }
  /** Work inventory across the current state root and every indexed root.
   * Include unindexed siblings: legacy work in a discovered root still counts.
   * This is a work inventory, never process-absence or deletion authority. The
   * uninstall coordinator must close launch admission and recheck before edits. */
  inspectOwners(currentSessions: string, purpose: 'uninstall' | 'activation' | 'cleanup' = 'uninstall'): RuntimeOwnerInspection {
    const sessions: RuntimeOwnerInspection['sessions'] = []
    const hosts: ProcessIdentity[] = []
    const stateRoots: string[] = []
    const residents: RuntimeOwnerInspection['residents'] = []
    let unattributedPending = false
    try {
      if (!path.isAbsolute(currentSessions)) throw new Error('Invalid session directory')
      const directories = new Set([canonicalPath(currentSessions)])
      const retention = path.join(this.root, 'runtime-retention')
      if (present(retention)) {
        this.parents(path.join(retention, '_'))
        for (const build of readdirSync(retention)) {
          const owners = this.file(build, 'owners')
          this.parents(path.join(owners, '_'))
          if (!present(owners)) continue
          for (const name of readdirSync(owners)) {
            const owner = this.read(path.join(owners, name)), file = owner?.['session_file']
            if (!this.ownedRecord(owner) || typeof file !== 'string' || !path.isAbsolute(file) ||
                !file.endsWith('.json') || !isSessionFileStem(path.basename(file, '.json')) ||
                canonicalPath(file) !== file || createHash('sha256').update(file).digest('hex') + '.json' !== name) {
              throw new Error('Uncertain owner index')
            }
            directories.add(path.dirname(file))
          }
        }
      }
      stateRoots.push(...[...directories].filter(directory => path.basename(directory) === 'sessions' && path.basename(path.dirname(directory)) === 'notifai').map(directory => path.dirname(directory)))
      const hostState = inspectOpenclawHosts(this.root, this.installationId, this.access)
      hosts.push(...hostState.hosts)
      let pending = hostState.pending
      if (hostState.pending) unattributedPending = true
      for (const directory of [...directories].sort()) {
        const retireFile = path.join(path.dirname(directory), 'retire-queue.json')
        if (present(retireFile)) withFileLock(`${retireFile}.lock`, () => {
          const queue = this.readValue(retireFile, 16 * 1024 * 1024)
          if (!Array.isArray(queue)) throw new Error('Uncertain retirement queue')
          if (queue.length > 0 && !(purpose !== 'uninstall' && queue.every(entry =>
            deferredRetirement(entry) && Number.isFinite(entry.enqueued_at)))) {
            pending = true; unattributedPending = true
          }
        })
        if (!present(directory)) continue
        const stat = lstatSync(directory)
        if (!stat.isDirectory() || stat.isSymbolicLink() || (typeof process.getuid === 'function' &&
            (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0))) throw new Error('Uncertain session directory')
        this.checkState(directory, true)
        // This directory also contains harness metadata such as Grok's terminal
        // start marker. Only a name a session writer can emit can claim work.
        const entries = readdirSync(directory).filter(name => isSessionFileStem(name.split('.', 1)[0]!)).sort()
        // Claims are independent files; losing a main session JSON must not
        // hide a resident. This is inventory only, never a stale-claim cleanup.
        for (const name of entries) {
          if (!/^[A-Za-z0-9_-]+(?:\.attendant|\.claim|\.delivering|\.json\.submission)(?:\.guard)?$/.test(name)) continue
          if (name.endsWith('.guard')) throw new Error('Resident claim publication is in progress')
          const file = path.join(directory, name)
          if (present(file + '.guard')) throw new Error('Resident claim publication is in progress')
          const claim = this.read(file)
          if (claim === null) continue // The owner released it during inventory.
          if (!Number.isSafeInteger(claim['pid']) || (claim['pid'] as number) <= 0 ||
              typeof claim['start'] !== 'string' || !claim['start'] || claim['start'].length > 128 ||
              typeof claim['token'] !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(claim['token'])) {
            throw new Error('Uncertain resident process identity')
          }
          if (present(file + '.guard')) throw new Error('Resident claim changed during inventory')
          const runtime = claim['runtime_build']
          if (runtime !== undefined && !validRuntimeBuildReference(runtime)) throw new Error('Uncertain resident runtime')
          residents.push({ file, identity: { pid: claim['pid'] as number, start: claim['start'] },
            runtime: validRuntimeBuildReference(runtime) ? runtime : null })
        }
        const names = new Set(entries.flatMap(name => {
          const matched = /^([A-Za-z0-9_-]+)(?:\.json|\.inputs\.json|\.deliveries)$/.exec(name)
          return matched ? [`${matched[1]}.json`] : []
        }))
        for (const name of [...names].sort()) {
          const file = path.join(directory, name)
          withFileLock(`${file}.lock`, () => {
            const state = this.read(file, 16 * 1024 * 1024)
            let sessionPending = this.pendingSidecars(file, state !== null)
            if (state === null) {
              if (sessionPending) { pending = true; unattributedPending = true }
              return
            }
            this.checkState(file, false)
            const sessionId = state['session_id']
            if (typeof sessionId !== 'string' || `${sanitizeSessionId(sessionId)}.json` !== name) throw new Error('Uncertain session identity')
            const references = state['runtime_builds'] === undefined ? [] : state['runtime_builds']
            if (!Array.isArray(references) || references.some(item => !item || !uuid(item.installation_id) ||
                typeof item.build !== 'string' || !/^[a-f0-9]{64}$/.test(item.build))) throw new Error('Uncertain runtime references')
            sessionPending = this.sessionPending(file, state, purpose, sessionPending)
            sessions.push({ file, sessionId, digest: createHash('sha256').update(readFileSync(file)).digest('hex'),
              builds: references.filter(item => item.installation_id === this.installationId).map(item => item.build),
              references, pending: sessionPending })
            if (sessionPending) pending = true
          })
        }
      }
      return { status: pending ? 'waiting_for_questions' : 'clear', sessions, hosts, residents, stateRoots, unattributedPending }
    } catch (error) { return { status: 'uncertain', sessions, hosts, residents, stateRoots, unattributedPending, reason: error instanceof Error ? error.message : 'Owner inventory failed' } }
  }
  /** Cleanup only, under installation.lock and after signed inventory verification.
   * Older runtimes can enter through a session pin without recording this boot.
   * Fence their last possible admission BEFORE removing a pin, so a crash or
   * an already-admitted process cannot make this boot eligible for deletion. */
  cleanupReason(build: string, inspect: () => RuntimeOwnerInspection, fileUse: (releasingPin: boolean) => string | null, successor?: string, missing = false): string | null {
    try {
      const boot = this.currentBoot()
      if (boot === null) return 'boot_identity_unknown'
      const file = this.file(build, 'retired.json')
      const retired = this.read(file)
      if (!this.ownedRecord(retired) || !(retired['boot'] === null || sameBootFormat(retired['boot'], boot))) return 'retirement_unknown'
      const resumed = this.read(this.file(build, 'resumed.json'))
      if (resumed !== null && (!this.ownedRecord(resumed) || !sameBootFormat(resumed['boot'], boot))) return 'owner_state_uncertain'
      const owners = inspect()
      if (owners.status === 'uncertain' || owners.unattributedPending ||
          owners.sessions.some(session => session.pending && session.references.length === 0 && (!successor || !this.canTransfer(session))) ||
          owners.hosts.some(host => processIdentityLiveness(host) !== 'gone')) return 'owner_state_uncertain'
      for (const resident of owners.residents) {
        if (resident.runtime?.installation_id === this.installationId && resident.runtime.build !== build) continue
        if (processIdentityLiveness(resident.identity) !== 'gone') return 'resident_owner'
      }
      const pinned = owners.sessions.filter(session => session.builds.includes(build))
      if (pinned.some(session => session.pending && (!successor || !this.canTransfer(session)))) return 'durable_owner'
      let fenced = retired['boot'] === boot
      const fence = () => {
        if (!fenced) { this.save(file, { ...retired, boot }); fenced = true }
      }
      if (missing) {
        // An unlinked mmap cannot be identified by statting its old name.
        // Observe absence in one boot and release pins only in a later boot.
        const absentBoot = retired['absent_boot']
        if (absentBoot === undefined) { this.save(file, { ...retired, absent_boot: boot }); return 'runtime_absence_fenced' }
        if (!sameBootFormat(absentBoot, boot) || absentBoot === boot || resumed?.['boot'] === boot ||
            retired['boot'] === boot) return 'runtime_absence_fenced'
      }
      if (retired['boot'] === null) fence()
      for (const session of pinned) {
        const keep = withFileLock(`${session.file}.lock`, () => {
          const key = createHash('sha256').update(session.file).digest('hex')
          const index = this.read(this.file(build, `owners/${key}.json`))
          if (!this.ownedRecord(index) || index['session_file'] !== session.file) return 'owner_state_uncertain'
          const state = this.read(session.file, 16 * 1024 * 1024)
          if (state === null || createHash('sha256').update(readFileSync(session.file)).digest('hex') !== session.digest) {
            return 'owner_state_uncertain'
          }
          // A retained launch acquires this same session lock for admission.
          const use = fileUse(true)
          if (use !== null) return use
          return withFileLock(`${session.file.slice(0, -5)}.deliveries.lock`, () => {
            const carriesWork = session.pending || this.pendingSidecarsLocked(session.file, true)
            if (carriesWork && (!successor || !this.transferableLocked(session.file, state))) return 'durable_owner'
            fence()
            const remaining = session.references.filter(reference => reference.installation_id !== this.installationId || reference.build !== build)
            if (carriesWork && successor && !remaining.some(ref => ref.installation_id === this.installationId && ref.build === successor)) {
              this.retain(successor, session.file)
              remaining.push({ installation_id: this.installationId, build: successor })
            }
            const next = JSON.stringify({ ...state, runtime_builds: remaining }) + '\n'
            atomicWriteFileSync(session.file, next, { expectedContentsSha256: session.digest, requireCurrentUserOwner: true,
              prepareTemporary: temporary => this.access.beforePublish(temporary) })
            session.digest = createHash('sha256').update(next).digest('hex')
            session.references = remaining
            session.builds = remaining.filter(ref => ref.installation_id === this.installationId).map(ref => ref.build)
            return null
          })
        }, { waitMs: 5_000, strictRelease: true })
        if (keep !== null) return keep
      }
      return this.reason(build) ?? fileUse(false)
    } catch { return 'owner_state_uncertain' }
  }
  /** A reason means retain. Malformed, unreadable or missing evidence cannot
   * turn into deletion authority. Called under installation.lock only. */
  reason(build: string): string | null {
    try {
      const boot = this.currentBoot()
      if (boot === null) return 'boot_identity_unknown'
      const retired = this.read(this.file(build, 'retired.json'))
      if (!this.ownedRecord(retired) || !sameBootFormat(retired['boot'], boot)) return 'retirement_unknown'
      if (retired['boot'] === boot) return 'retired_this_boot'
      const resumed = this.read(this.file(build, 'resumed.json'))
      if (resumed !== null && (!this.ownedRecord(resumed) || !sameBootFormat(resumed['boot'], boot))) return 'owner_state_uncertain'
      if (resumed?.['boot'] === boot) return 'resumed_this_boot'
      const owners = this.file(build, 'owners')
      if (!present(owners)) return null
      const directory = lstatSync(owners)
      if (!directory.isDirectory() || directory.isSymbolicLink()) return 'owner_state_uncertain'
      for (const name of readdirSync(owners)) {
        if (!/^[a-f0-9]{64}\.json$/.test(name)) return 'owner_state_uncertain'
        const owner = this.read(path.join(owners, name))
        const file = owner?.['session_file']
        if (!this.ownedRecord(owner) || typeof file !== 'string' || !path.isAbsolute(file) ||
            createHash('sha256').update(file).digest('hex') + '.json' !== name || canonicalPath(file) !== file) return 'owner_state_uncertain'
        if (!present(file)) continue
        const retained = withFileLock(`${file}.lock`, () => {
          const state = this.read(file, 16 * 1024 * 1024)
          if (state === null || state['runtime_builds'] === undefined) return false
          const references = state['runtime_builds']
          if (!Array.isArray(references)) throw new Error('Invalid retained owner')
          return references.some(item => {
            if (!item || !uuid(item.installation_id) || typeof item.build !== 'string' || !/^[a-f0-9]{64}$/.test(item.build)) throw new Error('Invalid retained owner')
            return item.installation_id === this.installationId && item.build === build
          })
        })
        if (retained) return 'durable_owner'
      }
      // An owner could have resumed and settled while earlier records were
      // inspected. Its marker is written under its lock before losing the pin.
      const latest = this.read(this.file(build, 'resumed.json'))
      if (latest !== null && (!this.ownedRecord(latest) || !sameBootFormat(latest['boot'], boot))) return 'owner_state_uncertain'
      if (latest?.['boot'] === boot) return 'resumed_this_boot'
      return null
    } catch { return 'owner_state_uncertain' }
  }
}
