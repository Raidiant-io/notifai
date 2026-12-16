/**
 * The native launcher ends Antigravity's later model calls before the runtime
 * starts: PreInvocation runs before every model call of a turn, and only a root
 * conversation's first call, or a conversation marked for staged input, has
 * work. The inputs are PreInvocation payloads as Antigravity 1.5.32 sends them.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { clearAntigravityInputs, markAntigravityInputs } from './antigravity-model-call.js'

const ROOT = '5306ea50-0119-420a-9d71-133efe3bd369'
const CHILD = '9b1f3c2e-6a7d-4e1b-8c55-0d2f7e9a4b10'

const call = (fields: Record<string, unknown>): string => JSON.stringify({
  conversationId: ROOT, rootConversationId: ROOT, invocationNum: 0, workspacePaths: ['/Volumes/work/project'],
  lastUserInput: 'Fix the build', transcriptPath: '/home/user/.gemini/antigravity-cli/brain/x/transcript.jsonl', ...fields,
})
const hookArgs = (event: string): string[] =>
  ['hook', event, '--owner', 'notifai', '--harness', 'antigravity', '--integration-revision', 'a'.repeat(64)]

const posix = process.platform === 'darwin' || process.platform === 'linux'
const supported = posix && spawnSync('cc', ['--version']).status === 0

let compiled = ''
let compiledDir = ''
beforeAll(() => {
  if (!supported) return
  compiledDir = mkdtempSync(path.join('/tmp', 'agy-model-call-launcher-'))
  compiled = path.join(compiledDir, 'notifai')
  const source = fileURLToPath(new URL('../launcher/main.c', import.meta.url))
  execFileSync('cc', ['-std=c11', '-D_POSIX_C_SOURCE=200809L', '-D_XOPEN_SOURCE=700',
    ...(process.platform === 'darwin' ? ['-D_DARWIN_C_SOURCE', '-mmacosx-version-min=13.0'] : []),
    '-Wall', '-Wextra', '-Werror', '-O2', source, '-o', compiled], { stdio: 'inherit' })
}, 120_000)
afterAll(() => { if (compiledDir !== '') rmSync(compiledDir, { recursive: true, force: true }) })

const roots: string[] = []
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }) })

/** The launcher beside a stand-in runtime that records each start and the input it got. */
function lab() {
  const root = mkdtempSync(path.join('/tmp', 'agy-model-call-'))
  roots.push(root)
  const home = path.join(root, 'home'), directory = path.join(root, 'build'), ran = path.join(root, 'ran')
  for (const made of [home, directory, ran]) mkdirSync(made, { recursive: true, mode: 0o700 })
  const launcher = path.join(directory, 'notifai')
  execFileSync('cp', ['-f', compiled, launcher])
  writeFileSync(path.join(directory, 'notifai-runtime'), `#!/bin/sh\ncat > "${ran}/input.$$"\n`, { mode: 0o700 })
  const env: NodeJS.ProcessEnv = { PATH: process.env['PATH'], HOME: home, XDG_STATE_HOME: path.join(root, 'state'), LANG: 'C' }
  const run = (input: string, event = 'user-prompt-submit') =>
    spawnSync(launcher, hookArgs(event), { cwd: home, env, input, encoding: 'utf8', timeout: 30_000 })
  return { env, run, starts: () => readdirSync(ran) }
}

describe.skipIf(!supported)('the native launcher with Antigravity model calls', () => {
  it.each([
    ['a later model call of the turn', call({ invocationNum: 3 })],
    ['a subagent\'s first model call', call({ conversationId: CHILD, invocationNum: 0 })],
    ['a subagent\'s later model call', call({ conversationId: CHILD, invocationNum: 2 })],
  ])('ends %s silently without the runtime', (_name, input) => {
    const at = lab()
    const result = at.run(input)
    expect([result.status, result.stdout, result.stderr]).toEqual([0, '', ''])
    expect(at.starts()).toEqual([])
  })

  it.each([
    ['the first model call of a turn', call({ invocationNum: 0 })],
    ['a call without its number', call({ invocationNum: undefined })],
    ['a call whose conversation id cannot name a file', call({ conversationId: '../x', rootConversationId: '../x', invocationNum: 3 })],
    ['input that is not a hook payload', 'not json'],
  ])('hands %s to the runtime unchanged', (_name, input) => {
    const at = lab()
    expect(at.run(input).status).toBe(0)
    expect(at.starts()).toHaveLength(1)
  })

  it('hands later calls to the runtime while the conversation is marked for staged input', () => {
    const at = lab()
    markAntigravityInputs(ROOT, at.env)
    expect(at.run(call({ invocationNum: 3 })).status).toBe(0)
    expect(at.starts()).toHaveLength(1)
    clearAntigravityInputs(ROOT, at.env)
    expect(at.run(call({ invocationNum: 4 })).status).toBe(0)
    expect(at.starts()).toHaveLength(1)
  })

  it('leaves other Antigravity hooks to the runtime', () => {
    const at = lab()
    expect(at.run(call({ invocationNum: 3 }), 'stop').status).toBe(0)
    expect(at.starts()).toHaveLength(1)
  })
})
