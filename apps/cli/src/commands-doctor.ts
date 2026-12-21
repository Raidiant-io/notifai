import { claudePlaceCheck } from './claude-place-diagnostics.js'
import { agentAppsReport } from './agent-apps.js'
import { readOrphanSweepReport } from './codex-orphan-sweep.js'
import { localStorageReadiness } from './storage-readiness.js'
import { visibleInputWakeFault } from './session-inputs.js'
import { automaticUpdateReport, automaticUpdatesRunHere } from './automatic-update.js'
import { processArguments, reopenLine, reopenReport, reopenStalledLine } from './session-reopen.js'
import { CLAUDE_EXEC_FORM_MIN_VERSION, claudeHookFormFor, describeClaudeHookForm } from './claude-hook-form.js'
import { claudeDialogExpiry, claudeRemoteControlAtStartup, claudeRemotePickerCheck } from './claude-remote-pickers.js'
import { claudeFormFaults } from './integration-health.js'
import { buildIdentity } from './distribution.js'
import {
  NOTIFICATION_CONTRACT_FINGERPRINT,
  PLATFORMS,
  SHIPPED_CLI_CAPABILITIES,
  type RoutableDevice,
} from '@raidiant/notifai-protocol'
import { existsSync } from 'node:fs'
import { HERMES_MAX_VERSION, HERMES_MIN_VERSION, HERMES_VERSION_RANGE, hermesPluginListed, isSupportedHermesVersion, probeHermesVersion } from './hermes-plugin.js'
import { inspectClaudeInbox, systemClaudeWakeAdapters } from './claude-wake.js'
import { ApiCallError, NetworkError, type ApiClient } from './client.js'
import { codexHome as codexQueueHomeDirectory, inspectCodexQueue } from './codex-wake.js'
import { projectLocation, stateDir, type CliConfig } from './config.js'
import { pendingNpmRepairs } from './npm-repair-status.js'
import {
  HARNESS_LABELS,
  HERMES_QUESTION_ROUTING_UNAVAILABLE,
  isHookInstallableHarness,
  questionRoutingCapability,
  type HookInstallableHarness,
  type SourceContextHarness,
} from './harnesses.js'
import {
  hookAdapterTargetsArtifact,
  inspectHookAdapter,
  isNpxAdapterTarget,
} from './hook-adapter.js'
import {
  readLiveProjectSessionPointers,
  readProjectSessionPointer,
} from './hook-project-sessions.js'
import { readSessionIncarnation, readSessionState } from './hook-session-state.js'
import { codexSharedServerState } from './codex-shared-server-health.js'
import { codexAttachResultFor, hostBinaryIdentity, type CodexAttachCanaryResult } from './codex-attach-signal.js'
import { CODEX_ATTACH_CHECKS } from './codex-attach-canary.js'
import { codexHostKind } from './codex-session-end.js'
import { assessCodexCommandRules } from './codex-command-rules.js'
import { antigravityCommandReadiness, antigravityCommandRuleFiles, antigravityCommandRuleInstalled } from './antigravity-command-approval.js'
import { openclawGatewayReady } from './openclaw-gateway-readiness.js'
import { opencodePluginLine, opencodePluginLineFault, opencodeSupport, opencodeVersionFor } from './opencode-version.js'
import {
  NON_ROUTING_BLOCKING_STOP_TIMEOUT_SECONDS,
  QUESTION_STOP_TIMEOUT_SECONDS,
  codexCoexistenceNotes,
  codexHomeNote,
  codexRepresentationProblems,
  type CodexTrustFinding,
  summarizeCodexTrustFindings,
  detectedHarnesses,
  findInstallations,
  findLegacyProjectInstallations,
  findObsoleteNotifaiPluginWiring,
  handlerEvent,
  type Installation,
} from './install-hooks.js'
import type { SkillScope } from './native-skills.js'
import {
  appliesHere,
  asInformation,
  firstBlocker,
  readinessJson,
  type Readiness,
  type ReadinessRefresh,
  type Informational,
  type ReadinessState,
  type StateStatus,
} from './readiness.js'
import { packageVersion } from './release.js'
import type { Tone } from './ui/theme.js'
import type { MachineCredential } from './credentials.js'
import {
  EXIT,
  SETUP_COMMAND,
  diagnoseIgnoredOriginOverride,
  loadLoggedConfig,
  log,
  makeClient,
  resolvedBaseUrl,
  updateCliCommand,
  type CommandDeps,
} from './commands-core.js'
import { allTurnedOff, deviceInstallRemedy, deviceRelayMessage, deviceTurnedOff, readyCompanionDevices } from './commands-devices.js'
import { COMPANION_INSTALL_URLS, NO_ACTIVE_PLAN_LINE, plansUrl, setupCompanionUrl } from './setup-destinations.js'
import { readPendingPairing } from './pending-pairing.js'
import { pendingApprovalBlocker } from './commands-auth.js'
import {
  claudeSessionPid,
  resolveActiveHarness,
  type ActiveHarnessSession,
} from './commands-harness-context.js'
import { hasRetiredClaudeStop } from './install-hooks.js'
import { stopShapeProblems } from './commands-hook-shape.js'
import {
  CODEX_FRESH_SESSION_USER_ACTION,
  codexHookApprovalUserAction,
  CODEX_STOP_DEFINITION_NOT_SINGULAR_PROBLEM,
  CODEX_STALE_STOP_DEFINITION_PROBLEM,
  activeQuestionRouteProblems,
  hookActivationAdvice,
  inspectOpenclawPluginLoadability,
  questionRouteLimits,
} from './commands-hook-diagnostics.js'
import { HOOK_EVENTS, requiredHookEvents } from './hook-events.js'
import { codexTrustReader } from './codex-hooks-list.js'
import { sessionHandlers, sessionHandlersLine } from './session-handlers.js'
import { cliBinReadiness, inspectCliInstallations } from './cli-bin.js'
import {
  discoverCliUpdate,
  shouldConsultCliRegistry,
} from './cli-release.js'
import {
  observedCompanionReceipt,
  observedSetupProof,
  readSetupProof,
  setupProofApplies,
  writeSetupProof,
} from './commands-setup-proof.js'
import { skillReadiness } from './commands-skill.js'
import { inferredProjectName, projectBinding, projectEnablementState } from './project-enablement.js'
import { attendantSupport } from './session-attendant-probe.js'
import { GROK_NO_LEADER_REASON } from './grok-leader.js'
import { GROK_ORCA_BOT_REASON } from './grok-host-route.js'
import { ANTIGRAVITY_IDLE_NOTES_REASON, antigravityAnswersWake } from './antigravity-attendant.js'
import { GROK_MONITOR_UNAVAILABLE } from './grok-monitor.js'
import { readHubReport } from './hub-client.js'
import { describeHubHandover, hubHandoverReport } from './hub-handover.js'
import { codexTurnObserved, hermesQuestionRouteReady, listAttendantReports, type AttendantReport } from './session-attendant-state.js'
import { CLI_UPDATE_AVAILABLE, SERVICE_UPDATE_IN_PROGRESS } from './cli-contract.js'
import {
  claudeCommandReadiness,
  claudeCommandRulesInstalled,
  claudeLegacyCommandRulesOnly,
  claudeLaunchMode,
  claudeSessionPermissionMode,
  claudeSettingsDefaultMode,
  readClaudePermissionMode,
} from './claude-command-approval.js'

// ---------------------------------------------------------------------------
// doctor
// ---------------------------------------------------------------------------

/**
 * Server-owned support policy plus every shipped platform document. Artifact
 * versions and document integers are structured inventory, never routing or a
 * definition of "up to date".
 */
async function compatibilityCheck(client: ApiClient, deps: CommandDeps): Promise<ReadinessState> {
  try {
    const [compatibility, documentResults] = await Promise.all([
      client.compatibility(),
      Promise.allSettled(PLATFORMS.map((platform) => client.capabilities(platform))),
    ])
    const documents = documentResults.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : [],
    )
    const documentErrors = documentResults.flatMap((result, index) =>
      result.status === 'rejected'
        ? [{ platform: PLATFORMS[index], error: String(result.reason) }]
        : [],
    )
    const serverCapabilities = new Set(compatibility.server_capabilities)
    const cliCapabilityIntersection = {
      available: SHIPPED_CLI_CAPABILITIES.filter((capability) => serverCapabilities.has(capability)),
      missing_on_server: SHIPPED_CLI_CAPABILITIES.filter(
        (capability) => !serverCapabilities.has(capability),
      ),
    }
    const notificationContract = {
      local: NOTIFICATION_CONTRACT_FINGERPRINT,
      mismatched_platforms: documents
        .filter(
          (document) =>
            document.notification_contract_fingerprint !== NOTIFICATION_CONTRACT_FINGERPRINT,
        )
        .map((document) => document.platform),
    }
    const technical = {
      local: {
        cli_version: packageVersion(),
        capabilities: [...SHIPPED_CLI_CAPABILITIES],
      },
      server: compatibility,
      capability_documents: documents.map((document) => ({
        platform: document.platform,
        schema_version: document.schema_version,
        notification_contract_fingerprint: document.notification_contract_fingerprint,
      })),
      capability_document_errors: documentErrors,
      cli_capability_intersection: cliCapabilityIntersection,
      notification_contract: notificationContract,
    }
    if (compatibility.cli.state === 'must_update') {
      return {
        id: 'contract',
        title: 'Notifai update',
        status: 'gap',
        detail: "Notifai can't send notifications until you update.",
        technical,
        remedy: {
          by: 'user-here',
          summary: 'update Notifai',
          command: updateCliCommand(deps),
        },
      }
    }
    if (compatibility.cli.state === 'update_available') {
      const scheduled = compatibility.cli.reason === 'sunset_scheduled'
      return {
        id: 'contract',
        title: 'Notifai update',
        status: 'optional-gap',
        detail: scheduled
          ? 'Update Notifai soon to keep sending notifications.'
          : CLI_UPDATE_AVAILABLE,
        technical,
        remedy: {
          by: 'user-here',
          summary: 'update Notifai',
          command: updateCliCommand(deps),
        },
      }
    }
    if (notificationContract.mismatched_platforms.length > 0) {
      return {
        id: 'contract',
        title: 'Notifai update',
        status: 'optional-gap',
        detail: SERVICE_UPDATE_IN_PROGRESS,
        technical,
        remedy: {
          by: 'user-here',
          summary: 'try again after the service update',
          command: 'notifai doctor',
        },
      }
    }
    if (documentErrors.length > 0) {
      return {
        id: 'contract',
        title: 'Notifai check',
        status: 'optional-gap',
        detail: 'Could not finish checking Notifai. Try again.',
        technical,
        remedy: {
          by: 'user-here',
          summary: 'retry the Notifai check',
          command: 'notifai doctor',
        },
      }
    }
    if (cliCapabilityIntersection.missing_on_server.length > 0) {
      // Named capabilities are feature-scoped. A service that has not learned
      // this CLI's optional feature yet does not make baseline Notification
      // Requests unavailable, even when every document carries the same schema
      // integer. Structured output names the gap; the human path stays on the
      // local service-update sentence and never invents a version diagnosis.
      return {
        id: 'contract',
        title: 'Notifai update',
        status: 'optional-gap',
        detail: SERVICE_UPDATE_IN_PROGRESS,
        technical,
        remedy: {
          by: 'user-here',
          summary: 'try again after the service update',
          command: 'notifai doctor',
        },
      }
    }
    return {
      id: 'contract',
      title: 'Notifai update',
      status: 'ready',
      detail: 'Notifai can send notifications.',
      technical,
    }
  } catch (err) {
    return {
      id: 'contract',
      title: 'Notifai update',
      status: 'optional-gap',
      detail: SERVICE_UPDATE_IN_PROGRESS,
      technical: {
        error: err instanceof ApiCallError
          ? { code: err.code, status: err.status }
          : String(err),
      },
      remedy: {
        by: 'user-here',
        summary: 'try again after the service update',
        command: 'notifai doctor',
      },
    }
  }
}

function projectReadiness(deps: CommandDeps, config: CliConfig): ReadinessState {
  const configured = config.project.value
  if (configured !== null) {
    return {
      id: 'project',
      title: 'Project identity',
      status: 'ready',
      detail: `"${configured}" (${config.project.source})`,
    }
  }
  const inferred = inferredProjectName(deps.cwd, deps.env)
  if (inferred !== null) {
    return {
      id: 'project',
      title: 'Project identity',
      status: 'ready',
      detail: `"${inferred}" (inferred from Git or the current directory)`,
    }
  }
  return {
    id: 'project',
    title: 'Project identity',
    status: 'optional-gap',
    detail: 'the directory name has no characters a Project identifier can use',
    remedy: {
      by: 'cli',
      summary: 'choose an explicit Project identifier',
      command: 'notifai init --project-id my-project',
    },
  }
}

