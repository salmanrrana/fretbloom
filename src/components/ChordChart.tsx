import { useEffect, useMemo, useRef } from 'react'
import { capoShape } from '../audio/chordRecognition'
import { chordAt, type TimedChord } from '../data/songSync'
import { revealInPane } from './revealInPane'

function timestamp(seconds: number) {
  const tenths = Math.round(seconds * 10)
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`
}

export function ChordChart({
  chords,
  original,
  capo,
  setCapo,
  position,
  ready,
  simplified,
  seek,
}: {
  chords: readonly TimedChord[]
  original: readonly TimedChord[]
  capo: number
  setCapo: (fret: number) => void
  position: number
  ready: boolean
  simplified: boolean
  seek: (time: number) => void
}) {
  const list = useRef<HTMLOListElement>(null)
  const options = useMemo(() => {
    const names = [...new Set(original.map((chord) => chord.label))].slice(0, 4)
    return Array.from({ length: 12 }, (_, fret) => ({
      fret,
      label:
        (fret ? 'Capo ' + fret : 'No capo') +
        ' · ' +
        names.map((name) => capoShape(name, fret)).join(' '),
    }))
  }, [original])
  const current = ready ? chordAt(chords, position) : undefined
  useEffect(() => {
    const pane = list.current
    const active = pane?.querySelector<HTMLElement>('[aria-current]')
    if (pane && active) revealInPane(pane, active)
  }, [current])
  if (!chords.length)
    return (
      <p role="status">
        No clear chords found. Try a recording with clearer accompaniment, or
        add a chord sheet in Edit.
      </p>
    )
  return (
    <section className="chord-timeline song-chart" aria-label="Detected chords">
      <label className="chart-capo">
        Guitar shapes
        <select value={capo} onChange={(e) => setCapo(Number(e.target.value))}>
          {options.map(({ fret, label }) => (
            <option key={fret} value={fret}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p className="recording-help">
        {simplified
          ? chords.some((chord) => chord.label.endsWith('7'))
            ? 'Estimated chart. Sevenths are inferred across repeats.'
            : 'Simplified chart. A 5 marks a power chord.'
          : 'Estimated chords from this recording.'}{' '}
        {ready
          ? 'Tap a chord to jump to it.'
          : 'Restore playback to jump to a chord.'}
      </p>
      <ol ref={list}>
        {chords.map((chord) => (
          <li key={chord.start}>
            <button
              disabled={!ready}
              aria-current={current === chord ? 'time' : undefined}
              onClick={() => seek(chord.start)}
            >
              {chord.label} <span>{timestamp(chord.start)}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  )
}
