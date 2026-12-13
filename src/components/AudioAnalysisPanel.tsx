import {
  analyzedSourceLabel,
  type Focus,
  type Job,
  type ResultEnvelope,
} from '../audio/songJob'
import { supportsAutomaticAlignment } from '../audio/analysisCompatibility'
import { useEffect, useRef, useState } from 'react'
import {
  analyzeUploadedAudio,
  getAnalysisCapabilities,
  analyzeYouTubeAudio,
} from '../audio/analysisClient'
import {
  DEFAULT_OPTIONS,
  MODES,
  parseOptions,
  type AnalysisOptions,
  type NoteEvent,
} from '../audio/analysisV1'
import { simplifyFragmentedChords } from '../audio/chordRecognition'
import { RECORDING_TYPES, recordingError } from '../audio/recording'
import { alignRichAnalysis } from '../audio/analysisAdapter'
import { analysisSequenceKey, type SavedAudioAnalysis } from '../data/songbook'
import type { ParsedStep } from '../data/tabParser'
import type { VideoClock } from './useYouTubeClock'

export interface AudioAnalysisProps {
  videoId: string | null
  steps: ParsedStep[]
  saved?: SavedAudioAnalysis
  initialFile?: File
  position: number
  clock: VideoClock
  syncSource: 'manual' | 'automatic' | null
  playbackReady?: boolean
  onEdit: () => void
  onSetTiming?: () => void
  onBusy: (busy: boolean) => void
  onResult: (
    saved: SavedAudioAnalysis,
    envelope: ResultEnvelope,
    audio: Blob,
    guitarAudio?: Blob,
  ) => void
}
type Status =
  | { kind: 'idle' | 'ready' | 'canceled' }
  | { kind: 'busy'; job: Job | null }
  | { kind: 'error'; message: string }
const stages: Record<Job['status'], string> = {
  awaiting_upload: 'Uploading your recording',
  queued: 'Waiting for a turn',
  fetching: 'Getting audio from YouTube',
  decoding: 'Preparing the recording',
  separating: 'Isolating the guitar',
  analyzing: 'Finding chords',
  succeeded: 'Loading your chart and playback',
  failed: 'Analysis failed',
  canceled: 'Analysis canceled',
}

