import { expect, test } from 'vitest'
import {
  audibleFloor,
  capoShape,
  chromaSimilarity,
  majorPattern,
  unitChroma,
  songChords,
} from './chordRecognition'
import { ccrRainAnalysis, CCR_RAIN_RUNS } from './fixtures/ccrRain'
import {
  melodyAlignmentFrames,
  triadAlignmentFrames,
} from './fixtures/alignmentFrames'
import type { SongFrame } from './songAnalysisTypes'

function frame(chroma: number[], rms: number): SongFrame {
  return { time: 0, chroma, rms, midi: null }
}

test('alignment ignores quiet frames and invalid energy before normalizing chroma', () => {
  const frames = [
    frame([1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0], 0.2),
    frame(
      Array.from({ length: 12 }, () => 1),
      0.002,
    ),
    frame([NaN, -1, Infinity, ...Array.from({ length: 9 }, () => 0)], 0.1),
    frame(
      Array.from({ length: 12 }, () => 1),
      NaN,
    ),
  ]
  const floor = audibleFloor(frames)
  expect(floor).toBeCloseTo(0.004)
  expect(audibleFloor([])).toBe(0.0015)
  const { unit, audible } = unitChroma(frames, floor)
  expect([...audible]).toEqual([1, 0, 0, 0])
  expect(chromaSimilarity(unit, 0, [0, 4, 7])).toBeCloseTo(1)
  expect(chromaSimilarity(unit, 0, [1, 5, 8])).toBe(0)
  expect([...unit.slice(12)]).toEqual(Array.from({ length: 36 }, () => 0))
})

test('alignment similarity distinguishes a triad from flat chroma or an empty target', () => {
  const { unit } = unitChroma(
    [
      frame(
        Array.from({ length: 12 }, () => 1),
        0.2,
      ),
    ],
    0.0015,
  )
  expect(chromaSimilarity(unit, 0, [0, 4, 7])).toBeCloseTo(0.5)
  expect(chromaSimilarity(unit, 0, [])).toBe(0)
})

test('a passing tone does not split a chord, and rests and solo notes stay blank', () => {
  const { frames, hopSeconds, duration } = triadAlignmentFrames()
  frames[7] = {
    ...frames[7],
    midi: 69,
    chroma: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0],
  }
  const chords = songChords(frames, hopSeconds, duration)
  expect(chords.map((c) => c.label)).toEqual(['C', 'G', 'Am'])
  expect(chords[0].start).toBeCloseTo(0.3)
  expect(chords.at(-1)?.end).toBeCloseTo(3)
  const solo = melodyAlignmentFrames()
  expect(songChords(solo.frames, solo.hopSeconds, solo.duration)).toEqual([])
  const fifth = frame([1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0], 0.2)
  expect(
    songChords(
      Array.from({ length: 20 }, () => fifth),
      0.08,
      1.6,
    ),
  ).toMatchObject([{ label: 'C5', start: 0, end: 1.6 }])
})

test('the chart follows the annotated major and minor passages of a full-band mix without a sheet', () => {
  const { frames, hopSeconds, duration } = ccrRainAnalysis()
  const chart = songChords(frames, hopSeconds, duration)
  let correct = 0,
    total = 0
  for (const [index, run] of CCR_RAIN_RUNS.entries()) {
    if (run.label.includes('/')) continue
    const end = CCR_RAIN_RUNS[index + 1]?.start ?? duration
    total += end - run.start
    for (const chord of chart) {
      if (chord.label === run.label)
        correct += Math.max(
          0,
          Math.min(end, chord.end) - Math.max(run.start, chord.start),
        )
    }
  }
  expect(correct / total).toBeGreaterThan(0.78)
})

test('capo shapes transpose roots and bass notes without losing chord qualities', () => {
  expect(['F', 'C7', 'Bb'].map((chord) => capoShape(chord, 5))).toEqual([
    'C',
    'G7',
    'F',
  ])
  expect(['E', 'A', 'F#7', 'B7'].map((chord) => capoShape(chord, 9))).toEqual([
    'G',
    'C',
    'A7',
    'D7',
  ])
  expect(capoShape('Am7/G', 2)).toBe('Gm7/F')
  expect(capoShape('Bb', 0)).toBe('Bb')
})

