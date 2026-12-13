import { songChords, type SpectrumRequest } from './chordRecognition'

// The canonical playback file is mono 24 kHz PCM16 with a 44-byte header.
// Only the low and middle registers (C1–B5) are needed here.
self.onmessage = async ({ data }: MessageEvent<SpectrumRequest>) => {
  const { audio, features, referenceHz, spelling, pattern } = data
  const { frames, hopSeconds, duration } = features
  const wav = new DataView(await audio.arrayBuffer())
  if (
    wav.byteLength < 44 ||
    wav.getUint32(24, true) !== 24000 ||
    wav.getUint16(22, true) !== 1 ||
    wav.getUint16(34, true) !== 16 ||
    wav.getUint32(40, true) !== wav.byteLength - 44
  ) {
    self.postMessage([])
    return
  }
  const pcm = new Float32Array(Math.floor((wav.byteLength - 44) / 24))
  for (let i = 0; i < pcm.length; i++) {
    let sum = 0
    for (let j = 0; j < 12; j++) sum += wav.getInt16(44 + 24 * i + 2 * j, true)
    pcm[i] = sum / 12
  }
  // Goertzel filters at each semitone, with one extra bin on either side.
  const bass = new Float32Array(frames.length * 12)
  const bins = new Float64Array(pattern ? 62 : 50)
  const coefficients = bins.map(
    (_, i) =>
      2 *
      Math.cos((2 * Math.PI * referenceHz * 2 ** ((i + 23 - 69) / 12)) / 2000),
  )
  const size = pattern ? 1000 : 800
  const hann = new Float32Array(size).map(
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size),
  )
  const segment = new Float32Array(hann.length)
  for (const [index, frame] of frames.entries()) {
    if (frame.midi !== null) continue
    const start = Math.round(frame.time * 2000) - hann.length / 2
    for (let i = 0; i < segment.length; i++)
      segment[i] = hann[i] * (pcm[start + i] ?? 0)
    for (let i = 0; i < coefficients.length; i++) {
      let a = 0,
        b = 0
      const coefficient = coefficients[i]
      for (let j = 0; j < segment.length; j++) {
        const next = segment[j] + coefficient * a - b
        b = a
        a = next
      }
      bins[i] = Math.sqrt(Math.max(0, a * a + b * b - coefficient * a * b))
    }
    // Subtract neighboring energy to favor tonal peaks over drums and noise.
    const peaks = new Array<number>(12).fill(0)
    const low = bass.subarray(index * 12, index * 12 + 12)
    for (let i = 1; i < bins.length - 1; i++) {
      const band = pattern && i <= 24 ? low : peaks
      band[(i - 1) % 12] += Math.max(
        0,
        bins[i] - (bins[i - 1] + bins[i + 1]) / 2,
      )
    }
    const norm = Math.hypot(...peaks)
    if (pattern) {
      // Give the bass and upper register equal weight regardless of mix level.
      const bassNorm = Math.hypot(...low) || 1
      for (let i = 0; i < 12; i++) low[i] /= bassNorm
      const originalWeight = pattern.alternating ? 1.5 : 0.5
      frame.chroma = peaks.map(
        (peak, i) =>
          0.7 * (low[i] + peak / (norm || 1)) +
          frame.chroma[i] * originalWeight,
      )
    } else if (norm)
      frame.chroma = peaks.map((peak, i) => peak / norm + frame.chroma[i] * 0.5)
  }
  self.postMessage(
    songChords(
      frames,
      hopSeconds,
      duration,
      spelling,
      pattern ? { ...pattern, bass } : undefined,
    ),
  )
}
