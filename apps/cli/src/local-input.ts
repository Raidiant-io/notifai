/**
 * Local files Notifai sends off this machine: `--image`, `--body-file`,
 * `--form` and the images an OpenCode form names.
 *
 * Their paths routinely come from an agent working in a cloned repository,
 * and a repository can commit a symbolic link to anywhere on the machine: an
 * `assets/preview.png` that is really `~/.ssh/id_ed25519`. The agent sees only
 * the innocent name, so the non-exfiltration rule it follows cannot help. The
 * CLI therefore reads such a file only as itself:
 *
 * - the file is never a symbolic link, and every folder on its path is a real
 *   folder, except the exact root-owned macOS `/tmp`, `/var` and `/etc` aliases;
 * - it is a regular file with one hard link, within a size limit; and
 * - an image's bytes are the JPEG, PNG or GIF its name says, so nothing else
 *   leaves under an image name.
 *
 * The opened descriptor must match the checked file, and the path is proven
 * before reading: each component must be the named child of the folder
 * before it, looked up from inside that folder rather than by path, so a
 * component swapped and restored around a check cannot redirect it. Unrelated
 * activity in those folders is not a change. Changed paths or files are
 * refused. `docs/TRUST.md` states the policy.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, readSync, type BigIntStats } from 'node:fs'
import path from 'node:path'
import { isMainThread } from 'node:worker_threads'
import { isH264Video, NOTIFICATION_IMAGE_MAX_BYTES } from '@raidiant/notifai-protocol'

/** A Body or form file; far above what the service accepts, far below anything costly. */
export const LOCAL_TEXT_MAX_BYTES = 1024 * 1024

export type LocalImageType = 'image/jpeg' | 'image/png' | 'image/gif'

const IMAGE_TYPES: Record<string, LocalImageType> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
}

type Refused = { ok: false; error: string }

type PathEntry = { file: string; stat: BigIntStats }

const MACOS_ALIASES: Readonly<Record<string, string>> = {
  '/tmp': 'private/tmp',
  '/var': 'private/var',
  '/etc': 'private/etc',
}

/** Ownership alone proves nothing in a root-owned checkout or container. */
function systemAlias(file: string, stat: BigIntStats): boolean {
  const alias = file.toLowerCase()
  const target = MACOS_ALIASES[alias]
  if (process.platform !== 'darwin' || target === undefined || stat.uid !== 0n) return false
  if (readlinkSync(file) !== target || !sameIdentity(stat, lstatSync(alias, { bigint: true }))) return false
  // These exact aliases are rooted outside the repository. Do not require
  // the target to be unwritable: /private/tmp intentionally has mode 01777.
  return ['/', '/private', `/${target}`].every(folder => {
    const entry = lstatSync(folder, { bigint: true })
    return entry.isDirectory() && entry.uid === 0n
  })
}

/** Record every component, including the leaf, without following planted links. */
function checkedPath(absolute: string): { ok: true; entries: PathEntry[] } | { ok: false; link: string } {
  const { root } = path.parse(absolute)
  const parts = absolute.slice(root.length).split(path.sep).filter(part => part !== '')
  const entries: PathEntry[] = [{ file: root, stat: lstatSync(root, { bigint: true }) }]
  let current = root
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part)
    const stat = lstatSync(current, { bigint: true })
    if (stat.isSymbolicLink() && (index === parts.length - 1 || !systemAlias(current, stat))) {
      return { ok: false, link: current }
    }
    entries.push({ file: current, stat })
  }
  return { ok: true, entries }
}

function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  // A filesystem that does not expose file identity cannot establish this proof.
  return left.ino !== 0n && left.dev === right.dev && left.ino === right.ino && left.mode === right.mode
}

/**
 * Proves the recorded path without trusting any path lookup. Starting at the
 * root, the working directory steps into one recorded folder at a time, and
 * each component, the file included, is looked up by name inside the folder
 * the working directory holds. A working directory refers to the folder
 * itself, not to its path, so a component swapped to a link and restored
 * between two lookups cannot redirect these, and entries created or removed
 * beside the path do not matter. Every call here is synchronous, so no other
 * JavaScript runs before the original working directory is restored.
 * `unavailable`: no such proof here (Windows, a worker thread, a working
 * directory or folder this process may not use); fall back to pinning the
 * folders' change times, which is safe but refuses busy folders.
 */
