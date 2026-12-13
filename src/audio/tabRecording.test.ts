import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { canRecordTab, recordTab } from './tabRecording'
import { recordingError } from './recording'

class Track extends EventTarget {
  enabled = true
  readyState = 'live'
  stop = vi.fn(() => {
    this.readyState = 'ended'
  })
  getSettings = () => ({ displaySurface: 'browser' })
}

interface Processor {
  process(inputs: Float32Array[][]): boolean
}
let ProcessorClass: new () => Processor
let processor: Processor
let channel: MessageChannel
let audio: Track
let video: Track
const close = vi.fn(async () => {})
const picker = vi.fn()

// Run the actual worklet and send its transferable PCM blocks through a real port.
beforeAll(async () => {
  vi.stubGlobal(
    'AudioWorkletProcessor',
    class {
      port = channel.port2
    },
  )
  vi.stubGlobal(
    'registerProcessor',
    (_: string, ctor: typeof ProcessorClass) => {
      ProcessorClass = ctor
    },
  )
  await import('./tabRecording.worklet')
})

function sharedTab() {
  return {
    getTracks: () => [audio, video],
    getAudioTracks: () => [audio],
    getVideoTracks: () => [video],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  audio = new Track()
  video = new Track()
  channel = new MessageChannel()
  picker.mockResolvedValue(sharedTab())
  vi.stubGlobal('sampleRate', 24_000)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: picker } })
  vi.stubGlobal('MediaStream', class {})
  vi.stubGlobal(
    'AudioContext',
    class {
      sampleRate = 24_000
      audioWorklet = { addModule: async () => {} }
      resume = async () => {}
      close = close
      createMediaStreamSource = () => ({ connect() {}, disconnect() {} })
    },
  )
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      port = channel.port1
      connect() {
        processor = new ProcessorClass()
      }
      disconnect() {}
    },
  )
})

afterEach(() => {
  channel.port1.close()
  channel.port2.close()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('records opposite-phase stereo, preserves rests and flushes the final partial block into a mono WAV', async () => {
  const progress = vi.fn()
  const capture = await recordTab(new AbortController().signal, progress)
  expect(picker).toHaveBeenCalledWith(
    expect.objectContaining({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      video: { displaySurface: 'browser' },
    }),
  )
  expect(video.enabled).toBe(false)
  const silence = new Float32Array(1200)
  processor.process([[silence]])
  processor.process([
    [new Float32Array(12000).fill(0.5), new Float32Array(12000).fill(-0.5)],
  ])
  processor.process([[silence]])
  processor.process([[new Float32Array(12001).fill(-1)]])
  processor.process([[new Float32Array(100)]])
  capture.finish()
  capture.finish()
  const file = await capture.result
  expect(recordingError(file)).toBeNull()
  expect(file.type).toBe('audio/wav')
  const wav = new DataView(await file.arrayBuffer())
  expect(wav.getUint32(4, true)).toBe(file.size - 8)
  expect(wav.getUint16(20, true)).toBe(1)
  expect(wav.getUint16(22, true)).toBe(1)
  expect(wav.getUint32(24, true)).toBe(24000)
  expect(wav.getUint16(34, true)).toBe(16)
  expect(wav.getUint32(40, true)).toBe(25201 * 2)
  expect(wav.getInt16(44, true)).toBe(16384)
  expect(wav.getInt16(44 + 12000 * 2, true)).toBe(0)
  expect(wav.getInt16(file.size - 2, true)).toBe(-32768)
  expect(progress).toHaveBeenCalledWith({ seconds: 0.1, peak: 0.5 })
  expect(audio.stop).toHaveBeenCalledOnce()
  expect(video.stop).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
})

it('keeps partial blocks across pauses but excludes audio played while paused', async () => {
  const capture = await recordTab(new AbortController().signal, vi.fn())
  const pause = async (value: boolean) => {
    const received = new Promise<void>((resolve) =>
      channel.port2.addEventListener('message', () => resolve(), {
        once: true,
      }),
    )
    capture.setPaused(value)
    await received
  }
  processor.process([[new Float32Array(12001).fill(0.5)]])
  await pause(true)
  processor.process([[new Float32Array(24000).fill(-1)]])
  await pause(false)
  processor.process([[new Float32Array(12000).fill(0.25)]])
  capture.finish()
  const wav = new DataView(await (await capture.result).arrayBuffer())
  expect(wav.byteLength).toBe(44 + 24001 * 2)
  expect(wav.getInt16(44 + 12001 * 2, true)).toBe(8192)
})

it('rejects immediately on cancel and releases a tab granted later', async () => {
  const controller = new AbortController()
  let grant!: () => void
  picker.mockReturnValueOnce(
    new Promise((resolve) => {
      grant = () => resolve(sharedTab())
    }),
  )
  const start = recordTab(controller.signal, vi.fn())
  expect(picker).toHaveBeenCalledOnce()
  controller.abort()
  await expect(start).rejects.toMatchObject({ name: 'AbortError' })
  expect(close).toHaveBeenCalledOnce()
  grant()
  await Promise.resolve()
  expect(audio.stop).toHaveBeenCalledOnce()
  expect(video.stop).toHaveBeenCalledOnce()
})

it('rejects screen shares and tabs with no audio, releasing both', async () => {
  video.getSettings = () => ({ displaySurface: 'monitor' })
  await expect(
    recordTab(new AbortController().signal, vi.fn()),
  ).rejects.toThrow(/browser tab/)
  expect(audio.stop).toHaveBeenCalledOnce()
  video = new Track()
  picker.mockResolvedValueOnce({
    ...sharedTab(),
    getAudioTracks: () => [],
    getTracks: () => [video],
  })
  await expect(
    recordTab(new AbortController().signal, vi.fn()),
  ).rejects.toThrow(/Share tab audio/)
  expect(video.stop).toHaveBeenCalledOnce()
})

it.each([
  [0, /silent/],
  [0.25, /too short/],
] as const)(
  'checks for usable sound when sharing ends (level %s)',
  async (level, reason) => {
    const capture = await recordTab(new AbortController().signal, vi.fn())
    processor.process([[new Float32Array(10000).fill(level)]])
    video.dispatchEvent(new Event('ended'))
    await expect(capture.result).rejects.toThrow(reason)
    expect(audio.stop).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  },
)

it('aborts an active recording without returning a file', async () => {
  const controller = new AbortController()
  const capture = await recordTab(controller.signal, vi.fn())
  controller.abort()
  await expect(capture.result).rejects.toMatchObject({ name: 'AbortError' })
  expect(audio.stop).toHaveBeenCalledOnce()
  expect(video.stop).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
})

it('finishes at the ten-minute deadline even if the audio clock stalls', async () => {
  vi.useFakeTimers()
  const capture = await recordTab(new AbortController().signal, vi.fn())
  processor.process([[new Float32Array(24000).fill(0.25)]])
  vi.advanceTimersByTime(600_000)
  expect((await capture.result).size).toBe(44 + 48000)
  expect(audio.stop).toHaveBeenCalledOnce()
})

it('requires a secure browser with the tab picker', () => {
  expect(canRecordTab()).toBe(true)
  vi.stubGlobal('isSecureContext', false)
  expect(canRecordTab()).toBe(false)
})
