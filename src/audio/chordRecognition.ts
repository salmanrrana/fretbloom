import type { AlignmentFeatures, AnalysisResult } from './analysisV1'
import type { ChordSegment, SongFrame } from './songAnalysisTypes'
import { chordRuns } from '../data/songSync'

export const PITCH_NAMES = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
] as const

/** The 24 major/minor triads, ordered C, Cm, C#, C#m, ... */
export const TRIAD_TEMPLATES: readonly {
  label: string
  pitchClasses: readonly number[]
}[] = PITCH_NAMES.flatMap((name, root) => [
  { label: name, pitchClasses: [root, (root + 4) % 12, (root + 7) % 12] },
  {
    label: `${name}m`,
    pitchClasses: [root, (root + 3) % 12, (root + 7) % 12],
  },
])

/** Flat chroma scores 0.5 against any triad; emissions are centered there. */
export const SIMILARITY_CENTER = 0.5

/** Quiet frames are ignored: below 2% of the loudest frame, or nearly digital silence. */
export function audibleFloor(frames: readonly SongFrame[]): number {
  let peak = 0
  for (const frame of frames) {
    if (Number.isFinite(frame.rms)) peak = Math.max(peak, frame.rms)
  }
  return Math.max(0.0015, peak * 0.02)
}

export interface UnitChroma {
  /** 12 values per frame, scaled to unit length; all zero when inaudible. */
  unit: Float32Array
  audible: Uint8Array
}

/** Prepare chroma once so a pitch-class set scores with a handful of adds. */
export function unitChroma(
  frames: readonly SongFrame[],
  floor: number,
): UnitChroma {
  const unit = new Float32Array(frames.length * 12)
  const audible = new Uint8Array(frames.length)
  for (let index = 0; index < frames.length; index++) {
    const frame = frames[index]
    if (!Number.isFinite(frame.rms) || frame.rms < floor) continue
    let energy = 0
    for (let pc = 0; pc < 12; pc++) {
      const value = frame.chroma[pc]
      if (Number.isFinite(value) && value > 0) energy += value * value
    }
    if (energy === 0) continue
    const scale = 1 / Math.sqrt(energy)
    for (let pc = 0; pc < 12; pc++) {
      const value = frame.chroma[pc]
      unit[index * 12 + pc] =
        Number.isFinite(value) && value > 0 ? value * scale : 0
    }
    audible[index] = 1
  }
  return { unit, audible }
}

/**
 * Cosine similarity between frame `index` and a pitch-class set, 0..1. A
 * perfect triad scores 1, flat chroma 0.5, silence 0.
 */
export function chromaSimilarity(
  unit: Float32Array,
  index: number,
  pitchClasses: readonly number[],
): number {
  if (pitchClasses.length === 0) return 0
  let dot = 0
  for (const pc of pitchClasses) dot += unit[index * 12 + pc]
  return dot / Math.sqrt(pitchClasses.length)
}

const CHART_TEMPLATES = [
  ...TRIAD_TEMPLATES,
  ...PITCH_NAMES.map((name, root) => ({
    label: name + '5',
    pitchClasses: [root, (root + 7) % 12],
  })),
]
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

