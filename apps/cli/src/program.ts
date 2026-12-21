import { offerAntigravityWake } from './antigravity-attendant.js'
import { noteImagesCommand } from './commands-note-images.js'
import { readFileSync } from 'node:fs'
import { Command, Option } from 'commander'
import { currentProcessIdentity, processIdentityLiveness } from './process-identity.js'
import {
  acknowledgeCommand,
  receiveCommand,
  askCommand,
  accessStatusCommand,
  agentSessionRenameCommand,
  agentSessionStatusCommand,
  authAdoptCommand,
  authStatusCommand,
  capabilitiesCommand,
  closeCommand,
  cliUpdateCommand,
  cliUpdateCheckCommand,
  updateSkillCommand,
  updateResumeCommand,
  configExplainCommand,
  configSetCommand,
  configShowCommand,
  configUnsetCommand,
  devicesCommand,
  doctorCommand,
  doctorCodexCommand,
  guidanceEditCommand,
  guidanceSetCommand,
  guidanceShowCommand,
  guidanceChangesCommand,
  guidanceCheckCommand,
  guidanceUnsetCommand,
  hookDefersDiagnosticsUntilAfterCleanup,
  hookRunCommand,
  hooksInstallCommand,
  hooksUninstallCommand,
  initCommand,
  loginCommand,
  logoutCommand,
  projectDisableCommand,
  projectEnableCommand,
  projectFolderCommand,
  projectSetCommand,
  projectIconsCommand,
  projectStatusCommand,
  logsCommand,
  repliesCommand,
  reportAskFailure,
  sendCommand,
  soundsCommand,
  statusCommand,
  type CommandDeps,
} from './commands.js'
import { packageVersion } from './release.js'
import { HOOK_INSTALLABLE_HARNESSES } from './harnesses.js'
import { CHOICE_DESCRIPTION_MAX_LENGTH, type Platform } from '@raidiant/notifai-protocol'
import type { ChoiceDescriptionInput } from './send.js'
import type { SkillScope } from './native-skills.js'
import { GROUP, SEND_GROUP, helpConfiguration, rootHelpFooter } from './ui/help.js'
import { readStdinWithTimeout } from './hook-input.js'
import { SEND_WAIT_DEPRECATED } from './commands-send.js'
import { argvFlagNames } from './logging.js'
import { QUESTION_SETTLEMENT_INPUT_ENV } from './question-settlement-process.js'
import { settleBeforeExit } from './exit-work.js'
import { GROK_ATTEND_INPUT_ENV } from './grok-attendant.js'
import { ANTIGRAVITY_ATTEND_INPUT_ENV } from './antigravity-attendant.js'
import { admitNativeCommand, portableNativeReport, type NativeAdmission } from './native-command-admission.js'
import { resumeAttendantCommand } from './attendant-update.js'
import { buildIdentity } from './distribution.js'
import { nativeInstallCommand, type NativeInstallFlags } from './commands-native-installation.js'
import { releaseChannelCommand } from './commands-release-channel.js'
import { nativeUninstallCommand, type NativeUninstallFlags } from './commands-native-uninstall.js'
import { shippedSkillBundle } from './skill-integrity.js'
import { installedChangelog } from './update-handoff.js'
import { LOCAL_CONTINUITY, LOCAL_CONTINUITY_CAPABILITIES } from './local-continuity.js'
import { retryWaitingNativeActivation } from './native-activation-retry.js'
import type { managedInstallation } from './native-installation.js'
import { NativeSelectionChanged, retryNativeSelection } from './native-launch-retry.js'
import { PROJECT_LAYER_REMOVED, takeRepositoryConfigNotice } from './repository-config-retirement.js'
import { readLocalText } from './local-input.js'
import { CLAUDE_COMMANDS_PROSE } from './claude-command-approval.js'
import { CODEX_COMMANDS_PROSE } from './codex-command-rules.js'
import { ANTIGRAVITY_COMMANDS_PROSE } from './antigravity-command-approval.js'

/**
 * One source of truth for the version: the manifest npm actually published.
 *
 * It was hardcoded here as well, and the first patch release proved why that
 * does not hold — `package.json` moved and `notifai --version` kept reporting
 * the old number, which is exactly the string someone pastes into a bug report
 * to say what they are running.
 *
 * `unknown` is the display form of "this build cannot tell"; the skill pin
 * derived from the same source refuses instead, because a wrong ref installs
 * the wrong thing while a wrong version string only misinforms.
 */
function version(): string {
  return packageVersion() ?? 'unknown'
}

/**
 * The full command path, e.g. `config set`, so a filter on `cmd` distinguishes
 * subcommands that share a leaf name.
 */
const INTERNAL_COMMANDS = new Set(['hook', 'hub', 'activation-plan', 'attendant-resume', 'grok-watch'])

const ADDITIVE_GUIDANCE_HELP = 'A new topic name adds to shipped guidance without replacing it and outranks it where they conflict.'

/** `--project` is accepted on the layer commands only to refuse it; nothing is written. */
const removedProjectOption = (): Option => new Option('--project').hideHelp()
function refusedProjectLayer(deps: CommandDeps, project: boolean | undefined): boolean {
  if (project !== true) return false
  deps.io.err(PROJECT_LAYER_REMOVED)
  return true
}

function commandPath(command: Command): string {
  const parts: string[] = []
  for (let node: Command | null = command; node?.parent != null; node = node.parent) {
    parts.unshift(node.name())
  }
  return parts.join(' ') || 'notifai'
}

/**
 * Every command implementation the tree dispatches to, injectable so a test
 * can parse real argv and assert the exact flags a command would receive —
 * the layer where `--body-file` reading and collector defaults live, which
 * unit tests on the commands themselves can never see.
 */
const defaultRunners = {
  init: initCommand,
  install: nativeInstallCommand,
  uninstall: nativeUninstallCommand,
  doctor: doctorCommand,
  doctorCodex: doctorCodexCommand,
  update: cliUpdateCommand,
  updateCheck: cliUpdateCheckCommand,
  updateSkill: updateSkillCommand,
  updateResume: updateResumeCommand,
  releaseChannel: releaseChannelCommand,
  login: loginCommand,
  logout: logoutCommand,
  authAdopt: authAdoptCommand,
  authStatus: authStatusCommand,
  accessStatus: accessStatusCommand,
  devices: devicesCommand,
  sounds: soundsCommand,
  capabilities: capabilitiesCommand,
  projectEnable: projectEnableCommand,
  projectFolder: projectFolderCommand,
  projectDisable: projectDisableCommand,
  projectStatus: projectStatusCommand,
  projectSet: projectSetCommand,
  projectIcons: projectIconsCommand,
  agentSessionRename: agentSessionRenameCommand,
  agentSessionStatus: agentSessionStatusCommand,
  send: sendCommand,
  replies: repliesCommand,
  acknowledge: acknowledgeCommand,
  receive: receiveCommand,
  status: statusCommand,
  ask: askCommand,
  close: closeCommand,
  hookRun: hookRunCommand,
  hooksInstall: hooksInstallCommand,
  hooksUninstall: hooksUninstallCommand,
  logs: logsCommand,
  configShow: configShowCommand,
  configExplain: configExplainCommand,
  configSet: configSetCommand,
  configUnset: configUnsetCommand,
  guidanceShow: guidanceShowCommand,
  guidanceChanges: guidanceChangesCommand,
  guidanceCheck: guidanceCheckCommand,
  guidanceEdit: guidanceEditCommand,
  guidanceSet: guidanceSetCommand,
  guidanceUnset: guidanceUnsetCommand,
  /**
   * Dynamic so that the prompt library, the banner and the whole interactive
   * tree cost nothing to the paths that never draw them — `send`, `ask`, and
   * the hook that runs in front of every prompt the user types.
   */
  interactive: async (deps: CommandDeps, versionString: string): Promise<number> => {
    const { interactiveCommand } = await import('./interactive.js')
    return interactiveCommand(deps, versionString)
  },
}


