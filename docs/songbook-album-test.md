# Songbook playback and chord checks

Local test on December 13, 2026 with the 1975 Waylon Jennings album _Dreaming My Dreams_. I tested recordings from the official YouTube uploads without entering the expected chords in the app. Ultimate Guitar charts are community arrangements. They give useful chord changes and guitar shapes, with no precise timestamps for these recordings.

## Listening checks

| Recording                                                                         | Ultimate Guitar reference                                                                                                                                                                                                                                              | Result                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Dreaming My Dreams With You](https://www.youtube.com/watch?v=iChaEFS0HGo)        | [Version 1](https://tabs.ultimate-guitar.com/tab/waylon-jennings/dreaming-my-dreams-with-you-chords-72399) uses E, B and A with capo 1. [Version 2](https://tabs.ultimate-guitar.com/tab/waylon-jennings/dreaming-my-dreams-with-you-chords-2630700) uses C, G7 and F. | The main sections matched C → G7 → F → C → G7 → C with **capo 5**. The recording sounds in F. Version 2's no-capo setting would put the guitar in a different key. An extra D7 shape appeared near the fade. The second short clip missed the seventh. |
| [Waymore’s Blues](https://www.youtube.com/watch?v=-8CnfFbHoPA)                    | [D → G7 → D](https://tabs.ultimate-guitar.com/tab/waylon-jennings/waymores-blues-chords-72455)                                                                                                                                                                         | The two short passages both returned D → G7 → D. The full recording had five G7 passages. The earlier detector called all five G.                                                                                                                      |
| [Are You Sure Hank Done It This Way](https://www.youtube.com/watch?v=ax3D70GXjzI) | [A and D with capo 2](https://tabs.ultimate-guitar.com/tab/waylon-jennings/are-you-sure-hank-done-it-this-way-chords-1787840) sound as [B and E](https://tabs.ultimate-guitar.com/tab/waylon-jennings/are-you-sure-hank-done-it-this-way-chords-1756115).              | The original full chart missed many changes, including almost 30 seconds shown as a single B. The revised chart alternates every two seconds or so. It has 81 spans, including one E7 where the chart says E.                                          |
| [Let’s All Help the Cowboys](https://www.youtube.com/watch?v=r_IxJeV2WFk)         | [C/G, F, D7, G7 and G](https://tabs.ultimate-guitar.com/tab/waylon-jennings/lets-all-help-the-cowboys-sing-the-blues-chords-72421)                                                                                                                                     | The opening verse followed the C, F, D and G roots. It missed the G bass under C and the seventh on D, and included a brief C♯ around 88 seconds. Several G7 changes were recognized.                                                                  |
| [The Door Is Always Open](https://www.youtube.com/watch?v=bwdmCgcml0w)            | [E, A and B](https://tabs.ultimate-guitar.com/tab/waylon-jennings/the-door-is-always-open-chords-72445)                                                                                                                                                                | I tested 20–44 seconds only. The revised chart used E, A, B and B7. The earlier chart also included G♯m and F♯5.                                                                                                                                       |

## Playback checkpoints

On the final build, all four full takes and nine excerpts returned playable charts and reopened with saved audio. These times are on the local recordings. They can differ from the YouTube timer by several seconds.

| Recording           | What to listen for                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| Title track, capo 5 | G7 at 0:34.9, F at 0:43.4, C at 0:49.8 and G7 at 0:56.0. The first G7 was split by an interruption.    |
| Waymore’s Blues     | G7 starts at 0:28.4, 1:05.4, 1:35.8, 2:03.4 and 2:27.7.                                                |
| Hank, capo 2        | A, D, A and D shapes at 0:00.0, 0:02.3, 0:03.9 and 0:06.7.                                             |
| Cowboys             | F at 0:09.2, D at 0:12.2, G at 0:15.0 and C at 0:18.2. The sheet adds detail to the last three chords. |

## How I checked

- Chromium 156 shared the music tab with Songbook. The full-mix Rust analyzer ran on loopback with the downloader unavailable. No microphone, API key, production deployment or live database was involved.
- On the first seven excerpts, I also uploaded the exact WAV that the tab recorder sent to the server. The two inputs returned identical chord labels, starts and ends across all 47 runs on that build. This checks the input paths. A shared wrong label still counts as an input match.
- I also tested later passages of “Hank” and the title track and captured the first four songs in the table from start to finish. The test driver paused recording when YouTube displayed a playback error, reopened the same video at its timestamp, and resumed recording. There were 2, 3, 3 and 4 interruptions respectively. The app has no control over the source player. A real user needs to do that recovery manually.
- Silence trimming and playback interruptions can change the elapsed time. I used the saved audio clock for seeking and highlighting. I counted a held chord split by silence as the same musical change when comparing against a sheet. The player still preserves the gap.
- I checked playback, chord selection, diagrams, capo settings and reopening in isolated browser profiles. Only test code and observations belong in the checkout. No song audio is included.

## Upload failure and recovery

The 200.474125-second “Cowboys” take originally failed on both tab capture and file upload. When the server joined 30-second sections, the last harmony event and note ended at 200.47412500000002 seconds. The browser correctly rejected events beyond the declared duration.

The server now derives section endpoints from the absolute sample count. I kept the failed upload open while restarting the local backend, clicked **Try again**, and verified one saved song with a playable chart, seeking and replay after reload. The browser validation rules were unchanged.

## Repeatable checks

With the [full app running locally](../README.md#full-rust-audio-analysis-local), set `BASE_URL` to that loopback address. For tab recording, set `CHROMIUM_PATH` to a current Chromium executable.

- `node e2e-recording-audit.mjs /path/to/recording.wav` prints the sounding chords, shapes and times. Set `CAPO=5` to try the title track in C shapes.
- `node e2e-tab-recording.mjs` checks digital capture, a failed upload, retry and replay against a known WAV.
- `node e2e-song-charts.mjs --controls` checks 52 chord runs in two rendered guitar progressions. These clean controls test a different question from the album recordings above.