function provenPath(entries: PathEntry[]): 'proven' | 'changed' | 'unavailable' {
  if ((process.platform !== 'darwin' && process.platform !== 'linux') || !isMainThread) return 'unavailable'
  let original: string
  try {
    original = process.cwd()
  } catch {
    return 'unavailable'
  }
  const here = (): BigIntStats => lstatSync('.', { bigint: true })
  try {
    process.chdir(entries[0]!.file)
    if (!sameIdentity(entries[0]!.stat, here())) return 'changed'
    for (const [index, entry] of entries.entries()) {
      if (index === 0) continue
      const name = path.basename(entry.file)
      if (!sameIdentity(entry.stat, lstatSync(name, { bigint: true }))) return 'changed'
      if (index === entries.length - 1) break
      // A checked system alias continues in its root-owned target, which only
      // root can move.
      const folder = entry.stat.isSymbolicLink() ? aliasTarget(entry.file) : entry
      process.chdir(folder === entry ? name : folder.file)
      if (!sameIdentity(folder.stat, here())) return 'changed'
    }
    return 'proven'
  } catch (error) {
    // A missing or replaced component is a change; anything else (a sandbox
    // refusing the lookup, say) leaves the fallback to decide.
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'ESTALE' ? 'changed' : 'unavailable'
  } finally {
    process.chdir(original)
  }
}

function aliasTarget(alias: string): PathEntry {
  const file = `/${MACOS_ALIASES[alias.toLowerCase()]!}`
  const stat = lstatSync(file, { bigint: true })
  if (!stat.isDirectory()) throw Object.assign(new Error(`${file} is not a folder`), { code: 'ENOTDIR' })
  return { file, stat }
}

/**
 * Where no pinned lookup exists, recheck children before parents, including
 * folder change times for ABA swaps. Unrelated activity in a folder changes
 * its change time too, so busy folders can be refused here.
 */
function unchangedPath(entries: PathEntry[]): boolean {
  return entries.toReversed().every(({ file, stat }) => {
    const now = lstatSync(file, { bigint: true })
    if (!sameIdentity(stat, now)) return false
    if (now.isSymbolicLink() && !systemAlias(file, now)) return false
    return stat.ctimeNs === now.ctimeNs
  })
}

/** Identity is pinned across retries; only directory change times may refresh. */
function samePath(before: PathEntry[], after: PathEntry[]): boolean {
  return before.length === after.length && before.every((entry, index) => {
    const next = after[index]!
    return entry.file === next.file && sameIdentity(entry.stat, next.stat)
      && (entry.stat.isDirectory() || entry.stat.ctimeNs === next.stat.ctimeNs)
  })
}

function readChecked(cwd: string, file: string, name: string, maxBytes: number): { ok: true; path: string; bytes: Buffer } | Refused {
  let anchor: PathEntry[] | undefined
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = readAttempt(cwd, file, name, maxBytes, anchor)
    if (!('retry' in result)) return result
    anchor = result.retry
    if (attempt === 2) return { ok: false, error: result.error }
  }
  return { ok: false, error: `${name} "${file}" cannot be checked.` }
}