function timestamp(t: number) {
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`
}

/** Server analysis belongs to the song's real playback clock, never to a shape guess. */
export function AudioAnalysisPanel(props: AudioAnalysisProps) {
  // null while loading; 'unknown' when the check failed, so analyze() checks again.
  const [capability, setCapability] = useState<
    | Awaited<ReturnType<typeof getAnalysisCapabilities>>['separation']
    | 'unknown'
    | null
  >(null)
  // Guitar is the default for new analyses; a saved analysis keeps its own focus.
  const [focus, setFocus] = useState<Focus>(
    !props.saved || props.saved.analyzedAudio?.kind === 'guitar_stem'
      ? 'guitar'
      : 'full_mix',
  )
  useEffect(() => {
    const controller = new AbortController()
    void getAnalysisCapabilities(
      AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    )
      .then((c) => {
        if (controller.signal.aborted) return
        setCapability(c.separation)
        if (!latest.current.saved)
          setFocus(c.separation.available ? 'guitar' : 'full_mix')
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setCapability('unknown')
        if (!latest.current.saved) setFocus('full_mix')
      })
    return () => controller.abort()
  }, [])
  const [options, setOptions] = useState<AnalysisOptions>(
    props.saved?.analysis.options ?? DEFAULT_OPTIONS,
  )
  const [status, setStatus] = useState<Status>({
    kind: props.saved ? 'ready' : 'idle',
  })
  const [openNotes, setOpenNotes] = useState<string[]>([])
  const [showDetails, setShowDetails] = useState(false)
  const [current, setCurrent] = useState(props.saved)
  const [attempt, setAttempt] = useState(0)
  const [fileError, setFileError] = useState<string | null>(null)
  const [file, setFile] = useState(props.initialFile)
  const request = useRef<AbortController | null>(null)
  const latest = useRef(props)
  latest.current = props
  const sourceKey = props.videoId ?? 'upload'
  const sequenceKey = analysisSequenceKey(props.steps)
  useEffect(() => {
    // Wait for the capability check so a new analysis starts with the right focus.
    if (!capability) return
    // A result already on the song is evidence; opening it must not force a write.
    if (
      attempt === 0 &&
      !file &&
      (latest.current.saved || !latest.current.videoId)
    )
      return
    const controller = new AbortController()
    request.current = controller
    setStatus({ kind: 'busy', job: null })
    latest.current.onBusy(true)
    const timer = window.setTimeout(() => {
      if (controller.signal.aborted) return
      const client = {
        signal: controller.signal,
        focus,
        onStatus: (job: Job) => {
          if (!controller.signal.aborted) setStatus({ kind: 'busy', job })
        },
      }
      const run = file
        ? analyzeUploadedAudio(file, options, client)
        : latest.current.videoId
          ? analyzeYouTubeAudio(latest.current.videoId, options, client)
          : Promise.reject(new Error('Choose a recording to analyze.'))
      void run
        .then(async ({ result, features, audio, guitarAudio }) => {
          if (controller.signal.aborted) return
          const steps = latest.current.steps
          const alignment = alignRichAnalysis(result, features, steps)
          const progression = await simplifyFragmentedChords(
            result.analysis,
            features,
            guitarAudio ?? audio,
            controller.signal,
          )
          if (controller.signal.aborted) return
          const saved: SavedAudioAnalysis = {
            schemaVersion: 1,
            source: result.source,
            pcmSha256: result.pcmSha256,
            analyzedAudio: result.analyzedAudio,
            analysis: result.analysis,
            progression,
            sequenceKey: analysisSequenceKey(steps),
            alignment: {
              times: alignment.reliable ? alignment.times : null,
              endTime: alignment.reliable ? alignment.endTime : null,
              transpose: steps.length ? alignment.transpose : 0,
              reason: steps.length ? alignment.reason : null,
            },
          }
          setCurrent(saved)
          setStatus({ kind: 'ready' })
          latest.current.onResult(saved, result, audio, guitarAudio)
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted)
            setStatus({
              kind: 'error',
              message:
                error instanceof TypeError
                  ? 'Connection lost. Check your internet connection and try again.'
                  : error instanceof Error
                    ? error.message
                    : 'Analysis failed. Try again with a different recording.',
            })
        })
        .finally(() => {
          if (request.current === controller) latest.current.onBusy(false)
        })
    }, 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
      latest.current.onBusy(false)
    }
    // Options are applied on explicit Analyze; writes from onResult cannot restart this job.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey, file, attempt, capability])

  const busy = status.kind === 'busy'
  const analysis = current?.analysis
  const now =
    props.playbackReady === false
      ? undefined
      : analysis?.harmony.find(
          (e) => e.start <= props.position && props.position < e.end,
        )
  const stale =
    current &&
    (current.sequenceKey !== sequenceKey ||
      !supportsAutomaticAlignment(current.analysis.engineVersion))
  const notes = (label: string, stream: NoteEvent[]) => (
    <details
      className="analysis-stream"
      onToggle={(event) => {
        const open = event.currentTarget.open
        setOpenNotes((current) =>
          open ? [...current, label] : current.filter((item) => item !== label),
        )
      }}
    >
      <summary>
        {label} · {stream.length} estimates
      </summary>
      {openNotes.includes(label) &&
        (stream.length ? (
          <ol>
            {stream.map((n, i) => (
              <li key={i}>
                <button onClick={() => props.clock.seek(n.start)}>
                  {timestamp(n.start)}–{timestamp(n.end)} · {n.name} ·{' '}
                  {n.cents.toFixed(1)} cents · {n.evidence.level} evidence
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p>No supported notes in this stream.</p>
        ))}
    </details>
  )
  return (
    <section
      className="recording-panel audio-analysis"
      aria-label="Full audio analysis"
    >
      <h3>{busy ? 'Transcribing your song' : 'Audio analysis'}</h3>
      {busy ? (
        <>
          <p role="status">
            {status.job
              ? stages[status.job.status]
              : 'Connecting to analysis service'}
            {status.job?.progress.fraction != null
              ? ` · ${Math.round(status.job.progress.fraction * 100)}%`
              : ''}
          </p>
          <progress
            aria-label="Analysis stage progress"
            max={1}
            value={status.job?.progress.fraction ?? undefined}
          />
          <button
            className="quiet-btn"
            onClick={() => {
              request.current?.abort()
              props.onBusy(false)
              setStatus({ kind: 'canceled' })
            }}
          >
            Cancel analysis
          </button>
        </>
      ) : (
        <button
          className="quiet-btn"
          disabled={!capability || (!props.videoId && !file)}
          onClick={() => setAttempt((a) => a + 1)}
        >
          {analysis
            ? 'Analyze recording again'
            : status.kind === 'error'
              ? 'Try again'
              : 'Analyze recording'}
        </button>
      )}
      {status.kind === 'error' && (
        <p role="alert" className="songbook-warn">
          {status.message}
          {props.videoId && (
            <button className="quiet-btn" onClick={props.onEdit}>
              Change link or upload a file
            </button>
          )}
          {props.videoId && (
            <a
              className="listen-fallback"
              href={`/listen?video=${encodeURIComponent(props.videoId)}`}
            >
              Or share the playing tab’s audio in Listen
            </a>
          )}
          {focus === 'guitar' && (
            <button
              className="quiet-btn"
              onClick={() => {
                setFocus('full_mix')
                setAttempt((a) => a + 1)
              }}
            >
              Analyze full mix instead
            </button>
          )}
        </p>
      )}
      {status.kind === 'canceled' && <p role="status">Analysis canceled.</p>}
      {!busy && (
        <>
          {!props.videoId && (
            <label className="analysis-upload">
              {current ? 'Reattach or replace recording' : 'Choose recording'}
              <input
                type="file"
                accept={RECORDING_TYPES}
                aria-label="Recording file"
                onChange={(event) => {
                  const next = event.target.files?.[0]
                  if (next) {
                    const error = recordingError(next)
                    setFileError(error)
                    if (error) {
                      event.target.value = ''
                      return
                    }
                    request.current?.abort()
                    setFile(next)
                    setAttempt((a) => a + 1)
                  }
                  event.target.value = ''
                }}
              />
            </label>
          )}
          {fileError && (
            <p role="alert" className="songbook-warn">
              {fileError}
            </p>
          )}
          {!props.videoId && !file && !props.playbackReady && (
            <p className="recording-help">
              Audio is temporary. Choose the same recording to restore playback
              and timing.
            </p>
          )}
          <details className="analysis-settings">
            <summary>Analysis settings</summary>
            <label>
              <input
                type="checkbox"
                checked={focus === 'guitar'}
                disabled={
                  busy || (capability !== 'unknown' && !capability?.available)
                }
                onChange={(event) =>
                  setFocus(event.target.checked ? 'guitar' : 'full_mix')
                }
              />
              Focus on guitar
            </label>
            <p className="recording-help">
              {capability === 'unknown'
                ? 'Guitar separation will be checked again when you analyze.'
                : !capability?.available
                  ? 'Guitar separation is unavailable here. Use the full mix.'
                  : 'Separating guitar takes a few minutes and can miss quieter parts.'}
            </p>
            <div className="analysis-options">
              <label>
                Voices
                <select
                  aria-label="Analysis mode"
                  disabled={busy}
                  value={options.mode}
                  onChange={(e) =>
                    setOptions(
                      parseOptions({ ...options, mode: e.target.value }),
                    )
                  }
                >
                  {MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {mode === 'auto'
                        ? 'Automatic'
                        : mode === 'monophonic'
                          ? 'Single voice'
                          : 'Multiple voices'}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                A4 reference (Hz)
                <input
                  aria-label="Concert A reference"
                  type="number"
                  min={432}
                  max={446}
                  step={0.1}
                  disabled={busy}
                  value={options.concertAHz}
                  onChange={(e) => {
                    const hz = e.target.valueAsNumber
                    if (Number.isFinite(hz) && hz >= 432 && hz <= 446)
                      setOptions({ ...options, concertAHz: hz })
                  }}
                />
              </label>
              <label>
                Note spelling
                <select
                  aria-label="Note spelling"
                  disabled={busy}
                  value={options.spelling}
                  onChange={(e) =>
                    setOptions(
                      parseOptions({ ...options, spelling: e.target.value }),
                    )
                  }
                >
                  <option value="sharps">Sharps</option>
                  <option value="flats">Flats</option>
                </select>
              </label>
            </div>
          </details>
        </>
      )}
      {stale && (
        <p className="songbook-warn">
          Saved estimates are from an earlier sheet or engine. Analyze again
          before using automatic timing.
        </p>
      )}
      {current?.alignment.reason && (
        <p className="recording-help">{current.alignment.reason}</p>
      )}
      {props.steps.length > 0 && (
        <p className="recording-help">
          {props.syncSource === 'manual'
            ? 'Your manual timing is preserved.'
            : props.syncSource === 'automatic'
              ? 'Sheet timing follows the analyzed recording.'
              : 'The sheet has no verified timing yet.'}{' '}
          {props.onSetTiming && (
            <button className="quiet-btn" onClick={props.onSetTiming}>
              Set timing manually
            </button>
          )}
        </p>
      )}
      {current?.chartOnly ? (
        <p className="recording-help">
          Only the chord chart was saved for this long recording. Analyze it
          again for individual notes and alternate chords.
        </p>
      ) : (
        analysis && (
          <>
            <p>{analyzedSourceLabel(current?.analyzedAudio)}</p>
            {current?.analyzedAudio?.kind === 'guitar_stem' &&
              current.analyzedAudio.guitarLevelDb < -30 && (
                <p className="songbook-warn">
                  Very little guitar was found. Results may come from other
                  instruments leaking through.
                </p>
              )}
            <p className="recording-now">
              {current?.progression ? 'Raw detection' : 'Now'}
              {' · '}
              <strong>
                {now?.kind === 'chord'
                  ? now.primary.label
                  : now?.kind === 'unknown'
                    ? 'Uncertain harmony'
                    : now?.kind === 'no_chord'
                      ? now.reason.replaceAll('_', ' ')
                      : '—'}
              </strong>
              {now?.bass && (
                <>
                  {' '}
                  · lowest supported pitch: MIDI {now.bass.midi} (
                  {now.bass.evidence.level} evidence)
                </>
              )}
            </p>
            <p className="recording-help">
              These are estimates, not exact guitar positions. Bass may come
              from another instrument. Added second and ninth names share a
              pitch-class set here.
            </p>
            {analysis.warnings.map((w, i) => (
              <p className="songbook-warn" key={i}>
                {w.message}
              </p>
            ))}
            <details
              className="analysis-stream"
              onToggle={(event) => setShowDetails(event.currentTarget.open)}
            >
              <summary>
                Harmony · {analysis.harmony.length} spans, including silence and
                uncertainty
              </summary>
              {showDetails &&
                (analysis.harmony.length ? (
                  <ol>
                    {analysis.harmony.map((e, i) => (
                      <li key={i} aria-current={e === now ? 'time' : undefined}>
                        <button onClick={() => props.clock.seek(e.start)}>
                          {timestamp(e.start)}–{timestamp(e.end)} ·{' '}
                          {e.kind === 'chord'
                            ? e.primary.label
                            : e.kind === 'unknown'
                              ? 'Uncertain'
                              : e.reason.replaceAll('_', ' ')}
                        </button>
                        {e.kind === 'chord' && (
                          <span>
                            {' '}
                            ·{' '}
                            {e.primary.evidence.level === 'high'
                              ? 'Strong'
                              : e.primary.evidence.level}{' '}
                            evidence · fit {e.primary.evidence.score.toFixed(2)}
                            , margin {e.primary.evidence.margin.toFixed(2)} (not
                            a probability)
                            {e.primary.missingPitchClasses.length > 0 &&
                              ` · missing pitch classes ${e.primary.missingPitchClasses.join(', ')}`}
                          </span>
                        )}
                        {e.kind !== 'no_chord' && e.alternatives.length > 0 && (
                          <p>
                            Could also be{' '}
                            {e.alternatives
                              .map(
                                (a) =>
                                  `${a.label} (fit ${a.evidence.score.toFixed(2)})`,
                              )
                              .join(', ')}
                            .
                          </p>
                        )}
                        {e.bass && (
                          <p>
                            Lowest supported pitch: MIDI {e.bass.midi} ·{' '}
                            {e.bass.evidence.level} evidence.
                          </p>
                        )}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p>No supported harmony events.</p>
                ))}
            </details>
            {notes('Monophonic melody', analysis.monophonicNotes)}
            {notes('Tentative polyphonic notes', analysis.polyphonicNotes)}
            <p className="recording-help">
              {analysis.engineVersion} ·{' '}
              {analysis.timingResolutionSeconds * 1000} ms time grid, not an
              accuracy guarantee · tuning offset{' '}
              {analysis.tuning.estimatedOffsetCents === null
                ? 'unresolved'
                : `${analysis.tuning.estimatedOffsetCents.toFixed(1)} cents`}
              .
            </p>
            <button
              className="quiet-btn"
              onClick={() => {
                const url = URL.createObjectURL(
                  new Blob([JSON.stringify(current, null, 2)], {
                    type: 'application/json',
                  }),
                )
                const a = document.createElement('a')
                a.href = url
                a.download = 'audio-analysis.json'
                a.click()
                window.setTimeout(() => URL.revokeObjectURL(url), 1000)
              }}
            >
              Download analysis JSON
            </button>
          </>
        )
      )}
    </section>
  )
}