function projectEnablementReadiness(deps: CommandDeps, config: CliConfig): ReadinessState {
  const binding = projectBinding(deps.cwd, deps.env, config.project.value)
  if (binding === null) {
    return {
      id: 'project-enablement',
      title: 'Project enablement',
      status: 'ready',
      detail: config.project.value === null
        ? 'lifecycle guidance is on here; use --projectless with send and ask'
        : `lifecycle guidance is on for configured Project "${config.project.value}"`,
    }
  }
  const decision = projectEnablementState(binding)
  if (decision === 'enabled') {
    return {
      id: 'project-enablement',
      title: 'Project enablement',
      status: 'ready',
      detail: `enabled by the User for Project "${binding.project}"`,
    }
  }
  if (decision === 'disabled') {
    // The User's choice, so not a gap init closes; only they lift it.
    return {
      id: 'project-enablement',
      title: 'Project enablement',
      status: 'optional-gap',
      detail: `Notifai is disabled for Project "${binding.project}": nothing from it reaches the User's devices`,
      technical: { project_disabled: true },
      remedy: {
        by: 'user-here',
        summary: 'if the User asked for Notifai here, enable it',
        command: 'notifai project enable',
      },
    }
  }
  if (!config['guidance.require_project_enablement'].value) {
    return {
      id: 'project-enablement',
      title: 'Project enablement',
      status: 'ready',
      detail: `lifecycle guidance is on by default for Project "${binding.project}"; no explicit Enablement is recorded`,
    }
  }
  return {
    id: 'project-enablement',
    title: 'Project enablement',
    status: 'optional-gap',
    detail: `guidance.require_project_enablement is on; lifecycle guidance waits for the User to enable Project "${binding.project}"`,
    remedy: {
      by: 'cli',
      summary: 'enable Notifai for this Project',
      command: 'notifai project enable',
    },
  }
}

function remoteStatesFrom(previous: Readiness): {
  credential: ReadinessState
  server: ReadinessState
  contract: ReadinessState
  auth: ReadinessState
  devices: ReadinessState
  proof: ReadinessState
} | null {
  const pick = (id: string): ReadinessState | undefined => previous.states.find((state) => state.id === id)
  const credential = pick('credential')
  const server = pick('server')
  const contract = pick('contract')
  const auth = pick('auth')
  const devices = pick('devices')
  const proof = pick('proof')
  if (
    credential === undefined ||
    server === undefined ||
    contract === undefined ||
    auth === undefined ||
    devices === undefined ||
    proof === undefined
  ) {
    return null
  }
  return { credential, server, contract, auth, devices, proof }
}

function remoteInvalidatedByConfig(
  previous: Readiness,
  config: CliConfig,
  credential: MachineCredential | null,
): boolean {
  const origin = resolvedBaseUrl(config, credential)
  const server = previous.states.find((state) => state.id === 'server')
  return server === undefined || !server.detail.includes(origin)
}

function isNoActivePlanError(err: unknown): err is ApiCallError {
  return err instanceof ApiCallError && err.code === 'no_active_plan'
}

/**
 * The one no-plan line. Setup needs no plan; delivering notifications does,
 * so this gap comes last, after the app is in, and replaces the proof.
 */
function noPlanGap(baseUrl: string, email: string | null = null): ReadinessState {
  const next = `Choose one at ${plansUrl(baseUrl)}`
  return {
    id: 'auth',
    title: 'Plan',
    status: 'gap',
    detail: NO_ACTIVE_PLAN_LINE,
    technical: { plan_required: true, access_url: plansUrl(baseUrl), next_action: next, account_email: email },
    remedy: { by: 'user-elsewhere', summary: next },
  }
}

function isPlanGap(state: ReadinessState | undefined): boolean {
  const technical = state?.technical
  return state?.id === 'auth' && typeof technical === 'object' && technical !== null &&
    (technical as { plan_required?: unknown }).plan_required === true
}

/** The plan gap is the last step of setup, just before the proof it replaces. */
function planGapLast(states: ReadinessState[]): ReadinessState[] {
  const plan = states.find(isPlanGap)
  if (plan === undefined) return states
  const rest = states.filter((state) => state !== plan)
  const proof = rest.findIndex((state) => state.id === 'proof')
  return proof === -1 ? [...rest, plan] : [...rest.slice(0, proof), plan, ...rest.slice(proof)]
}

/**
 * Setup needs no plan, so device listing answers for an Account without one;
 * only delivery needs a plan. A paired Account whose plan lapsed must not be
 * diagnosed as a revoked machine.
 */
async function probeAccount(
  client: ApiClient,
  credential: MachineCredential,
  baseUrl: string,
): Promise<{
  email: string | null
  devices: RoutableDevice[] | null
  lookupFailed: boolean
  auth: ReadinessState
}> {
  const [devicesOutcome, accessOutcome] = await Promise.allSettled([
    Promise.resolve().then(() => client.listDevices()),
    Promise.resolve().then(() => client.accessStatus()),
  ])
  const access = accessOutcome.status === 'fulfilled' ? accessOutcome.value : null
  const devices = devicesOutcome.status === 'fulfilled' ? devicesOutcome.value.devices : null
  const email = access?.email ?? null
  const devicesErr = devicesOutcome.status === 'rejected' ? devicesOutcome.reason : null
  const noActivePlan =
    access?.status === 'no_active_plan' || isNoActivePlanError(devicesErr)

  if (noActivePlan) {
    // An older service still refuses the device list without a plan; a
    // current one answers it, so setup carries on to the app and the plan
    // is the last step.
    return {
      email,
      devices,
      lookupFailed: devices === null,
      auth: noPlanGap(baseUrl, email),
    }
  }

  if (devices !== null) {
    return {
      email,
      devices,
      lookupFailed: false,
      auth: {
        id: 'auth',
        title: 'Account',
        status: 'ready',
        detail: email
          ? `machine ${credential.machineId} accepted (${email})`
          : `machine ${credential.machineId} accepted`,
        technical: { account_email: email },
      },
    }
  }

  const accessErr = accessOutcome.status === 'rejected' ? accessOutcome.reason : null
  const err = [devicesErr, accessErr].find((error) => error instanceof ApiCallError && error.status === 401)
    ?? devicesErr ?? accessErr
  const rejectedCredential = err instanceof ApiCallError && err.status === 401
  if (!rejectedCredential) {
    return {
      email,
      devices: null,
      lookupFailed: true,
      auth: access?.status === 'active'
        ? {
            id: 'auth',
            title: 'Account',
            status: 'ready',
            detail: email
              ? `machine ${credential.machineId} accepted (${email})`
              : `machine ${credential.machineId} accepted`,
          }
        : {
            id: 'auth',
            title: 'Account',
            status: 'gap',
            detail: 'could not check Account access; the saved machine approval is unchanged',
            remedy: { by: 'user-here', summary: 'try again when the service is reachable', command: SETUP_COMMAND },
          },
    }
  }
  return {
    email: null,
    devices: null,
    lookupFailed: true,
    auth: {
      id: 'auth',
      title: 'Account',
      status: 'gap',
      detail: err instanceof ApiCallError ? `${err.code}: ${err.message}` : String(err),
      remedy: {
        by: 'user-here',
        summary: 'this machine is no longer recognised; pair it again',
        command: SETUP_COMMAND,
        interactive: true,
      },
    },
  }
}

/**
 * Not paired — and, when an approval is already waiting in the browser, said
 * as that: the page and the code are the errand, and the same setup command
 * resumes the handshake rather than starting another.
 */
function credentialGap(deps: CommandDeps): ReadinessState {
  const pending = readPendingPairing(deps.env, (deps.now ?? Date.now)())
  if (pending !== null) return pendingApprovalBlocker(pending)
  return {
    id: 'credential',
    title: 'This machine',
    status: 'gap',
    detail: 'not paired with your account',
    remedy: {
      by: 'user-here',
      summary: 'sign in — this opens your browser to approve the machine',
      command: SETUP_COMMAND,
      interactive: true,
    },
  }
}

/**
 * Read the whole setup once, in dependency order.
 *
 * Descent stops where a prerequisite is missing: without a credential there is
 * nothing to ask the server with, and without a reachable server a contract
 * mismatch is unknowable rather than absent. Those downstream states report
 * `unknown`, which is the honest answer and keeps a network outage from
 * looking like a broken install.
 */