function readAttempt(cwd: string, file: string, name: string, maxBytes: number, anchor?: PathEntry[]): { ok: true; path: string; bytes: Buffer } | Refused | (Refused & { retry: PathEntry[] }) {
  // The CLI supplies the OS working directory. Do not realpath a supplied cwd:
  // a repository could have replaced that directory with a planted link.
  const absolute = path.resolve(cwd, file)
  let entries: PathEntry[]
  try {
    const checked = checkedPath(absolute)
    if (!checked.ok) {
      return { ok: false, error: checked.link === absolute
        ? `${name} "${file}" is a symbolic link; Notifai reads only the file itself.`
        : `${name} "${file}" goes through the symbolic link ${checked.link}; Notifai reads files only through real folders.` }
    }
    entries = checked.entries
    if (anchor !== undefined && !samePath(anchor, entries)) {
      return { ok: false, error: `${name} "${file}" changed while its path was being checked; write a new file and try again.` }
    }
    const leaf = entries[entries.length - 1]!.stat
    if (!leaf.isFile()) return { ok: false, error: `${name} "${file}" is not a regular file.` }
    if (leaf.nlink > 1n) return { ok: false, error: `${name} "${file}" has more than one hard link; Notifai reads only files with a single name.` }
  } catch (error) {
    return { ok: false, error: (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? `${name} "${file}" does not exist.`
      : `${name} "${file}" cannot be checked.` }
  }
  let fd: number
  try {
    fd = openSync(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  } catch {
    return { ok: false, error: `${name} "${file}" cannot be read.` }
  }
  try {
    const stat = fstatSync(fd, { bigint: true })
    const changed = (): Refused => ({ ok: false, error: `${name} "${file}" changed while its path was being checked; write a new file and try again.` })
    // O_NOFOLLOW protects only the basename and is unavailable on Windows.
    // Bind the descriptor to the original leaf before reading any bytes; a
    // post-open walk alone would miss a parent restored immediately after open.
    const pathChanged = (): Refused | (Refused & { retry: PathEntry[] }) => {
      const current = checkedPath(absolute)
      // A busy shared temp directory can change for an unrelated file. Retry
      // only with all original identities and the leaf's metadata still pinned.
      // A substituted file or folder never becomes a newly trusted input.
      return current.ok && samePath(entries, current.entries)
        ? { ...changed(), retry: anchor ?? entries }
        : changed()
    }
    if (!sameIdentity(entries[entries.length - 1]!.stat, stat)) return changed()
    const proof = provenPath(entries)
    if (proof === 'changed') return changed()
    if (proof === 'unavailable' && !unchangedPath(entries)) return pathChanged()
    if (!stat.isFile()) return { ok: false, error: `${name} "${file}" is not a regular file.` }
    if (stat.nlink > 1n) return { ok: false, error: `${name} "${file}" has more than one hard link; Notifai reads only files with a single name.` }
    if (stat.size > BigInt(maxBytes)) return { ok: false, error: `${name} "${file}" is larger than ${maxBytes} bytes.` }
    // Bound allocation even if another process grows the file during the read.
    const buffer = Buffer.alloc(maxBytes + 1)
    let length = 0
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null)
      if (count === 0) break
      length += count
    }
    const bytes = buffer.subarray(0, length)
    const after = fstatSync(fd, { bigint: true })
    if (!sameIdentity(stat, after) || after.nlink > 1n || after.ctimeNs !== stat.ctimeNs) return changed()
    // A proven descriptor stays the file proven at the path; only the
    // fallback needs the folders unchanged across the read.
    if (proof === 'unavailable' && !unchangedPath(entries)) return pathChanged()
    if (bytes.byteLength > maxBytes) return { ok: false, error: `${name} "${file}" is larger than ${maxBytes} bytes.` }
    return { ok: true, path: absolute, bytes }
  } catch {
    return { ok: false, error: `${name} "${file}" cannot be read.` }
  } finally {
    closeSync(fd)
  }
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((byte, index) => bytes[index] === byte)
}

function isImage(bytes: Uint8Array, type: LocalImageType): boolean {
  if (type === 'image/png') return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (type === 'image/jpeg') return startsWith(bytes, [0xff, 0xd8, 0xff])
  const head = Buffer.from(bytes.subarray(0, 6)).toString('latin1')
  return head === 'GIF87a' || head === 'GIF89a'
}

/** A local image to upload, read under the policy above. `name` prefixes every refusal. */
export function readLocalImage(
  cwd: string,
  file: string,
  name: string,
): { ok: true; path: string; bytes: Uint8Array; mediaType: LocalImageType } | Refused {
  const mediaType = IMAGE_TYPES[path.extname(file).toLowerCase()]
  if (mediaType === undefined) return { ok: false, error: `${name} "${file}" must be a JPEG, PNG or GIF file.` }
  const read = readChecked(cwd, file, name, NOTIFICATION_IMAGE_MAX_BYTES)
  if (!read.ok) return read
  const bytes = new Uint8Array(read.bytes)
  if (!isImage(bytes, mediaType)) {
    const label = mediaType === 'image/jpeg' ? 'JPEG' : mediaType.slice('image/'.length).toUpperCase()
    return { ok: false, error: `${name} "${file}" is not the ${label} image its name says.` }
  }
  return { ok: true, path: read.path, bytes, mediaType }
}

export function readLocalVideo(cwd: string, file: string): { ok: true; bytes: Buffer; mediaType: 'video/mp4' } | Refused {
  const error = '--video requires a local H.264 MP4 file up to 10 MiB.'
  if (path.extname(file).toLowerCase() !== '.mp4') return { ok: false, error }
  const read = readChecked(cwd, file, '--video', NOTIFICATION_IMAGE_MAX_BYTES)
  if (!read.ok) return read
  if (!isH264Video(read.bytes)) return { ok: false, error }
  return { ok: true, bytes: read.bytes, mediaType: 'video/mp4' }
}

/** A local Body or form file, read under the policy above; stdin (`-`) is the caller's. */
export function readLocalText(cwd: string, file: string, name: string): { ok: true; text: string } | Refused {
  const read = readChecked(cwd, file, name, LOCAL_TEXT_MAX_BYTES)
  return read.ok ? { ok: true, text: read.bytes.toString('utf8') } : read
}
