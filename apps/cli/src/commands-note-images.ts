import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EXIT, authedClient, loadLoggedConfig, type CommandDeps } from './commands-core.js'
import { resolveCommandSession } from './command-session.js'
import { openclawOwnsMessage } from './openclaw-session-access.js'

type Photo = { media_id: string; url: string; sha256: string; size_bytes: number }

export async function saveNoteImages(images: Photo[], download = fetch) {
  if (!Array.isArray(images) || !images.length || images.length > 8) throw new Error('Invalid attachment count')
  const directory = await mkdtemp(join(tmpdir(), 'notifai-photos-'))
  const files = []
  try {
    for (const [index, image] of images.entries()) {
      if (!Number.isSafeInteger(image.size_bytes) || image.size_bytes < 1 || image.size_bytes > 10 * 1024 * 1024 ||
          !/^med_note_[A-Za-z0-9_-]+$/.test(image.media_id) || new URL(image.url).protocol !== 'https:') {
        throw new Error('Invalid photo')
      }
      const result = await download(image.url, { redirect: 'error', signal: AbortSignal.timeout(30_000) })
      if (!result.ok || !result.body) throw new Error('Photo unavailable')
      const reader = result.body.getReader()
      const bytes = Buffer.alloc(image.size_bytes)
      let offset = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (offset + value.length > bytes.length) {
          await reader.cancel()
          throw new Error('Oversized photo')
        }
        bytes.set(value, offset)
        offset += value.length
      }
      if (offset !== bytes.length || createHash('sha256').update(bytes).digest('hex') !== image.sha256) {
        throw new Error('Photo failed verification')
      }
      const path = join(directory, `photo-${index + 1}.jpg`)
      await writeFile(path, bytes, { mode: 0o600, flag: 'wx' })
      files.push({ media_id: image.media_id, path })
    }
    return files
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}

export async function noteImagesCommand(deps: CommandDeps, id: string, flags: { json?: boolean }): Promise<number> {
  const session = resolveCommandSession(deps)
  if (!/^sm_[A-Za-z0-9_-]+$/.test(id) || !session ||
      (deps.env['NOTIFAI_ACTIVE_HARNESS'] === 'openclaw' &&
       !openclawOwnsMessage(deps.env['NOTIFAI_ACTIVE_SESSION_ID'] ?? '', id, deps.env))) {
    deps.io.err('Run this inside the session that received the note, using its sm_ message ID.')
    return EXIT.usage
  }
  const config = loadLoggedConfig(deps, { cwd: deps.cwd, env: deps.env, sessionId: session.sessionId })
  const auth = authedClient(deps, config)
  if (!auth) return EXIT.auth
  try {
    if (!auth.client.noteImages) throw new Error('Unavailable')
    const { images } = await auth.client.noteImages(session.sessionId, id)
    const files = await saveNoteImages(images)
    deps.io.out(flags.json ? JSON.stringify(files) : files.map(file => file.media_id + '  ' + file.path).join('\n'))
    return EXIT.ok
  } catch {
    // Network exceptions can include a signed URL. Never print them.
    deps.io.err('Could not retrieve all photos. Check this is the receiving session and the photos have not expired.')
    return EXIT.failed
  }
}