export async function assessReadiness(
  deps: CommandDeps,
  options: {
    skillScope?: SkillScope
    skillHarnesses?: readonly string[]
    previous?: Readiness
    refresh?: readonly ReadinessRefresh[]
    json?: boolean
    readOnly?: boolean
  } = {},
): Promise<Readiness> {
  const config = loadLoggedConfig(deps, { cwd: deps.cwd, env: deps.env })
  const credential = deps.store.load()
  if (credential) diagnoseIgnoredOriginOverride(deps.io, config, credential)
  const previous = options.previous
  const refresh = options.refresh
  if (previous !== undefined && refresh !== undefined && refresh.length === 0) return previous

  const { active, contested } = resolveActiveHarness(deps.env, deps.cwd, (deps.now ?? Date.now)())
  const harness = contested.length > 1 ? null : active?.harness ?? null

  const reuseRemote =
    previous !== undefined &&
    refresh !== undefined &&
    !refresh.includes('remote') &&
    !remoteInvalidatedByConfig(previous, config, credential)
  if (reuseRemote) {
    const reused = remoteStatesFrom(previous)
    if (reused !== null) {
      return {
        states: planGapLast([
          cliBinReadiness(deps.env, deps.hookPlatform ?? process.platform, { nativeHome: deps.hookAdapterHome, invokingNpmAdapterArtifact: deps.invokingNpmAdapterArtifact, inspectExecutionDomain: true, inspectRetainedRuntimes: true }),
          projectEnablementReadiness(deps, config),
          projectReadiness(deps, config),
          reused.credential,
          reused.server,
          reused.contract,
          reused.auth,
          ...hookStates(deps, await doctorCodexTrust(deps)),
          ...await codexSharedServerStates(deps),
          ...await codexCommandStates(deps),
          ...antigravityCommandStates(deps),
          await skillReadiness(deps, options.skillScope, options.skillHarnesses),
          reused.devices,
          reused.proof,
        ]),
        harness,
      }
    }
  }

  const states: ReadinessState[] = []
  let accountClient: ApiClient | null = null
  let accountDevices: RoutableDevice[] | null = null

  states.push(cliBinReadiness(deps.env, deps.hookPlatform ?? process.platform, { nativeHome: deps.hookAdapterHome, invokingNpmAdapterArtifact: deps.invokingNpmAdapterArtifact, inspectExecutionDomain: true, inspectRetainedRuntimes: true }))
  states.push(projectEnablementReadiness(deps, config))
  states.push(projectReadiness(deps, config))

  states.push(
    credential
      ? {
          id: 'credential',
          title: 'This machine',
          status: 'ready',
          detail: `paired as "${credential.machineName}" (${deps.store.describe()})`,
        }
      : credentialGap(deps),
  )

  const baseUrl = resolvedBaseUrl(config, credential)
  const anon = makeClient(deps, baseUrl, null)
  // A probe that throws is unreachable, not a crash: this runs against a
  // half-configured machine by definition, which is where a client that
  // cannot even be constructed properly shows up.
  let reachable = false
  try {
    reachable = await anon.health()
  } catch {
    reachable = false
  }
  states.push(
    reachable
      ? { id: 'server', title: 'Service', status: 'ready', detail: `${baseUrl} reachable` }
      : {
          id: 'server',
          title: 'Service',
          status: 'gap',
          detail: `cannot reach ${baseUrl}`,
          remedy: {
            by: 'user-here',
            summary: 'check your network',
            command: 'notifai doctor',
          },
        },
  )

  if (!reachable || !credential) {
    states.push({
      id: 'contract',
      title: 'Notifai update',
      status: 'unknown',
      detail: !reachable
        ? 'Not checked because the service is unreachable.'
        : 'Not checked because this machine is not paired.',
    })
  } else {
    const compatibilityClient = makeClient(
      deps,
      baseUrl,
      `Bearer nfm_${credential.machineId}.${credential.secret}`,
    )
    states.push(await compatibilityCheck(compatibilityClient, deps))
  }

  let accountEmail: string | null = null
  let accountLookupFailed = false
  if (!credential || !reachable) {
    const why = !credential ? 'this machine is not paired' : 'the server is unreachable'
    states.push({ id: 'auth', title: 'Account', status: 'unknown', detail: `not checked — ${why}` })
  } else {
    const client = makeClient(deps, baseUrl, `Bearer nfm_${credential.machineId}.${credential.secret}`)
    accountClient = client
    const probed = await probeAccount(client, credential, baseUrl)
    accountDevices = probed.devices
    accountEmail = probed.email
    accountLookupFailed = probed.lookupFailed
    states.push(probed.auth)
  }

  // Optional setup that works without a companion device must appear before the
  // device gap: init stops at the first user-elsewhere blocker, and hooks/skill
  // are reachable without a phone.
  states.push(...hookStates(deps, await doctorCodexTrust(deps)))
  states.push(...await codexSharedServerStates(deps))
  states.push(...await codexCommandStates(deps))
  states.push(...antigravityCommandStates(deps))
  states.push(await skillReadiness(deps, options.skillScope, options.skillHarnesses))

  if (!credential || !reachable) {
    const why = !credential ? 'this machine is not paired' : 'the server is unreachable'
    states.push({ id: 'devices', title: 'Your devices', status: 'unknown', detail: `not checked — ${why}` })
  } else if (accountLookupFailed || accountDevices === null) {
    states.push(states.find((state) => state.id === 'auth')?.status === 'ready'
      ? {
          id: 'devices', title: 'Your devices', status: 'gap',
          detail: 'could not check your Companion Apps',
          remedy: { by: 'user-here', summary: 'retry the device lookup', command: SETUP_COMMAND },
        }
      : { id: 'devices', title: 'Your devices', status: 'unknown', detail: 'not checked — Account access is unresolved' })
  } else {
    const devices = accountDevices
    // Without a plan an app can register and allow notifications, but a
    // desktop app cannot keep its delivery stream open, so permission is the
    // setup that can be proven; the plan gap that follows says the rest.
    const planRequired = states.some(isPlanGap)
    const ready = planRequired
      ? devices.filter((d) => d.permission_status === 'authorized' || d.permission_status === 'provisional')
      : readyCompanionDevices(devices)
    states.push(
      ready.length > 0
        ? {
            id: 'devices',
            title: 'Your devices',
            status: 'ready',
            detail: planRequired
              ? `${ready.map((d) => `${d.display_name} (${d.platform})`).join(', ')} set up; receives once a plan is active`
              : `${ready.map((d) => `${d.display_name} (${d.platform})`).join(', ')} ready to receive`,
          }
        : allTurnedOff(devices)
        ? {
            id: 'devices',
            title: 'Your devices',
            status: 'ready',
            detail: `${devices.filter(deviceTurnedOff).map((d) => d.display_name).join(', ')} set up, with notifications turned off by the User; leave that as it is`,
          }
        : {
            id: 'devices',
            title: 'Your devices',
            status: 'gap',
            // The one gap that cannot be closed from this terminal, and the
            // likeliest place a first setup is abandoned. Naming which of
            // the three sub-states it is matters: "install the app" is
            // useless advice to someone who installed it and denied the
            // permission prompt.
            detail:
              devices.length === 0
                ? 'no active Companion App registered yet'
                : `${devices.map((d) => d.display_name).join(', ')} can't receive notifications yet`,
            // The pieces an agent's fixed wording needs, separately from the
            // sentence a human reads: where the install steps are, which
            // email the app must sign in with, and what is registered so far.
            message: deviceRelayMessage({ email: accountEmail, devices }),
            technical: {
              // Kept for agents that predate `message`; it needs a sign-in.
              companion_setup_url: setupCompanionUrl(baseUrl),
              install_urls: COMPANION_INSTALL_URLS,
              account_email: accountEmail,
              devices: devices.map((d) => ({
                device_id: d.device_id,
                display_name: d.display_name,
                platform: d.platform,
                permission_status: d.permission_status,
                registration_healthy: d.registration_healthy,
              })),
            },
            remedy: {
              by: 'user-elsewhere',
              summary: deviceInstallRemedy({
                email: accountEmail,
                devices: devices,
              }),
            },
          },
    )
  }

  const planRequired = states.some(isPlanGap)
  states.push(planRequired
    ? {
        id: 'proof',
        title: 'Test notification',
        status: 'unknown',
        detail: `not sent — ${NO_ACTIVE_PLAN_LINE}`,
      }
    : await setupProofState(deps, config, accountClient, accountDevices, options.readOnly === true))

  return { states: planGapLast(states), harness }
}

async function applyRegistryRecommendation(
  deps: CommandDeps,
  states: ReadinessState[],
): Promise<void> {
  if (
!shouldConsultCliRegistry({ env: deps.env })
  ) {
    return
  }
  const { newer } = await discoverCliUpdate({ env: deps.env, fetchImpl: deps.fetchImpl, readOnly: true })
  if (newer === null) return
  const contract = states.find((state) => state.id === 'contract')
  if (contract === undefined || contract.status === 'gap' || contract.status === 'optional-gap') return
  contract.status = 'optional-gap'
  contract.detail = CLI_UPDATE_AVAILABLE
  contract.remedy = {
    by: 'user-here',
    summary: 'update Notifai',
    command: updateCliCommand(deps),
  }
}

/**
 * In a Project the User disabled, the proof that setup would send is skipped:
 * an optional gap that names the User's choice, never a gap `init` closes by
 * sending. Null elsewhere.
 */
function projectDisabledProofState(deps: CommandDeps, config: CliConfig): ReadinessState | null {
  const binding = projectBinding(deps.cwd, deps.env, config.project.value)
  if (binding === null || projectEnablementState(binding) !== 'disabled') return null
  return {
    id: 'proof',
    title: 'Test notification',
    status: 'optional-gap',
    detail: `not sent: Notifai is disabled for Project "${binding.project}", so setup sends nothing from here`,
    technical: { project_disabled: true },
    remedy: {
      by: 'user-here',
      summary: 'if the User asked for Notifai here, enable it, then run setup again',
      command: 'notifai project enable',
    },
  }
}

/**
 * The setup notification: a confirmation that setup worked, never a setup
 * step. Unsent or unconfirmed, it is an optional gap, so it decides neither
 * `ready` nor the exit code, asks the User for nothing, and `init` sends it
 * last, after everything the User has to do.
 */
async function setupProofState(
  deps: CommandDeps,
  config: CliConfig,
  client: ApiClient | null,
  devices: RoutableDevice[] | null,
  readOnly = false,
): Promise<ReadinessState> {
  if (client === null || devices === null) {
    return {
      id: 'proof',
      title: 'Test notification',
      status: 'unknown',
      detail: 'not checked — account and device readiness must be established first',
    }
  }

  const companions = readyCompanionDevices(devices)
  if (companions.length === 0) {
    return {
      id: 'proof',
      title: 'Test notification',
      status: 'unknown',
      detail: allTurnedOff(devices) ? 'not checked — the User turned notifications off on their devices' : 'not checked — no Companion App is ready',
    }
  }

  const proof = readSetupProof(deps)
  const applies = setupProofApplies(proof, companions.map((device) => device.device_id))
  // The User disabled Notifai here, so setup sends nothing from this Project,
  // its one-time delivery proof included: the proof is a notification too.
  const disabledProject = projectDisabledProofState(deps, config)
  if (!applies) {
    if (disabledProject !== null) return disabledProject
    return {
      id: 'proof',
      title: 'Test notification',
      status: 'optional-gap',
      detail: 'not sent yet; setup sends it last, once everything else is set up',
      remedy: {
        by: 'cli',
        summary: 'setup sends one notification saying this machine is set up',
        command: 'notifai init',
      },
    }
  }

  const deviceName =
    companions.find((device) => device.device_id === proof.device_id)?.display_name ?? proof.device_id

  // Refused by the push service: never re-sent on a whim. Setup sends it once
  // more after the device is seen again, and that is the last time.
  if (proof.rejected !== undefined && proof.companion_receipt.state !== 'observed') {
    return proof.rejected.retried
      ? {
          id: 'proof',
          title: 'Test notification',
          status: 'optional-gap',
          detail: `${deviceName} could not receive the test notification, twice; setup does not send it again`,
          technical: { rejected: true, retried: true },
        }
      : {
          id: 'proof',
          title: 'Test notification',
          status: 'optional-gap',
          detail: `${deviceName} could not receive the test notification; setup sends it once more after the app reconnects`,
          technical: { rejected: true, retried: false },
          remedy: {
            by: 'cli',
            summary: `setup retries once, after ${deviceName} reconnects`,
            command: 'notifai init',
          },
        }
  }

  const readyFromObservation = (
    observedAt: string,
    liveEvidence?: { status: 'observed' | 'unknown' } | SetupProofEvidenceFailure,
    localPersistence?: SetupProofPersistenceFailure,
  ): ReadinessState => ({
    id: 'proof',
    title: 'Test notification',
    status: 'ready',
    detail:
      `Companion Receipt (the app's delivery confirmation) observed from ${deviceName} at ` +
      `${observedAt} (${proof.request_id})` +
      (liveEvidence?.status === 'unavailable'
        ? `; current evidence could not be re-read (${liveEvidence.code})`
        : liveEvidence?.status === 'unknown'
          ? '; the current service evidence no longer includes that retained observation'
          : '') +
      (localPersistence === undefined
        ? ''
        : `; the current observation could not be saved locally (${localPersistence.code})`),
    technical: liveEvidence === undefined && localPersistence === undefined
      ? undefined
      : {
          ...(liveEvidence === undefined ? {} : { live_evidence: liveEvidence }),
          ...(localPersistence === undefined ? {} : { local_persistence: localPersistence }),
        },
  })

  try {
    const snapshot = await client.evidence(proof.request_id)
    const observed = observedCompanionReceipt(snapshot, proof.device_id)
    if (observed) {
      let localPersistence: SetupProofPersistenceFailure | undefined
      if (!readOnly && proof.companion_receipt.state !== 'observed') {
        if (!writeSetupProof(deps, observedSetupProof(proof, observed.observedAt))) {
          localPersistence = { status: 'unavailable', code: 'write_failed' }
          log(deps).error('cli.error', {
            kind: 'setup_proof_observation_write',
            request_id: proof.request_id,
            error_code: localPersistence.code,
          })
        }
      }
      return readyFromObservation(observed.observedAt, { status: 'observed' }, localPersistence)
    }
    if (proof.companion_receipt.state === 'observed') {
      return readyFromObservation(proof.companion_receipt.observed_at, { status: 'unknown' })
    }
    // Sent and not confirmed yet: a confirmation still to come, never a
    // step. Nothing re-sends it, so there is nothing to run.
    return {
      id: 'proof',
      title: 'Test notification',
      status: 'optional-gap',
      detail: `sent (${proof.request_id}); the app has not confirmed it yet`,
    }
  } catch (err) {
    const failure = setupProofEvidenceFailure(err)
    log(deps).error('cli.error', {
      kind: 'setup_proof_evidence_read',
      request_id: proof.request_id,
      error_code: failure.code,
      http_status: failure.http_status,
    })
    if (proof.companion_receipt.state === 'observed') {
      return readyFromObservation(proof.companion_receipt.observed_at, failure)
    }
    return {
      id: 'proof',
      title: 'Test notification',
      status: 'optional-gap',
      detail: `sent (${proof.request_id}); its confirmation could not be read (${failure.code})`,
      technical: { live_evidence: failure },
    }
  }
}

interface SetupProofEvidenceFailure {
  status: 'unavailable'
  code: string
  http_status: number | null
}

interface SetupProofPersistenceFailure {
  status: 'unavailable'
  code: 'write_failed'
}

function setupProofEvidenceFailure(err: unknown): SetupProofEvidenceFailure {
  if (err instanceof ApiCallError) {
    return { status: 'unavailable', code: err.code, http_status: err.status }
  }
  if (err instanceof NetworkError) {
    return { status: 'unavailable', code: 'network_error', http_status: null }
  }
  return { status: 'unavailable', code: 'unexpected_error', http_status: null }
}