test('a repeated dominant with no seventh in one passage stays plain there', () => {
  const notes = [
    [7, 11, 2],
    [2, 6, 9],
    [7, 11, 2],
    [2, 6, 9, 0],
    [7, 11, 2],
  ]
  const frames = notes.flatMap((pitches) =>
    Array.from({ length: 25 }, () =>
      frame(
        Array.from({ length: 12 }, (_, pc) => (pitches.includes(pc) ? 1 : 0)),
        0.1,
      ),
    ),
  )
  const chords = songChords(frames, 0.08, 10, 'sharps', {
    tonic: 7,
    partner: 0,
    bass: new Float32Array(frames.length * 12),
  })
  expect(chords.map((c) => c.label)).toEqual(['G', 'D', 'G', 'D7', 'G'])
})

test('a fourth needs its third and flat seventh together, beyond a passing note', () => {
  const runs = [
    [0, 4, 7],
    [5, 9, 0],
    [0, 4, 7],
    [5, 9, 0, 3],
    [0, 4, 7],
  ]
  const frames = runs.flatMap((pitches) =>
    Array.from({ length: 25 }, () =>
      frame(
        Array.from({ length: 12 }, (_, pc) => Number(pitches.includes(pc))),
        0.1,
      ),
    ),
  )
  frames[32].chroma[3] = 1
  const chords = songChords(frames, 0.08, 10, 'flats', {
    tonic: 0,
    partner: 5,
    bass: new Float32Array(frames.length * 12),
  })
  expect(chords.map((c) => c.label)).toEqual(['C', 'F', 'C', 'F7', 'C'])
})

test('a repeated major can clarify a faint third but not a bare fifth', () => {
  const runs = [
    [5, 1],
    [0, 1],
    [5, 0.04],
    [0, 1],
    [5, 0],
  ]
  const frames = runs.flatMap(([root, third]) => {
    const chroma = new Array<number>(12).fill(0)
    chroma[root] = chroma[(root + 7) % 12] = 1
    chroma[root + 4] = third
    return Array.from({ length: 25 }, () => frame(chroma, 0.1))
  })
  const chords = songChords(frames, 0.08, 10, 'sharps', {
    tonic: 0,
    partner: 7,
    bass: new Float32Array(frames.length * 12),
  })
  expect(chords.map((c) => c.label)).toEqual(['F', 'C', 'F', 'C', 'F5'])
})

test('passing notes can interrupt an alternation, but a sustained third root rules it out', () => {
  const chords = Array.from({ length: 14 }, (_, i) => ({
    label: i % 2 ? 'F' : 'C',
    start: i * 2,
    end: i * 2 + 2,
    confidence: 1,
  }))
  const withExtraRoot = (seconds: number) =>
    majorPattern([
      ...chords,
      { label: 'D', start: 28, end: 28 + seconds, confidence: 1 },
    ])
  expect(withExtraRoot(0.4)?.alternating).toBe(true)
  expect(withExtraRoot(1.2)).toBeUndefined()
})

test('a common bass does not erase an established alternation', () => {
  // C is a pedal under both C and F. The upper notes switch every two seconds.
  const labels = ['C', 'F', 'C', 'F', 'C', 'F']
  const frames = labels.flatMap((label) =>
    Array.from({ length: 25 }, () =>
      frame(
        label === 'C'
          ? [1, 0, 0, 0, 0.4, 0, 0, 0.6, 0, 0, 0, 0]
          : [1, 0, 0, 0, 0.1, 0.3, 0, 0.1, 0, 0.2, 0, 0],
        0.1,
      ),
    ),
  )
  const bass = new Float32Array(frames.length * 12)
  for (let i = 0; i < frames.length; i++) bass[i * 12] = 1
  const chords = songChords(frames, 0.08, 12, 'sharps', {
    tonic: 0,
    partner: 5,
    alternating: true,
    bass,
  })
  expect(chords.map((chord) => chord.label)).toEqual(labels)
})
