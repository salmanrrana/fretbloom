# fretbloom

tune it and the wall blooms

A guitar tuner whose flower-wall background comes back into color as you tune.
Microphone audio stays on your device. Songbook analyzes files and digital
tab recordings through the Rust server. Local Listen capture uses
the checked-in Rust WASM engine in your browser.

## The tuner

- Mobile-tuned pitch detection with harmonic and octave-error guards
- Auto nearest-string detection, or tap a string to lock it
- Selectable microphones after permission
- 12 guitar and ukulele tunings
- Direction advice, cents needle, strobe ribbon, and per-string tracking
- A4 calibration 432–446 Hz

## Songbook

Open **Songbook** and choose a source.

- For an audio or video file, drop it in and choose **Find chords**.
- For a song playing online, open the song in a separate tab. You can paste a
  YouTube or YouTube Music link to open that tab and bookmark it with the chart.
  Pause at the beginning after any ads. In Songbook, choose **Record tab audio**,
  select the music tab with audio sharing enabled, then play the song once at
  normal speed. Choose **Finish & find chords** or stop sharing when it ends.
  The waveform shows incoming sound. Pause recording during interruptions,
  then resume before restarting playback. Canceling discards the take.

Use a current desktop Chromium browser on HTTPS or localhost for tab audio.
The browser asks which tab to share. Fretbloom captures only its audio and
requests that voice filtering be disabled. It trims quiet edges and preserves
rests inside the recording. Ads, interruptions and other sounds in the selected
tab become part of the take. Use recordings you have permission to process.
This path needs no API key, downloader, microphone or remote YouTube request
from the analyzer. A link alone supplies no samples.