export async function doctorCommand(
  deps: CommandDeps,
  flags: { json?: boolean },
  options: { readiness?: Readiness; /** Test seam; production asks whether this machine has an updater. */ updatesRunHere?: boolean } = {},
): Promise<number> {
  const updatesRunHere = options.updatesRunHere ?? automaticUpdatesRunHere(deps.hookPlatform ?? process.platform)
  const assessed =
    options.readiness ?? (await assessReadiness(deps, { readOnly: true, ...(flags.json === true ? { json: true } : {}) }))
  const readiness = { ...assessed, states: [localStorageReadiness(deps.env), ...assessed.states] }
  await applyRegistryRecommendation(deps, readiness.states)
  const blocker = firstBlocker(readiness)
  const ok = blocker === null

  // A human fallback exists only at a real terminal. Pipes, harnesses and
  // non-TTY callers get the structured agent variant even without --json.
  if (flags.json || deps.io.interactive !== true) {
    deps.io.out(
      JSON.stringify(
        { ...readinessJson(readiness), ok, exit_code: ok ? EXIT.ok : EXIT.failed,
          agent_apps: agentAppsReport(deps, readiness.states),
          npm_repairs: pendingNpmRepairs(deps.env),
          updates: automaticUpdateReport(deps.env, { runsHere: updatesRunHere }),
          reopen: reopenReport(deps.env, deps.hookPlatform ?? process.platform),
          invocation: { executable: process.execPath, cwd: deps.cwd,
            state_directory: stateDir(deps.env, deps.hookPlatform ?? process.platform) } },
        null,
        2,
      ),
    )
    return ok ? EXIT.ok : EXIT.failed
  }

  const line = (s: ReadinessState) => appliesHere(readiness, s)
    ? `${s.title}: ${s.detail}`
    : `${s.title} (${s.harnesses!.map((h) => HARNESS_LABELS[h as SourceContextHarness] ?? h).join(', ')}, not this harness): ${s.detail}`
  await deps.io.intro?.('Notifai doctor')
  for (const reported of readiness.states) {
    // Another harness's gap is reported, never held against this one.
    const s = reported.status === 'gap' && !appliesHere(readiness, reported)
      ? { ...reported, status: 'optional-gap' as const }
      : reported
    // Working software says nothing about versions. Soft/hard update states use
    // only the closed sentence and the exact command, never schema/capability
    // vocabulary or a server-provided action.
    if (s.id === 'contract') {
      if (s.status === 'ready' || s.status === 'unknown') continue
      deps.io.out(s.detail)
      if (
        s.remedy?.by !== 'user-elsewhere' &&
        s.remedy?.summary === 'update Notifai' &&
        s.remedy.command !== undefined
      ) {
        deps.io.out(s.remedy.command)
      }
      continue
    }
    if (deps.io.check) {
      await deps.io.check(s.status !== 'gap', line(s), doctorTone(s.status))
    } else {
      const mark =
        s.status === 'gap'
          ? 'FAIL'
          : s.status === 'unknown'
            ? '  ? '
            : s.status === 'optional-gap'
              ? '  --'
              : 'ok  '
      deps.io.out(`${mark}  ${line(s)}`)
    }
  }
  // One line where a machine has an automatic updater: whether Notifai keeps
  // itself current. It names no version; working software says nothing more.
  if (updatesRunHere) deps.io.out(automaticUpdateReport(deps.env, { runsHere: true }).automatic.enabled ? 'Updates: automatic' : 'Updates: off')
  // And whether a conversation a restart stopped opens again by itself when its answer arrives.
  const reopen = reopenReport(deps.env, deps.hookPlatform ?? process.platform)
  if (reopen.available) deps.io.out(reopenLine(reopen))
  const stalledLine = reopen.available ? reopenStalledLine(reopen) : null
  if (stalledLine !== null) deps.io.out(stalledLine)
  const surfacedUpdate = readiness.states.some(
    (state) => state.id === 'contract' && (state.status === 'gap' || state.status === 'optional-gap'),
  )
  if (blocker !== null && blocker.id !== 'contract') {
    await deps.io.outro?.(`Start with: ${remedyLine(blocker)}`)
  } else if (!surfacedUpdate) {
    await deps.io.outro?.('Everything looks good')
  }
  return ok ? EXIT.ok : EXIT.failed
}

/** Readiness status as a report tone. */
function doctorTone(status: StateStatus): Tone {
  switch (status) {
    case 'ready':
      return 'ok'
    case 'gap':
      return 'bad'
    case 'optional-gap':
      return 'warn'
    case 'unknown':
      return 'pending'
  }
}

/** One line telling the reader what to actually do about a state. */
export function remedyLine(state: ReadinessState): string {
  const remedy = state.remedy
  if (!remedy) return state.detail
  if (remedy.by === 'user-elsewhere') return remedy.summary
  return remedy.command === undefined
    ? remedy.summary
    : `${remedy.summary} — run \`${remedy.command}\``
}

/**
 * Whether the hook installation is internally ready, plus evidence that a
 * project session has fired it before. This cannot prove future execution or
 * end-to-end notification delivery without a live harness and device test.
 *
 * Every failure mode here was found the expensive way, by spawning a session
 * and watching nothing happen: hooks not installed, installed but never fired,
 * or left behind by an older build that named events this one does not serve.
 */
/**
 * Hook diagnostics as readiness states.
 *
 * A thin adapter over `hookChecks`, whose every branch was found the expensive
 * way and is not worth re-deriving. The judgment added here is which failures
 * actually stand in the way.
 *
 * `doctor` is a report and keeps its strict verdict here: a Codex Stop handler
 * that would swallow an answer is a real failure and reads as one. `init` is
 * the other consumer, and it treats every state in this group as a report line
 * rather than a blocker — Question Routing is optional automation, and nothing
 * optional may stand between a send-capable setup and its delivery proof.
 *
 * `reportOnly` marks the checks that no command can close, only the passage of
 * a turn. Those are report lines even in `doctor`, because "look again" is not
 * a remedy.
 */
/** Reported only where Codex hooks are installed; see codex-shared-server-health.ts. */
async function codexSharedServerStates(deps: CommandDeps): Promise<ReadinessState[]> {
  if (!findInstallations(deps.env, deps.hookAdapterHome, deps.hookPlatform).some(item => item.harness === 'codex')) return []
  const state = await codexSharedServerState(deps.env, deps.hookPlatform ?? process.platform, deps.codexDaemonVersion)
  return state === null ? [] : [{ ...state, harnesses: ['codex'] }]
}

/**
 * Whether Codex may run every Notifai command outside its
 * sandbox without a terminal approval. Reported only once Codex is wired, and
 * never a blocker: full-access sessions do not need the rule, and hooks work
 * without it.
 */
async function codexCommandStates(deps: CommandDeps): Promise<ReadinessState[]> {
  if (!findInstallations(deps.env, deps.hookAdapterHome, deps.hookPlatform).some(item => item.harness === 'codex')) return []
  const { active, contested } = resolveActiveHarness(deps.env, deps.cwd, (deps.now ?? Date.now)())
  const session = contested.length <= 1 && active?.harness === 'codex' && active.sessionId !== undefined
    ? readSessionIncarnation(active.sessionId, deps.env)
    : null
  return [await assessCodexCommandRules(deps.env, {
    platform: deps.hookPlatform ?? process.platform,
    ...(deps.codexRuleCheck === undefined ? {} : { check: deps.codexRuleCheck }),
    sessionStartedAt: session?.start.wall ?? null,
  })]
}

/**
 * Whether Antigravity may run every Notifai command without a permission
 * prompt (`antigravity-command-approval.ts`). Reported only once Antigravity is
 * wired, and never a blocker: `--dangerously-skip-permissions` needs no rule,
 * and hooks work without it.
 */
function antigravityCommandStates(deps: CommandDeps): ReadinessState[] {
  if (!findInstallations(deps.env, deps.hookAdapterHome, deps.hookPlatform).some(item => item.harness === 'antigravity')) return []
  const platform = deps.hookPlatform ?? process.platform
  return [antigravityCommandReadiness(antigravityCommandRuleInstalled(deps.env, platform), antigravityCommandRuleFiles(deps.env, platform).join(' and '))]
}

type CodexTrust = (installations: Installation[], env: NodeJS.ProcessEnv) => CodexTrustFinding[]

/** Codex's trust answer for this home, asked once per doctor run. */
async function doctorCodexTrust(deps: CommandDeps): Promise<CodexTrust> {
  const installations = findInstallations(deps.env, deps.hookAdapterHome, deps.hookPlatform)
  return codexTrustReader([{ env: deps.env, installations }], deps.cwd, deps.codexHooksList)
}

function hookStates(deps: CommandDeps, codexTrust: CodexTrust): ReadinessState[] {
  const detected = detectedHarnesses(deps.env)
  return hookStatesWithContext(deps, codexTrust).map((state) => state.id === 'hooks'
    ? { ...state, technical: { ...(typeof state.technical === 'object' && state.technical !== null ? state.technical : {}), detected } }
    : state)
}

function hookStatesWithContext(deps: CommandDeps, codexTrust: CodexTrust): ReadinessState[] {
  const installations = findInstallations(deps.env, deps.hookAdapterHome, deps.hookPlatform)
  const { active, contested } = resolveActiveHarness(
    deps.env,
    deps.cwd,
    (deps.now ?? Date.now)(),
  )
  const config = loadLoggedConfig(deps, { cwd: deps.cwd, env: deps.env })
  const routingSettings: ReadinessState = {
    id: 'question-routing-settings',
    title: 'Question routing settings',
    status: 'ready',
    detail: [
      `ask_notifications=${config.ask_notifications.value} (${config.ask_notifications.source})`,
      `ask_grace_seconds=${config.ask_grace_seconds.value} (${config.ask_grace_seconds.source})`,
    ].join(', '),
  }
  // Questions off is the User's choice: questions stay in the conversation.
  // Nothing here offers to turn them back on.
  const settings = config.ask_notifications.value ? routingSettings : asInformation({
    ...routingSettings,
    detail: `${routingSettings.detail}; the User keeps questions off their devices, so they stay in the conversation`,
  }, 'user-choice')
  if (installations.length === 0) {
    if (contested.length > 1) {
      return [
        {
          id: 'hooks',
          title: 'Question routing',
          status: 'optional-gap',
          detail: `Several harness sessions could own this shell (${contested.map((candidate) => candidate.label).join(', ')}); routing readiness is intentionally not attributed to either one`,
        },
        settings,
      ]
    }
    if (active !== null && !isHookInstallableHarness(active.harness)) {
      return [
        {
          id: 'hooks',
          title: 'Question routing',
          status: 'optional-gap',
          detail: `${active.label}: ${HERMES_QUESTION_ROUTING_UNAVAILABLE.deliveryContract}`,
        },
        settings,
      ]
    }
    if (active?.harness === 'hermes') {
      return [
        {
          id: 'hooks',
          title: 'Hermes activation',
          status: 'gap',
          detail: 'the Notifai Hermes plugin is not installed; Project Enablement and classic CLI Question Routing need it',
          remedy: {
            by: 'cli',
            summary: 'install the native Hermes plugin for Project activation',
            command: 'notifai hooks install --harness hermes',
          },
        },
        settings,
      ]
    }
    return [
      {
        id: 'hooks',
        title: 'Question routing',
        status: active === null ? 'optional-gap' : 'gap',
        detail:
          active === null
            ? 'hooks not installed, so questions stay in the conversation with the agent'
            : `active ${active.label} session detected, but ${active.label} hooks are not installed; \`notifai ask\` cannot route this session`,
        remedy: {
          by: 'cli',
          summary: 'install harness hooks so questions reach your devices when you are away',
          command:
            active === null
              ? 'notifai hooks install'
              : `notifai hooks install --harness ${active.harness}`,
        },
      },
      settings,
    ]
  }

/**
 * A human title per check.
 *
 * Three checks used to collapse onto "Question routing", so a reader could not
 * tell which of them had failed, and the rest fell through to their internal
 * name — `hooks (stale)` beside `Test notification`. The `id` stays the stable
 * thing to branch on; this is only what a person reads.
 */
const CHECK_TITLES: Readonly<Record<string, string>> = {
  hooks: 'Question routing',
  'hooks (detected)': 'Harnesses detected',
  'hooks (active harness)': 'Routing for this harness',
  'hooks (active session)': 'Routing for this session',
  'hooks (stale)': 'Hook definitions current',
  'hooks (adapter)': 'Hook adapter',
  'hooks (trust)': 'Codex hook trust',
  'hooks (stop shape)': 'Turn-end hook shape',
  'hooks (legacy project install)': 'Leftover project hook install',
  'hooks (obsolete native plugin)': 'Obsolete native plugin wiring',
  'hooks (codex representation)': 'Codex hook representation',
  'hooks (question admission)': 'Question admission',
  'hooks (fired)': 'Hooks have run here',
  'hooks (answer continuation)': 'How an answer returns',
  'hooks (wake route)': 'Direct wake route',
  'hooks (openclaw plugin)': 'OpenClaw plugin loadability',
  'hooks (opencode plugin)': 'OpenCode plugin compatibility',
  'hooks (hermes plugin)': 'Hermes plugin activation',
  'hooks (claude remote pickers)': 'Pickers sent to Remote Control',
}

function checkTitle(name: string): string {
  return CHECK_TITLES[name] ?? name
}

function hookCheckId(name: string): string {
  return name.replace(/[ ()]+/g, '-').replace(/-$/, '')
}

function readinessRemedy(
  remedy: HookCheck['remedy'],
): NonNullable<ReadinessState['remedy']> {
  if (remedy === undefined) {
    return {
      by: 'user-here',
      summary: 'the detail above names what to change',
      command: 'notifai hooks install',
    }
  }
  if (remedy.by === 'user-elsewhere') return remedy
  if (remedy.by === 'cli') return { ...remedy, by: 'cli' }
  return { ...remedy, by: 'user-here' }
}

  return [
    ...hookChecks(deps, codexTrust).map((check): ReadinessState => check.informational !== undefined && !check.ok ? asInformation({
      id: hookCheckId(check.name),
      title: checkTitle(check.name),
      status: 'optional-gap',
      detail: check.detail,
      ...(check.technical === undefined ? {} : { technical: check.technical }),
      ...(check.harnesses === undefined || check.harnesses.length === 0 ? {} : { harnesses: check.harnesses }),
    }, check.informational) : ({
      id: hookCheckId(check.name),
      title: checkTitle(check.name),
      status: check.ok
        ? ('ready' as const)
        : check.reportOnly === true
          ? ('optional-gap' as const)
          : ('gap' as const),
      detail: check.detail,
      ...(check.technical === undefined ? {} : { technical: check.technical }),
      ...(check.harnesses === undefined || check.harnesses.length === 0 ? {} : { harnesses: check.harnesses }),
      ...(check.ok || (check.reportOnly === true && check.remedy === undefined)
        ? {}
        : {
            remedy: readinessRemedy(check.remedy),
          }),
    })),
    settings,
    ...claudeCommandStates(deps, installations),
  ]
}

