import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ANTIGRAVITY_HOOK_NAME,
  antigravityHookEnvelope,
  antigravityHookOutput,
  editAntigravityHooks,
} from './antigravity-hooks.js'
import { sourceContextHarnessSession } from './commands-harness-context.js'
import { EXIT, type CommandDeps } from './commands-core.js'
import { hooksInstallCommand, hooksUninstallCommand } from './commands-hook-install.js'
import { hookRunCommand } from './commands-hook-run.js'
import { stopShapeProblems } from './commands-hook-shape.js'
import { questionRoutingCapability } from './harnesses.js'
import { requiredHookEvents } from './hook-events.js'
import { buildAntigravityHookSpec, findInstallations, handlerEvent, QUESTION_STOP_TIMEOUT_SECONDS } from './install-hooks.js'
import { enableProject, projectBinding } from './project-enablement.js'
import { WORKER_ACTIVATION_CONTEXT } from './session-activation.js'
import { ANTIGRAVITY_QUESTION_TOOL_REASON, ANTIGRAVITY_SUBAGENT_QUESTION_TOOL_REASON } from './unlinked-question-forms.js'

/** Another tool's hook, as it sits in a real shared global file. */
const FOREIGN = `{
  "other-tool": {
    "PreInvocation": [
      {
        "type": "command",
        "command": "/bin/sh -c 'printf \\"%s\\\\n\\" \\"{}\\"'",
        "timeout": 10
      }
    ],
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [{ "type": "command", "command": "./check.sh", "timeout": 10 }]
      }
    ]
  }
}
`

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'notifai-antigravity-'))
  roots.push(root)
  const home = path.join(root, 'home')
  mkdirSync(home, { recursive: true })
  const out: string[] = []
  const err: string[] = []
  const unexpected = () => { throw new Error('Installer must not access credentials or network') }
  const deps: CommandDeps = {
    cwd: root,
    env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_STATE_HOME: path.join(home, '.local', 'state') },
    hookAdapterHome: path.join(root, 'adapter'),
    hookPlatform: 'darwin',
    io: { out: (line) => out.push(line), err: (line) => err.push(line) },
    store: { load: unexpected, save: unexpected, clear: unexpected, describe: unexpected },
    clientFactory: unexpected,
  }
  const flags = {
    harness: 'antigravity', execPath: process.execPath,
    scriptPath: fileURLToPath(new URL('./commands-hook-install.ts', import.meta.url)),
  }
  return { root, home, deps, flags, out, err, file: path.join(home, '.gemini', 'config', 'hooks.json') }
}

