import { useCallback, useEffect, useState } from 'react'
import type { useSongPlayback } from './useSongPlayback'

type Playback = ReturnType<typeof useSongPlayback>

function timestamp(time: number) {
  return `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`
}

/**
 * The embedded video, or the in-page song audio when the video won't play.
 * Stays mounted while the song is open: the shared clock reads from it.
 */
export function SongVideo({
  videoId,
  title,
  playback,
}: {
  videoId: string | null
  title: string
  playback: Playback
}) {
  const { useAudio } = playback
  const audioRef = playback.audioRef
  const attachAudio = useCallback(
    (element: HTMLAudioElement | null) => {
      audioRef.current = element
      if (!element) return
      return () => {
        element.pause()
        audioRef.current = null
        // StrictMode reattaches the same node immediately after a cleanup.
        queueMicrotask(() => {
          if (audioRef.current !== element) {
            element.removeAttribute('src')
            element.load()
          }
        })
      }
    },
    [audioRef],
  )
  return (
    <section className="song-playback" aria-label="Song playback">
      {videoId && (
        <div className="video-frame" hidden={useAudio}>
          <iframe
            ref={playback.iframeRef}
            src={`https://www.youtube-nocookie.com/embed/${videoId}?enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}&playsinline=1&rel=0`}
            title={`${title} video`}
            referrerPolicy="strict-origin-when-cross-origin"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>
      )}
      {useAudio && (
        <div className="song-audio-status">
          <strong>Play along with the song audio</strong>
          <p>
            {playback.videoProblem === 'blocked'
              ? 'YouTube won’t play this video inside other sites, so its audio plays here with your chords and lyrics.'
              : playback.videoProblem === 'silent'
                ? 'The video player didn’t start, so the song audio plays here with your chords and lyrics.'
                : 'The song audio plays here with your chords and lyrics.'}
          </p>
          {playback.videoProblem === 'silent' && playback.videoReady && (
            <button className="quiet-btn" onClick={playback.showVideo}>
              The video is ready now — show it
            </button>
          )}
          {!playback.ready && !playback.audioError && (
            <p role="status">Preparing song playback…</p>
          )}
          {playback.audioError && (
            <>
              <p role="alert">{playback.audioError}</p>
              {playback.canRetryAudio && (
                <button className="quiet-btn" onClick={playback.retryAudio}>
                  Retry song playback
                </button>
              )}
            </>
          )}
        </div>
      )}
      {playback.audioUrl && (
        <audio
          ref={attachAudio}
          src={playback.audioUrl}
          preload="auto"
          onLoadedMetadata={playback.restoreAudioPosition}
          onCanPlay={() => playback.setAudioReady(true)}
          onPlay={() => playback.setPlaying(true)}
          onPause={() => playback.setPlaying(false)}
          onEnded={() => playback.setPlaying(false)}
          onError={() =>
            playback.setAudioError(
              'The song audio could not play. Try loading it again.',
            )
          }
        />
      )}
      <div className="song-playback-links">
        {!useAudio && (
          <button onClick={playback.chooseAudio}>
            Video won’t play? Use song audio
          </button>
        )}
        {videoId && (
          <a
            href={`https://www.youtube.com/watch?v=${videoId}`}
            target="_blank"
            rel="noopener"
          >
            Watch on YouTube
          </a>
        )}
      </div>
    </section>
  )
}

/** Play, rewind, seek and speed for whichever source is playing. */
export function SongTransport({
  duration,
  playback,
  position,
}: {
  duration: number
  playback: Playback
  /** Shared clock position, sampled by the player. */
  position: number
}) {
  const { clock, useAudio } = playback
  const [speed, setSpeed] = useState('1')
  useEffect(() => {
    setSpeed('1')
  }, [useAudio])
  // Step-aligned on purpose: the browser snaps a range's value to its step,
  // and a controlled value that differs from the snapped DOM value makes
  // React treat the native change event as a user edit and seek back to the
  // old position. The end of the range must be on the grid too.
  const sliderMax = Math.max(1, Math.round(duration * 10) / 10)
  const sliderValue = Math.min(Math.round(position * 10) / 10, sliderMax)

  return (
    <div className="song-transport">
      {playback.hasGuitar && (
        <label>
          Hear:{' '}
          <select
            aria-label="Hear"
            disabled={!playback.ready}
            value={playback.hearGuitar ? 'guitar' : 'original'}
            onChange={(event) =>
              playback.switchAudio(event.target.value === 'guitar')
            }
          >
            <option value="original">Original song</option>
            <option value="guitar">Isolated guitar</option>
          </select>
        </label>
      )}
      <button
        className="play-btn"
        disabled={!playback.ready}
        onClick={() => (clock.playing ? clock.pause() : clock.play())}
      >
        {clock.playing ? 'Pause song' : 'Play song'}
      </button>
      <button
        className="quiet-btn"
        disabled={!playback.ready}
        onClick={() => clock.seek(Math.max(0, position - 10))}
      >
        Back 10s
      </button>
      <div className="song-seek">
        <span>{timestamp(position)}</span>
        <input
          type="range"
          aria-label="Song position"
          min={0}
          max={sliderMax}
          step={0.1}
          value={sliderValue}
          disabled={!playback.ready || !duration}
          onChange={(event) => clock.seek(Number(event.target.value))}
        />
        <span>{timestamp(duration)}</span>
      </div>
      <label className="song-speed">
        <span>Speed</span>
        <select
          aria-label="Playback speed"
          value={speed}
          disabled={!playback.ready}
          onChange={(event) => {
            setSpeed(event.target.value)
            clock.setRate(Number(event.target.value))
          }}
        >
          <option value="0.5">0.5×</option>
          <option value="0.75">0.75×</option>
          <option value="1">1×</option>
          <option value="1.25">1.25×</option>
        </select>
      </label>
    </div>
  )
}