/**
 * Whether Claude Code may run every Notifai command without a
 * terminal approval. Reported only once Claude Code is wired, never a blocker,
 * and offered unless this runs in a Claude Code session known to be in
 * bypassPermissions mode; see claude-command-approval.ts.
 */
function claudeCommandStates(deps: CommandDeps, installations: readonly { harness: string }[]): ReadinessState[] {
  if (!installations.some((installation) => installation.harness === 'claude-code')) return []
  const installed = claudeCommandRulesInstalled(deps.env)
  const { active, contested } = resolveActiveHarness(deps.env, deps.cwd, (deps.now ?? Date.now)())
  const inClaude = active?.harness === 'claude-code' || contested.some((candidate) => candidate.harness === 'claude-code')
  const legacy = !installed && claudeLegacyCommandRulesOnly(deps.env)
  if (!inClaude || installed) return [claudeCommandReadiness(installed, inClaude ? { permissionMode: null } : null, legacy)]
  const exact = contested.length <= 1 && active?.sessionId !== undefined
  const root = projectLocation(deps.cwd, deps.env)?.root
  const known = claudeSessionPermissionMode({
    reported: exact ? readClaudePermissionMode(active.sessionId!, deps.env) : null,
    launch: exact ? claudeLaunchMode(processArguments(claudeSessionPid(deps.env))) : null,
    settings: claudeSettingsDefaultMode(deps.env, root === undefined ? [deps.cwd] : [deps.cwd, root]),
  })
  return [claudeCommandReadiness(installed, { permissionMode: known?.mode ?? null, source: known?.source ?? null }, legacy)]
}

interface HookCheck {
  /** No command closes this; only a turn that has not happened yet. */
  reportOnly?: boolean
  /** Unmet by the User's choice or by the harness's design: reported, never remedied. */
  informational?: Informational
  name: string
  ok: boolean
  detail: string
  technical?: unknown
  /** The harnesses whose condition this reports; absent for the machine or the active session. */
  harnesses?: readonly string[]
  /** A remedy truer than the generic `notifai hooks install`. */
  remedy?:
    | {
        by?: 'cli' | 'user-here'
        summary: string
        command: string
        user_action?: { code: string; harness: string; action: string; message: string }
      }
    | { by: 'user-elsewhere'; summary: string }
}

