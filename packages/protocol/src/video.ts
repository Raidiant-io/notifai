/** A bounded MP4 format check shared by local-file intake and upload finalization.
 * Walk only declared box boundaries. Never scan compressed data for a signature. */
export function isH264Video(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
  let budget = 8192
  function boxes(start: number, end: number, visit: (type: string, data: number, limit: number) => void): boolean {
    while (start < end) {
      if (--budget < 0 || end - start < 8) return false
      let length = view.getUint32(start)
      let header = 8
      if (length === 1) {
        if (end - start < 16 || view.getUint32(start + 8) !== 0) return false
        length = view.getUint32(start + 12)
        header = 16
      } else if (length === 0) length = end - start
      if (length < header || length > end - start) return false
      visit(tag(start + 4), start + header, start + length)
      start += length
    }
    return true
  }
  function contains(start: number, end: number, path: string[]): boolean {
    let found = false
    return boxes(start, end, (type, data, limit) => {
      if (type !== path[0]) return
      if (path.length > 1) {
        found ||= contains(data, limit, path.slice(1))
      } else if (limit - data >= 8 && view.getUint32(data + 4) > 0) {
        let avc = false
        const complete = boxes(data + 8, limit, (codec, sample, tail) => {
          if ((codec === 'avc1' || codec === 'avc3') && tail - sample >= 78) avc = true
        })
        found ||= complete && avc
      }
    }) && found
  }
  let fileType = false
  let payload = false
  let video = false
  const valid = boxes(0, bytes.byteLength, (type, data, end) => {
    if (type === 'ftyp' && end - data >= 8 && data <= 16) fileType = true
    if (type === 'mdat' && end > data) payload = true
    if (type === 'moov') video ||= contains(data, end, ['trak', 'mdia', 'minf', 'stbl', 'stsd'])
  })
  return valid && fileType && payload && video
}