Both sources use the [full backend](#full-rust-audio-analysis-local) with a
10-minute, 50 MiB limit. **Keep audio in this browser for replay** stores the
playback WAV locally in IndexedDB when checked. The chart and song details
sync to the configured song store. The audio does not sync across devices.

Without a sheet, the player opens a timed chord chart. Tap a chord to seek
or play to follow the highlights. **Guitar shapes** previews the chords at
each capo position. It updates the shapes, diagrams, and lyrics view without
changing playback pitch. Songbook remembers the selected fret for the recording.

If the raw detections change too quickly to play, the chart estimates sustained
major, minor and power chords. A 5 marks a power chord. For sparse results or
a recurring pair of major chords, a browser worker also checks the recording's
bass and upper notes. It can infer dominant sevenths across repeated changes
when the seventh is audible. Estimates can miss changes or extensions in a
dense mix. The detailed detections remain available for review.

To play from your own sheet, expand the optional fields and paste chords
above the lyrics or a six-string numbered tab. **Chord sheet** preserves the
sections and highlights the current chord. Tap any timed chord to seek or
step through by hand with the arrow keys and space. Automatic timing uses
the original analysis and the same recording as playback.

When the recording sits in a different key from your sheet, it
says by how many semitones and suggests a capo fret or a transposition; the
sheet still follows. A sheet that covers only part of the song (a verse to
practice) is placed on that part and the panel says which stretch it covers;
a chord that was not heard clearly is named so you can check it. When the
automatic alignment is not reliable it says why (a chord the sheet skips, more
chords than the recording plays, or a sheet that does not match), and **Set
timing manually** lets you tap each chord as it arrives while the video plays.
A manual timing map survives later automatic analysis.

Repeated chord placements with weak audio support do not receive automatic
timing. Basic major/minor sheet chords use frame evidence. Rich chords need
matching harmony evidence for added tones, and inversions also need bass
evidence; unresolved targets require manual timing. The pasted sheet keeps its
full chord names. Real-song sheet alignment quality is currently unmeasured;
see the [version 1 contract](docs/sheet-alignment-contract-v1.md).

**Lyrics & notes** accepts pasted text and timed LRC lyrics. A recording
has its own playback timeline, even with a YouTube bookmark. An older linked
sheet can still play its embedded video. Open **Edit** to attach a file or
record a tab for a fresh analysis. Existing charts remain readable.

For plain lyrics, mark each line against playback to sync it. **Focus lyrics**
enlarges the reading area and **Follow song** toggles automatic scrolling.
Tap a timed line or chord to seek. A chord sustained across lines is marked
**held**. **Use lyrics from your sheet** restores the pasted text for review.
Older linked sheets may also use [matched lyrics lookup](docs/lyrics-lookup.md).

Rust estimates notes and harmony and returns features for sheet timing.
Temporary jobs are released after analysis. Local development without a
database saves songs in your browser. Server-backed persistence uses Postgres
and an owner password when configured.

Chord recognition and alignment are estimates from the recording's harmony.
Dense mixes, fast changes, and unusual voicings can be misread. A weak match
refuses automatic timing rather than supplying an exact placement. The mic can
also follow you playing a chord or single note. The separate **Listen** mode
checks a target chord.

Numbered tabs currently assume six strings in standard tuning (high e first).
A written `Capo: 2` shifts the sounding pitches. Paste repeats in full; bends,
slides, harmonics, and alternate tunings are not interpreted. Chord names
directly above a numbered staff are annotations; separate chord-only sections
remain playable.

## Run locally

Use Node 24.22.2, matching `.nvmrc` and the Docker image. The full backend
needs FFmpeg, ffprobe and Rust. Python is optional for guitar separation. npm rejects Node
versions outside the supported `^24.22.2` range.

```bash
nvm install          # if you use nvm; reads .nvmrc
nvm use
npm install
npm run dev:full     # Vite + local Rust audio analysis
```

For the built app with the Node-only playback backend:

```bash
npm run build
NODE_ENV=development npm start # local browser-only Songbook on 127.0.0.1:4173
```

`npm run preview` includes the legacy Node media routes. It does not start Rust.
Older linked sheets can use the optional [YouTube playback fallback](docs/youtube-backend.md)
and [captions](docs/youtube-captions.md) with `npm run setup:youtube` and Python 3.11+.
New transcriptions need only the full audio backend.
See [Railway deployment](docs/railway-deployment.md) for the owner password,
Postgres, and production setup.
Any database-backed start requires the owner password; an unconfigured
`npm start` refuses to run.

Repository configuration defines three capabilities:

- **Static Netlify:** builds and publishes `dist/` with an SPA rewrite. Tuner and
  local Listen work on-device. No Node acquisition or Rust job service is
  provided; Songbook stays behind its existing owner gate.
- **Node-only `npm start`:** serves the built app and Node media/API routes.
  YouTube playback fallback needs its media tools and network access. This
  command does not start Rust; full analysis is unavailable unless a separate
  compatible Rust service is reachable. Local Vite dev/preview have the same
  media routes and can proxy a separately started Rust service.
- **Supervised `npm run dev:full` / `npm run start:full`:** starts Rust plus
  Vite/Node, checks readiness and stops both when either exits. The checked-in
  Docker runtime uses `start:full`. This provides recording analysis and
  canonical playback in addition to the Node routes, subject to required tools
  and source availability.

These are repository configuration facts, not checks of hosted settings. No
production deployment is performed by these commands.

## Verify

```bash
npm run check:fast    # lint, strict types, and focused tests
npm run build
BASE_URL=http://127.0.0.1:5201 node e2e-check.mjs
BASE_URL=http://127.0.0.1:5201 node e2e-audio.mjs
BASE_URL=http://127.0.0.1:5201 npm run test:youtube
BASE_URL=http://127.0.0.1:5201 npm run test:lyrics
BASE_URL=http://127.0.0.1:5201 node e2e-playback.mjs
```

Against a local full backend with guitar separation disabled, run
`node e2e-tab-recording.mjs` to compare a known progression played in a second
tab with the same WAV uploaded directly. This check also interrupts the
first upload and retries it from the recorded take.

`node e2e-song-charts.mjs --controls` renders both reference progressions
as clean guitar WAVs. It checks the detected shapes, sevenths, timing, seeking,
diagrams, playback and saved capo choices. Run without `--controls` to try the
actual performances in real time. That version needs working YouTube playback
and can take several minutes. The tests use isolated Chromium profiles.
Set `CHROMIUM_PATH` to a recent Chromium executable if needed. Chromium 143
crashed on stopping a tab share in testing. Chromium 156 worked.

To check a recording you have permission to use, start the full local app and
run `node e2e-recording-audit.mjs /path/to/song.wav`. Set `BASE_URL` for a
different local port and `CAPO` for a different fingering. The test uploads
the file without a chord sheet, seeks and plays, then reopens the song after
a reload with further analysis requests blocked. The JSON output includes
sounding chords, capo shapes and times in seconds. Compare those to a chart
in the same key. Successful playback alone says nothing about chord accuracy.

The older YouTube browser harness uses controlled audio/iframe responses and
the legacy acquisition route; it is not current Rust-path or musical-accuracy
evidence. Use the full Rust runtime harness below for current integration
checks. Earlier public retrieval checks are recorded in
[live verification](docs/youtube-live-verification.md).
[Analysis research](docs/audio-analysis-research.md) records earlier detector
work and its limits. YouTube can reject private, restricted, removed, or blocked
videos; these return an error instead of pretending analysis succeeded.

`npm install` configures the repository's pre-commit hook. It checks a temporary
snapshot of staged source/configuration, runs relevant typechecks and tests,
and leaves unstaged edits alone.

## Full Rust audio analysis (local)

The tuner and Listen stay on-device and work in a static build. Songbook full
analysis sends a chosen file or a tab recording to the server. Rust
analyzes decoded audio, then the player uses the canonical WAV on exactly that
timeline. Chords, bass and separate note streams are estimates; fit scores are
not probabilities, and no result identifies an exact guitar fingering.

Use Node **24.22.2**, FFmpeg/ffprobe, and the Rust **1.89.0** toolchain pinned in
`rust-toolchain.toml`. From this checkout, without database/hosted credentials:

```sh
npm ci
cargo build --locked --release --workspace
npm run dev:full
```

This reserves local ports **5202** (Vite/Node) and **5210** (private Rust), refuses
occupied ports, builds Rust and starts both services. Ctrl-C stops both. `npm run
dev` still starts only Vite. For the built app:

```sh
npm run build
NODE_ENV=development HOST=127.0.0.1 PORT=5202 npm run start:full
BASE_URL=http://127.0.0.1:5202 npm run test:rust-analysis
```

`npm start` keeps the Node-only compatibility path. Full analysis reports
unavailable if Rust is absent. The static Netlify build remains `npm run build`;
Songbook's existing owner gate stays in place, and the public tuner needs no Rust.

Two-terminal alternative (no supervisor):

```sh
FRETBLOOM_ANALYSIS_HOST=127.0.0.1 FRETBLOOM_ANALYSIS_PORT=5210 \
  target/release/fretbloom-backend
# In the second terminal:
FRETBLOOM_ANALYSIS_ORIGIN=http://127.0.0.1:5210 \
  npm run dev -- --host 127.0.0.1 --port 5202 --strictPort
```

The supervisor accepts `FFMPEG_PATH`, `FFPROBE_PATH`, `YTDLP_PATH`,
`FRETBLOOM_ANALYSIS_TEMP_ROOT`, and the private host/port above. Rust gets an
allowlisted environment with no database URL or owner password. Hosted Node
startup still requires the existing database and 20-character owner password;
no production setup or database migration is performed by these local commands.
Either child exiting stops the other, and shutdown escalates within seven seconds.

In Songbook, choose a file or record a tab, optionally paste a
sheet or lyrics, and save/open the song. Cancel stops the current job. Replacing
a source aborts its requests. The analysis pane includes silence, unresolved
harmony and alternatives, bass, monophonic melody and tentative polyphonic notes.
Manual timing is preserved across engine/options changes. Automatic timing is
versioned against the sheet and engine; extensions and slash bass require matching
rich evidence before automatic placement is accepted. Diagrams are suggested
fingerings; unsupported shapes do not define alignment targets.

Saved songs contain analysis and timing, never audio, feature frames, job IDs or
blob URLs. The latest verified recording stays in memory while you navigate Songbook.
Without a local playback copy, reattach an upload to play it again. Decoded PCM hash **and duration**
are verified before reusing timing; matching filename and length do not suffice.
Legacy YouTube results need a matching recording for synchronized playback.
Temporary jobs/audio can expire or disappear on restart. Detailed results that
would exceed the 2 MiB song limit remain available in-session as a JSON
download. When possible a compact chord chart is saved in their place.
Existing lyrics and timing are kept intact. Older clients may drop
new optional analysis fields when editing the same song, so mixed-version editing
is not lossless. YouTube acquisition can be blocked by its provider and is
independent of captions/lyrics availability.

Local container verification (no database):

```sh
docker build -t fretbloom-rust-audit:local .
docker run --rm --name fretbloom-rust-audit-local \
  -e NODE_ENV=development -e HOST=0.0.0.0 \
  -p 127.0.0.1:5203:4173 fretbloom-rust-audit:local
BASE_URL=http://127.0.0.1:5203 npm run test:rust-analysis
```

The multi-stage image includes only built Node assets/dependencies, the backend
binary and media tools. It runs as `node`, exposes one public port, and excludes
validation media, compiler caches and local secrets. The E2E command synthesizes
its own small development WAV and exercises actual decoding/analysis/playback,
persistence, verified reattachment and replacement. It does not establish music
accuracy on real recordings or use the independent evaluation corpus.

## Local capture and the checked-in Rust WASM engine

Public Listen captures an explicitly shared tab or microphone/interface locally.
It buffers context and emits provisional notes/harmony during capture, then can
refine each uninterrupted segment after stopping. Captured PCM does not use the
server analysis client. Five-minute audio, thirty-minute wall-time and bounded
worker/memory limits preserve an exportable partial session on engine failures.
Scores describe evidence, not a probability that the notes/chords are correct.

The worker uses the portable Asyncify build, so cancellation does not require
browser JSPI support. Canceling refinement retains the recording for another
attempt; a new analysis waits for the previous input to be released. If that
release cannot be confirmed, reload is required before further analysis.
These runtime improvements preserve the `rust-dsp-3.1` detector's output.
Complex voicings, wide vibrato and some long recordings still fail the musical
acceptance checks; Listen is an estimation tool, not verified transcription.

Normal `npm run dev`, `npm run build`, and Netlify use the tracked distributable
under `src/generated/analysis-wasm/`; **Rust is not required** for those commands.
They first verify artifact hashes and their exact source/tool association. A
missing/stale artifact is an error, with rebuild instructions, rather than an
automatic download or a different detector. Node is pinned to **24.22.2**.

To rebuild after changing Rust engine inputs, using that Node version:

```sh
npm run wasm:bootstrap
npm run wasm:build
npm run wasm:verify
node scripts/wasm-build.mjs --check
```

Bootstrap explicitly installs Rust **1.89.0**, `wasm32-unknown-unknown`, and
wasm-bindgen CLI **0.2.100** under `.tools/wasm-bindgen-0.2.100`; it does not install
a global wasm-bindgen command. Bootstrap also fetches checksum-pinned Binaryen
**125** for the guarded Asyncify transformation. The wrapper pins the same crate version. The
portable target has no mandatory SIMD, threads, SharedArrayBuffer, COOP or COEP.
The target-only linker flag caps WASM linear memory at 128 MiB. Build outputs
include generated JavaScript, types, WASM and a canonical SHA256 manifest. Build
checks source stability before/after compilation and replaces the set only after
successful generation; `--check` rebuilds into a disposable directory and compares
bytes. Do not edit the manifest to cover source drift. Docker verifies a fresh
WASM build and retains the existing native backend/non-root supervised runtime.
The portable safety checks are tied to the reviewed raw module. A numerical
engine change requires renewed module validation and reviewed pins before the
normal build can publish it; replacing expected hashes alone is not sufficient.

Stored listening sessions use their own browser database. Retained audio is
canonical mono float32 little-endian PCM with SHA256 verification before restore;
WAV export is separate. Old results remain readable with their recorded engine
version. Reanalysis with a newer engine requires an explicit user choice, then
replaces results only after every eligible segment succeeds. Short segments
abstain; silence/gaps and separate mono/polyphonic streams remain distinct.

Reproducible builds also remap project and Cargo cache paths to canonical
`/workspace` and `/cargo` prefixes in WASM compiler diagnostics. These mappings
are recorded in the manifest's tool flags; they keep native machine cache paths
out of generated WASM and make the Docker byte comparison meaningful.
The builder also pins wasm-bindgen's opaque metadata suffix and prevents it
from discovering an enclosing repository's Git HEAD. The suffix preserves the
reviewed bytes; it is not an upstream wasm-bindgen revision.
In a full checkout, bootstrap also fetches the locked workspace dependencies so
the subsequent offline build works with a fresh Cargo cache.

### Guitar focus for server song analysis

Run `npm run setup:separator` with Python 3.11 or 3.12 on Linux x86_64, then
start the full backend. Setup installs a project-local CPU-only, hash-locked
Demucs environment and verifies the official `htdemucs_6s` weights. Docker
uses full-mix analysis by default. Building with
`--build-arg INSTALL_GUITAR_SEPARATOR=true` adds those same tools. A startup
import/model-load check determines availability; a missing separator never
silently analyzes the full mix instead.

“Focus on guitar” separates uploaded or recorded audio before the unchanged chord
recognizer runs. It defaults on when available. Original playback, saved timing
and lyrics remain tied to the original recording. The session transport can
preview the isolated guitar at the same position. Separation can leak other
instruments and lose quiet guitar parts; these are estimates.

**Weights permission remains unresolved for app deployment.** The [Demucs 4.1.0
code is MIT](https://pypi.org/project/demucs/4.1.0/); the author separately says
weights are provided only for scientific purposes. No explicit license grant
for this exact six-stem checkpoint was established. Owner-only, personal or
non-commercial use does not itself establish permission. The evidence here is
local scientific evaluation. Before deploying or distributing an image containing
these weights, clarify permission or replace them with suitably licensed weights.
See [upstream clarification](https://github.com/facebookresearch/demucs/issues/327)
and the [current licensing statement](https://github.com/adefossez/demucs#license).

This CPU model requires gigabytes of RAM and minutes of processing. A 0.5 GB
service cannot run it. See [the measured validation report](docs/guitar-isolation-validation.md)
for resources and worker hosting requirements. No infrastructure is deployed by
setup. Optional local paths: `FRETBLOOM_SEPARATOR_PYTHON`,
`FRETBLOOM_SEPARATOR_HELPER`, `FRETBLOOM_SEPARATOR_WEIGHTS`; limits:
`FRETBLOOM_SEPARATOR_THREADS` (1–4; default 2) and
`FRETBLOOM_SEPARATOR_MAX_RSS` (bytes; maximum/default 3 GiB). The weights hash
is compiled in and cannot be overridden.