function hookChecks(deps: CommandDeps, codexTrust: CodexTrust): HookCheck[] {
  const checks: HookCheck[] = []
  const installations = findInstallations(deps.env, deps.hookAdapterHome, deps.hookPlatform)

  // Not having hooks is a setup someone chose, not a fault: `send` works
  // without them. A setup that cannot work is what deserves to go red.
  if (installations.length === 0) {
    checks.push({
      name: 'hooks',
      ok: true,
      detail: 'not installed (optional) — `notifai hooks install` adds supported lifecycle wiring; Question Routing depends on the harness',
    })
    return checks
  }
  checks.push({
    name: 'hooks',
    ok: true,
    detail: installations.map((i) => `${i.harness} (${i.file})`).join(', '),
  })

  if (installations.some((installation) => installation.harness === 'openclaw')) {
    const loadability = inspectOpenclawPluginLoadability(deps)
    checks.push({
      name: 'hooks (openclaw plugin)',
      harnesses: ['openclaw'],
      ok: loadability.loadable,
      detail:
        loadability.warning ??
        `OpenClaw permits Notifai to load; plugins.allow and plugins.deny do not block it`,
      technical: {
        openclaw_plugin_loadable: loadability.loadable,
        config_file: loadability.configFile,
        blocking_keys: loadability.blockers.map((blocker) => blocker.key),
        config_valid: loadability.error === null,
      },
      ...(loadability.loadable || loadability.remedy === null
        ? {}
        : { remedy: { by: 'user-elsewhere' as const, summary: loadability.remedy } }),
    })
  }

  // OpenCode 1 and 2 each load only their own plugin API, and Notifai's
  // OpenCode 2 plugin starts at 2.1; see opencode-version.ts.
  const opencode = installations.find((installation) => installation.harness === 'opencode')
  if (opencode !== undefined) {
    const version = opencodeVersionFor(deps)
    const installed = opencode.opencodeLine ?? null
    const expected = opencodePluginLine(version, installed ?? undefined)
    const support = opencodeSupport(version)
    const mismatch = installed === null ? null : opencodePluginLineFault(version, installed)
    checks.push({
      name: 'hooks (opencode plugin)',
      harnesses: ['opencode'],
      ok: support.supported && mismatch === null,
      detail: support.problem ?? mismatch ?? (version === null
        ? `the OpenCode version could not be read (\`opencode --version\` did not answer); the installed plugin is for OpenCode ${installed ?? expected}`
        : `OpenCode ${version} matches the installed Notifai plugin for OpenCode ${expected}. Verify activation with a fresh prompt in OpenCode.`),
      technical: { opencode_version: version, opencode_plugin_line: installed, opencode_expected_line: expected },
      ...(!support.supported ? { remedy: { by: 'user-elsewhere' as const, summary: support.remedy } }
        : mismatch !== null ? { remedy: { summary: `write the plugin OpenCode ${version} loads`, command: 'notifai hooks install --harness opencode' } }
          : {}),
    })
  }

  if (installations.some((installation) => installation.harness === 'hermes')) {
    const { version, error: versionError } = probeHermesVersion(deps.env)
    if (version !== null && !isSupportedHermesVersion(version)) {
      // Which Hermes is installed is the User's business, and enabling the
      // plugin cannot make another version supported, so this is a limit.
      checks.push({
        name: 'hooks (hermes plugin)',
        harnesses: ['hermes'],
        ok: false,
        informational: 'harness-capability',
        detail: `Hermes v${version} is installed. Notifai's Hermes plugin supports stable releases from ${HERMES_VERSION_RANGE}. Use a supported release to connect Hermes.`,
        technical: { hermes_version: version, minimum_version: HERMES_MIN_VERSION, maximum_version: HERMES_MAX_VERSION },
      })
    } else {
      let enabled = false
      let pluginError: string | null = null
      try { enabled = hermesPluginListed(deps.env) } catch (error) {
        pluginError = error instanceof Error ? error.message : String(error)
      }
      const pluginDetail = pluginError ?? (enabled
        ? 'Hermes lists the Notifai plugin as enabled. Check Question Routing from the active session. When Hermes runs the turn in its gateway, use \`notifai ask --wait\` to wait for an answer in the command.'
        : 'Hermes does not list the Notifai plugin as enabled')
      checks.push({
        name: 'hooks (hermes plugin)',
        harnesses: ['hermes'],
        ok: versionError === null && enabled,
        detail: versionError === null ? pluginDetail : `${versionError}; ${pluginDetail}`,
        technical: { hermes_version: version, minimum_version: HERMES_MIN_VERSION, maximum_version: HERMES_MAX_VERSION,
          version_error: versionError, plugin_enabled: enabled, plugin_error: pluginError },
        ...(versionError !== null ? {
          remedy: {
            by: 'user-here' as const,
            summary: 'repair the Hermes executable so its version can be read, then run doctor again',
            command: 'hermes --version',
          },
        } : enabled ? {} : {
          remedy: {
            by: 'user-here' as const,
            summary: 'enable the Notifai plugin through Hermes',
            command: 'hermes plugins enable notifai',
          },
        }),
      })
    }
  }

  const wired = new Set(installations.map((installation) => installation.harness))
  const unwired = detectedHarnesses(deps.env, deps.hookPlatform).filter((harness) => !wired.has(harness))
  if (unwired.length > 0) {
    checks.push({
      name: 'hooks (detected)',
      harnesses: unwired,
      ok: false,
      reportOnly: true,
      detail: `${unwired.map((harness) => HARNESS_LABELS[harness]).join(', ')} detected on this machine but not wired`,
      remedy: {
        summary: 'install hooks for every detected harness',
        command: 'notifai hooks install',
      },
    })
  }

  const { active, contested } = resolveActiveHarness(
    deps.env,
    deps.cwd,
    (deps.now ?? Date.now)(),
  )
  const activeInstallations =
    active === null
      ? []
      : installations.filter((installation) => installation.harness === active.harness)
  if (contested.length > 1) {
    checks.push({
      name: 'hooks (active harness)',
      ok: false,
      reportOnly: true,
      detail: `Several harness sessions could own this shell (${contested.map((candidate) => candidate.label).join(', ')}); routing readiness is intentionally not attributed to either one`,
    })
  } else if (active !== null && !isHookInstallableHarness(active.harness)) {
    checks.push({
      name: 'hooks (active harness)',
      ok: true,
      reportOnly: true,
      detail: `${active.label}: ${HERMES_QUESTION_ROUTING_UNAVAILABLE.deliveryContract}`,
    })
  } else if (active !== null) {
    checks.push({
      name: 'hooks (active harness)',
      ok: activeInstallations.length > 0,
      detail:
        activeInstallations.length > 0
          ? `active ${active.label} session has a matching hook installation`
          : `active ${active.label} session has no matching hook installation — run \`notifai hooks install --harness ${active.harness}\``,
      ...(activeInstallations.length > 0
        ? {}
        : {
            remedy: {
              summary: `install hooks for the active ${active.label} session`,
              command: `notifai hooks install --harness ${active.harness}`,
            },
          }),
    })
    if (activeInstallations.length > 0) {
      const exactState = active.sessionId === undefined
        ? null
        : readSessionState(active.sessionId, deps.env)
      const activated = exactState?.harness === active.harness &&
        (active.harness === 'hermes' || exactState.last_prompt_at !== undefined)
      if (!activated && active.sessionId === undefined && questionRouteLimits(deps, active).length > 0) {
        // Cursor never names the conversation that runs a shell, so no prompt
        // can make this one checkable; `hooks (fired)` reads the Project's.
        checks.push({
          name: 'hooks (active session)',
          ok: false,
          informational: 'harness-capability',
          detail: `${active.label} does not tell Notifai which conversation runs this shell, so no single session can be checked; "Hooks have run here" reports this Project's latest ${active.label} prompt`,
        })
      } else if (!activated) {
        // The normal condition of hooks installed moments ago: the pointer
        // appears when the harness next fires a hook, and no command can
        // force that. Informational, so `init` walks on to the states it can
        // actually prove instead of exiting over evidence only time produces.
        checks.push({
          name: 'hooks (active session)',
          ok: false,
          reportOnly: true,
          detail: active.harness === 'hermes'
            ? 'this Hermes Agent Session has not rendered the Notifai prompt section for an enabled Project; start a fresh local classic CLI session after enabling the Project'
            : `active ${active.label} session has not published exact lifecycle state — send one ${active.label} prompt, then check again`,
          remedy: {
            summary: active.harness === 'hermes'
              ? 'start a fresh local classic CLI Agent Session after enabling this Project'
              : `send one ${active.label} prompt — its hook publishes the routing pointer`,
            command: 'notifai doctor',
          },
        })
      } else {
        checks.push({
          name: 'hooks (active session)',
          ok: true,
          detail: active.harness === 'hermes'
            ? 'the exact active Hermes Agent Session rendered Notifai activation for this enabled Project'
            : `the exact active ${active.label} session has published lifecycle state`,
        })
      }
    }
  }

  if (active?.harness === 'claude-code' && active.sessionId !== undefined && (deps.hookPlatform ?? process.platform) !== 'win32') {
    const place = claudePlaceCheck(deps.env, active.sessionId, deps.claudeSourcePid ?? claudeSessionPid(deps.env))
    if (place !== null) checks.push(place)
  }
  const attendants = sessionAttendantCheck(deps, active)
  if (attendants !== null) checks.push(attendants)
  const hub = sessionHubCheck(deps)
  if (hub !== null) checks.push(hub)
  const queues = codexQueueSweepCheck(deps.env)
  if (queues !== null) checks.push(queues)

  // A handler naming an event this build dropped exits 2 every time the harness
  // fires it, which the harness reports as a hook failure.
  const staleHarnesses = new Set<string>()
  const stale = installations.flatMap((i) =>
    i.handlers
      .filter((h) => {
        const event = handlerEvent(h.command)
        return event !== null && !(HOOK_EVENTS as readonly string[]).includes(event)
      })
      .map((h) => {
        staleHarnesses.add(i.harness)
        return `${h.event} -> ${handlerEvent(h.command)} in ${i.file}`
      }),
  )
  const missing = installations.flatMap((installation) => {
    const required = requiredHookEvents(installation.harness)
    const installed = new Set(
      installation.handlers
        .map((handler) => handlerEvent(handler.command))
        .filter((event): event is string => event !== null),
    )
    const absent = required.filter((event) => !installed.has(event))
    if (absent.length === 0) return []
    staleHarnesses.add(installation.harness)
    return [`${installation.file} is missing ${absent.join(', ')}`]
  })
  checks.push({
    name: 'hooks (stale)',
    harnesses: [...staleHarnesses],
    ok: stale.length === 0 && missing.length === 0,
    detail:
      stale.length === 0 && missing.length === 0
        ? 'every installed handler names an event this build serves, and every required lifecycle handler is present'
        : `${[...stale, ...missing].join('; ')} — rerun \`notifai hooks install\` to refresh the complete lifecycle set`,
  })

  // Which form Claude Code's hooks take, and why (exec form needs a known,
  // supporting Claude Code version).
  for (const installation of installations.filter((entry) => entry.harness === 'claude-code')) {
    if ((deps.hookPlatform ?? process.platform) === 'win32') break
    const exec = installation.handlers.some((handler) => handler.execForm === true)
    const decision = claudeHookFormFor(deps, exec)
    const mismatch = claudeFormFaults(installation, deps.hookPlatform, deps)
    checks.push({
      name: 'claude code hook form',
      harnesses: ['claude-code'],
      ok: mismatch.length === 0,
      detail: mismatch.length === 0
        ? describeClaudeHookForm(decision)
        : `${mismatch.join('; ')} — run \`notifai hooks install --harness claude-code\``,
      ...(mismatch.length === 0 ? {} : { remedy: { summary: 'rewrite the Claude Code hooks in the form this version supports', command: 'notifai hooks install --harness claude-code' } }),
      technical: { file: installation.file, installed_form: exec ? 'exec' : 'shell', claude_code_version: decision.version,
        exec_form_min_version: CLAUDE_EXEC_FORM_MIN_VERSION, decision: decision.form, reason: decision.reason },
    })
  }

  // A picker Remote Control lets expire closes like Esc; say so where it can happen.
  if (installations.some((installation) => installation.harness === 'claude-code')) {
    const root = projectLocation(deps.cwd, deps.env)?.root
    const remote = claudeRemotePickerCheck({
      expiry: claudeDialogExpiry(deps.env, root === undefined ? [deps.cwd] : [deps.cwd, root]),
      remoteControlAtStartup: claudeRemoteControlAtStartup(deps.env),
    })
    checks.push({ name: 'hooks (claude remote pickers)', harnesses: ['claude-code'], reportOnly: true, ...remote })
  }

  const adapterProblems = installations.flatMap((installation) =>
    (installation.problems ?? []).map((problem) => `${installation.file}: ${problem}`),
  )
  const adapterHarnesses = [...new Set(installations
    .filter((installation) => (installation.problems ?? []).length > 0)
    .map((installation) => installation.harness))]
  const sharedAdapter = inspectHookAdapter(deps.hookAdapterHome, deps.hookPlatform)
  adapterProblems.push(...sharedAdapter.problems)
  const runningTarget = deps.hookInstallTarget
  const runningArtifact =
    runningTarget !== undefined && !isNpxAdapterTarget(runningTarget)
      ? (runningTarget.kind === 'native' ? process.execPath : runningTarget.scriptPath)
      : buildIdentity() !== null ? process.execPath : process.argv[1]
  const cliInstallations = inspectCliInstallations(
    deps.env,
    deps.hookPlatform ?? process.platform,
    {
      ...(runningArtifact === undefined ? {} : { runningArtifactPath: runningArtifact }),
      currentVersion: packageVersion(),
      inspectRetainedRuntimes: true,
      nativeHome: deps.hookAdapterHome,
      invokingNpmAdapterArtifact: deps.invokingNpmAdapterArtifact,
    },
  )
  const effectiveArtifact = cliInstallations.effective?.artifact_path ?? null
  const adapterMismatch =
    sharedAdapter.problems.length === 0 &&
    effectiveArtifact !== null &&
    !hookAdapterTargetsArtifact(sharedAdapter.target, effectiveArtifact)
  if (adapterMismatch) {
    adapterProblems.push('the registered CLI does not match the effective notifai command')
  }
  if (adapterProblems.length > 0) {
    checks.push({
      name: 'hooks (adapter)',
      // The shared adapter belongs to every harness; a harness's own file only to it.
      ...(sharedAdapter.problems.length > 0 || adapterMismatch ? {} : { harnesses: adapterHarnesses }),
      ok: false,
      // The adapter is one Machine-level file every harness runs through, so
      // a defect in it is always this machine's to fix and always fixable.
      detail: adapterProblems.join('; '),
      ...(adapterMismatch
        ? { technical: { effective_cli_artifact: effectiveArtifact, registered_target: sharedAdapter.target } }
        : {}),
      ...(adapterMismatch && adapterProblems.length === 1
        ? {
            remedy: {
              by: 'cli' as const,
              summary: 'retarget Question Routing to the effective notifai command',
              command: 'notifai init',
            },
          }
        : {}),
    })
  }

  // Codex's own hooks/list when it answered; the config.toml mirror otherwise.
  const trustFindings = codexTrust(installations, deps.env)
  checks.push({
    name: 'hooks (trust)',
    harnesses: ['codex'],
    ok: trustFindings.length === 0,
    detail:
      trustFindings.length === 0
        ? 'Codex has approved every Notifai handler; Notifai never writes the trust store, and `/hooks` is authoritative'
        : summarizeCodexTrustFindings(trustFindings).join('; '),
    ...(trustFindings.length === 0
      ? {}
      : {
          technical: {
            handlers: trustFindings,
            note: 'best-effort reading of the Codex trust store; Notifai never writes it, and /hooks in Codex is authoritative',
          },
          remedy: {
            summary: "the User approves Notifai's hooks in Codex (Review hooks in the ChatGPT app or IDE, /hooks in the CLI, or `notifai doctor codex` in a terminal, which opens Codex's own review in each Codex home that needs it); nothing waits for it",
            command: 'notifai doctor codex',
            user_action: codexHookApprovalUserAction(deps.env, { off: trustFindings.some((finding) => finding.state === 'disabled'), remember: false }),
          },
        }),
  })

  for (const installation of installations.filter(hasRetiredClaudeStop)) {
    checks.push({
      name: 'hooks (retired Claude Code reminder)', harnesses: ['claude-code'], ok: true,
      detail: `${installation.file} still has the retired SubagentStop reminder. Questions can proceed. Run notifai update in this Claude Code home to remove it.`,
    })
  }

  const shapeHarnesses = installations
    .filter((installation) => stopShapeProblems(installation).length > 0)
    .map((installation) => installation.harness)
  const shapeProblems = installations.flatMap((installation) =>
    stopShapeProblems(installation).map(
      (problem) =>
        `${problem} — run \`notifai hooks install --harness ${installation.harness}\``,
    ),
  )
  checks.push({
    name: 'hooks (stop shape)',
    harnesses: [...new Set(shapeHarnesses)],
    ok: shapeProblems.length === 0,
    detail:
      shapeProblems.length === 0
        ? `every installed Stop handler declares the shape its harness and host need: Codex and Claude Code async everywhere, Grok and Antigravity blocking with an explicit ${QUESTION_STOP_TIMEOUT_SECONDS}s full-window budget; non-routing blocking hosts ${NON_ROUTING_BLOCKING_STOP_TIMEOUT_SECONDS}s`
        : shapeProblems.join('; '),
  })

  // A Project-scoped definition an older build wrote still fires beside the
  // Machine one, so each event runs twice and the Project copy keeps serving a
  // definition no install refreshes. Notifai no longer creates these and never
  // accepts one as a working route: it is a gap with an exact removal command.
  const legacy = findLegacyProjectInstallations(
    deps.cwd,
    deps.env,
    deps.hookAdapterHome,
    deps.hookPlatform,
  )
  if (legacy.length > 0) {
    const harnesses = [...new Set(legacy.map((installation) => installation.harness))]
    const command = harnesses
      .map((harness) => `notifai hooks install --harness ${harness}`)
      .join(' && ')
    checks.push({
      name: 'hooks (legacy project install)',
      harnesses,
      ok: false,
      detail: `${legacy
        .map((installation) => `${installation.harness} (${installation.file})`)
        .join(', ')} — Notifai installs for this machine only, and a leftover Project copy fires beside it. Run \`${command}\` to remove it`,
      remedy: {
        by: 'cli' as const,
        summary: 'remove the leftover Project-scoped Notifai hooks',
        command,
      },
    })
  }

  // A leftover native plugin enablement fires the same adapter command as the
  // document handlers. Question Routing is claim-locked, but SessionStart
  // guidance is not: both paths inject, and uninstall that only strips the
  // document half would lie that Notifai is gone.
  const obsoletePlugins = findObsoleteNotifaiPluginWiring(deps.env, deps.hookPlatform)
  if (obsoletePlugins.length > 0) {
    const harnesses = [...new Set(obsoletePlugins.map((entry) => entry.harness))]
    const command = harnesses
      .map((harness) => `notifai hooks install --harness ${harness}`)
      .join(' && ')
    checks.push({
      name: 'hooks (obsolete native plugin)',
      harnesses,
      ok: false,
      detail: `${obsoletePlugins
        .map((entry) => `${entry.harness} (${entry.keys.join(', ')} in ${entry.file})`)
        .join(', ')} — a leftover Notifai plugin and document hooks must never both fire. Run \`${command}\` to disable the plugin enablement`,
      remedy: {
        by: 'cli' as const,
        summary: 'disable leftover Notifai native plugin wiring',
        command,
      },
    })
  }

  const representationProblems = codexRepresentationProblems(deps.env, deps.hookPlatform)
  if (representationProblems.length > 0) {
    checks.push({
      name: 'hooks (codex representation)',
      harnesses: ['codex'],
      ok: false,
      detail: representationProblems.join('; '),
    })
  } else {
    const coexistence = codexCoexistenceNotes(deps.env, deps.hookPlatform)
    if (coexistence.length > 0) {
      checks.push({
        name: 'hooks (codex representation)',
        harnesses: ['codex'],
        ok: true,
        detail: coexistence.join('; '),
      })
    }
  }

  const codexHome = codexHomeNote(deps.env, deps.hookPlatform)
  if (codexHome !== null) {
    checks.push({ name: 'hooks (codex home)', harnesses: ['codex'], ok: true, detail: codexHome })
  }

  if (active !== null && activeInstallations.length > 0) {
    // One Machine installation per harness means the inventory no longer
    // depends on which checkout activated the session, so admission reads the
    // same installations doctor already listed.
    // A problem the harness has by design is reported once, as a limit; any
    // other problem stays a gap with its repair.
    const limits = questionRouteLimits(deps, active)
    const admissionProblems = activeQuestionRouteProblems(deps, active, installations)
      .filter((problem) => !limits.includes(problem))
    const limitedOnly = limits.length > 0 && admissionProblems.length === 0
    checks.push({
      name: 'hooks (question admission)',
      ok: admissionProblems.length === 0 && limits.length === 0,
      ...(active.harness === 'hermes' ? { reportOnly: true } : {}),
      ...(limitedOnly ? { informational: 'harness-capability' as const } : {}),
      detail:
        limitedOnly
          ? `${limits.join('; ')}. Plain \`notifai ask\` is refused here, so nothing needs repair`
          : admissionProblems.length === 0
          ? `the active ${active.label} route is exact, current, singular, trusted where applicable, and bounded by a live owner`
          : admissionProblems.join('; '),
      ...(admissionProblems.includes(CODEX_STOP_DEFINITION_NOT_SINGULAR_PROBLEM)
        ? {
            remedy: {
              by: 'cli' as const,
              summary: 'restore exactly one current Codex Stop definition',
              command: 'notifai hooks install --harness codex',
            },
          }
        : admissionProblems.includes(CODEX_STALE_STOP_DEFINITION_PROBLEM)
        ? {
            remedy: {
              summary: 'start one fresh Codex session so it loads the current trusted Stop definition',
              command: 'notifai doctor',
              user_action: CODEX_FRESH_SESSION_USER_ACTION,
            },
          }
        : {}),
    })
  }

  // Which of the installed handlers this exact session runs: the same answer
  // `update --resume` gives (session-handlers.ts). Only a handler a feature
  // needs blocks; any other gap is reported with how a new session fixes it.
  if (active !== null && active.sessionId !== undefined && contested.length <= 1 && activeInstallations.length > 0) {
    const handlers = sessionHandlers(deps.env, { ...active, sessionId: active.sessionId }, activeInstallations)
    const line = handlers.state === 'stale' ? sessionHandlersLine(handlers) : null
    if (handlers.state === 'current' || line !== null) {
      const blocking = handlers.blocking.length > 0
      checks.push({
        name: 'hooks (session handlers)',
        harnesses: [active.harness],
        ok: line === null,
        ...(blocking ? {} : { reportOnly: true }),
        detail: line ?? `this ${active.label} session runs every installed Notifai handler`,
        ...(line !== null && handlers.harness === 'codex'
          ? { technical: { missing: handlers.missing, changed: handlers.changed, blocking: handlers.blocking } }
          : {}),
        ...(blocking && handlers.harness === 'codex'
          ? {
              remedy: {
                summary: 'start one fresh Codex session so it loads the current Notifai handlers',
                command: 'notifai doctor',
                user_action: CODEX_FRESH_SESSION_USER_ACTION,
              },
            }
          : {}),
      })
    }
  }

  // Which route this judges, and which remedy it prints, must both belong to
  // the harness that is actually running here. A machine-global installation
  // matches every directory, so picking whichever installation matched — or
  // whichever session last wrote a pointer — reports on a harness the agent
  // cannot influence: it is told to send a prompt in a harness that is not
  // running, follows the fail-closed rule, and can never clear the check.
  const firedPointer =
    active === null
      ? readProjectSessionPointer(deps.cwd, deps.env, (deps.now ?? Date.now)())
      : active.sessionId === undefined
        ? (readLiveProjectSessionPointers(deps.cwd, deps.env, (deps.now ?? Date.now)()).find(
            (pointer) => pointer.harness === active.harness,
          ) ?? null)
        : readSessionState(active.sessionId, deps.env).harness === active.harness
          ? { sessionId: active.sessionId, harness: active.harness }
          : null
  const firedState = firedPointer === null ? null : readSessionState(firedPointer.sessionId, deps.env)
  const promptFired = firedState?.last_prompt_at !== undefined
  if (active?.harness === 'codex') {
    const observed = active.sessionId !== undefined && codexTurnObserved(active.sessionId, deps.env)
    checks.push({
      name: 'hooks (native activity)', ok: observed, reportOnly: true,
      detail: observed
        ? 'this Codex session\'s own hooks have reported its turns'
        : 'this Codex session\'s hooks have not reported a turn yet; installed files and historical callbacks do not prove that the running session uses them',
    })
  }
  const stopFired = firedState?.last_stop_at !== undefined
  const hermesActivated = firedPointer?.harness === 'hermes' && firedState?.harness === 'hermes'
  const fired = firedPointer !== null && (promptFired || hermesActivated)
  // Installations for other harnesses are irrelevant to the active one, and an
  // active harness with none of its own has nothing to activate: say that
  // instead of advising a prompt in some other harness. When the environment
  // is contested and nothing has fired, every candidate is still possible, so
  // the advice covers all of them rather than betting on one.
  const activationHarnesses = new Set(
    contested.length > 1
      ? contested.map((candidate) => candidate.harness)
      : active === null
        ? installations.map((installation) => installation.harness)
        : [active.harness],
  )
  const activationInstallations = installations.filter((installation) =>
    activationHarnesses.has(installation.harness),
  )
  const activationAdvice =
    activationInstallations.length > 0
      ? hookActivationAdvice(activationInstallations)
      : active === null
        ? hookActivationAdvice(installations)
        : `${active.label}: no ${active.label} hook installation matches this project — run \`notifai hooks install --harness ${active.harness}\`.`
  checks.push({
    name: 'hooks (fired)',
    ok: fired,
    // UserPromptSubmit proves that this exact session reached the installed
    // lifecycle path. A historical Stop is only telemetry: requiring one made
    // a first-turn question impossible even after the current Stop definition,
    // trust, shape, and continuation owner had all been proven above.
    reportOnly: true,
    detail: hermesActivated
      ? 'the exact Hermes Agent Session rendered its native Notifai prompt section for this enabled Project'
      : fired
      ? active === null
        ? `a session in this directory has run UserPromptSubmit and is ready for this turn's Stop${stopFired ? '; an earlier Stop was also observed' : ''}`
        : `the active ${active.label} session has run UserPromptSubmit and is ready for this turn's Stop${stopFired ? '; an earlier Stop was also observed' : ''}`
      : firedPointer === null
        ? `no ${
            contested.length > 1
              ? `session pointer for any harness whose markers are present here (${contested
                  .map((candidate) => candidate.label)
                  .join(', ')})`
              : active === null
                ? 'session pointer'
                : `${active.label} session pointer`
          } from the last 24 hours — ${activationAdvice}`
        : `the routed session has not fired UserPromptSubmit — send one prompt, then check again`,
    ...(fired
      ? {}
      : {
          remedy: {
            summary:
              firedPointer === null
                ? `send one ${active === null || contested.length > 1 ? '' : `${active.label} `}prompt in a session here, then re-check`
                : 'send one prompt in the routed session, then re-check',
            command: 'notifai doctor',
          },
        }),
  })

  const continuationInstallations =
    active !== null ? activeInstallations : installations
  const continuationHarnesses = [
    ...new Set(continuationInstallations.map((installation) => installation.harness)),
  ]
  const openclawContinuationReady = !continuationHarnesses.includes('openclaw') ||
    openclawGatewayReady(deps.env)
  const hermesContinuationReady = !continuationHarnesses.includes('hermes') ||
    (active?.harness === 'hermes' && active.integrationInstance !== undefined &&
      active.sessionId !== undefined && hermesQuestionRouteReady(active.sessionId, deps.env))
  // The active harness has no later answer route by design: report that once,
  // with the route it does have, and offer nothing to repair.
  const continuationLimited = active !== null && continuationHarnesses.length > 0 &&
    questionRouteLimits(deps, active).length > 0
  checks.push({
    name: 'hooks (answer continuation)',
    ...(continuationLimited ? { informational: 'harness-capability' as const } : {}),
    ok:
      continuationHarnesses.length > 0 &&
      openclawContinuationReady &&
      hermesContinuationReady &&
      continuationHarnesses.every(
        (harness) =>
          questionRoutingCapability(harness, deps.hookPlatform ?? process.platform)
            .stopContinuation !== 'unsupported',
      ),
    reportOnly: active === null || active.harness === 'hermes',
    detail:
      continuationHarnesses.length === 0
        ? active === null
          ? 'no installed harness route to assess'
          : `the active ${active.label} session has no matching continuation adapter`
        : continuationLimited
          ? `${active.harness}: ${questionRoutingCapability(active.harness as HookInstallableHarness, deps.hookPlatform ?? process.platform).deliveryContract}`
        : !openclawContinuationReady
          ? 'openclaw: local Gateway service has not verified its CLI version and process identity'
          : !hermesContinuationReady
            ? 'Hermes: this exact local classic CLI session has no current attending plugin writer'
          : continuationHarnesses
            .map(
              (harness) =>
                `${harness}: ${questionRoutingCapability(harness, deps.hookPlatform ?? process.platform).deliveryContract}`,
            )
            .join('; '),
  })

  const wakeRoute = wakeRouteCheck(deps, active, activeInstallations)
  const wakeFault = active?.sessionId === undefined ? undefined : visibleInputWakeFault(readSessionState(active.sessionId, deps.env), (deps.now ?? Date.now)())
  if (wakeRoute !== null) checks.push(wakeFault === undefined ? wakeRoute : {
    ...wakeRoute, ok: wakeRoute.ok && wakeFault.recovered_at !== undefined, reportOnly: true,
    detail: `${wakeRoute.detail}. ${wakeFault.recovered_at === undefined
      ? 'Notifai could not wake this Agent Session. User input stays queued for retry or its next prompt or tool callback; queue acceptance does not prove it was read'
      : 'An earlier wake failed; User input has since reached this Agent Session'}`,
    technical: { route: wakeRoute.technical ?? null, wake_fault: wakeFault },
  })

  return checks
}

