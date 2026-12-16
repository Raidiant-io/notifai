/**
 * The Antigravity permission rule that lets it run every Notifai command.
 *
 * Antigravity checks each terminal command against the permission rules in
 * its CLI settings (`~/.gemini/antigravity-cli/settings.json`, `permissions`
 * with `allow`, `ask` and `deny` lists of `action(target)` strings). Outside
 * `--dangerously-skip-permissions`, a command no rule allows waits for
 * approval: the `default` mode asks before every command (over the Agent
 * Client Protocol, as `session/request_permission`), and `auto` first runs it
 * in the terminal sandbox, where Notifai has no network and no state, then
 * asks before running it outside. A question, its wake and its
 * acknowledgement are all commands, so without the rule the first one can
 * wait at a prompt nobody sees and nothing reaches a device.
 *
 * Setup adds `command(notifai)`, without asking, for a User who connects
 * Antigravity, and says so in its last message; `--no-antigravity-commands`
 * leaves it out. Antigravity prefix-matches the rule per command of a chain
 * and falls back to exact matching for substitutions and redirections, so it
 * allows `notifai …` and nothing joined to it. Deny beats ask beats allow, so
 * a User's own `ask` or `deny` rule still wins.
 *
 * Antigravity reads the file when its process starts: a running `agy` keeps
 * asking until it is restarted. An `agy` started with its own
 * `--app-data-dir` reads that directory's settings instead.
 *
 * The Antigravity app (Antigravity 2.0) and the Antigravity IDE's agent keep
 * their grants elsewhere: `userSettings.globalPermissionGrants.allow` in
 * `~/.gemini/config/config.json`, the list the app's "always allow" choice
 * writes `command(notifai)` to (verified live on Antigravity 2.41.1). Their
 * terminal sandbox, on by default, blocks Notifai's executable, state and
 * network, so the agent reruns a Notifai command outside it, and that asks
 * first unless the grant is there. The app reads the grant live. Notifai adds
 * it only where the app has already made that file, so the app's own first
 * run and migration of the file are never pre-empted.
 *
 * The file is Antigravity's and the User's. Notifai adds or removes exactly
 * its one string with minimal edits, so every other byte stays as it was, and
 * refuses a file it cannot parse.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { applyEdits, findNodeAtLocation, modify, parse, parseTree, printParseErrorCode, type ParseError } from 'jsonc-parser'
import { atomicWriteFileSync } from './atomic-file.js'
import { withTargetFileLock } from './file-lock.js'
import type { HookHostPlatform } from './hook-adapter.js'
import { harnessAccountHome } from './install-hooks.js'
import type { ReadinessState } from './readiness.js'

/** The one rule Notifai owns in Antigravity's settings. */
export const ANTIGRAVITY_COMMAND_RULE = 'command(notifai)'

/** The commands the rule allows, as the consent and readiness text names them. */
export const ANTIGRAVITY_COMMANDS_PROSE = 'every Notifai command'

export const ANTIGRAVITY_COMMANDS_STATE_ID = 'antigravity-commands'

const INSTALL_COMMAND = 'notifai init --antigravity-commands'

/** Where the rule sits inside each file. */
const CLI_RULE_KEYS = ['permissions', 'allow'] as const
const APP_RULE_KEYS = ['userSettings', 'globalPermissionGrants', 'allow'] as const
type RuleKeys = readonly string[]