/**
 * How many `--choice` flags the command has parsed so far. Commander parses
 * options in command-line order, so a `--choice-description` records the
 * choice it follows; pairing never depends on counting positions afterwards.
 */
/** `--body-file` and `--form`: stdin as given, a path under the local file policy. */
function readInputFile(deps: CommandDeps, file: string, name: string): { ok: true; text: string } | { ok: false; error: string } {
  if (file !== '-') return readLocalText(deps.cwd, file, name)
  try {
    return { ok: true, text: readFileSync(0, 'utf8') }
  } catch (err) {
    return { ok: false, error: `Could not read ${name} from stdin: ${String(err)}` }
  }
}

function choiceCount(command: Command): number {
  const choices: unknown = command.getOptionValue('choice')
  return Array.isArray(choices) ? choices.length : 0
}

export type ProgramRunners = typeof defaultRunners

export interface BuildProgramOptions {
  /** Test seam; production ends the process with the command's exit code. */
  exit?: (code: number) => void
  runners?: Partial<ProgramRunners>
  /** Logging starts only after a compiled command is admitted. */
  beforeAction?: (admission: NativeAdmission) => void
  /** Process seam for the pre-action stable-launch race only. */
  retryNativeSelection?: typeof retryNativeSelection
  /** Native installation seam for the opportunistic pre-admission retry. */
  activationInstallation?: typeof managedInstallation
}