describe('Antigravity hooks.json', () => {
  it('owns only its key and restores every other byte on removal', () => {
    const spec = { Stop: [{ type: 'command' as const, command: 'notifai hook stop', timeout: 5 }] }
    const installed = editAntigravityHooks(FOREIGN, spec)
    const parsed = JSON.parse(installed)
    expect(Object.keys(parsed)).toEqual(['other-tool', ANTIGRAVITY_HOOK_NAME])
    expect(parsed[ANTIGRAVITY_HOOK_NAME]).toEqual(spec)
    expect(installed.startsWith(FOREIGN.slice(0, FOREIGN.lastIndexOf('}')).trimEnd())).toBe(true)
    expect(editAntigravityHooks(installed, undefined)).toBe(FOREIGN)
    expect(editAntigravityHooks(FOREIGN, undefined)).toBe(FOREIGN)
    expect(JSON.parse(editAntigravityHooks('', spec))).toEqual({ [ANTIGRAVITY_HOOK_NAME]: spec })
  })

  it('refuses a document it cannot edit safely', () => {
    expect(() => editAntigravityHooks('{"other-tool": ', {})).toThrow(/not valid JSON/)
    expect(() => editAntigravityHooks('[]', {})).toThrow(/not a JSON object/)
  })

  it('declares the prompt hook, a full-window held Stop, the activation start and the question-tool gate', () => {
    const spec = buildAntigravityHookSpec({ adapterPath: '/home/u/.notifai/bin/hook-adapter', harness: 'antigravity', platform: 'darwin' })
    expect(Object.keys(spec)).toEqual(['SessionStart', 'PreInvocation', 'Stop', 'PreToolUse'])
    const handlers = Object.values(spec).map((list) => {
      const first = list[0]!
      return 'hooks' in first ? first.hooks[0]! : first
    })
    expect(handlers.map((handler) => handlerEvent(handler.command))).toEqual(['session-start', 'user-prompt-submit', 'stop', 'pre-tool-use'])
    for (const handler of handlers) {
      expect(Object.keys(handler).sort()).toEqual(['command', 'timeout', 'type'])
      expect(handler.command).toMatch(/--owner notifai --harness antigravity --integration-revision [a-f0-9]{64}$/)
    }
    // Only Antigravity's own question tool reaches Notifai's PreToolUse.
    expect(spec['PreToolUse']).toEqual([{ matcher: '^ask_question$', hooks: [handlers[3]] }])
    expect(handlers[2]!.timeout).toBe(QUESTION_STOP_TIMEOUT_SECONDS)
    expect(requiredHookEvents('antigravity')).toEqual(['session-start', 'user-prompt-submit', 'stop', 'pre-tool-use'])
    expect(questionRoutingCapability('antigravity').stopContinuation).toBe('decision-block')
  })

  it('installs beside another tool, is a complete route, and uninstalls to the original bytes', () => {
    const f = fixture()
    mkdirSync(path.dirname(f.file), { recursive: true })
    writeFileSync(f.file, FOREIGN)
    expect(hooksInstallCommand(f.deps, f.flags)).toBe(EXIT.ok)
    expect(JSON.parse(readFileSync(f.file, 'utf8'))['other-tool']).toEqual(JSON.parse(FOREIGN)['other-tool'])
    const installations = findInstallations(f.deps.env, f.deps.hookAdapterHome, 'darwin').filter((i) => i.harness === 'antigravity')
    expect(installations).toHaveLength(1)
    expect(installations[0]!.problems ?? []).toEqual([])
    expect(stopShapeProblems(installations[0]!)).toEqual([])
    expect(installations[0]!.handlers.map((handler) => handler.event)).toEqual(['SessionStart', 'PreInvocation', 'Stop', 'PreToolUse'])
    expect(installations[0]!.handlers[3]).toMatchObject({ matcher: '^ask_question$', groupIndex: 0, handlerIndex: 0 })

    // A second install changes nothing.
    const once = readFileSync(f.file, 'utf8')
    expect(hooksInstallCommand(f.deps, f.flags)).toBe(EXIT.ok)
    expect(readFileSync(f.file, 'utf8')).toBe(once)

    expect(hooksUninstallCommand(f.deps, f.flags)).toBe(EXIT.ok)
    expect(readFileSync(f.file, 'utf8')).toBe(FOREIGN)
  })

  it('reports a switched-off Notifai hook and creates the file when absent', () => {
    const f = fixture()
    expect(hooksInstallCommand(f.deps, f.flags)).toBe(EXIT.ok)
    expect(existsSync(f.file)).toBe(true)
    const document = JSON.parse(readFileSync(f.file, 'utf8'))
    writeFileSync(f.file, JSON.stringify({ [ANTIGRAVITY_HOOK_NAME]: { enabled: false, ...document[ANTIGRAVITY_HOOK_NAME] } }))
    const [installation] = findInstallations(f.deps.env, f.deps.hookAdapterHome, 'darwin').filter((i) => i.harness === 'antigravity')
    expect(installation?.problems?.join(' ')).toMatch(/switched off/)
  })
})

