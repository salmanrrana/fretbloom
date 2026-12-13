import { useEffect, useRef, useState } from 'react'
import { canRecordTab, recordTab } from '../audio/tabRecording'

interface Props {
  videoId: string | null
  invalidLink: boolean
  music: boolean
  active: boolean
  setActive: (active: boolean) => void
  onRecording: (file: File) => void
}

export function TabRecorder({
  videoId,
  invalidLink,
  music,
  active,
  setActive,
  onRecording,
}: Props) {
  const request = useRef<AbortController | null>(null)
  const [recorder, setRecorder] =
    useState<Awaited<ReturnType<typeof recordTab>>>()
  const [paused, setPaused] = useState(false)
  const [error, setError] = useState('')
  const [seconds, setSeconds] = useState(0)
  const [peaks, setPeaks] = useState<number[]>([])
  const [lastSound, setLastSound] = useState<number | null>(null)
  const latest = useRef(onRecording)
  latest.current = onRecording
  useEffect(() => () => request.current?.abort(), [])

  function cancel() {
    request.current?.abort()
    request.current = null
    setActive(false)
    setRecorder(undefined)
    setPaused(false)
  }

  async function start() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setError('')
    setActive(true)
    setLastSound(null)
    setPeaks([])
    setSeconds(0)
    try {
      const capture = await recordTab(controller.signal, (progress) => {
        if (controller.signal.aborted) return
        setSeconds(Math.floor(progress.seconds))
        setPeaks((previous) => [...previous.slice(-71), progress.peak])
        if (progress.peak >= 0.001) setLastSound(Math.floor(progress.seconds))
      })
      if (!controller.signal.aborted) setRecorder(capture)
      const file = await capture.result
      if (!controller.signal.aborted) latest.current(file)
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof DOMException && reason.name === 'NotAllowedError'
            ? 'No tab shared. Try again and choose a browser tab with audio enabled.'
            : reason instanceof Error
              ? reason.message
              : 'Could not record that tab. Try sharing it again with audio enabled.',
        )
    } finally {
      if (request.current === controller) cancel()
    }
  }

  if (!canRecordTab())
    return (
      <p className="recording-help">
        Tab audio is unavailable here. Upload a file, or open Fretbloom in
        desktop Chrome or Edge to record a tab.
      </p>
    )
  return (
    <section className="tab-recorder" aria-label="Record a song from a tab">
      {!active ? (
        <>
          {videoId && (
            <a
              href={`https://${music ? 'music' : 'www'}.youtube.com/watch?v=${videoId}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open song on YouTube{music ? ' Music' : ''} ↗
            </a>
          )}
          <p>
            {videoId
              ? 'Pause the song at the start, after any ads. '
              : 'Open the song in another tab. '}
            Choose that tab with <strong>Share tab audio</strong> on. Play the
            song once at normal speed, then stop sharing to find chords.
          </p>
          <button
            type="button"
            className="quiet-btn"
            disabled={invalidLink}
            onClick={() => void start()}
          >
            Record tab audio
          </button>
        </>
      ) : (
        <>
          <div className="capture-readout">
            <strong role="status">
              {!recorder
                ? 'Choose the music tab'
                : paused
                  ? 'Recording paused'
                  : lastSound === null
                    ? 'Waiting for sound'
                    : seconds - lastSound > 4
                      ? 'No sound coming through'
                      : 'Recording tab audio'}
            </strong>
            <span>
              {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}{' '}
              / 10:00
            </span>
          </div>
          <svg
            viewBox="0 0 360 44"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {peaks.map((peak, i) => {
              const height = Math.max(1, Math.min(21, Math.sqrt(peak) * 23))
              const x = (72 - peaks.length + i) * 5 + 2
              return (
                <line key={i} x1={x} x2={x} y1={22 - height} y2={22 + height} />
              )
            })}
          </svg>
          <p>
            {paused
              ? 'Pause the player too. Resume recording before restarting the song. Sharing ends after 10 minutes, including pauses.'
              : recorder
                ? 'Play the song in the shared tab. Finish here or stop sharing when the song ends. The recording goes to the analyzer automatically.'
                : 'Choose a browser tab and enable audio sharing. Only audio is recorded.'}
          </p>
          <div className="capture-buttons">
            {recorder && (
              <>
                <button
                  type="button"
                  className="play-btn"
                  onClick={recorder.finish}
                >
                  Finish &amp; find chords
                </button>
                <button
                  type="button"
                  className="quiet-btn"
                  onClick={() => {
                    recorder.setPaused(!paused)
                    setPaused(!paused)
                  }}
                >
                  {paused ? 'Resume recording' : 'Pause recording'}
                </button>
              </>
            )}
            <button type="button" className="quiet-btn" onClick={cancel}>
              Cancel recording
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="songbook-warn">
          {error}
        </p>
      )}
    </section>
  )
}
