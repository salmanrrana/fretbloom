import { MAX_SOURCE_BYTES } from './analysisV1'
import workletUrl from './tabRecording.worklet.ts?worker&url'

const RATE = 24_000
const HEADER_BYTES = 44
const MAX_FRAMES = Math.min(
  600 * RATE,
  Math.floor((MAX_SOURCE_BYTES - HEADER_BYTES) / 2),
)

export function canRecordTab(): boolean {
  return (
    globalThis.isSecureContext === true &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
    typeof AudioContext !== 'undefined' &&
    typeof AudioWorkletNode !== 'undefined'
  )
}

function wavFile(pcm: DataView<ArrayBuffer>, start: number, end: number) {
  if (end === 0)
    throw new Error(
      'The tab was silent. Play the music and check that the player is unmuted.',
    )
  if (end - start < RATE)
    throw new Error('Recording too short. Record at least one second of music.')

  const data = new Uint8Array(pcm.buffer, start * 2, (end - start) * 2)
  const header = new DataView(new ArrayBuffer(HEADER_BYTES))
  header.setUint32(0, 0x52494646) // RIFF
  header.setUint32(4, 36 + data.byteLength, true)
  header.setUint32(8, 0x57415645) // WAVE
  header.setUint32(12, 0x666d7420) // fmt
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true) // PCM
  header.setUint16(22, 1, true) // mono
  header.setUint32(24, RATE, true)
  header.setUint32(28, RATE * 2, true)
  header.setUint16(32, 2, true)
  header.setUint16(34, 16, true)
  header.setUint32(36, 0x64617461) // data
  header.setUint32(40, data.byteLength, true)
  return new File([header, data], 'Tab recording.wav', { type: 'audio/wav' })
}

/** Call directly from a click so the picker and AudioContext have user activation. */
export async function recordTab(
  signal: AbortSignal,
  onProgress: (progress: { seconds: number; peak: number }) => void,
): Promise<{
  finish: () => void
  setPaused: (paused: boolean) => void
  result: Promise<File>
}> {
  signal.throwIfAborted()
  if (!canRecordTab())
    throw new Error(
      'Tab recording needs a secure connection and a supported desktop browser such as Chrome or Edge.',
    )

  const context = new AudioContext({ sampleRate: RATE })
  if (context.sampleRate !== RATE) {
    void context.close().catch(() => {})
    throw new Error('This browser cannot record tab audio at 24 kHz.')
  }
  const lifetime = new AbortController()
  const options = { signal: lifetime.signal }
  let source: MediaStreamAudioSourceNode | undefined
  let node: AudioWorkletNode | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let finish = () =>
    lifetime.abort(
      new Error(
        'Sharing ended before recording started. Choose the tab again.',
      ),
    )

  // The browser owns the picker. Cancel immediately and stop any late grant.
  const interrupted = new Promise<never>((_, reject) => {
    lifetime.signal.addEventListener('abort', () =>
      reject(lifetime.signal.reason),
    )
    signal.addEventListener(
      'abort',
      () => lifetime.abort(signal.reason),
      options,
    )
  })
  function release() {
    clearTimeout(timer)
    lifetime.abort()
    source?.disconnect()
    if (node) {
      node.port.onmessage = null
      node.port.close()
      node.disconnect()
    }
    void context.close().catch(() => {})
  }

  async function pickTab() {
    const constraints = {
      video: { displaySurface: 'browser' },
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      systemAudio: 'exclude',
      monitorTypeSurfaces: 'exclude',
      surfaceSwitching: 'exclude',
    }
    const stream = await navigator.mediaDevices.getDisplayMedia(constraints)
    const tracks = stream.getTracks()
    const stop = () => tracks.forEach((track) => track.stop())
    if (lifetime.signal.aborted) {
      stop()
      throw lifetime.signal.reason
    }
    lifetime.signal.addEventListener('abort', stop)
    const [video] = stream.getVideoTracks()
    const surface = video?.getSettings().displaySurface
    if (!video || (surface && surface !== 'browser'))
      throw new Error('Choose a browser tab instead of a window or screen.')
    // Keep the share alive for audio and the browser's Stop sharing control.
    video.enabled = false
    const [audio] = stream.getAudioTracks()
    if (!audio || audio.readyState !== 'live')
      throw new Error(
        'No audio was shared. Choose the music tab and turn on “Share tab audio”.',
      )
    for (const track of tracks) {
      track.addEventListener('ended', () => finish(), options)
      if (track.readyState === 'ended') finish()
    }
    return { audio, stop }
  }

  try {
    const [{ audio, stop }] = await Promise.race([
      Promise.all([
        pickTab(),
        context.resume(),
        context.audioWorklet.addModule(workletUrl),
      ]),
      interrupted,
    ])
    signal.throwIfAborted()
    const recorder = new AudioWorkletNode(context, 'fretbloom-tab-recorder', {
      channelCount: 2,
      channelCountMode: 'clamped-max',
      outputChannelCount: [1],
    })
    node = recorder
    source = context.createMediaStreamSource(new MediaStream([audio]))
    const pcm = new DataView(new ArrayBuffer(MAX_FRAMES * 2))
    let frames = 0
    let start = MAX_FRAMES
    let end = 0
    const recording = new Promise<void>((resolve, reject) => {
      let stopping = false
      finish = () => {
        if (stopping || lifetime.signal.aborted) return
        stopping = true
        clearTimeout(timer)
        lifetime.signal.removeEventListener('abort', stop)
        stop()
        // Drain the partial block, with a fallback if the context was suspended.
        timer = setTimeout(resolve, 1000)
        recorder.port.postMessage('finish')
      }
      recorder.onprocessorerror = () =>
        reject(
          new Error(
            'Tab recording was interrupted. Try sharing the tab again.',
          ),
        )
      recorder.port.onmessage = ({
        data,
      }: MessageEvent<Float32Array | null>) => {
        if (data === null) return resolve()
        let peak = 0
        for (let i = 0; i < data.length && frames < MAX_FRAMES; i++, frames++) {
          const sample = Math.max(-1, Math.min(1, data[i]))
          const level = Math.abs(sample)
          peak = Math.max(peak, level)
          // Track only the outer edges, preserving rests and quiet passages.
          if (level >= 0.001) {
            start = Math.min(start, frames)
            end = frames + 1
          }
          pcm.setInt16(
            frames * 2,
            Math.round(sample * (sample < 0 ? 32768 : 32767)),
            true,
          )
        }
        onProgress({ seconds: frames / RATE, peak })
        if (frames === MAX_FRAMES) resolve()
      }
    })
    source.connect(recorder)
    recorder.connect(context.destination)
    timer = setTimeout(finish, (MAX_FRAMES / RATE) * 1000)
    const result = Promise.race([recording, interrupted])
      .then(() => wavFile(pcm, start, end))
      .finally(release)
    return {
      finish,
      setPaused(value) {
        recorder.port.postMessage(value ? 'pause' : 'resume')
      },
      result,
    }
  } catch (error) {
    release()
    throw error
  }
}