/**
 * Whether an answer arriving after this turn's ordinary continuation returns
 * could start another turn in this exact session without a new User prompt.
 * This is a named optional capability, separate from the held Stop
 * continuation that already makes Question Routing usable.
 *
 * Read-only, and deliberately so: nothing here connects to a socket, takes a
 * lock, or sends a message. A diagnostic that wakes the agent it is diagnosing
 * would be its own bug report.
 *
 * Everything it can report negatively is optional rather than a routing
 * failure: a held continuation can still return the answer, or the accepted
 * journal can replay it at the session's next turn. What it buys is that the
 * direct-wake capability and its limits have an explicit name.
 *
 * It never asks for `crossSessionInbound`. The poster is the session's own
 * hook child and takes the privileged own-child path, verified to be delivered
 * even against a `bypassPermissions` receiver while an unrelated process was
 * held. Widening a user's general inbound policy to suit Notifai would be a
 * real change to their machine's posture in exchange for nothing.
 */
function wakeRouteCheck(
  deps: CommandDeps,
  active: ActiveHarnessSession | null,
  activeInstallations: Installation[],
): HookCheck | null {
  if (active === null || activeInstallations.length === 0) return null
  if (active.harness === 'claude-code') {
    const platform = deps.hookPlatform ?? process.platform
    const readiness = inspectClaudeInbox({
      pid: deps.claudeSourcePid ?? claudeSessionPid(deps.env),
      platform,
      readDescriptor:
        deps.claudeWake?.readDescriptor ?? systemClaudeWakeAdapters(deps.env).readDescriptor,
      socketExists: (socketPath) => existsSync(socketPath),
    })
    return {
      name: 'hooks (wake route)',
      ok: readiness.state === 'ready',
      reportOnly: true,
      detail:
        readiness.state === 'ready'
          ? `this Claude Code ${readiness.version} session is listening on ${readiness.socketPath}, so an answer can start a turn here without you`
          : `${readiness.reason}. Answers are still delivered, at this session's next turn rather than on their own`,
    }
  }
  if (active.harness === 'codex') {
    const readiness = inspectCodexQueue(active.sessionId, deps.env)
    const host = readiness.state === 'ready' ? readSessionIncarnation(readiness.threadId, deps.env)?.harness_process : undefined
    if (host !== undefined && (deps.codexHostKind ?? codexHostKind)(host.pid) === 'shared-server') {
      const binary = hostBinaryIdentity(host)
      return sharedServerWakeRoute(binary === null ? null : codexAttachResultFor(deps.env, binary))
    }
    return {
      name: 'hooks (wake route)',
      ok: readiness.state === 'ready',
      reportOnly: true,
      technical: { direct_wake_optional: true },
      detail:
        readiness.state === 'ready'
          ? `the Stop hook returns at once and the answer is queued into this thread's own inbox in ${codexQueueHomeDirectory(deps.env)}, so it starts a turn here without you — within seconds when this session is live, and at its next opening when it is not`
          : `${readiness.reason}. Answers are still delivered, at this session's next turn rather than on their own`,
    }
  }
  if (active.harness === 'grok') {
    return {
      name: 'hooks (wake route)',
      ok: false,
      reportOnly: true,
      technical: { direct_wake_optional: true },
      detail: 'Grok waits for answers at Stop. Shared-leader sessions receive claimed answer interjections, Notes and Answer Edits. On macOS, regular Orca chats and T3 Code threads can wake through their app. Other eligible sessions can wake for Notes and Answer Edits through a live Grok monitor.',
    }
  }
  if (active.harness === 'antigravity') {
    const wakes = antigravityAnswersWake(deps.env, deps.hookPlatform ?? process.platform, active.sessionId)
    return {
      name: 'hooks (wake route)',
      ok: wakes,
      reportOnly: true,
      technical: { direct_wake_optional: true },
      detail: wakes
        ? 'Answers can arrive after the turn ends. Notifai checks the conversation before each wake. See session attendance for current note availability.'
        : 'Without a wake route, Antigravity waits at the end of the turn. Esc releases the wait. The next prompt can carry the answer. See session attendance for current note availability.',
    }
  }
  return null
}