describe('Antigravity callbacks', () => {
  const base = { conversationId: 'c-1', rootConversationId: 'c-1', cwd: '/work', workspacePaths: ['/work'], lastUserInput: 'Fix it', transcriptPath: '/t.jsonl' }

  it('maps the conversation to the Agent Session and acts only where Antigravity can take the output', () => {
    expect(antigravityHookEnvelope('user-prompt-submit', { ...base, invocationNum: 0 } as never)).toEqual({
      event: 'user-prompt-submit',
      envelope: expect.objectContaining({ session_id: 'c-1', cwd: '/work', prompt: 'Fix it', transcript_path: '/t.jsonl' }),
    })
    expect(antigravityHookEnvelope('user-prompt-submit', { ...base, invocationNum: 1 } as never)).toEqual({ skip: 'antigravity-continuation-model-call', sessionId: 'c-1' })
    expect(antigravityHookEnvelope('stop', { ...base, terminationReason: 'NO_TOOL_CALL', continuationActive: true } as never))
      .toEqual({ event: 'stop', envelope: expect.objectContaining({ session_id: 'c-1', stop_hook_active: true }) })
    expect(antigravityHookEnvelope('stop', { ...base, terminationReason: 'USER_CANCELED' } as never)).toEqual({ skip: 'antigravity-stop-cannot-continue', sessionId: 'c-1' })
    expect(antigravityHookEnvelope('session-start', { cwd: '/work' } as never)).toEqual({ skip: 'antigravity-session-identity-unavailable' })
    const toolCall = { id: 'call_1', name: 'ask_question', args: { questions: [{ question: 'Tea?', options: ['Tea', 'Coffee'], is_multi_select: false }] } }
    expect(antigravityHookEnvelope('pre-tool-use', { ...base, toolCall } as never)).toEqual({
      event: 'pre-tool-use',
      envelope: expect.objectContaining({ session_id: 'c-1', tool_name: 'ask_question', tool_input: toolCall.args, tool_use_id: 'call_1' }),
    })
  })

  it('treats a subagent conversation as a worker of its root that owns no lifecycle', () => {
    const child = { ...base, conversationId: 'child', rootConversationId: 'c-1' }
    // Its start teaches worker ownership under the root; nothing activates.
    const started = antigravityHookEnvelope('session-start', { ...child, hookEventName: 'SessionStart' } as never)
    expect(started).toEqual({
      event: 'subagent-start',
      envelope: expect.objectContaining({ session_id: 'c-1', agent_id: 'child', hook_event_name: 'SubagentStart' }),
    })
    // Its question tool is gated as the root's worker.
    expect(antigravityHookEnvelope('pre-tool-use', { ...child, toolCall: { name: 'ask_question', args: {} } } as never))
      .toEqual({ event: 'pre-tool-use', envelope: expect.objectContaining({ session_id: 'c-1', agent_id: 'child', tool_name: 'ask_question' }) })
    // It neither holds nor continues anything.
    expect(antigravityHookEnvelope('user-prompt-submit', { ...child, invocationNum: 0 } as never)).toEqual({ skip: 'antigravity-child-conversation' })
    expect(antigravityHookEnvelope('stop', { ...child, terminationReason: 'NO_TOOL_CALL' } as never)).toEqual({ skip: 'antigravity-child-conversation' })
  })

  it('re-encodes canonical output for its strict schema', () => {
    expect(JSON.parse(antigravityHookOutput('stop', JSON.stringify({ decision: 'block', reason: 'answer' }))!))
      .toEqual({ decision: 'continue', reason: 'answer' })
    const context = JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'guidance' } })
    expect(JSON.parse(antigravityHookOutput('session-start', context)!))
      .toEqual({ injectSteps: [{ systemMessage: { systemMessage: 'guidance' } }] })
    expect(antigravityHookOutput('stop', context)).toBeUndefined()
    expect(antigravityHookOutput('session-start', 'plain text')).toBeUndefined()
    expect(JSON.parse(antigravityHookOutput('subagent-start', context)!))
      .toEqual({ injectSteps: [{ systemMessage: { systemMessage: 'guidance' } }] })
    expect(JSON.parse(antigravityHookOutput('pre-tool-use', JSON.stringify({ decision: 'deny', reason: 'use notifai ask' }))!))
      .toEqual({ decision: 'deny', reason: 'use notifai ask' })
    // Anything else a PreToolUse prints would void the output; no output runs the tool.
    expect(antigravityHookOutput('pre-tool-use', context)).toBeUndefined()
    expect(antigravityHookOutput('pre-tool-use', JSON.stringify({ decision: 'allow' }))).toBeUndefined()
  })

  it('names the exact conversation in Source Context', () => {
    expect(sourceContextHarnessSession({ ANTIGRAVITY_CONVERSATION_ID: ' c-1 ' }, '/work', 1))
      .toMatchObject({ harness: 'antigravity', label: 'Antigravity', sessionId: 'c-1' })
    expect(sourceContextHarnessSession({ ANTIGRAVITY_CONVERSATION_ID: ' ' }, '/work', 1)).toBeNull()
  })

  it('activates a started conversation with an injected system message', async () => {
    const f = fixture()
    execFileSync('git', ['init', '-q'], { cwd: f.root })
    enableProject(projectBinding(f.root, f.deps.env)!)
    const code = await hookRunCommand(f.deps, 'session-start', async () => JSON.stringify({
      ...base, cwd: f.root, workspacePaths: [f.root], hookEventName: 'SessionStart',
    }), 'antigravity')
    expect(code).toBe(EXIT.ok)
    expect(f.out).toHaveLength(1)
    const output = JSON.parse(f.out[0]!)
    expect(Object.keys(output)).toEqual(['injectSteps'])
    expect(output.injectSteps[0].systemMessage.systemMessage).toContain('Notifai is enabled for this Project.')
  })

  it('starts a subagent with worker context and never activates the root from it', async () => {
    const f = fixture()
    execFileSync('git', ['init', '-q'], { cwd: f.root })
    enableProject(projectBinding(f.root, f.deps.env)!)
    const code = await hookRunCommand(f.deps, 'session-start', async () => JSON.stringify({
      ...base, conversationId: 'child', cwd: f.root, workspacePaths: [f.root], hookEventName: 'SessionStart',
    }), 'antigravity')
    expect(code).toBe(EXIT.ok)
    expect(f.out.map((line) => JSON.parse(line))).toEqual([
      { injectSteps: [{ systemMessage: { systemMessage: WORKER_ACTIVATION_CONTEXT } }] },
    ])
    expect(existsSync(path.join(f.home, '.local', 'state', 'notifai', 'sessions'))).toBe(false)
  })

  it('refuses its own question tool with the notifai ask remedy, as the root or as a subagent', async () => {
    const f = fixture()
    execFileSync('git', ['init', '-q'], { cwd: f.root })
    const signedIn = { ...f.deps, store: { ...f.deps.store, load: () => ({}) as never } }
    const call = (conversationId: string, name: string) => hookRunCommand(signedIn, 'pre-tool-use', async () => JSON.stringify({
      ...base, conversationId, cwd: f.root, workspacePaths: [f.root], hookEventName: 'PreToolUse',
      toolCall: { id: 'call_1', name, args: { questions: [{ question: 'Tea or coffee?', options: ['Tea', 'Coffee'] }] } },
    }), 'antigravity')
    expect(await call('c-1', 'ask_question')).toBe(EXIT.ok)
    expect(await call('child', 'ask_question')).toBe(EXIT.ok)
    expect(await call('c-1', 'run_command')).toBe(EXIT.ok)
    expect(f.out.map((line) => JSON.parse(line))).toEqual([
      { decision: 'deny', reason: ANTIGRAVITY_QUESTION_TOOL_REASON },
      { decision: 'deny', reason: ANTIGRAVITY_SUBAGENT_QUESTION_TOOL_REASON },
    ])
    expect(ANTIGRAVITY_QUESTION_TOOL_REASON).toMatch(/notifai ask/)
    // Signed out, nothing would reach a device anyway: the form stays Antigravity's.
    f.out.length = 0
    const signedOut = { ...f.deps, store: { ...f.deps.store, load: () => null } }
    await hookRunCommand(signedOut, 'pre-tool-use', async () => JSON.stringify({
      ...base, cwd: f.root, toolCall: { name: 'ask_question', args: {} },
    }), 'antigravity')
    expect(f.out).toEqual([])
  })
})
