import { createHash } from 'node:crypto'
import { readFile, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { saveNoteImages } from './commands-note-images.js'
import { sessionMessageContext } from './injection-render.js'

describe('Session Note photos', () => {
  const bytes = Buffer.from([255, 216, 255, 217])
  const photo = { media_id: 'med_note_a', url: 'https://storage.test/photo',
    size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  const download = async () => new Response(bytes)

  it('teaches retrieval only for verified attachments, after the acknowledgement', () => {
    const message = { kind: 'note' as const, body: 'A photo', created_at: '', message_id: 'sm_test',
      agent_acknowledgement_text_required: false }
    expect(sessionMessageContext(message)).not.toContain('note-images')
    expect(sessionMessageContext({ ...message, image_count: 2 })).toMatch(/acknowledge sm_test.*note-images sm_test/)
  })

  it('writes verified photos privately, in order, and returns no signed links', async () => {
    const result = await saveNoteImages([photo, { ...photo, media_id: 'med_note_b' }], download)
    const directory = dirname(result[0]!.path)
    try {
      expect(result.map(item => item.media_id)).toEqual(['med_note_a', 'med_note_b'])
      expect(JSON.stringify(result)).not.toContain('https:')
      for (const { path } of result) {
        expect(await readFile(path)).toEqual(bytes)
        if (process.platform !== 'win32') expect((await stat(path)).mode & 0o077).toBe(0)
      }
    } finally { await rm(directory, { recursive: true, force: true }) }
  })

  it('refuses oversized, corrupt, incomplete or insecure downloads', async () => {
    for (const change of [{ size_bytes: 3 }, { size_bytes: 5 }, { sha256: 'wrong' }, { url: 'http://example.test' }]) {
      await expect(saveNoteImages([photo, { ...photo, ...change }], download)).rejects.toThrow()
    }
  })
})