/** Display shapes relative to a capo while preserving the sounding timeline. */
export function capoShape(label: string, fret: number): string {
  if (!fret) return label
  return label.replace(
    /(^|\/)([A-G][b#]?)/g,
    (_, prefix: string, note: string) => {
      const pc = PITCH_NAMES.findIndex(
        (name, i) => name === note || FLATS[i] === note,
      )
      if (pc < 0) return prefix + note
      const names = note.endsWith('b') ? FLATS : PITCH_NAMES
      return prefix + names[(pc + 12 - fret) % 12]
    },
  )
}

interface MajorPattern {
  tonic: number
  partner: number
  alternating?: boolean
}

// Recurring roots a fourth or fifth apart can anchor the accompaniment
// even when a vocal line briefly suggests a different chord.
export function majorPattern(chords: ChordSegment[]): MajorPattern | undefined {
  const roots = PITCH_NAMES.map((name, pc) => ({
    name,
    pc,
    time: 0,
    major: 0,
    minor: 0,
  }))
  let total = 0
  const sustained = new Set<number>()
  let previousRoot: number | undefined
  let changes = 0
  for (const chord of chords) {
    const name = chord.label.replace(/[m5]$/, '')
    const root = roots.find((r) => r.name === name || FLATS[r.pc] === name)
    if (!root) continue
    const length = chord.end - chord.start
    if (length >= 1 && previousRoot !== root.pc) {
      sustained.add(root.pc)
      if (previousRoot !== undefined) changes++
      previousRoot = root.pc
    }
    root.time += length
    total += length
    if (chord.label === name) root.major += length
    if (chord.label.endsWith('m')) root.minor += length
  }
  if (total < 12) return
  const [first, second, third] = roots.sort((a, b) => b.time - a.time)
  // A mix can bury the thirds on two of I, IV and V. Only try this when
  // those roots account for almost the whole chart and major wins overall.
  const main = [first, second, third]
  if (
    third.time >= total * 0.1 &&
    first.time + second.time + third.time >= total * 0.85 &&
    main.every((r) => r.minor < r.time / 2) &&
    main.some((r) => r.major >= r.time / 3) &&
    main.reduce((sum, r) => sum + r.major - r.minor, 0) > 0
  ) {
    const tonic = main.find((r) =>
      main.every((other) => [0, 5, 7].includes((other.pc - r.pc + 12) % 12)),
    )
    if (tonic) return { tonic: tonic.pc, partner: (tonic.pc + 7) % 12 }
  }
  if (
    second.time < total * 0.1 ||
    first.time + second.time < total * 0.8 ||
    ![5, 7].includes(Math.abs(first.pc - second.pc)) ||
    [first, second].some((r) => r.major <= r.minor || r.major < r.time / 3)
  )
    return
  // A repeated, sustained alternation is stronger evidence than a pedal
  // bass, which may be the fifth of one chord and the root of the other.
  // A few passing notes should not disqualify a whole recording. Require
  // both roots to account for nearly all the music and every sustained change.
  const alternating =
    first.time + second.time >= total * 0.95 &&
    sustained.size === 2 &&
    sustained.has(first.pc) &&
    sustained.has(second.pc) &&
    changes >= 4 &&
    total / changes <= 3
  // An even split with a passing note can put both roots just below half.
  if (!alternating && first.time < total * 0.5) return
  return { tonic: first.pc, partner: second.pc, alternating }
}

/**
 * Follow the best sequence of chords across the song. Each change has to
 * earn back its cost over several frames, so a passing vocal or bass note
 * has less influence than the pitches sustained underneath it.
 */
export function songChords(
  frames: readonly SongFrame[],
  hop: number,
  duration: number,
  spelling: 'sharps' | 'flats' = 'sharps',
  accompaniment?: MajorPattern & { bass: Float32Array },
): ChordSegment[] {
  const rest = CHART_TEMPLATES.length
  const states = rest + 1
  const floor = accompaniment
    ? Math.max(0.0015, audibleFloor(frames) / 4)
    : audibleFloor(frames)
  const { unit, audible } = unitChroma(frames, floor)
  const scores = new Float64Array(states)
  const from = new Uint8Array(frames.length * states)
  // Keep the first pass's sensitivity when it already found repeated changes.
  const changeCost =
    (accompaniment && !accompaniment.alternating ? 0.2 : 0.08) / hop
  const weights = CHART_TEMPLATES.map(({ pitchClasses }) => {
    const [root, third] = pitchClasses
    if (pitchClasses.length === 2) return accompaniment ? -0.1 : -0.08
    if (!accompaniment || (third - root + 12) % 12 !== 4) return 0
    if (root === accompaniment.tonic || root === accompaniment.partner)
      return 0.15
    // IV, V and the dominant of V often connect these chords.
    return [5, 7, 2].includes((root - accompaniment.tonic + 12) % 12) ? 0.08 : 0
  })
  let best = rest
  for (let i = 0; i < frames.length; i++) {
    const previous = best
    const change = scores[previous] - changeCost
    let high = -Infinity
    // A missed pitch in a loud mix is weaker evidence of a rest than silence.
    const restFit =
      frames[i].rms < floor
        ? 1
        : frames[i].midi !== null
          ? 0.8
          : audible[i]
            ? accompaniment
              ? 0.58
              : 0.56
            : 0.25
    for (let state = 0; state < states; state++) {
      const offset = i * states + state
      const stay = scores[state]
      from[offset] = stay >= change ? state : previous
      // Prefer a full triad when the third is audible.
      const template = CHART_TEMPLATES[state]
      let fit = restFit
      if (template) {
        fit = chromaSimilarity(unit, i, template.pitchClasses) + weights[state]
        if (accompaniment && !accompaniment.alternating && audible[i])
          fit += 0.25 * accompaniment.bass[i * 12 + template.pitchClasses[0]]
      }
      scores[state] = Math.max(stay, change) + fit
      if (scores[state] > high) {
        high = scores[state]
        best = state
      }
    }
  }

  const chords: ChordSegment[] = []
  const weakThirds: ChordSegment[] = []
  const dominants = new Map<
    number,
    { chords: ChordSegment[]; frames: number; seventh: number }
  >()
  let start = frames.length
  while (start > 0) {
    const end = start
    const state = best
    do {
      best = from[--start * states + state]
    } while (start > 0 && state === best)
    if (state !== rest && (end - start) * hop >= 0.24) {
      const { pitchClasses, label } = CHART_TEMPLATES[state]
      const support = pitchClasses.map(() => 0)
      let fit = 0,
        minorThird = 0
      for (let i = start; i < end; i++) {
        fit += chromaSimilarity(unit, i, pitchClasses)
        minorThird += unit[i * 12 + ((pitchClasses[0] + 3) % 12)]
        for (let j = 0; j < pitchClasses.length; j++)
          support[j] += unit[i * 12 + pitchClasses[j]]
      }
      // A single strong note alone must never be enough to name a chord.
      const root = pitchClasses[0]
      const recurring =
        accompaniment &&
        (root === accompaniment.tonic || root === accompaniment.partner)
      const minimum = pitchClasses.length === 2 ? 0.15 : recurring ? 0.04 : 0.05
      const supported = Math.min(...support) > minimum * (end - start)
      // Don't lose a clearly sounded root and fifth when the full triad
      // won on context but the third was too quiet to identify locally.
      const fifth =
        accompaniment &&
        !supported &&
        label === PITCH_NAMES[root] &&
        Math.min(support[0], support[2]) > 0.15 * (end - start)
      if (supported || fifth) {
        const chord = {
          label:
            spelling === 'flats'
              ? FLATS[root] + label.slice(PITCH_NAMES[root].length)
              : label,
          start: start * hop,
          end: Math.min(duration, end * hop),
          confidence: Math.min(1, fit / (end - start)),
        }
        chords.push(chord)
        if (fifth) {
          // A repeat can clarify a faint third, never an absent or minor one.
          if (support[1] > Math.max(minorThird, 0.02 * (end - start)))
            weakThirds.push(chord)
          chord.label += '5'
          continue
        }
        if (accompaniment && label === PITCH_NAMES[root]) {
          let seventh = 0,
            together = 0
          for (let i = start; i < end; i++) {
            if (unit[i * 12 + ((root + 10) % 12)] <= 0.2) continue
            seventh++
            if (unit[i * 12 + pitchClasses[1]] > 0.2) together++
          }
          // Outside the usual dominants, require sustained local evidence
          // of the major third and flat seventh sounding together.
          if (![7, 2].includes((root - accompaniment.tonic + 12) % 12)) {
            if (
              root === accompaniment.partner &&
              together * hop >= 0.48 &&
              together >= 0.2 * (end - start)
            )
              chord.label += '7'
            continue
          }
          // Pool the flat seventh across repeats. It is often voiced only on
          // the last beat of a long dominant or in one of several verses.
          const group = dominants.get(root) ?? {
            chords: [],
            frames: 0,
            seventh: 0,
          }
          // A plain triad with no local evidence must stay a triad.
          if (seventh) group.chords.push(chord)
          group.frames += end - start
          group.seventh += seventh
          dominants.set(root, group)
        }
      }
    }
  }
  const confirmed = new Set(chords.map((chord) => chord.label))
  for (const chord of weakThirds) {
    const major = chord.label.slice(0, -1)
    if (confirmed.has(major) && !confirmed.has(major + 'm')) chord.label = major
  }
  for (const group of dominants.values()) {
    if (group.seventh * hop >= 0.24 && group.seventh >= 0.05 * group.frames)
      for (const chord of group.chords) chord.label += '7'
  }
  chords.reverse()
  if (!accompaniment) return chords
  // In a steady two-chord vamp, a short bass walk between those chords
  // should not send the player to a third fingering. Preserve actual rests.
  const names = spelling === 'flats' ? FLATS : PITCH_NAMES
  const main = new Set([
    names[accompaniment.tonic],
    names[accompaniment.partner],
  ])
  return chords.filter((chord, index) => {
    const before = chords[index - 1],
      after = chords[index + 1]
    if (
      before &&
      after &&
      chord.end - chord.start < 0.8 &&
      before.end === chord.start &&
      after.start === chord.end &&
      main.has(before.label) &&
      main.has(after.label) &&
      before.label !== after.label &&
      !chord.label.endsWith('7')
    ) {
      before.end = chord.end
      return false
    }
    return true
  })
}

/** Keep full chord names for clean performances. Use a separate simplified
 * chart when most of the detector's changes are too brief to play. */
export async function simplifyFragmentedChords(
  analysis: AnalysisResult,
  features: AlignmentFeatures,
  audio: Blob,
  signal: AbortSignal,
) {
  // Changes in evidence can split a held chord into several detections.
  // Count playable changes before dropping extensions from a clean chart.
  const heard = chordRuns(
    analysis.harmony.flatMap((event) =>
      event.kind === 'chord'
        ? [{ start: event.start, end: event.end, label: event.primary.label }]
        : [],
    ),
  )
  if (
    heard.length < 3 ||
    heard.filter((event) => event.end - event.start < 0.24).length <=
      heard.length / 2
  )
    return
  const chords = songChords(
    features.frames,
    features.hopSeconds,
    analysis.duration,
    analysis.options.spelling,
  )
  const coverage = chords.reduce(
    (total, chord) => total + chord.end - chord.start,
    0,
  )
  const pattern = majorPattern(chords)
  if ((pattern || coverage < analysis.duration / 2) && !signal.aborted) {
    // Check sustained pitches directly when the mix is sparse or dominated
    // by recurring chords. These estimates never change sheet alignment.
    const tuning = analysis.tuning
    const recovered = await spectralChart(
      {
        audio,
        pattern,
        features,
        spelling: analysis.options.spelling,
        referenceHz:
          tuning.referenceHz * 2 ** ((tuning.estimatedOffsetCents ?? 0) / 1200),
      },
      AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    )
    if (
      recovered.reduce((total, chord) => total + chord.end - chord.start, 0) >
      coverage * (pattern ? 0.95 : 1)
    )
      return recovered
  }
  if (chords.length) return chords
}

export interface SpectrumRequest {
  pattern?: MajorPattern
  audio: Blob
  features: AlignmentFeatures
  referenceHz: number
  spelling: AnalysisResult['options']['spelling']
}

function spectralChart(
  input: SpectrumRequest,
  signal: AbortSignal,
): Promise<ChordSegment[]> {
  return new Promise<ChordSegment[]>((resolve) => {
    const worker = new Worker(
      new URL('./chordSpectrum.worker.ts', import.meta.url),
      { type: 'module' },
    )
    const finish = (chords: ChordSegment[]) => {
      signal.removeEventListener('abort', cancel)
      worker.terminate()
      resolve(chords)
    }
    const cancel = () => finish([])
    signal.addEventListener('abort', cancel, { once: true })
    worker.onmessage = (event: MessageEvent<ChordSegment[]>) =>
      finish(event.data)
    worker.onerror = cancel
    worker.postMessage(input)
  }).catch(() => [])
}
