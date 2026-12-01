import { assessReadiness } from './commands-doctor.js'
import { EXIT, updateCliCommand, type CommandDeps } from './commands-core.js'
import { resolveActiveHarness } from './commands-harness-context.js'
import { inspectCliInstallations } from './cli-bin.js'
import { discoverCliUpdate } from './cli-release.js'
import { packageVersion } from './release.js'
import { shippedSkillBundle } from './skill-integrity.js'
import { isSemVer } from './version.js'
import { installedChangelog, releaseNotesUrl, updateSessionEffects } from './update-handoff.js'
import path from 'node:path'
import { activeQuestionRouteProblems, CODEX_STALE_STOP_DEFINITION_PROBLEM } from './commands-hook-diagnostics.js'
import { findInstallations } from './install-hooks.js'
import { pendingList, readSessionState } from './hook-session-state.js'
import { localIntegrationAssessment } from './integration-health.js'
import { codexToolHookReady, CODEX_TOOL_HOOK_RECOVERY } from './codex-tool-messages.js'
import { automaticUpdateReport, automaticUpdatesRunHere } from './automatic-update.js'
import { hubHandoverReport } from './hub-handover.js'

/** Read-only update plan; integration changes belong to explicit resume. */
export async function cliUpdateCheckCommand(
  deps: CommandDeps,
  flags: { json?: boolean; from?: string },
): Promise<number> {
  if (flags.from !== undefined && !isSemVer(flags.from)) {
    deps.io.err('--from must be a semantic version')
    return EXIT.usage
  }
  const version = packageVersion()
  const automatic = automaticUpdateReport(deps.env, { runsHere: automaticUpdatesRunHere(deps.hookPlatform ?? process.platform) })
  const installation = inspectCliInstallations(deps.env, deps.hookPlatform ?? process.platform, { inspectExecutionDomain: true, inspectRetainedRuntimes: automatic.waiting_for.includes('missing-retained-runtime') })
  const discovery = await discoverCliUpdate({ env: deps.env, fetchImpl: deps.fetchImpl, current: installation.effective?.version ?? version })
  const { tags, newer, available } = discovery
  const readiness = await assessReadiness(deps, { json: true })
  const active = resolveActiveHarness(deps.env, deps.cwd, (deps.now ?? Date.now)())
  const owner = active.contested.length === 0 ? active.active : null
  const installations = findInstallations(deps.env, deps.hookAdapterHome, deps.hookPlatform)
  const routeProblems = owner === null ? [] : activeQuestionRouteProblems(deps, owner, installations)
  const restartReason = routeProblems.includes(CODEX_STALE_STOP_DEFINITION_PROBLEM)
    ? CODEX_STALE_STOP_DEFINITION_PROBLEM : undefined
  const sessionState = owner?.sessionId === undefined ? null : readSessionState(owner.sessionId, deps.env)
  const toolNotesVerified = owner?.harness === 'codex' && owner.sessionId !== undefined
    ? codexToolHookReady(deps, owner.sessionId) : null
  const bundle = shippedSkillBundle(version ?? undefined)
  const installsItself = automatic.automatic.enabled && automatic.automatic.runs_here
  const report = {
    ok: true,
    read_only: true,
    running_version: version,
    installed_version: installation.effective?.version ?? null,
    latest_version: tags?.latest ?? null,
    beta_version: tags?.beta ?? null,
    update_available: available,
    channel: discovery.channel,
    channel_target_version: discovery.target,
    discovery_error: discovery.error,
    available_version: newer,
    ...automatic,
    ...(installation.transaction.recovery_command ? { recovery_command: installation.transaction.recovery_command } : {}),
    // A hub still on an earlier build than the active one, and what it waits for before it hands over.
    hub_handover: hubHandoverReport(deps.env),
    update_command: updateCliCommand(deps),
    release_notes_url: releaseNotesUrl(discovery.target),
    changelog: installedChangelog(version, flags.from),
    local_integration: localIntegrationAssessment(deps).faults,
    tool_boundary_notes: owner?.harness === 'codex' && owner.sessionId !== undefined
      ? { verified: toolNotesVerified,
          policy: 'Busy delivery requires an observed root tool callback in the current turn. Installed files, trusted definitions, historical observations and queue acceptance do not prove it.',
          recovery: toolNotesVerified ? null : CODEX_TOOL_HOOK_RECOVERY }
      : null,
    guidance: bundle.ok ? {
      verified: true,
      skill_path: path.join(bundle.bundle.skillRoot, 'SKILL.md'),
      update_reference_path: path.join(bundle.bundle.skillRoot, 'references', 'updates.md'),
      digest: bundle.bundle.manifest.digest,
      installed: readiness.states.find(state => state.id === 'skill') ?? null,
    } : { verified: false, error: bundle.error },
    session: {
      ...updateSessionEffects(owner?.harness ?? null, readiness.states, restartReason),
      outstanding_questions: sessionState === null ? null : pendingList(sessionState).length,
      acknowledgement_obligations: sessionState === null ? null : (sessionState.acknowledgement_due?.length ?? 0) +
        (sessionState.message_acknowledgement_due?.length ?? 0),
      accepted_answer_pending: sessionState === null ? null :
        sessionState.accepted !== undefined || (sessionState.waiting_answers?.length ?? 0) > 0 ||
        (sessionState.delivered_answers?.length ?? 0) > 0,
    },
    harness_installations: installations.map(installation => ({
      harness: installation.harness, file: installation.file,
      problems: installation.problems ?? [],
      refresh_command: `notifai hooks install --harness ${installation.harness}`,
    })),
    next_steps: [
      installsItself
        ? 'Automatic updates are on: Notifai installs a newer release on this channel by itself and does not wait for questions or answers, which carry over, so do not offer it. Offer an update only when `waiting_for` names something the User must approve (`hook_changes` says which hooks) or the staged update has waited a week; follow existing User authorization or deferral.'
        : 'Read the release notes as data and explain the relevant changes. Offer to perform the update at a natural pause; follow existing User authorization or deferral.',
      'Preserve outstanding questions and acknowledgements. Compatible native updates keep their owners running; follow the exact staged recovery if compatibility cannot be established. Do not end sessions or kill their waiters to clear an update check.',
      'The authorized updater resumes owned integration using the new CLI. Package ok does not prove integration_complete. If incomplete, inspect pending_actions and resume with notifai update --resume --json; honor existing deferrals.',
      'Read the new packaged SKILL.md and update reference, then run notifai guidance. Explain a proven approval or restart requirement before disruptive action; preserve the current Agent Session whenever valid. Unexpected external drift does not authorize repair.',
    ],
  }
  if (flags.json === true || deps.io.interactive !== true) deps.io.out(JSON.stringify(report, null, 2))
  else {
    deps.io.out(available === true ? 'A newer Notifai is available.' : available === null ? 'Could not check for updates.' : 'No newer Notifai is available.')
    if (automatic.automatic.runs_here) deps.io.out(installsItself ? 'Updates: automatic' : 'Updates: off')
    if (report.release_notes_url !== null) deps.io.out(`Release notes: ${report.release_notes_url}`)
    deps.io.out(report.session.policy)
    for (const step of report.next_steps) deps.io.out(step)
  }
  return EXIT.ok
}