/** The Antigravity app's (2.0's, and the IDE agent's) settings, which hold its global permission grants. */
export function antigravityAppSettingsFile(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string {
  return path.join(harnessAccountHome(env, platform), '.gemini', 'config', 'config.json')
}

/** The Antigravity CLI settings file the rule lives in. */
export function antigravityCommandRulesFile(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string {
  return path.join(harnessAccountHome(env, platform), '.gemini', 'antigravity-cli', 'settings.json')
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The whole settings document, refusing anything Notifai cannot edit safely. */
function parseSettings(source: string, file: string): Record<string, unknown> {
  if (source.trim() === '') return {}
  const errors: ParseError[] = []
  const parsed: unknown = parse(source, errors, { allowTrailingComma: true })
  if (errors.length > 0) {
    const problems = errors.map((error) => `${printParseErrorCode(error.error)} at offset ${error.offset}`).join(', ')
    throw new Error(`${file} is not valid JSON (${problems}); refusing to write`)
  }
  if (!isObject(parsed)) throw new Error(`${file} is not a JSON object; refusing to write`)
  return parsed
}

function formattingOptions(source: string) {
  const indentation = /(?:^|\r?\n)([\t ]+)(?=")/.exec(source)?.[1] ?? '  '
  return {
    insertSpaces: !indentation.includes('\t'),
    tabSize: indentation.length,
    eol: source.includes('\r\n') ? '\r\n' : '\n',
  }
}

function allowList(document: Record<string, unknown>, keys: RuleKeys): unknown[] | null {
  let node: unknown = document
  for (const key of keys.slice(0, -1)) {
    if (!isObject(node)) return null
    node = node[key]
  }
  const allow = isObject(node) ? node[keys.at(-1)!] : undefined
  return Array.isArray(allow) ? allow : null
}

/** Whether these settings already allow every Notifai command through Notifai's rule. */
export function hasAntigravityCommandRule(source: string, file = 'Antigravity settings.json', keys: RuleKeys = CLI_RULE_KEYS): boolean {
  return (allowList(parseSettings(source, file), keys) ?? []).includes(ANTIGRAVITY_COMMAND_RULE)
}

/** The settings with the rule appended to the list at `keys`; unchanged when it is already there. */
export function addAntigravityCommandRule(source: string, file = 'Antigravity settings.json', keys: RuleKeys = CLI_RULE_KEYS): string {
  const document = parseSettings(source, file)
  // The first level that does not exist yet, after checking the ones that do.
  let node: unknown = document
  let missing = keys.length
  for (const [index, key] of keys.entries()) {
    const value: unknown = (node as Record<string, unknown>)[key]
    if (value === undefined) { missing = index; break }
    const last = index === keys.length - 1
    if (last ? !Array.isArray(value) : !isObject(value)) {
      throw new Error(`\`${keys.slice(0, index + 1).join('.')}\` in ${file} is not ${last ? 'a list' : 'an object'}; fix it before adding rules.`)
    }
    node = value
  }
  const allow = missing === keys.length ? node as unknown[] : undefined
  if (allow?.includes(ANTIGRAVITY_COMMAND_RULE)) return source
  const created = keys.slice(missing + 1).reduceRight<unknown>((inner, key) => ({ [key]: inner }), [ANTIGRAVITY_COMMAND_RULE])
  if (source.trim() === '') return `${JSON.stringify({ [keys[0]!]: created }, null, 2)}\n`
  const options = { formattingOptions: formattingOptions(source) }
  const edits = allow === undefined
    ? modify(source, keys.slice(0, missing + 1), created, options)
    : modify(source, [...keys, allow.length], ANTIGRAVITY_COMMAND_RULE, { ...options, isArrayInsertion: true })
  return applyEdits(source, edits)
}

/**
 * The settings without Notifai's rule. Only that exact string goes; the list
 * and object around it stay, even when empty, since the User may have made them.
 */
export function removeAntigravityCommandRule(source: string, file = 'Antigravity settings.json', keys: RuleKeys = CLI_RULE_KEYS): string {
  if (allowList(parseSettings(source, file), keys) === null) return source
  // jsonc-parser's own removal (3.3.1) leaves a stray quote when it removes the
  // last element of an array, so the text between neighbours is cut here, one
  // occurrence at a time against a fresh parse.
  let next = source
  for (;;) {
    const items = findNodeAtLocation(parseTree(next, [], { allowTrailingComma: true })!, [...keys])?.children ?? []
    const index = items.findLastIndex((item) => item.type === 'string' && item.value === ANTIGRAVITY_COMMAND_RULE)
    if (index < 0) break
    const item = items[index]!
    const previous = items[index - 1]
    const following = items[index + 1]
    const [start, end] = previous !== undefined
      ? [previous.offset + previous.length, item.offset + item.length]
      : following !== undefined
        ? [item.offset, following.offset]
        : [item.offset, item.offset + item.length]
    next = next.slice(0, start) + next.slice(end)
  }
  return next
}

function ruleIn(file: string, keys: RuleKeys): boolean {
  if (!existsSync(file)) return false
  try {
    return hasAntigravityCommandRule(readFileSync(file, 'utf8'), file, keys)
  } catch {
    return false
  }
}

/** The files the rule belongs in here: the CLI's always, the app's once the app has made it. */
export function antigravityCommandRuleFiles(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): string[] {
  const app = antigravityAppSettingsFile(env, platform)
  return [antigravityCommandRulesFile(env, platform), ...(existsSync(app) ? [app] : [])]
}

export function antigravityCommandRuleInstalled(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): boolean {
  const app = antigravityAppSettingsFile(env, platform)
  return ruleIn(antigravityCommandRulesFile(env, platform), CLI_RULE_KEYS) && (!existsSync(app) || ruleIn(app, APP_RULE_KEYS))
}

function edit(file: string, change: (source: string) => string): boolean {
  return withTargetFileLock(file, () => {
    const exists = existsSync(file)
    const source = exists ? readFileSync(file, 'utf8') : ''
    const next = change(source)
    if (next === source) return false
    // Antigravity owns the directory: keep its mode rather than tightening it.
    const directory = path.dirname(file)
    const directoryMode = existsSync(directory) ? statSync(directory).mode & 0o777 : 0o700
    atomicWriteFileSync(file, next, { mode: 0o600, preserveMode: true, requireCurrentUserOwner: true, directoryMode })
    return true
  })
}

/** Add the rule to the User's Antigravity settings: the CLI's, and the app's where it exists. Returns whether a file changed. */
export function installAntigravityCommandRule(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): boolean {
  const file = antigravityCommandRulesFile(env, platform)
  const cli = edit(file, (source) => addAntigravityCommandRule(source, file))
  const app = antigravityAppSettingsFile(env, platform)
  return (existsSync(app) && edit(app, (source) => addAntigravityCommandRule(source, app, APP_RULE_KEYS))) || cli
}

/** Remove exactly Notifai's rule from both. Returns whether a file changed. */
export function uninstallAntigravityCommandRule(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): boolean {
  let changed = false
  for (const [file, keys] of [[antigravityCommandRulesFile(env, platform), CLI_RULE_KEYS], [antigravityAppSettingsFile(env, platform), APP_RULE_KEYS]] as const) {
    if (existsSync(file) && edit(file, (source) => removeAntigravityCommandRule(source, file, keys))) changed = true
  }
  return changed
}

/** What the rule means on this machine; pure so every branch is testable. */
export function antigravityCommandReadiness(installed: boolean, file: string): ReadinessState {
  const base = { id: ANTIGRAVITY_COMMANDS_STATE_ID, title: 'Antigravity command approval', harnesses: ['antigravity'] as const }
  if (installed) {
    return {
      ...base,
      status: 'ready',
      detail: `Antigravity runs ${ANTIGRAVITY_COMMANDS_PROSE} without asking first (${file}); an \`agy\` already running reads it when restarted, the Antigravity app at once`,
    }
  }
  return {
    ...base,
    status: 'optional-gap',
    detail: 'not granted, so outside --dangerously-skip-permissions Antigravity asks before each Notifai command, or runs it in its sandbox first, and a question can wait unseen while you are away',
    remedy: {
      by: 'cli',
      summary: 'on the User\'s yes, let Antigravity run every Notifai command without asking first',
      command: INSTALL_COMMAND,
    },
  }
}
