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

function allowList(document: Record<string, unknown>): unknown[] | null {
  const permissions = document['permissions']
  if (!isObject(permissions)) return null
  const allow = permissions['allow']
  return Array.isArray(allow) ? allow : null
}

/** Whether these settings already allow every Notifai command through Notifai's rule. */
export function hasAntigravityCommandRule(source: string, file = 'Antigravity settings.json'): boolean {
  return (allowList(parseSettings(source, file)) ?? []).includes(ANTIGRAVITY_COMMAND_RULE)
}

/** The settings with the rule appended to `permissions.allow`; unchanged when it is already there. */
export function addAntigravityCommandRule(source: string, file = 'Antigravity settings.json'): string {
  const document = parseSettings(source, file)
  const permissions = document['permissions']
  if (permissions !== undefined && !isObject(permissions)) {
    throw new Error(`\`permissions\` in ${file} is not an object; fix it before adding rules.`)
  }
  const allow = permissions?.['allow']
  if (allow !== undefined && !Array.isArray(allow)) {
    throw new Error(`\`permissions.allow\` in ${file} is not a list; fix it before adding rules.`)
  }
  if (Array.isArray(allow) && allow.includes(ANTIGRAVITY_COMMAND_RULE)) return source
  if (source.trim() === '') {
    return `${JSON.stringify({ permissions: { allow: [ANTIGRAVITY_COMMAND_RULE] } }, null, 2)}\n`
  }
  const options = { formattingOptions: formattingOptions(source) }
  const edits = permissions === undefined
    ? modify(source, ['permissions'], { allow: [ANTIGRAVITY_COMMAND_RULE] }, options)
    : allow === undefined
      ? modify(source, ['permissions', 'allow'], [ANTIGRAVITY_COMMAND_RULE], options)
      : modify(source, ['permissions', 'allow', allow.length], ANTIGRAVITY_COMMAND_RULE, { ...options, isArrayInsertion: true })
  return applyEdits(source, edits)
}

/**
 * The settings without Notifai's rule. Only that exact string goes; the list
 * and object around it stay, even when empty, since the User may have made them.
 */
export function removeAntigravityCommandRule(source: string, file = 'Antigravity settings.json'): string {
  if (allowList(parseSettings(source, file)) === null) return source
  // jsonc-parser's own removal (3.3.1) leaves a stray quote when it removes the
  // last element of an array, so the text between neighbours is cut here, one
  // occurrence at a time against a fresh parse.
  let next = source
  for (;;) {
    const items = findNodeAtLocation(parseTree(next, [], { allowTrailingComma: true })!, ['permissions', 'allow'])?.children ?? []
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

export function antigravityCommandRuleInstalled(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): boolean {
  const file = antigravityCommandRulesFile(env, platform)
  if (!existsSync(file)) return false
  try {
    return hasAntigravityCommandRule(readFileSync(file, 'utf8'), file)
  } catch {
    return false
  }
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

/** Add the rule to the User's Antigravity settings. Returns whether the file changed. */
export function installAntigravityCommandRule(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): boolean {
  const file = antigravityCommandRulesFile(env, platform)
  return edit(file, (source) => addAntigravityCommandRule(source, file))
}

/** Remove exactly Notifai's rule. Returns whether the file changed. */
export function uninstallAntigravityCommandRule(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform | HookHostPlatform = process.platform,
): boolean {
  const file = antigravityCommandRulesFile(env, platform)
  if (!existsSync(file)) return false
  return edit(file, (source) => removeAntigravityCommandRule(source, file))
}

/** What the rule means on this machine; pure so every branch is testable. */
export function antigravityCommandReadiness(installed: boolean, file: string): ReadinessState {
  const base = { id: ANTIGRAVITY_COMMANDS_STATE_ID, title: 'Antigravity command approval', harnesses: ['antigravity'] as const }
  if (installed) {
    return {
      ...base,
      status: 'ready',
      detail: `Antigravity runs ${ANTIGRAVITY_COMMANDS_PROSE} without asking first (${file}); an \`agy\` already running reads it when restarted`,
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