export function buildProgram(deps: CommandDeps, options: BuildProgramOptions = {}): Command {
  // Hand-offs to the hub are sent after the command's own work; the process
  // waits for them (each is bounded) before it ends.
  const exit = options.exit ?? ((code: number) => { void settleBeforeExit().finally(() => process.exit(code)) })
  const runners: ProgramRunners = { ...defaultRunners, ...options.runners }
  let admission: NativeAdmission = 'development'

  const program = new Command('notifai')
    .description('Send native device notifications from agents and local programs')
    .version(version())
    // Install owns --version <application>; global --version belongs before subcommands.
    .enablePositionalOptions()
    .configureHelp(helpConfiguration)
    // Lazy on purpose. `addHelpText` also takes a string, but that builds the
    // footer on every invocation — including the hook that runs in front of
    // every prompt the user types, which never renders help at all.
    .addHelpText('after', () => rootHelpFooter())
    // Commander's default is to print the full help and exit 0 for an unknown
    // `help` topic, so `notifai help nonsense` looked like it had worked. A
    // reader who mistyped a command deserves to be told, and a script deserves
    // a nonzero code.
    .showSuggestionAfterError(true)
    // Commander drops the implicit `help [command]` as soon as the program
    // itself has an action handler — which the interactive default below gives
    // it. Without this, adding that default would silently break
    // `notifai help send` for everyone who reaches for it before `--help`.
    .helpCommand(true)
    .hook('preAction', async (_program, actionCommand) => {
      retryWaitingNativeActivation({ path: commandPath(actionCommand), args: actionCommand.processedArgs }, deps, options.activationInstallation)
      try { admission = admitNativeCommand(actionCommand, deps.env) }
      catch (error) {
        if (error instanceof NativeSelectionChanged) {
          try {
            const code = await (options.retryNativeSelection ?? retryNativeSelection)(error, process.argv.slice(2), deps)
            exit(code)
            return
          } catch (retryError) {
            // The process seam failed to launch. No fallback to this obsolete
            // action is safe; retain the ordinary admission failure path.
            if (options.exit) throw retryError
            error = retryError
          }
        }
        const message = error instanceof Error ? error.message : String(error)
        if (actionCommand.opts()['json'] === true) deps.io.out(JSON.stringify({ ok: false, code: 'native_command_not_admitted', message }))
        else deps.io.err(message)
        exit(1)
        return
      }
      options.beforeAction?.(admission)
      if (deps.env['ANTIGRAVITY_CONVERSATION_ID'] && ['guidance show', 'ask', 'acknowledge', 'send', 'receive', 'session rename'].includes(commandPath(actionCommand))) {
        try { offerAntigravityWake(deps.cwd, deps.env) }
        catch { /* Optional route. The hook-only path still handles this command. */ }
      }
      // Hooks and internal processes write to a harness, not to a reader.
      // Registry management must still report its own JSON error when that
      // registry is unreadable; it needs no cwd Project or repository notice.
      if (!INTERNAL_COMMANDS.has(commandPath(actionCommand).split(' ')[0]!) && !commandPath(actionCommand).startsWith('project folder ')) {
        for (const line of takeRepositoryConfigNotice(deps.cwd, deps.env) ?? []) deps.io.err(line)
      }
      const logger = deps.logger
      logger?.bind({ cmd: commandPath(actionCommand) })
      // SessionEnd uses the hook policy shared with commands.ts: local cleanup
      // precedes every diagnostic that touches the shared log.
      const deferDiagnostics =
        actionCommand.name() === 'hook' &&
        hookDefersDiagnosticsUntilAfterCleanup(actionCommand.processedArgs[0])
      // Values only at `debug`; `cli.end` carries the flag names at every level.
      if (!deferDiagnostics) {
        logger?.debug('cli.start', {
          version: version(),
          flags: argvFlagNames(process.argv.slice(2)),
          cwd: process.cwd(),
        })
      }
    })

  /**
   * Commander exits 1 for every usage error it detects itself, which contradicts
   * the exit vocabulary this CLI documents and every hand-written usage error it
   * returns. A caller branching on exit codes should not have to know which layer
   * rejected it. Help and version stay successful.
   */
  program.command('self-check')
    .description('Verify this executable and its bundled assets without contacting the service')
    .option('--json', 'machine-readable build and asset verification')
    .action((options: { json?: boolean }) => {
      const identity = buildIdentity()
      const skill = shippedSkillBundle(packageVersion() ?? undefined)
      const changelog = installedChangelog(packageVersion())
      const processIdentity = currentProcessIdentity()
      const processVerified = processIdentity !== null && processIdentityLiveness(processIdentity) === 'alive'
      const result = { ok: identity !== null && skill.ok && changelog.available && processVerified, build: identity, processVerified,
        changelog,
        capabilities: { project_folders: true, npm_adapter_routes: 1, local_continuity: LOCAL_CONTINUITY, local_continuity_compatible: LOCAL_CONTINUITY_CAPABILITIES.compatible },
        skill: skill.ok ? { digest: skill.bundle.manifest.digest, files: skill.bundle.manifest.files.length }
          : { error: skill.error } }
      deps.io.out(options.json ? JSON.stringify(result)
        : result.ok ? `Executable, bundled skill and changelog verified (${identity?.version})`
          : 'Standalone executable verification failed')
      exit(result.ok ? 0 : 1)
    })

  program.exitOverride((err) => {
    exit(err.exitCode === 0 ? 0 : 2)
  })

  /**
   * Bare `notifai`.
   *
   * At a human terminal this opens the interactive app, which enters `init`
   * when the machine is not yet paired and otherwise offers daily actions.
   * Anywhere else it prints help exactly as before. The check is the same one
   * every other prompt in this CLI is gated on — stdin and stdout both TTYs,
   * not CI, `NOTIFAI_NO_INPUT` unset — because an agent that reaches a prompt
   * does not fail, it hangs for ever waiting on a stdin nobody is typing into.
   */
  /**
   * An unrecognised subcommand reaches the root as an excess argument, and
   * "expected 0 arguments but got 1" tells a caller nothing about what it typed
   * or what exists. Naming it — with the nearest real command when there is one —
   * turns a dead end into one more try.
   */
  program.usage('[options] [command]')
  program.argument('[command]').action(async (command?: string) => {
    if (command !== undefined) {
      const names = program.commands.map((cmd) => cmd.name())
      const near = names.filter(
        (name) =>
          name.startsWith(command.slice(0, 2)) ||
          command.startsWith(name.slice(0, 2)) ||
          name.includes(command) ||
          command.includes(name),
      )
      deps.io.err(
        `Unknown command "${command}".` +
          (near.length > 0 ? ` Did you mean: ${near.slice(0, 3).join(', ')}?` : '') +
          ' Run notifai --help for the full list.',
      )
      return exit(2)
    }
    if (deps.io.interactive !== true) {
      program.outputHelp()
      return
    }
    exit(await runners.interactive(deps, version()))
  })

  // Setup leads: `init` is the single entry command for first-run friendliness.
  program
    .command('init')
    .helpGroup(GROUP.start)
    .summary('Set this project up, step by step')
    .description(
      'Set up Notifai here, idempotently: sign-in, project id, hooks, device readiness, live receipt proof. ' +
        'Interactive at a human terminal; never prompts otherwise (agents: pass flags)',
    )
    .option('--project-id <id>', 'Project identifier slug, saved for this project on this machine (default: derived from the directory name)')
    .option('--json', 'machine-readable final readiness; never prompts')
    .option('--apps <ids>', 'agent apps to connect: comma-separated ids (claude-code, codex, cursor, opencode, openclaw, hermes, grok, antigravity) or `detected`; hooks, the skill and command approval go into them without asking')
    .option('--wait <seconds>', 'with --json: keep waiting up to this long while the next step is the User\'s (approval, phone, notifications, plan)')
    .option('--no-open', 'never open a setup page in this computer\'s browser')
    .option('--approval <route>', 'computer approval route: qr (default), notification, or browser')
    .option('--approval-email <email>', 'Account email for the selected notification approval route')
    .option('--skills', 'install/update the agent skill bundled with this CLI')
    .option('--skills-harness <harnesses>', 'comma-separated harnesses to receive the skill; required for a new unattended placement')
    .option('--no-skills', 'suppress the optional agent-skill status line')
    .option(
      '--skills-scope <scope>',
      'unattended agent-skill scope: project or global. Lifecycle wiring has no scope — it is installed for this machine',
    )
    .option('--hooks', 'install supported harness lifecycle hooks')
    .option('--no-hooks', 'skip the hooks without being asked')
    .option('--claude-commands', `let Claude Code run ${CLAUDE_COMMANDS_PROSE} without a permission prompt; inside Claude Code, not added when the session is known to run in bypassPermissions mode, which needs none`)
    .option('--no-claude-commands', 'leave Claude Code command approval as it is without being asked')
    .option('--codex-commands', `let Codex run ${CODEX_COMMANDS_PROSE} outside its sandbox without a permission prompt`)
    .option('--no-codex-commands', 'leave Codex command approval as it is without being asked')
    .option('--antigravity-commands', `let Antigravity run ${ANTIGRAVITY_COMMANDS_PROSE} without a permission prompt`)
    .option('--no-antigravity-commands', 'leave Antigravity command approval as it is without being asked')
    .action(
      async (opts: {
        apps?: string
        wait?: string
        open?: boolean
        approval?: string
        approvalEmail?: string
        projectId?: string
        json?: boolean
        skills?: boolean
        skillsScope?: SkillScope
        skillsHarness?: string
        hooks?: boolean
        claudeCommands?: boolean
        codexCommands?: boolean
        antigravityCommands?: boolean
      }) => {
        exit(await runners.init(deps, opts))
      },
    )

  program
    .command('install')
    .helpGroup(GROUP.start)
    .summary('Install an authenticated native release for this User')
    .description('Install or reuse the managed native runtime, configure PATH, then continue setup')
    .option('--json', 'machine-readable installation and setup report; never prompts')
    .option('--directory <directory>', 'directory containing the verified release files (default: this executable directory)')
    .option('--inventory <file>', 'signed release inventory (default: inventory.json beside the release)')
    .option('--migrate-npm', 'stage native files while preserving one identified legacy npm installation; report its separate repair requirements')
    .option('--recover-integration <token>', 'inspect or release one interrupted local Hermes publication reservation; preserves all plugin files')
    .option('--quiescence <file>', 'operator-observed local host publication pause for integration recovery')
    .option('--prepare', 'with --migrate-npm, prepare a signed Windows npm repair without replacing the old package')
    .option('--scope <file>', 'actual affected-shell observation for npm repair preparation')
    .option('--node <file>', 'administrator-installed Windows Node executable for npm repair')
    .option('--artifact <file>', 'npm adapter archive authenticated by the selected native inventory')
    .option('--resume <directory>', 'resume the exact prepared npm repair operation')
    .option('--confirm <digest>', 'confirm the exact assessed repair operation; required readiness is rechecked')
    .option('--source <source>', 'bootstrap route: shell, powershell, npm or manual', 'manual')
    .option('--channel <channel>', 'stable or beta; reruns keep the existing channel unless explicitly requested')
    .option('--version <version>', 'require this exact application version')
    .option('--upgrade', 'bootstrap a compatible update using this verified candidate; requires exact version, channel, no-init and no-path')
    .option('--shell <shell>', 'selected POSIX shell for PATH setup (default: SHELL)')
    .option('--no-path', 'skip persistent PATH setup; use the reported absolute command')
    .option('--no-init', 'install the runtime without starting account or harness setup')
    .action(async (opts: NativeInstallFlags) => { exit(await runners.install(deps, opts)) })

  program
    .command('uninstall')
    .helpGroup(GROUP.start)
    .summary('Remove the native CLI and its owned integration; preserve your data')
    .option('--json', 'machine-readable uninstall report; never prompts')
    .option('--cancel', 'cancel a pending uninstall before removal starts')
    .option('--finish', 'finish Windows removal from the verified temporary copy')
    .option('--installation-id <id>', 'installation identity supplied by the cleanup command')
    .option('--installation-root <directory>', 'installation root supplied by the cleanup command')
    .action(async (opts: NativeUninstallFlags) => { exit(await runners.uninstall(deps, opts)) })

  program
    .command('doctor')
    .helpGroup(GROUP.daily)
    .summary('Check every part of the setup')
    .description('Audit config, credential, server, contract, device, hook, and saved receipt proof; exits nonzero when any line is FAIL (no live send).\n\n' +
      "`notifai doctor codex` finds the Codex homes where Notifai's hooks wait for approval and opens Codex's own hook review in each, one after another. Notifai never approves its hooks itself; run by an agent, it only prints what the User should run.")
    .argument('[harness]', 'codex: help approve Notifai\'s hooks in each Codex home')
    .option('--json', 'machine-readable output')
    .action(async (harness: string | undefined, opts: { json?: boolean }) => {
      if (harness !== undefined && harness !== 'codex') {
        deps.io.err(`notifai doctor checks every harness; \`notifai doctor codex\` is the only harness-specific form (got "${harness}")`)
        exit(2)
        return
      }
      if (admission === 'diagnostic') {
        const report = portableNativeReport(deps.env, { nativeHome: deps.hookAdapterHome, invokingNpmAdapterArtifact: deps.invokingNpmAdapterArtifact })
        deps.io.out(opts.json ? JSON.stringify(report) : String(report['message']))
        exit(1)
        return
      }
      exit(harness === 'codex' ? await runners.doctorCodex(deps, opts) : await runners.doctor(deps, opts))
    })

  program
    .command('update')
    .helpGroup(GROUP.start)
    .summary('Update the Notifai command this shell uses')
    .description('Update the effective global Notifai installation and keep Question Routing on it')
    .option('--json', 'machine-readable installation and session handoff')
    .option('--check', 'inspect release notes, guidance, and session effects without installing')
    .option('--refresh-skill', 'rewrite every outdated Notifai skill copy without login, hooks, or delivery setup')
    .option('--resume', 'finish integration in the existing installation without reinstalling or changing channel')
    .option('--channel <channel>', 'choose stable or beta (native installs otherwise keep their saved channel)')
    .option('--allow-downgrade', 'allow an explicit native beta-to-stable downgrade to the signed stable target')
    .option('--rollback', 'restore the verified previous native build and its saved channel')
    .option('--repair', 'recover an interrupted native update and retry pending launcher repair')
    .option('--abandon', 'abandon only an uncommitted native activation, preserving runtimes and data')
    .option('--cleanup', 'remove only verified retired builds from a previous OS boot; preserve resident work')
    .option('--from <version>', 'show installed changelog entries after this version (requires --check or --resume)')
    // The automatic updater's resume: never rewrites hooks a harness trusts by content.
    .addOption(new Option('--automatic', 'internal: resume after an automatic update').hideHelp())
    .action(async (opts: { json?: boolean; check?: boolean; resume?: boolean; from?: string; refreshSkill?: boolean; channel?: string; allowDowngrade?: boolean; rollback?: boolean; repair?: boolean; abandon?: boolean; cleanup?: boolean; automatic?: boolean }) => {
      if (opts.automatic && opts.resume !== true) {
        deps.io.err('--automatic is only used with --resume')
        exit(2)
        return
      }
      if ([opts.rollback, opts.repair, opts.abandon, opts.cleanup].filter(Boolean).length > 1 ||
          ((opts.rollback || opts.repair || opts.abandon || opts.cleanup) && (opts.check || opts.resume || opts.refreshSkill || opts.channel !== undefined || opts.from !== undefined || opts.allowDowngrade)) ||
          (opts.allowDowngrade && (opts.channel !== 'stable' || opts.check || opts.resume || opts.refreshSkill || opts.from !== undefined))) {
        deps.io.err('Choose one update operation; --allow-downgrade requires --channel stable')
        exit(2)
        return
      }
      if (opts.channel !== undefined && opts.channel !== 'stable' && opts.channel !== 'beta') {
        deps.io.err('--channel must be stable or beta')
        exit(2)
        return
      }
      if (opts.channel !== undefined && (opts.check || opts.resume || opts.refreshSkill || opts.from !== undefined)) {
        deps.io.err('--channel can only be used when installing an update')
        exit(2)
        return
      }
      if ((opts.refreshSkill && (opts.check || opts.resume || opts.from !== undefined)) || (opts.resume && opts.check)) {
        deps.io.err('Choose only one of --check, --resume, or --refresh-skill; --from is available with --check or --resume')
        exit(2)
        return
      }
      if (opts.from !== undefined && opts.check !== true && opts.resume !== true) {
        deps.io.err('--from requires --check or --resume')
        exit(2)
        return
      }
      exit(opts.resume ? await runners.updateResume(deps, opts) : opts.refreshSkill ? await runners.updateSkill(deps, opts) : opts.check ? await runners.updateCheck(deps, opts) : await runners.update(deps, opts))
    })

  program
    .command('channel')
    .helpGroup(GROUP.start)
    .summary('Show or choose the release channel')
    .description('Show this computer\'s release channel, or choose stable or beta. Choosing installs a newer release on that channel now; when there is none, the active build stays until the channel offers a newer one. It never installs an older version.')
    .argument('[channel]', 'stable or beta; omit to show the saved channel')
    .option('--json', 'machine-readable output')
    .action(async (channel: string | undefined, opts: { json?: boolean }) => {
      exit(await runners.releaseChannel(deps, channel, opts))
    })

  // Asked of a staged, not yet active build by the automatic updater: what
  // activating it would change. Read-only.
  program.command('activation-plan', { hidden: true })
    .option('--json', 'machine-readable plan (always JSON)')
    .action(async () => {
      const { activationPlan } = await import('./activation-plan.js')
      deps.io.out(JSON.stringify(activationPlan(deps)))
      exit(0)
    })

  // Owned updater subprocess; never an agent-facing lifecycle or session-creation API.
  program.command('attendant-resume <session-id> <incarnation-key>', { hidden: true })
    .action(async (sessionId: string, key: string) => { exit(await resumeAttendantCommand(deps, sessionId, key)) })

  program.command('grok-watch <session-id> <ticket>', { hidden: true })
    .action(async (sessionId: string, ticket: string) => {
      const { grokWatchCommand } = await import('./grok-monitor.js')
      exit(await grokWatchCommand(deps, sessionId, ticket))
    })

  const project = program
    .command('project')
    .helpGroup(GROUP.daily)
    .summary('Control Notifai for this Project')
    .description('Inspect or change whether Notifai is on for this Project, or register a plain folder as a named Project on this computer')
  project.command('enable').description('Turn Notifai on for this Project: its guidance, notifications and questions').action(() => {
    exit(runners.projectEnable(deps))
  })
  project.command('disable').description('Turn Notifai off for this Project: nothing from it reaches your devices').action(() => {
    exit(runners.projectDisable(deps))
  })
  project.command('status').description('Show whether Notifai is on for this Project').option('--json').action((opts: { json?: boolean }) => {
    exit(runners.projectStatus(deps, opts.json === true))
  })

  project.command('set')
    .summary('Set the Project\'s display name and avatar')
    .description(
      'Set how the User sees this Project: a display name and a custom avatar image (still JPEG or PNG, converted locally). ' +
        'The Project id stays the lowercase id. Changes show in the dashboard and phone apps. ' +
        'If the Project already has a name or avatar, nothing changes unless --replace; use --replace only when the User asked in the conversation.',
    )
    .option('--name <name>', 'display name the User sees, for example "The Beacon"')
    .option('--avatar <file>', 'image file for the custom avatar (JPEG or PNG)')
    .option('--icon <id>', 'a catalog icon as the avatar, on the Project\'s default colour (see `notifai project icons`); only when one obviously fits')
    .option('--remove-avatar', 'remove the custom avatar (back to the Project letter)')
    .option('--project <id>', 'Project id (default: this Project)')
    .option('--replace', 'overwrite a name or avatar that is already set')
    .option('--json', 'output {ok,project,project_id,display_name,custom_avatar,changed}; errors are {ok:false,error:{code,message}}')
    .action(async (opts: { name?: string; avatar?: string; icon?: string; removeAvatar?: boolean; project?: string; replace?: boolean; json?: boolean }) => {
      exit(await runners.projectSet(deps, opts))
    })

  project.command('icons')
    .description('List the icons `notifai project set --icon` accepts')
    .option('--json', 'output {groups:[{name,icons}]}')
    .action((opts: { json?: boolean }) => {
      exit(runners.projectIcons(deps, opts.json === true))
    })

  const folder = project.command('folder')
    .description('Manage named folder Projects on this computer; registrations stay in your Notifai config directory. Git repositories keep their own Project.')
  folder.command('list').description('List registered folder Projects on this computer')
    .option('--json', 'output {folders:[{path,name}]}')
    .action((opts: { json?: boolean }) => { exit(runners.projectFolder(deps, 'list', undefined, opts)) })
  for (const action of ['add', 'rename', 'remove'] as const) {
    const command = folder.command(`${action} <path>`)
      .description(action === 'add' ? 'Register an existing plain directory as a Project; nearest folder wins outside Git'
        : action === 'rename' ? 'Change a registered folder Project name' : 'Remove a folder Project registration; leaves the directory untouched')
      .option('--json', 'output {folder:{path,name}} (null after remove); errors are {ok:false,error}')
    if (action !== 'remove') command.requiredOption('--name <name>', 'Project name, for example "Acme Client"; stored as a Project identifier such as acme-client')
    command.action((directory: string, opts: { name?: string; json?: boolean }) => {
      exit(runners.projectFolder(deps, action, directory, opts))
    })
  }

  const session = program
    .command('session')
    .helpGroup(GROUP.agent)
    .summary('Inspect or rename the current Agent Session')
    .description('Operate on the exact Agent Session owned by the active harness')
  session
    .command('status')
    .description('Show this Agent Session\'s name and where it came from')
    .option('--json', 'machine-readable output')
    .action((opts: { json?: boolean }) => {
      exit(runners.agentSessionStatus(deps, opts))
    })
  session
    .command('rename <label>')
    .description(
      'Rename this exact Agent Session in 2-6 words; use it when its name does not fit your overall job, or that job changes',
    )
    .option('--json', 'machine-readable output')
    .action(async (label: string, opts: { json?: boolean }) => {
      exit(await runners.agentSessionRename(deps, label, opts))
    })

  program
    .command('login')
    .helpGroup(GROUP.advanced)
    .summary('Sign in and pair this machine')
    .description('Connect this computer by QR, approval notification, or browser approval')
    .option('--name <name>', 'machine name shown in the dashboard (default: hostname)')
    .option('--base-url <url>', 'pairing override for the service origin (also NOTIFAI_BASE_URL)')
    .option('--approval <route>', 'computer approval route: qr (default), notification, or browser')
    .option('--approval-email <email>', 'Account email for the selected notification approval route')
    .option('--no-open', 'do not open the approval page in a browser')
    .action(async (opts: { name?: string; baseUrl?: string; open?: boolean; approval?: string; approvalEmail?: string }) => {
      exit(await runners.login(deps, opts))
    })

  program
    .command('logout')
    .helpGroup(GROUP.advanced)
    .summary('Sign this computer out')
    .description('Remove the stored machine credential; --revoke also revokes it on the service')
    .option('--revoke', 'revoke this computer on the service before removing the credential')
    .action(async (opts: { revoke?: boolean }) => {
      exit(await runners.logout(deps, opts))
    })

  const auth = program
    .command('auth')
    .description('Authentication helpers')
    .summary('Machine identity and account plan')
    .helpGroup(GROUP.advanced)
  auth
    .command('status')
    .description('Show the stored machine identity')
    .option('--json', 'machine-readable output')
    .action((opts: { json?: boolean }) => {
      exit(runners.authStatus(deps, opts))
    })
  auth
    .command('adopt')
    .description('Store a machine credential a Notifai app on this computer already obtained (JSON on stdin)')
    .option('--stdin', 'read {machine_id, secret, base_url, machine_name} JSON from standard input')
    .option('--json', 'machine-readable output')
    .action((opts: { stdin?: boolean; json?: boolean }) => {
      exit(runners.authAdopt(deps, opts, () => readFileSync(0, 'utf8')))
    })
  auth
    .command('access')
    .description('Show the account plan and access decision')
    .option('--json', 'machine-readable output')
    .action(async (opts: { json?: boolean }) => {
      exit(await runners.accessStatus(deps, opts))
    })

  program
    .command('devices')
    .helpGroup(GROUP.daily)
    .summary('List your devices and whether they can receive')
    .description('List registered devices and their delivery readiness')
    .option('--platform <platform>', 'show only devices on one supported platform')
    .option('--json', 'machine-readable output')
    .action(async (opts: { json?: boolean; platform?: string }) => {
      exit(await runners.devices(deps, opts))
    })

  program
    .command('sounds')
    .helpGroup(GROUP.daily)
    .summary('List shipped and Account custom sounds')
    .description(
      'List the sounds --sound and the saved sound key accept: shipped names and this Account\'s custom sounds',
    )
    .option('--json', 'machine-readable output')
    .action(async (opts: { json?: boolean }) => {
      exit(await runners.sounds(deps, opts))
    })

  program
    .command('capabilities')
    .helpGroup(GROUP.advanced)
    .summary('Show what a platform can render')
    .description('Show a platform capability contract')
    .option('--platform <platform>', 'platform to describe (default: ios)')
    .option('--json', 'machine-readable output')
    .action(async (opts: { json?: boolean; platform?: Platform }) => {
      exit(await runners.capabilities(deps, opts))
    })

  const send: Command = program
    .command('send')
    .helpGroup(GROUP.agent)
    .summary('Send a notification')
    .description('Send a notification')
    .optionsGroup(SEND_GROUP.content)
    .requiredOption('--title <title>', 'brief title whose substance is immediately understandable')
    .requiredOption('--summary <text>', 'short one-line plain-text summary for banners and lists')
    .option('--body <markdown>', 'standalone Markdown detail; images must use ![description](media:N) with --image')
    .option('--body-file <path>', 'read the optional standalone Markdown body from a file (use - for stdin)')
    .option(
      '--literal-backslash-n',
      'allow the two-character sequence \\n in --body instead of treating it as a mistaken escaped newline',
    )
    .option(
      '--image <path|url|media_id>',
      'upload or attach an image; show it in Body as ![description](media:N), N in --image order (repeatable, maximum 8)',
      (v: string, all: string[] = []) => [...all, v],
    )
    .option('--compare <before,after>', 'pair consecutive image positions for comparison, e.g. --compare 1,2 (repeatable)',
      (v: string, all: string[] = []) => [...all, v])
    .option('--video <path>', 'attach a local H.264 MP4 up to 10 MiB after the images (repeatable, 8 total attachments)',
      (v: string, all: string[] = []) => [...all, v])
    .option(
      '--image-alt <text>',
      'alt text paired with --image occurrences by position (repeatable)',
      (v: string, all: string[] = []) => [...all, v],
    )
    .optionsGroup(SEND_GROUP.routing)
    .option('--kind <kind>', 'what this is (required): update | done | failed | blocked (no User reply would resume it); a question is `notifai ask`')
    .option('--project <id>', 'Project identifier override (otherwise configured or inferred)')
    .option('--projectless', 'deliberately omit Project identity for this notification')
    .option('--device <id>', 'target a device id (repeatable)', (v: string, all: string[] = []) => [...all, v])
    .option('--all', 'target all routable devices (overrides configured devices)')
    // Accepted for shipped automation; help never invites an Agent Session id.
    .addOption(new Option('--session-id <id>', 'low-level automation override for an opaque exact Agent Session (env: NOTIFAI_SESSION_ID)').hideHelp())
    .option(
      '--session-label <text>',
      'optional first name for this Agent Session; Notifai names it otherwise, and session rename changes it (env: NOTIFAI_SESSION_LABEL)',
    )
    .optionsGroup(SEND_GROUP.presentation)
    .option('--collapse-key <key>', 'replace earlier notifications with the same key')
    .option('--thread-id <id>', 'group related notifications')
    .option('--ttl <seconds>', 'delivery window in seconds', (v: string) => Number(v))
    .option('--platform <platform>', 'limit optional fields to one supported platform')
    .optionsGroup(SEND_GROUP.advanced)
    .option(
      '--sound <sound>',
      'override saved sound: default | done | attention | alert | none, or a custom name or id from notifai sounds',
    )
    .option(
      '--level <level>',
      'Apple-only interruption level: passive | active | time_sensitive (unsupported with --platform android)',
    )
    .option('--delivery-timeout <seconds>', 'how long to wait for provider outcomes; 0 returns at acceptance (default: wait_seconds)', (v: string) => Number(v))
    .option('--data <key=value>', 'custom data (repeatable)', (v: string, all: string[] = []) => [...all, v])
    .option('--idempotency-key <key>', 'safe-retry key (default: random)')
    .option('--retry', 'explicitly retry one unresolved exact semantic send using its opaque saved attempt')
    .option(
      '--base-url <url>',
      'pairing override for the service origin; ignored when this machine is already paired (also NOTIFAI_BASE_URL)',
    )
    .option('--json', 'print the full submission receipt as JSON')
    // Deprecated names kept working for shipped sessions and scripts, hidden
    // from help: `ask --wait` replaced `--reply`, and `--delivery-timeout`
    // replaced `--wait` and `--no-wait`.
    .addOption(new Option('--reply', 'deprecated: use `notifai ask --wait`').hideHelp())
    .addOption(new Option('--reply-timeout <seconds>').argParser((v: string) => Number(v)).hideHelp())
    .addOption(new Option('--reply-window <seconds>').argParser((v: string) => Number(v)).hideHelp())
    .addOption(new Option('--choice <label>').argParser((v: string, all: string[] = []) => [...all, v]).hideHelp())
    .addOption(
      new Option('--choice-description <text>')
        .argParser((v: string, all: ChoiceDescriptionInput[] = []): ChoiceDescriptionInput[] => [...all, { after: choiceCount(send), text: v }])
        .hideHelp(),
    )
    .addOption(new Option('--recommended <label>').argParser((v: string, all: string[] = []) => [...all, v]).hideHelp())
    .addOption(new Option('--multi').hideHelp())
    .addOption(new Option('--wait <seconds>').argParser((v: string) => Number(v)).hideHelp())
    .addOption(new Option('--no-wait').hideHelp())
    .action(async (opts: Record<string, unknown>) => {
      const sendOpts = { ...opts }
      // Commander collectors default to []; an empty list means "not passed".
      for (const key of ['choice', 'choiceDescription', 'recommended', 'image', 'imageAlt']) {
        if (Array.isArray(sendOpts[key]) && sendOpts[key].length === 0) delete sendOpts[key]
      }
      // commander maps --wait <seconds> and --no-wait onto one "wait" key.
      const legacyWait = sendOpts['wait']
      delete sendOpts['wait']
      if (legacyWait !== undefined) {
        deps.io.err(SEND_WAIT_DEPRECATED)
        sendOpts['deliveryTimeout'] ??= legacyWait === false ? 0 : legacyWait
      }
      const bodyFile = sendOpts['bodyFile']
      delete sendOpts['bodyFile']
      if (typeof bodyFile === 'string') {
        if (sendOpts['body'] !== undefined) {
          deps.io.err('Pass either --body or --body-file, not both.')
          return exit(2)
        }
        const read = readInputFile(deps, bodyFile, '--body-file')
        if (!read.ok) {
          deps.io.err(read.error)
          return exit(2)
        }
        sendOpts['body'] = read.text
      }
      exit(await runners.send(deps, sendOpts as unknown as Parameters<typeof sendCommand>[1]))
    })

  send.option('--guidance-token <token>', 'local conversation token returned by guidance check')

  send.addHelpText(
    'after',
    `\nKind is required, and it selects the sound the notification arrives with: done rings the completion chime, failed the most insistent tone, blocked and question a distinct attention tone, update Device default.\nAn explicit --sound or saved sound preference outranks that default. --sound accepts a shipped name, an Account custom sound name or id from \`notifai sounds\`, or none. --level is Apple-only; Android attention is owned by kind, product channels, and device settings.\n`,
  )

  program
    .command('replies [request_id]')
    .helpGroup(GROUP.agent)
    .summary('Read the answer to a question')
    .description('Read the answers recorded for a question; one read, never a poll (waiting is `notifai ask --wait`)')
    .option('--pending', 'use the pushed question pending for this Project and Agent Session')
    .option('--after <seq>', 'return replies after this sequence number', (v: string) => Number(v))
    .option('--handoff', 're-present the selected answer to this exact Agent Session and record its hand-off')
    .option('--json', 'machine-readable output')
    .addOption(new Option('--wait <seconds>', 'deprecated: a bounded poll').argParser((v: string) => Number(v)).hideHelp())
    .action(async (requestId: string | undefined, opts: { wait?: number; after?: number; json?: boolean; pending?: boolean; handoff?: boolean }) => {
      exit(await runners.replies(deps, requestId, opts))
    })

  program
    .command('receive')
    .description('Read pending user input for the current Agent Session')
    .action(async () => { exit(await runners.receive(deps)) })

  program
    .command('note-images <message_id>')
    .helpGroup(GROUP.agent)
    .description('Download the photos attached to a received Session Note into a private temporary directory')
    .option('--json', 'machine-readable output')
    .action(async (id: string, opts: { json?: boolean }) => { exit(await noteImagesCommand(deps, id, opts)) })

  program
    .command('acknowledge <request_or_message_id>')
    .helpGroup(GROUP.agent)
    .summary("Tell the user what you'll do because of their reply or note")
    .description(
      'Record the required Agent Acknowledgement for a notification reply (req_…) or Session Message (sm_…); never prompts',
    )
    .option('--text <text>', 'the concrete work this Agent Session will do itself because of the reply or message')
    .option('--json', 'machine-readable output')
    // Untaught: an older skill reports a terminal answer Notifai now records itself.
    .addOption(new Option('--operation-id <id>').hideHelp())
    .addOption(new Option('--native-answers <json>').hideHelp())
    .action(async (id: string, opts: { text?: string; json?: boolean; operationId?: string; nativeAnswers?: string }) => {
      exit(await runners.acknowledge(deps, id, opts))
    })

  program
    .command('status <question_or_request_id>')
    .helpGroup(GROUP.agent)
    .summary('Show question state or request evidence')
    .description('Show local question state and, once submitted, the notification request evidence trail')
    .option('--json', 'machine-readable output')
    .action(async (requestId: string, opts: { json?: boolean }) => {
      exit(await runners.status(deps, requestId, opts))
    })

  const ask: Command = program
    .command('ask [question]')
    .helpGroup(GROUP.agent)
    .summary('Ask the User a question')
    .description('Register a question on the User\'s devices and keep working, or add --wait to wait for the answer the way you would without Notifai')
    .option('--title <text>', 'always pass it: names the decision in a few words, never the question itself (see notifai guidance)')
    .option(
      '--wait',
      'wait for the answer: where a later answer can reach this Agent Session, end your turn as the output says; elsewhere this command holds until the answer arrives or the wait ends (exit 0 answered, 3 ended unanswered and withdrawn, 5 network)',
    )
    .option(
      '--choice <label>',
      'answers to offer instead of free text; repeat the flag once per answer (2-6)',
      (v: string, all: string[] = []) => [...all, v],
    )
    .option(
      '--choice-description <text>',
      `what choosing the --choice just before it does: one line, at most ${CHOICE_DESCRIPTION_MAX_LENGTH} characters`,
      (v: string, all: ChoiceDescriptionInput[] = []): ChoiceDescriptionInput[] => [...all, { after: choiceCount(ask), text: v }],
    )
    .option('--recommended <label>', 'mark the --choice with this exact label as the answer you recommend', (v: string, all: string[] = []) => [...all, v])
    .option('--multi', 'with --choice, several answers may be selected')
    .option('--json', 'machine-readable output')
    .option('--body <markdown>', 'standalone Markdown detail; images must use ![description](media:N) with --image')
    .option('--body-file <path>', 'read the optional standalone Markdown body from a file (use - for stdin)')
    .option(
      '--literal-backslash-n',
      'allow the two-character sequence \\n in --body instead of treating it as a mistaken escaped newline',
    )
    .option('--form <path>', 'ask several questions from a JSON file (use - for stdin), with "title", "summary" and "questions", each question carrying its own "title" when there are several and an optional Markdown "detail"')
    .option('--form-json <json>', 'ask several questions from inline JSON; use --form for a file or stdin')
    .option('--resumes <work>', 'unblocked work this Agent Session does itself before reporting; reporting the answer is not that work')
    .option('--guidance-token <token>', 'local conversation token from guidance check, for hosts without an exact session id')
    .option(
      '--image <path|url|media_id>',
      'upload or attach an image; show it in Body as ![description](media:N), N in --image order (repeatable, maximum 8)',
      (v: string, all: string[] = []) => [...all, v],
    )
    .option('--compare <before,after>', 'pair consecutive image positions for comparison, e.g. --compare 1,2 (repeatable)',
      (v: string, all: string[] = []) => [...all, v])
    .option('--video <path>', 'attach a local H.264 MP4 up to 10 MiB after the images (repeatable, 8 total attachments)',
      (v: string, all: string[] = []) => [...all, v])
    .option(
      '--image-alt <text>',
      'alt text paired with --image occurrences by position (repeatable)',
      (v: string, all: string[] = []) => [...all, v],
    )
    .option('--project <id>', 'Project identifier override (otherwise configured or inferred)')
    .option('--projectless', 'deliberately omit Project identity for this question')
    .option(
      '--session-label <text>',
      'optional first name for this Agent Session; Notifai names it otherwise, and session rename changes it (env: NOTIFAI_SESSION_LABEL)',
    )
    .action(async (question: string | undefined, opts: {
      title?: string
      wait?: boolean
      choice?: string[]
      choiceDescription?: ChoiceDescriptionInput[]
      recommended?: string[]
      multi?: boolean
      json?: boolean
      body?: string
      bodyFile?: string
      literalBackslashN?: boolean
      form?: string
      formJson?: string
      resumes?: string
      guidanceToken?: string
      image?: string[]
      imageAlt?: string[]
      compare?: string[]
      video?: string[]
      project?: string
      projectless?: boolean
      sessionLabel?: string
    }) => {
      let body = opts.body
      if (typeof opts.bodyFile === 'string') {
        if (body !== undefined) {
          return exit(reportAskFailure(deps, opts, {
            code: 'invalid_input', check_id: 'body', exit_code: 2,
            remedy: 'pass either --body or --body-file, then retry',
            message: 'Pass either --body or --body-file, not both.',
          }))
        }
        const read = readInputFile(deps, opts.bodyFile, '--body-file')
        if (!read.ok) {
          return exit(reportAskFailure(deps, opts, {
            code: 'input_unreadable', check_id: 'body_file', exit_code: 2,
            remedy: 'write the Body to a regular file and pass that path, or pass it on stdin with --body-file -, then retry',
            message: read.error,
          }))
        }
        body = read.text
      }
      if (opts.form !== undefined && opts.formJson !== undefined) {
        return exit(reportAskFailure(deps, opts, {
          code: 'invalid_input', check_id: 'form', exit_code: 2,
          remedy: 'pass either --form or --form-json, then retry',
          message: 'Pass either --form or --form-json, not both.',
        }))
      }
      let form = opts.formJson
      if (typeof opts.form === 'string') {
        const read = readInputFile(deps, opts.form, '--form')
        if (!read.ok) {
          return exit(reportAskFailure(deps, opts, {
            code: 'input_unreadable', check_id: 'form_file', exit_code: 2,
            remedy: 'write the form to a regular file and pass that path, or pass it on stdin with --form -, then retry',
            message: read.error,
          }))
        }
        form = read.text
      }
      // Commander collectors default to []; an empty list means "not passed".
      const flags: Parameters<typeof askCommand>[2] = {
        ...(opts.title !== undefined ? { title: opts.title } : {}),
        ...(opts.wait === true ? { wait: true } : {}),
        ...(opts.choice?.length ? { choice: opts.choice } : {}),
        ...(opts.choiceDescription?.length ? { choiceDescription: opts.choiceDescription } : {}),
        ...(opts.recommended?.length ? { recommended: opts.recommended } : {}),
        ...(opts.multi ? { multi: true } : {}),
        ...(body !== undefined ? { body } : {}),
        ...(form !== undefined ? { form } : {}),
        ...(opts.image?.length ? { image: opts.image } : {}),
        ...(opts.video?.length ? { video: opts.video } : {}),
        ...(opts.compare?.length ? { compare: opts.compare } : {}),
        ...(opts.imageAlt?.length ? { imageAlt: opts.imageAlt } : {}),
        ...(opts.project !== undefined ? { project: opts.project } : {}),
        ...(opts.projectless === true ? { projectless: true } : {}),
        ...(opts.sessionLabel !== undefined ? { sessionLabel: opts.sessionLabel } : {}),
        ...(opts.json === true ? { json: true } : {}),
        ...(opts.literalBackslashN === true ? { literalBackslashN: true } : {}),
        ...(typeof opts.resumes === 'string' ? { resumes: opts.resumes } : {}),
        ...(typeof opts.guidanceToken === 'string' ? { guidanceToken: opts.guidanceToken } : {}),
      }
      exit(await runners.ask(deps, question, flags))
    })

  program
    .command('close [question_or_request_id]')
    .helpGroup(GROUP.agent)
    .summary('Retire a question so late answers are rejected')
    .description(
      'Retire a question so late answers are rejected rather than lost. Pass --pending to withdraw this Agent Session\'s outstanding registrations, including ones Question Routing has not submitted yet.',
    )
    .option('--pending', 'retire this Agent Session\'s outstanding questions, including ones not yet pushed')
    .option('--json', 'machine-readable output')
    .action(async (requestId: string | undefined, opts: { json?: boolean; pending?: boolean }) => {
      exit(await runners.close(deps, requestId, opts))
    })

  // The shared hub: started on demand by a session child or the CLI, never by
  // a person, and gone 30 seconds after nothing needs it.
  program
    .command('hub', { hidden: true })
    .description('Internal: run the shared per-user hub that attends Agent Sessions')
    .option('--owner <name>', 'internal ownership marker')
    .action(async () => {
      const { hubCommand } = await import('./hub.js')
      exit(await hubCommand(deps))
    })

  // Hidden, not removed. It is an entry point the hook installer writes into a
  // harness config file, never something a person types — and listing it beside
  // `send` invited exactly one reading, which is that you were supposed to.
  program
    .command('hook <event>', { hidden: true })
    .description('Internal: run a harness hook (reads hook JSON on stdin)')
    // Inert, and the point of it is that it is inert: the installed command line
    // carries a marker that says "Notifai wrote this" independently of which
    // checkout wrote it.
    .option('--owner <name>', 'internal ownership marker')
    .option('--harness <name>', 'internal harness output adapter')
    .option('--integration-revision <sha256>', 'internal loaded-definition revision')
    .action(async (event: string, opts: { harness?: string; integrationRevision?: string }) => {
      if (event === 'hermes-attend' && opts.harness === 'hermes') {
        const { hermesAttendCommand } = await import('./hermes-attendant.js')
        exit(await hermesAttendCommand(deps, process.stdin, process.stdout))
        return
      }
      if (event === 'opencode-session' && opts.harness === 'opencode') {
        const { opencodeSessionCommand } = await import('./opencode-shell-session.js')
        exit(opencodeSessionCommand(deps, await readStdinWithTimeout()))
        return
      }
      if (event === 'opencode-question' && opts.harness === 'opencode') {
        const { opencodeQuestionCommand } = await import('./opencode-question.js')
        exit(await opencodeQuestionCommand(deps, process.stdin, process.stdout))
        return
      }
      const harness = HOOK_INSTALLABLE_HARNESSES.find((candidate) => candidate === opts.harness)
      const inputKey = event === 'attend' && harness === 'grok' ? GROK_ATTEND_INPUT_ENV
        : event === 'attend' && harness === 'antigravity' ? ANTIGRAVITY_ATTEND_INPUT_ENV : QUESTION_SETTLEMENT_INPUT_ENV
      const detached = event === 'question-settlement' || event === 'question-submission' ||
        (event === 'attend' && (harness === 'grok' || harness === 'antigravity'))
      const settlementInput = deps.env[inputKey]
      if (detached) delete deps.env[inputKey]
      exit(await runners.hookRun(
        deps,
        event,
        detached && settlementInput !== undefined
          ? async () => settlementInput
          : () => readStdinWithTimeout(),
        harness,
        opts.integrationRevision,
      ))
    })

  const hooks = program
    .command('hooks')
    .description('Install harness lifecycle hooks once per machine')
    .summary('Wire a harness to Notifai lifecycle events')
    .helpGroup(GROUP.advanced)
  hooks
    .command('install')
    .description(
      'Wire this harness to Notifai lifecycle events on this machine. ' +
        'Notifai is switched on and off per project with `notifai project enable` and `disable`, not by an install scope',
    )
    .option(
      '--harness <name>',
      'claude-code | codex | cursor | opencode | openclaw | hermes | grok | antigravity (default: every detected harness)',
    )
    .action((opts: { harness?: string }) => {
      exit(runners.hooksInstall(deps, opts))
    })
  hooks
    .command('uninstall')
    .description('Remove the hooks this CLI installed for this machine')
    .option('--harness <name>', 'claude-code | codex | cursor | opencode | openclaw | hermes | grok | antigravity (default: detected)')
    .action((opts: { harness?: string }) => {
      exit(runners.hooksUninstall(deps, opts))
    })

  program
    .command('logs')
    .helpGroup(GROUP.daily)
    .summary('Show what this machine recorded about what it did')
    .description(
      'Read the local record of commands, notifications, and the question decisions harness hooks made. ' +
        'Bounded and scoped to this project by default; never leaves this machine',
    )
    .option('-n, --limit <count>', 'how many records to show (default: 30)', (v: string) => Number(v))
    .option('--all', 'lift the default limit, up to a hard cap')
    .option('--since <when>', 'only records newer than this: 10m, 2h, 1d, or an ISO 8601 instant')
    .option('--level <level>', 'minimum severity: error | info | debug (error shows only failures)')
    .option('--event <name>', 'only this event; repeatable', (v: string, all: string[] = []) => [...all, v])
    .option('--run <id>', 'everything one command invocation did')
    .option('--request <id>', 'everything about one notification request')
    .option('--session <id>', 'only this Agent Session')
    .option('--project <id>', 'only this Project')
    .option('--all-projects', 'do not scope to the Project in this directory')
    .option('--grep <text>', 'only records containing this text')
    .option('--json', 'one JSON record per line on stdout')
    .option('--path', 'print the log file paths instead of the records')
    .option('--clear', 'delete the log files')
    .action((opts: Record<string, unknown>) => {
      const flags = { ...opts } as Parameters<typeof logsCommand>[1]
      if (Array.isArray(flags.event) && flags.event.length === 0) delete flags.event
      exit(runners.logs(deps, flags))
    })

  const config = program
    .command('config')
    .description('Show or change settings')
    .summary('Show or change settings')
    .helpGroup(GROUP.daily)
  config
    .command('show')
    .description('Show every setting, what it does, and where its value came from')
    .option('--explain', 'include advanced settings and the file each value came from')
    .option('--plain', 'the flat key = value form, even at a terminal')
    .option('--json', 'machine-readable output')
    .action((opts: { json?: boolean; explain?: boolean; plain?: boolean }) => {
      exit(runners.configShow(deps, opts))
    })
  config
    .command('explain <key>')
    .description('Explain one setting in full: what it does, what it accepts, what it is now')
    .option('--json', 'machine-readable output')
    .action((key: string, opts: { json?: boolean }) => {
      exit(runners.configExplain(deps, key, opts))
    })
  config
    .command('set <key> <value>')
    .description(
      'Set a configuration value (choose a layer interactively; unattended defaults machine-global and requires --yes)',
    )
    .option('--local', 'write a personal project preference on this machine (not in the repo)')
    .addOption(new Option('--session <id>', 'apply only to one Agent Session').hideHelp())
    .option('--yes', 'skip the confirmation gate, only when the User asked for this change directly')

    .addOption(removedProjectOption())
    .action(
      async (
        key: string,
        value: string,
        { project, ...opts }: { project?: boolean; local?: boolean; session?: string; yes?: boolean },
      ) => {
        if (refusedProjectLayer(deps, project)) { exit(2); return }
        exit(await runners.configSet(deps, key, value, opts))
      },
    )
  config
    .command('unset <key>')
    .description(
      'Remove a configuration value so the next layer or shipped default applies (choose a layer interactively; unattended defaults machine-global and requires --yes)',
    )
    .option('--local', 'remove a personal project preference stored on this machine')
    .addOption(new Option('--session <id>', 'remove from one Agent Session').hideHelp())
    .option('--yes', 'skip the confirmation gate, only when the User asked for this change directly')

    .addOption(removedProjectOption())
    .action(
      async (
        key: string,
        { project, ...opts }: { project?: boolean; local?: boolean; session?: string; yes?: boolean },
      ) => {
        if (refusedProjectLayer(deps, project)) { exit(2); return }
        exit(await runners.configUnset(deps, key, opts))
      },
    )

  const guidance = program
    .command('guidance')
    .description('How notifications are written: the shipped guidance and your overrides, per topic')
    .summary('Show or change how notifications are written')
    .addHelpText('after', `\n${ADDITIVE_GUIDANCE_HELP}`)
    .helpGroup(GROUP.daily)
  guidance.command('changes')
    .description('Print the complete release-authored guidance change notes in order')
    .action(() => { exit(runners.guidanceChanges(deps)) })
  guidance.command('check [token]')
    .description('Check the guidance receipt held by this conversation; return current context when it changed or is absent')
    .action((token?: string) => { exit(runners.guidanceCheck(deps, token)) })
  guidance
    .command('show', { isDefault: true })
    .description('Print the effective guidance, every topic under the layer that supplied it')
    .option('--json', 'machine-readable output')
    .option('--session-token <token>', 'local conversation token returned by guidance check')
    .action(async (opts: { json?: boolean; sessionToken?: string }) => {
      exit(await runners.guidanceShow(deps, opts))
    })
  guidance
    .command('edit [topic]')
    .description('Edit a guidance topic in $VISUAL or $EDITOR (human terminal only)')
    .option('--local', 'write a personal project preference on this machine (not in the repo)')
    .addOption(removedProjectOption())
    .action(async (topic: string | undefined, opts: { local?: boolean; project?: boolean }) => {
      if (refusedProjectLayer(deps, opts.project)) { exit(2); return }
      exit(await runners.guidanceEdit(deps, topic, opts))
    })
  guidance
    .command('set <topic> [text]')
    .description(
      'Write one guidance topic in your words; it replaces the shipped topic of the same name for that scope ' +
        '(choose a layer interactively; unattended defaults machine-global and requires --yes)',
    )
    .addHelpText('after', `\n${ADDITIVE_GUIDANCE_HELP}`)
    .option('--file <path>', 'read the guidance text from a file (use - for stdin)')
    .option('--local', 'write a personal project preference on this machine (not in the repo)')
    .option('--yes', 'skip the confirmation gate, only when the User asked for this change directly')
    .addOption(removedProjectOption())
    .action(
      async (
        topic: string,
        text: string | undefined,
        opts: { file?: string; project?: boolean; local?: boolean; yes?: boolean },
      ) => {
        if (refusedProjectLayer(deps, opts.project)) { exit(2); return }
        let content = text
        if (typeof opts.file === 'string') {
          if (content !== undefined) {
            deps.io.err('Pass either the text or --file, not both.')
            exit(2)
            return
          }
          try {
            content = readFileSync(opts.file === '-' ? 0 : opts.file, 'utf8')
          } catch (err) {
            deps.io.err(`Could not read ${opts.file}: ${String(err)}`)
            exit(2)
            return
          }
        }
        if (content === undefined) {
          deps.io.err('Pass the guidance text, or --file <path|-> to read it.')
          exit(2)
          return
        }
        exit(
          await runners.guidanceSet(deps, topic, content, {
            local: opts.local,
            yes: opts.yes,
          }),
        )
      },
    )
  guidance
    .command('unset <topic>')
    .description(
      'Remove a guidance override so the next layer or the shipped topic applies ' +
        '(choose a layer interactively; unattended defaults machine-global and requires --yes)',
    )
    .option('--local', 'remove a personal project preference stored on this machine')
    .option('--yes', 'skip the confirmation gate, only when the User asked for this change directly')
    .addOption(removedProjectOption())
    .action(
      async (topic: string, { project, ...opts }: { project?: boolean; local?: boolean; yes?: boolean }) => {
        if (refusedProjectLayer(deps, project)) { exit(2); return }
        exit(await runners.guidanceUnset(deps, topic, opts))
      },
    )

  return program
}
