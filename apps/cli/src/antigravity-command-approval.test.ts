import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ANTIGRAVITY_COMMAND_RULE,
  addAntigravityCommandRule,
  antigravityCommandReadiness,
  antigravityAppSettingsFile,
  antigravityCommandRuleInstalled,
  antigravityCommandRulesFile,
  installAntigravityCommandRule,
  removeAntigravityCommandRule,
  uninstallAntigravityCommandRule,
} from './antigravity-command-approval.js'

function freshEnv(): NodeJS.ProcessEnv {
  const root = mkdtempSync(path.join(os.tmpdir(), 'antigravity-rules-'))
  return { HOME: root, USERPROFILE: root }
}

// Antigravity's own shape, with a User rule and a key Notifai never reads.
const SETTINGS = `{
    "title": "dark",
    "trustedWorkspaces": [
        "/work/a"
    ],
    "permissions": {
        "allow": [
            "command(git)"
        ],
        "deny": ["command(rm -rf)"]
    }
}
`

describe('Antigravity command approval rule', () => {
  it('appends the one rule with minimal edits and never twice', () => {
    const added = addAntigravityCommandRule(SETTINGS)
    expect(JSON.parse(added)).toEqual({
      title: 'dark', trustedWorkspaces: ['/work/a'],
      permissions: { allow: ['command(git)', ANTIGRAVITY_COMMAND_RULE], deny: ['command(rm -rf)'] },
    })
    // Every other byte is where it was.
    expect(added.startsWith(SETTINGS.slice(0, SETTINGS.indexOf('"command(git)"') + '"command(git)"'.length))).toBe(true)
    expect(addAntigravityCommandRule(added)).toBe(added)
  })

  it('creates the permissions it needs where none exist', () => {
    expect(JSON.parse(addAntigravityCommandRule(''))).toEqual({ permissions: { allow: [ANTIGRAVITY_COMMAND_RULE] } })
    expect(JSON.parse(addAntigravityCommandRule('{"title": "x"}'))).toEqual({ title: 'x', permissions: { allow: [ANTIGRAVITY_COMMAND_RULE] } })
    expect(JSON.parse(addAntigravityCommandRule('{"permissions": {"ask": ["command(*)"]}}')))
      .toEqual({ permissions: { ask: ['command(*)'], allow: [ANTIGRAVITY_COMMAND_RULE] } })
  })

  it('refuses a file it cannot edit safely', () => {
    expect(() => addAntigravityCommandRule('{"title": ')).toThrow(/not valid JSON/)
    expect(() => addAntigravityCommandRule('[]')).toThrow(/not a JSON object/)
    expect(() => addAntigravityCommandRule('{"permissions": []}')).toThrow(/not an object/)
    expect(() => addAntigravityCommandRule('{"permissions": {"allow": "command(git)"}}')).toThrow(/not a list/)
  })

  it('removes exactly its own string and leaves what the User made', () => {
    const added = addAntigravityCommandRule(SETTINGS)
    expect(JSON.parse(removeAntigravityCommandRule(added))).toEqual(JSON.parse(SETTINGS))
    // The list Notifai created stays, empty: the User may have made it.
    const only = addAntigravityCommandRule('{"title": "x"}')
    expect(JSON.parse(removeAntigravityCommandRule(only))).toEqual({ title: 'x', permissions: { allow: [] } })
    // Duplicates a User copied in all go; nothing else does.
    const twice = '{"permissions": {"allow": ["command(notifai)", "command(notifai send)", "command(notifai)"]}}'
    expect(JSON.parse(removeAntigravityCommandRule(twice))).toEqual({ permissions: { allow: ['command(notifai send)'] } })
    const leading = '{"permissions": {"allow": ["command(notifai)", "command(notifai)", "command(git)"]}}'
    expect(removeAntigravityCommandRule(leading)).toBe('{"permissions": {"allow": ["command(git)"]}}')
    expect(removeAntigravityCommandRule(SETTINGS)).toBe(SETTINGS)
  })

  it('installs into the CLI settings, keeps the directory mode, and uninstalls', () => {
    const env = freshEnv()
    const file = antigravityCommandRulesFile(env, 'darwin')
    expect(file).toBe(path.join(env.HOME!, '.gemini', 'antigravity-cli', 'settings.json'))
    mkdirSync(path.dirname(file), { recursive: true })
    chmodSync(path.dirname(file), 0o755)
    writeFileSync(file, SETTINGS)
    expect(antigravityCommandRuleInstalled(env, 'darwin')).toBe(false)
    expect(installAntigravityCommandRule(env, 'darwin')).toBe(true)
    expect(installAntigravityCommandRule(env, 'darwin')).toBe(false)
    expect(antigravityCommandRuleInstalled(env, 'darwin')).toBe(true)
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o755)
    expect(uninstallAntigravityCommandRule(env, 'darwin')).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(SETTINGS)
    expect(uninstallAntigravityCommandRule(env, 'darwin')).toBe(false)
  })

  it('writes a new file when Antigravity has none yet', () => {
    const env = freshEnv()
    expect(uninstallAntigravityCommandRule(env, 'darwin')).toBe(false)
    expect(installAntigravityCommandRule(env, 'darwin')).toBe(true)
    expect(JSON.parse(readFileSync(antigravityCommandRulesFile(env, 'darwin'), 'utf8')))
      .toEqual({ permissions: { allow: [ANTIGRAVITY_COMMAND_RULE] } })
  })

  // The Antigravity app's own shape (2.41.1), trimmed: its grants sit under userSettings.
  const APP_SETTINGS = `{
  "plugins": {
    "swarm": {
      "enabled": true
    }
  },
  "userSettings": {
    "permissionGrantsV2Migrated": true,
    "sandboxEnabledAtV2Migration": true
  }
}
`
  const APP_KEYS = ['userSettings', 'globalPermissionGrants', 'allow']

  it('adds the grant where the app keeps it, creating only the levels it needs', () => {
    const added = addAntigravityCommandRule(APP_SETTINGS, 'config.json', APP_KEYS)
    expect(JSON.parse(added)).toEqual({ plugins: { swarm: { enabled: true } }, userSettings: {
      permissionGrantsV2Migrated: true, sandboxEnabledAtV2Migration: true, globalPermissionGrants: { allow: [ANTIGRAVITY_COMMAND_RULE] } } })
    expect(addAntigravityCommandRule(added, 'config.json', APP_KEYS)).toBe(added)
    const theirs = addAntigravityCommandRule('{"userSettings": {"globalPermissionGrants": {"allow": ["command(git)"]}}}', 'config.json', APP_KEYS)
    expect(JSON.parse(theirs).userSettings.globalPermissionGrants.allow).toEqual(['command(git)', ANTIGRAVITY_COMMAND_RULE])
    expect(() => addAntigravityCommandRule('{"userSettings": {"globalPermissionGrants": []}}', 'config.json', APP_KEYS)).toThrow(/globalPermissionGrants` in config.json is not an object/)
    expect(JSON.parse(removeAntigravityCommandRule(added, 'config.json', APP_KEYS)).userSettings.globalPermissionGrants).toEqual({ allow: [] })
  })

  it('grants the app only once the app has made its settings, and takes it back on uninstall', () => {
    const env = freshEnv()
    const app = antigravityAppSettingsFile(env, 'darwin')
    expect(app).toBe(path.join(env.HOME!, '.gemini', 'config', 'config.json'))
    expect(installAntigravityCommandRule(env, 'darwin')).toBe(true)
    expect(() => readFileSync(app)).toThrow()
    expect(antigravityCommandRuleInstalled(env, 'darwin')).toBe(true)
    // The app appears later: the grant is missing there until setup runs again.
    mkdirSync(path.dirname(app), { recursive: true })
    writeFileSync(app, APP_SETTINGS)
    expect(antigravityCommandRuleInstalled(env, 'darwin')).toBe(false)
    expect(installAntigravityCommandRule(env, 'darwin')).toBe(true)
    expect(antigravityCommandRuleInstalled(env, 'darwin')).toBe(true)
    expect(JSON.parse(readFileSync(app, 'utf8')).userSettings.globalPermissionGrants.allow).toEqual([ANTIGRAVITY_COMMAND_RULE])
    expect(uninstallAntigravityCommandRule(env, 'darwin')).toBe(true)
    expect(JSON.parse(readFileSync(app, 'utf8')).userSettings.globalPermissionGrants.allow).toEqual([])
    expect(antigravityCommandRuleInstalled(env, 'darwin')).toBe(false)
  })

  it('reports readiness with an init remedy only when missing', () => {
    expect(antigravityCommandReadiness(true, '/f')).toMatchObject({ id: 'antigravity-commands', status: 'ready' })
    expect(antigravityCommandReadiness(false, '/f')).toMatchObject({
      id: 'antigravity-commands', status: 'optional-gap', harnesses: ['antigravity'],
      remedy: { by: 'cli', command: 'notifai init --antigravity-commands' },
    })
  })
})
