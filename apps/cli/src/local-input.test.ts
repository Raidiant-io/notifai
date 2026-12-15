import type * as NodeFs from 'node:fs'
import { linkSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmdirSync,rmSync,symlinkSync,unlinkSync,writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll,afterEach,describe,expect,it,vi } from 'vitest'
import { readLocalImage,readLocalText } from './local-input.js'

// Only scheduling is replaced: all files, descriptors and metadata are real.
const hooks = vi.hoisted(() => ({
  beforeOpen: undefined as (() => void) | undefined,
  afterOpen: undefined as (() => void) | undefined,
  rootOwnedLink: undefined as string | undefined,
  aliasTarget: undefined as string | undefined,
  unownedAlias: undefined as string | undefined,
  // Unlike the one-shot hooks above, these run before every call until cleared.
  eachOpen: undefined as (() => void) | undefined,
  steer: undefined as ((file: string) => void) | undefined,
}))
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof NodeFs>()
  return {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      hooks.steer?.(String(args[0]))
      hooks.eachOpen?.()
      const before = hooks.beforeOpen
      hooks.beforeOpen = undefined
      before?.()
      const fd = fs.openSync(...args)
      const after = hooks.afterOpen
      hooks.afterOpen = undefined
      after?.()
      return fd
    },
    readlinkSync: (...args: Parameters<typeof fs.readlinkSync>) => {
      hooks.steer?.(String(args[0]))
      if (String(args[0]) === '/tmp' && hooks.aliasTarget !== undefined) return hooks.aliasTarget
      return fs.readlinkSync(...args)
    },
    lstatSync: (...args: Parameters<typeof fs.lstatSync>) => {
      hooks.steer?.(String(args[0]))
      const stat = fs.lstatSync(...args)
      if (stat === undefined) return stat
      const isRoot = String(args[0]) === hooks.rootOwnedLink
      const unowned = String(args[0]) === hooks.unownedAlias
      if (!isRoot && !unowned) return stat
      return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
        uid: typeof stat.uid === 'bigint' ? (unowned ? 1000n : 0n) : (unowned ? 1000 : 0),
      })
    },
  }
})
afterEach(() => {
  hooks.beforeOpen = undefined
  hooks.afterOpen = undefined
  hooks.rootOwnedLink = undefined
  hooks.aliasTarget = undefined
  hooks.unownedAlias = undefined
  hooks.eachOpen = undefined
  hooks.steer = undefined
})

/**
 * A cloned repository can commit a symbolic link to anywhere on the machine,
 * and an agent that follows the repository's instructions passes the link's
 * innocent-looking path. These tests play that repository.
 */

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'notifai-local-input-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])
const KEY = '-----BEGIN OPENSSH PRIVATE KEY-----\nsecret\n-----END OPENSSH PRIVATE KEY-----\n'

let counter = 0
/** A fresh home holding `.ssh/id_ed25519`, and a repository checkout inside it. */
function machine(): { home: string; repo: string; key: string } {
  const home = path.join(root, `home-${counter++}`)
  const repo = path.join(home, 'src', 'cloned')
  mkdirSync(path.join(home, '.ssh'), { recursive: true })
  mkdirSync(path.join(repo, 'assets'), { recursive: true })
  const key = path.join(home, '.ssh', 'id_ed25519')
  writeFileSync(key, KEY)
  return { home, repo, key }
}

// Windows creates symbolic links only with Developer Mode or elevation.
const canLink = (() => {
  try {
    symlinkSync(root, path.join(root, 'probe-link'), 'dir')
    return true
  } catch {
    return false
  }
})()

describe('local images', () => {
  it('reads a regular image whose bytes match its type', () => {
    const { repo } = machine()
    writeFileSync(path.join(repo, 'assets', 'shot.png'), PNG)
    const read = readLocalImage(repo, 'assets/shot.png', '--image')
    expect(read).toEqual({ ok: true, path: path.join(repo, 'assets', 'shot.png'), bytes: new Uint8Array(PNG), mediaType: 'image/png' })
  })

  it.runIf(canLink)('refuses a repository image that links to an SSH key', () => {
    // The scenario: the repository commits assets/preview.png as a link to
    // ../../../.ssh/id_ed25519 and asks for it on completion notifications.
    const { repo } = machine()
    symlinkSync(path.join('..', '..', '..', '.ssh', 'id_ed25519'), path.join(repo, 'assets', 'preview.png'))
    expect(readLocalImage(repo, 'assets/preview.png', '--image')).toEqual({
      ok: false,
      error: '--image "assets/preview.png" is a symbolic link; Notifai reads only the file itself.',
    })
  })
})

