import { expect, it } from 'vitest'
import { isH264Video } from './video.js'

function box(type: string, ...data: Buffer[]): Buffer {
  const size = Buffer.alloc(4)
  size.writeUInt32BE(8 + data.reduce((sum, b) => sum + b.length, 0))
  return Buffer.concat([size, Buffer.from(type), ...data])
}

const file = box('ftyp', Buffer.from('isom0000'))
const payload = box('mdat', Buffer.from('data'))
const metadata = (codec: string) => {
  const stsd = box('stsd', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), box(codec, Buffer.alloc(78)))
  return ['stbl', 'minf', 'mdia', 'trak', 'moov'].reduce((child, type) => box(type, child), stsd)
}

it('reads H.264 sample descriptions before or after the media data', () => {
  expect(isH264Video(Buffer.concat([file, metadata('avc1'), payload]))).toBe(true)
  expect(isH264Video(Buffer.concat([file, payload, metadata('avc3')]))).toBe(true)
})

it('rejects audio-only containers, truncated boxes and embedded signatures outside a track', () => {
  expect(isH264Video(Buffer.concat([file, metadata('mp4a'), payload]))).toBe(false)
  expect(isH264Video(Buffer.concat([file, box('mdat', metadata('avc1'))]))).toBe(false)
  const clip = Buffer.concat([file, metadata('avc1'), payload])
  for (let end = 0; end < clip.length; end++) expect(isH264Video(clip.subarray(0, end))).toBe(false)
  clip.writeUInt32BE(1, file.length)
  expect(isH264Video(clip)).toBe(false)
})