/**
 * The wake route of a Codex session on Codex's shared server, which says
 * nothing when a terminal closes: Notifai wakes it only while a terminal is
 * seen to show the conversation, and only on a Codex build it has checked
 * behaves the way that needs.
 */
export function sharedServerWakeRoute(result: CodexAttachCanaryResult | null): HookCheck {
  // The check's step and its name stay in JSON and the logs; the line stays short.
  const step = result?.outcome === 'failed' ? result.step ?? 0 : null
  const technical = {
    direct_wake_optional: true,
    codex_host: 'shared-server',
    shared_server_check: result === null ? { outcome: 'pending' } : {
      outcome: result.outcome, step, step_name: step === null ? null : CODEX_ATTACH_CHECKS[step] ?? 'the check could not run',
      codex_version: result.codexVersion, checked_at: new Date(result.checkedAt).toISOString(),
    },
  }
  // Nothing for the User to do in any of these: each reads as ready.
  const detail = result?.outcome === 'passed'
    ? 'Codex\'s shared server: an answer starts a turn while a terminal shows this conversation. Closing the terminal ends its questions'
    : result === null
      ? 'Codex\'s shared server: answers arrive at this session\'s next turn. Notifai is still checking this Codex version'
      : result.step === 0
        ? 'Codex\'s shared server: the wake check could not start. Answers stay queued for the next turn while Notifai retries with bounded backoff'
        : 'Codex\'s shared server: answers arrive at this session\'s next turn, because this Codex version didn\'t pass Notifai\'s check. Notifai checks again within a day'
  return { name: 'hooks (wake route)', ok: true, reportOnly: true, technical, detail }
}

/**
 * The shared hub: running or not, what it attends, and whether it stopped
 * itself. Not running is normal: it starts with the next Agent Session and
 * leaves 30 seconds after the last one.
 */
function sessionHubCheck(deps: CommandDeps): HookCheck | null {
  const report = readHubReport(deps.env)
  if (!report.supported) return null
  const status = report.status
  const sessions = Array.isArray(status?.['sessions']) ? (status['sessions'] as Record<string, unknown>[]) : []
  if (report.fault !== null) {
    return {
      name: 'session hub',
      ok: false,
      detail: `the hub stopped restarting after ${report.recent_crashes} crashes in 10 minutes; Agent Sessions show as out of reach until it starts again`,
      technical: report,
      remedy: { summary: 'check `notifai logs --event hub.start`; the hub starts again with the next Agent Session after the window', command: 'notifai logs --event hub.start' },
    }
  }
  if (report.running && status?.['credential'] === 're-pair-needed') {
    return {
      name: 'session hub',
      ok: false,
      detail: 'the service refused this machine\'s credential; the hub stopped sending',
      technical: report,
      remedy: { summary: 'pair this machine again', command: 'notifai login' },
    }
  }
  if (!report.running) {
    return { name: 'session hub', ok: true, reportOnly: true, detail: 'not running; it starts with the next Agent Session', technical: report }
  }
  // Process, transport and timing stay in the JSON detail; the line says what the User gets.
  const reachable = sessions.filter((session) => session['phase'] === 'attending').length
  // A conversation open in several places is handed answers in the most recently opened only;
  // an end being confirmed is decided seconds later (a handoff or a reload keeps it).
  const shared = sessions.filter((session) => typeof session['writers'] === 'number' && session['writers'] > 1).length
  const closing = sessions.filter((session) => session['end_pending'] === true).length
  // Stopped by an app or by the machine, not by the User: their questions stay open and what is
  // answered meanwhile is handed in when they come back where they were.
  const stopped = sessions.filter((session) => session['stopped'] === 'app' || session['stopped'] === 'machine').length
  // Whether a shutdown is seen before apps quit (otherwise a shutdown-time close counts as the User's).
  const power = status?.['power_watch'] as { source?: unknown; unavailable?: unknown } | undefined
  const powerLine = power === undefined ? '' : typeof power.source === 'string'
    ? `; shutdowns seen through ${power.source}` + (status?.['shutdown_in_progress'] === true ? ' (one is in progress: ends are held)' : '')
    : `; shutdowns not seen (${typeof power.unavailable === 'string' ? power.unavailable : 'unavailable'}): a close during one counts as the User's`
  // A hub left on an earlier build after an update, and what it still finishes before it hands over.
  const handover = hubHandoverReport(deps.env)
  return {
    name: 'session hub',
    ok: true,
    reportOnly: true,
    detail: `running: ${sessions.length} Agent Session${sessions.length === 1 ? '' : 's'} attended, ${reachable} reachable now` +
      (shared === 0 ? '' : `; ${shared} open in more than one place (the most recently opened receives)`) +
      (closing === 0 ? '' : `; ${closing} closing (confirming the end)`) +
      (stopped === 0 ? '' : `; ${stopped} stopped by ${stopped === 1 ? 'its' : 'their'} app or the machine (questions stay open; answers wait for ${stopped === 1 ? 'it' : 'them'} to come back)`) +
      powerLine +
      (handover === null ? '' : `; ${describeHubHandover(handover)}`),
    technical: { ...report, handover },
  }
}

/**
 * Where a Grok session takes Notes, in the User's words: on Grok's shared
 * leader, or on macOS through a verified host or a live Grok monitor.
 */
const GROK_NOTES_ROUTES = 'Notes and Answer Edits reach Grok through its shared leader, a verified Orca or T3 Code chat, or a live Grok monitor. ' +
  'On macOS, an Orca bot or standalone Grok terminal can start its monitor when the first tool result supplies the instructions. Questions still use the held Stop'

/** Why an app-hosted Grok session has no notes route, in the User's words. */
const GROK_HOST_UNVERIFIED: Record<string, string> = {
  [GROK_MONITOR_UNAVAILABLE]: 'This session can receive Notes and Answer Edits when its Notifai monitor is running. Questions still use the held Stop',
  [GROK_ORCA_BOT_REASON]: 'Orca bot chats show as running and receive question answers at Stop. Session Notes and Answer Edits are unavailable',
  'orca-chat-binding-unverified': 'Orca did not confirm that this Grok session is the chat it runs in, so Notifai sends no notes there',
  't3-server-not-parent': 'the T3 Code server that started this Grok session is not running, so Notifai sends no notes there',
  't3-thread-not-found': 'T3 Code names no open thread for this Grok session (archived, deleted or replaced), so Notifai sends no notes there',
}

/** Why an Antigravity conversation takes no notes right now, in the User's words. */
const ANTIGRAVITY_NOTES_UNAVAILABLE: Record<string, string> = {
  [ANTIGRAVITY_IDLE_NOTES_REASON]: 'This conversation takes Notes and Answer Edits while working. To enable them between turns, run notifai guidance from the agent outside its sandbox with the Antigravity CLI installed',
  'orca-chat-binding-unverified': 'Orca did not confirm that this conversation is the chat it runs in, so Notifai sends no notes there',
}

/**
 * Session Attendants on this machine: which sessions are attended and in what
 * phase. Informational: presence is a convenience, never a routing gate.
 */
function sessionAttendantCheck(
  deps: CommandDeps,
  active: { harness: string; sessionId?: string | undefined; label: string } | null,
): HookCheck | null {
  const reports = listAttendantReports(deps.env)
  const live = reports.filter((report) => report.alive)
  const describe = (report: AttendantReport): string =>
    [
      report.phase,
      report.generation === null ? null : `lease generation ${report.generation}`,
      report.activity,
      report.phase === 'exited' ? null : report.accepts_messages ? 'accepts notes' : 'notes unavailable',
      report.reason,
    ]
      .filter((part): part is string => part !== null)
      .join(', ')
  const own =
    active?.sessionId === undefined
      ? undefined
      : reports.find((report) => report.session_id === active.sessionId)
  const attended =
    (active?.harness === 'claude-code' || active?.harness === 'codex' ||
      active?.harness === 'hermes' || active?.harness === 'openclaw' || active?.harness === 'grok' ||
      active?.harness === 'antigravity') &&
    attendantSupport(active.harness, deps.hookPlatform ?? process.platform).supported
  if (reports.length === 0 && !attended) return null
  const parts: string[] = []
  if (attended && active.sessionId !== undefined) {
    parts.push(
      own === undefined
        ? active.harness === 'openclaw'
          ? 'this OpenClaw session has no attendant yet (the local Gateway service starts one after its first prompt)'
          : active.harness === 'grok'
            ? `this Grok session has no attendant yet (one starts with its next prompt); ${GROK_NOTES_ROUTES}`
          : `this ${active.label} session has no attendant yet (one starts with the session or its next prompt)`
        : own.alive
          ? active.harness === 'grok' && own.reason === GROK_NO_LEADER_REASON
            ? `this session: ${describe(own)}; ${GROK_NOTES_ROUTES}`
            : active.harness === 'grok' && own.reason !== null && GROK_HOST_UNVERIFIED[own.reason] !== undefined
            ? `this session: ${describe(own)}; ${GROK_HOST_UNVERIFIED[own.reason]}`
            : active.harness === 'antigravity' && own.reason !== null && ANTIGRAVITY_NOTES_UNAVAILABLE[own.reason] !== undefined
            ? `this session: ${describe(own)}; ${ANTIGRAVITY_NOTES_UNAVAILABLE[own.reason]}`
            : `this session: ${describe(own)}`
          : active.harness === 'openclaw'
            ? `this session's attendant stopped (${describe(own)}); the local Gateway service starts another while the generation remains current`
            : `this session's attendant stopped (${describe(own)}); its next turn end or prompt starts another`,
    )
  }
  parts.push(`${live.length} running on this machine`)
  return {
    name: 'session attendant',
    ok: true,
    reportOnly: true,
    detail: parts.join('; '),
    technical: { attendants: live },
  }
}

/**
 * What the hub's one-time cleanup of other Codex homes found (`codex-orphan-
 * sweep.ts`): Notifai's own leftover wakes it removed, and anything else
 * queued there, which it leaves for the User. Report only.
 */
export function codexQueueSweepCheck(env: NodeJS.ProcessEnv): HookCheck | null {
  const report = readOrphanSweepReport(env)
  if (report === null) return null
  const left = report.left.reduce((sum, entry) => sum + entry.items, 0)
  if (report.deleted === 0 && left === 0 && report.done) return null
  const parts = [
    ...(report.deleted > 0 ? [`removed ${report.deleted} leftover Notifai wake-up${report.deleted === 1 ? '' : 's'} from Codex queues the conversations no longer run in`] : []),
    ...report.left.map((entry) => `${entry.items} queued message${entry.items === 1 ? '' : 's'} for ${entry.threads} conversation${entry.threads === 1 ? '' : 's'} in ${entry.home} are not Notifai's and were left as they are`),
    ...(report.done ? [] : ['some could not be checked yet; the hub tries again when it next starts']),
  ]
  return {
    name: 'codex queues in other homes',
    harnesses: ['codex'],
    ok: true,
    reportOnly: true,
    detail: parts.join('; '),
    technical: { deleted: report.deleted, left, undecided: report.undecided, attempts: report.attempts, done: report.done },
  }
}