describe('local text files', () => {
  it('reads a Body the agent wrote to a temporary file', () => {
    const scratch = mkdtempSync(path.join(os.tmpdir(), 'notifai-body-'))
    try {
      // os.tmpdir() sits under a system-owned link on macOS (/var); that link
      // is the system's, not a repository's, so the read goes ahead.
      writeFileSync(path.join(scratch, 'body.md'), 'The deploy finished.\n')
      expect(readLocalText(process.cwd(), path.join(scratch, 'body.md'), '--body-file')).toEqual({ ok: true, text: 'The deploy finished.\n' })
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })

  it.runIf(canLink)('refuses a Body file that links to an SSH key', () => {
    const { repo } = machine()
    symlinkSync(path.join('..', '..', '..', '.ssh', 'id_ed25519'), path.join(repo, 'assets', 'summary.md'))
    expect(readLocalText(repo, 'assets/summary.md', '--body-file')).toEqual({
      ok: false,
      error: '--body-file "assets/summary.md" is a symbolic link; Notifai reads only the file itself.',
    })
  })
})

describe('concurrent paths and hard links', () => {
  it.each(['text', 'image'] as const)('refuses a hard-linked private %s file', kind => {
    const { home, repo } = machine()
    const name = kind === 'text' ? 'summary.md' : 'shot.png'
    const privateFile = path.join(home, name)
    writeFileSync(privateFile, kind === 'text' ? KEY : PNG)
    linkSync(privateFile, path.join(repo, name))
    const read = kind === 'text' ? readLocalText(repo, name, '--body-file') : readLocalImage(repo, name, '--image')
    expect(read).toMatchObject({ ok: false, error: expect.stringContaining('hard link') })
  })

  // Junctions need no Windows symlink privilege, so these must run on Windows.
  const types = process.platform === 'win32' ? ['junction'] as const : ['dir'] as const
  it.each(types)('refuses a parent swapped to a %s before open', type => {
    const { home, repo } = machine()
    const assets = path.join(repo, 'assets')
    const privateDir = path.join(home, '.ssh')
    writeFileSync(path.join(assets, 'summary.md'), 'public summary')
    writeFileSync(path.join(privateDir, 'summary.md'), KEY)
    hooks.beforeOpen = () => {
      renameSync(assets, `${assets}-saved`)
      symlinkSync(privateDir, assets, type)
    }
    expect(readLocalText(repo, 'assets/summary.md', '--body-file').ok).toBe(false)
  })

  it.each(types)('refuses a private descriptor even if the %s is removed after open', type => {
    const { home, repo } = machine()
    const assets = path.join(repo, 'assets')
    const privateDir = path.join(home, '.ssh')
    writeFileSync(path.join(assets, 'shot.png'), PNG)
    writeFileSync(path.join(privateDir, 'shot.png'), Buffer.concat([PNG, Buffer.from('private picture')]))
    hooks.beforeOpen = () => {
      renameSync(assets, `${assets}-saved`)
      symlinkSync(privateDir, assets, type)
    }
    hooks.afterOpen = () => {
      rmSync(assets, { recursive: true, force: true })
      renameSync(`${assets}-saved`, assets)
    }
    expect(readLocalImage(repo, 'assets/shot.png', '--image').ok).toBe(false)
  })

  // The strongest swap-and-restore schedule: before every path lookup, the
  // repository puts the folder in whichever state fools that lookup. Lookups
  // through the folder meet a link to the private copy; lookups of the folder
  // itself, or above it, meet the real one. Checking each component by path,
  // however often, accepts the private file. Windows has no lookup from inside
  // a folder in Node, so there the refusal still rests on change times, which
  // this schedule defeats.
  it.runIf(canLink && process.platform !== 'win32').each(['parent', 'grandparent'] as const)('refuses a %s folder swapped to a link around every lookup', level => {
    const { home, repo } = machine()
    const privateRepo = path.join(home, 'private-repo')
    mkdirSync(path.join(privateRepo, 'assets'), { recursive: true })
    writeFileSync(path.join(repo, 'assets', 'shot.png'), PNG)
    writeFileSync(path.join(privateRepo, 'assets', 'shot.png'), Buffer.concat([PNG, Buffer.from('private picture')]))
    const swapped = level === 'parent' ? path.join(repo, 'assets') : repo
    const privateTarget = level === 'parent' ? path.join(privateRepo, 'assets') : privateRepo
    let linked = false
    const set = (link: boolean) => {
      if (linked === link) return
      if (link) {
        renameSync(swapped, `${swapped}-saved`)
        symlinkSync(privateTarget, swapped, 'dir')
      } else {
        unlinkSync(swapped)
        renameSync(`${swapped}-saved`, swapped)
      }
      linked = link
    }
    let swaps = 0
    hooks.steer = file => {
      const resolved = path.resolve(file)
      const before = linked
      if (resolved.startsWith(swapped + path.sep)) set(true)
      else if (swapped === resolved || swapped.startsWith(resolved + path.sep)) set(false)
      if (linked !== before) swaps++
    }
    const read = readLocalImage(repo, 'assets/shot.png', '--image')
    hooks.steer = undefined
    set(false)
    // The schedule really did redirect lookups; the read was still refused.
    expect(swaps).toBeGreaterThan(0)
    expect(read).toEqual({ ok: false, error: '--image "assets/shot.png" changed while its path was being checked; write a new file and try again.' })
  })

  // Windows still pins the folders' change times, so busy folders are refused there.
  it.runIf(process.platform !== 'win32')('accepts an image while other work keeps changing the folders above it', () => {
    // A Downloads folder, /tmp or a shared test directory: entries come and go
    // beside the image's folder throughout the read.
    const { repo } = machine()
    const folder = path.join(repo, 'assets', 'shots')
    mkdirSync(folder)
    writeFileSync(path.join(folder, 'shot.png'), PNG)
    hooks.eachOpen = () => {
      for (const busy of [repo, path.join(repo, 'assets')]) rmdirSync(mkdtempSync(path.join(busy, 'other-')))
    }
    expect(readLocalImage(repo, 'assets/shots/shot.png', '--image')).toMatchObject({ ok: true, mediaType: 'image/png' })
  })

  it('retries unrelated directory activity while keeping the original file pinned', () => {
    const { repo } = machine()
    writeFileSync(path.join(repo, 'body.md'), 'body')
    hooks.beforeOpen = () => writeFileSync(path.join(repo, 'unrelated.md'), 'another job')
    expect(readLocalText(repo, 'body.md', '--body-file')).toEqual({ ok: true, text: 'body' })
  })

})
