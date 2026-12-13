// Opt-in, real-time tab capture of the two reference performances against a local full-mix server.
// The reference sheets describe shapes. Adjacent repeated strums are one held chord.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { renderPcm, wav16 } from './validation/live/fixtures.mjs'

const controls = process.argv.includes('--controls')

const base = process.env.BASE_URL ?? 'http://127.0.0.1:5202'
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname))
const streetVerse = 'C G C G'
const streetChorus = 'C G C A7 D7'
const examples = [
  {
    url: 'https://music.youtube.com/watch?v=iChaEFS0HGo',
    title: 'Dreaming My Dreams with You',
    capo: 5,
    sounding: ['F', 'C7', 'A#'],
    // Two sung sections before the instrumental fade.
    shapes: 'C G7 F C G7 C G7 F C G7 C',
    changes: [
      [38, 'G7'],
      [44, 'F'],
      [57, 'G7'],
      [97, 'G7'],
      [116, 'G7'],
    ],
  },
  {
    url: 'https://www.youtube.com/watch?v=z4gTGs1AoXk',
    title: 'Street People',
    capo: 9,
    sounding: ['E', 'A', 'F#7', 'B7'],
    shapes: [
      'G',
      ...Array(5).fill(streetVerse),
      streetChorus,
      'G C G C G',
      streetChorus,
      'G C G C G',
    ].join(' '),
    changes: [
      [29, 'C'],
      [115, 'A7'],
      [117, 'D7'],
      [146, 'A7'],
      [148, 'D7'],
    ],
  },
]
// Render open guitar shapes with the specified capo. Only the WAV reaches the app.
async function uploadControl(page, capo, shapes) {
  const voicings = {
    G: [43, 47, 50, 55, 59, 67],
    C: [48, 52, 55, 60, 64],
    F: [41, 48, 53, 57, 60, 65],
    G7: [43, 47, 50, 55, 59, 65],
    A7: [45, 52, 55, 61, 64],
    D7: [50, 57, 60, 66],
  }
  const events = shapes.split(' ').map((label, i) => ({
    kind: 'pluck',
    start: i * 2,
    end: (i + 1) * 2,
    midis: voicings[label].map((midi) => midi + capo),
  }))
  const pcm = renderPcm({ seconds: events.length * 2, concertAHz: 440, events })
  await page.getByLabel('Upload recording').setInputFiles({
    name: 'Synthetic guitar.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.from(wav16(pcm)),
  })
  await page.getByRole('button', { name: 'Find chords', exact: true }).click()
}

async function recordReference(page, url, title) {
  await page.getByLabel('YouTube link').fill(url)
  const source = await page.context().newPage()
  const id = new URL(url).searchParams.get('v')
  const watchUrl = 'https://www.youtube.com/watch?v=' + id
  await source.goto(watchUrl, { waitUntil: 'domcontentloaded' })
  const video = source.locator('video').first()
  async function cueSong(time) {
    await source.bringToFront()
    // Wait through any pre-roll, using the player's Skip button when offered.
    const skip = source
      .getByRole('button', { name: /^Skip( ad| ads)?$/i })
      .first()
    const deadline = Date.now() + 90_000
    while (true) {
      if (Date.now() > deadline) throw Error('Song playback unavailable')
      if (await skip.isVisible())
        await skip.click({ timeout: 1200 }).catch(() => {})
      if (
        await source.evaluate(() => {
          const v = document.querySelector('video')
          return (
            !document.querySelector('.ad-showing') &&
            v?.duration > 120 &&
            v.currentTime > 0 &&
            v.readyState >= 2
          )
        })
      )
        break
      await source.waitForTimeout(300)
    }
    await video.evaluate((v, t) => {
      v.pause()
      v.currentTime = t
      v.muted = false
      v.volume = 1
    }, time)
    await source.waitForFunction((t) => {
      const v = document.querySelector('video')
      return v?.readyState >= 2 && Math.abs(v.currentTime - t) < 0.5
    }, time)
  }
  await cueSong(0)
  await page.bringToFront()
  await page
    .getByRole('button', { name: 'Record tab audio', exact: true })
    .click()
  const finish = page.getByRole('button', { name: 'Finish & find chords' })
  await finish.waitFor({ timeout: 15000 })
  await video.evaluate((v) => v.play())
  console.log('Capturing', title)
  await page
    .getByText('Recording tab audio', { exact: true })
    .waitFor({ timeout: 12000 })
  await source.bringToFront()
  const duration = await video.evaluate((v) => v.duration)
  // Follow the player's Refresh prompt as a user would. The app has no
  // access to player controls, timestamps or audio outside the shared tab.
  let previous = 0
  let lastRefresh = 0
  const deadline = Date.now() + (duration + 300) * 1000
  while (previous < duration - 0.15) {
    if (Date.now() > deadline) throw Error('Playback timeout')
    const state = await video.evaluate((v) => ({
      time: v.currentTime,
      duration: v.duration,
      error: document.querySelector('.ytp-error-content-wrap')?.innerText,
    }))
    const refresh = state.error?.includes('Refresh')
    if (
      !refresh &&
      Math.abs(state.duration - duration) < 1 &&
      state.time >= previous - 0.05
    ) {
      previous = state.time
    } else {
      assert.ok(
        previous > 1 && refresh,
        state.error ?? 'Unexpected playback interruption',
      )
      assert.ok(
        previous - lastRefresh >= 1,
        `YouTube stalled again on ${title} at ${previous.toFixed(2)}s after refreshing`,
      )
      lastRefresh = previous
      await page.getByRole('button', { name: 'Pause recording' }).click()
      await source.goto(`${watchUrl}&t=${Math.floor(previous)}s`, {
        waitUntil: 'domcontentloaded',
      })
      await cueSong(previous)
      await page.getByRole('button', { name: 'Resume recording' }).click()
      await source.bringToFront()
      await video.evaluate((v) => v.play())
      console.log(title, 'resumed at', previous)
    }
    await source.waitForTimeout(100)
  }
  await page.bringToFront()
  await finish.click()
  await source.close()
}

async function verify({ url, title, capo, sounding, shapes, changes }) {
  const browser = await chromium.launch({
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH,
    ignoreDefaultArgs: ['--mute-audio'],
    args: [
      '--disable-audio-output',
      '--autoplay-policy=no-user-gesture-required',
      '--auto-select-tab-capture-source-by-title=' + title,
    ],
  })
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    // Keep the entire test session in a disposable browser profile.
    await page.route('**/api/songs**', (route) =>
      route.fulfill({ status: 404, json: {} }),
    )
    await page.goto(base + '/songbook', { waitUntil: 'domcontentloaded' })
    if (controls) await uploadControl(page, capo, shapes)
    else await recordReference(page, url, title)
    console.log('Analyzing', title)
    const chips = page.locator('.song-chart button')
    await page
      .locator('.song-chart button:enabled, .audio-analysis [role=alert]')
      .first()
      .waitFor({ timeout: 450000 })
    assert.ok(
      await chips.count(),
      await page.locator('.audio-analysis').innerText(),
    )
    const labels = () =>
      chips.evaluateAll((nodes) =>
        nodes.map((n) => n.firstChild.textContent.trim()),
      )
    const original = await labels()
    console.log(title, original.join(' '))

    const selector = page.getByLabel('Guitar shapes')
    await selector.selectOption(String(capo))
    const expected = shapes.split(' ')
    const chart = await labels()
    console.log('Capo', capo, chart.join(' '))

    const song = await page.evaluate(
      () => JSON.parse(localStorage.getItem('fretbloom.songbook.v1'))[0],
    )
    assert.equal(song.rawTab, '')
    assert.equal(song.chartCapo, capo)
    assert.equal(song.youtubeId, null)
    assert.equal(
      song.referenceVideoId,
      controls ? undefined : new URL(url).searchParams.get('v'),
    )
    assert.equal(song.audioAnalysis.source.kind, 'upload')
    const runs =
      song.audioAnalysis.progression ??
      (await chips.evaluateAll((nodes) =>
        nodes.map((node) => {
          const [minutes, seconds] = node
            .querySelector('span')
            .textContent.split(':')
            .map(Number)
          return { start: minutes * 60 + seconds }
        }),
      ))
    console.log(
      'Changes',
      runs.map((c, i) => [c.start, chart[i]]),
    )
    assert.deepEqual([...new Set(original)].slice(0, sounding.length), sounding)
    assert.deepEqual(
      controls ? chart : chart.slice(0, expected.length),
      expected,
    )
    if (controls) {
      runs.forEach((run, i) => assert.ok(Math.abs(run.start - i * 2) < 0.2))
      changes = expected.flatMap((label, i) =>
        label.endsWith('7') ? [[i * 2, label]] : [],
      )
    }
    assert.equal(runs.length, chart.length)
    console.log(
      song.title,
      expected.length,
      'reference runs matched, capo',
      capo,
    )
    const checkCurrent = async (label) => {
      await page.waitForFunction(
        (label) =>
          document.querySelector('.chord-card.now .chord-name')?.textContent ===
            label &&
          document
            .querySelector('.song-chart button[aria-current]')
            ?.firstChild.textContent.trim() === label &&
          document
            .querySelector('.chord-card.now .diagram')
            ?.getAttribute('aria-label') ===
            label + ' chord diagram',
        label,
        { timeout: 5000 },
      )
    }
    for (const [seconds, label] of changes) {
      const index = runs.findIndex(
        (c, i) => chart[i] === label && Math.abs(c.start - seconds) < 1,
      )
      assert.ok(index >= 0, `Missing ${label} near ${seconds}s`)
      await chips.nth(index).click()
      await checkCurrent(label)
      assert.ok(
        await page
          .locator('audio')
          .evaluate(
            (a, t) => Math.abs(a.currentTime - t) < 0.051,
            runs[index].start,
          ),
      )
    }
    // Let audio cross a change on its own, not just through a seek.
    const index = chart.indexOf(capo === 5 ? 'G7' : 'A7')
    await page
      .getByLabel('Song position', { exact: true })
      .fill((runs[index].start - 0.7).toFixed(1))
    await checkCurrent(chart[index - 1])
    await page.getByRole('button', { name: 'Play song', exact: true }).click()
    await checkCurrent(chart[index])
    await page.getByRole('button', { name: 'Pause song', exact: true }).click()
    assert.ok(
      await page
        .locator('audio')
        .evaluate(
          (a, t) => a.currentTime >= t - 0.002 && !a.muted && a.volume > 0,
          runs[index].start,
        ),
    )
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    )
    await page.locator('.songbook-back').click()
    await page.locator('.songbook-open').click()
    await page.locator('.song-chart button:enabled').first().waitFor()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('.songbook-open').click()
    await page.locator('.song-chart button:enabled').first().waitFor()
    assert.equal(await selector.inputValue(), String(capo))
    assert.deepEqual(await labels(), chart)
    await selector.selectOption('0')
    assert.deepEqual(await labels(), original)
    assert.deepEqual(errors, [])
    console.log(
      'PASS seek, playback, highlighted chord, diagram, reopen, reload and return to original key',
    )
    await page.close()
  } finally {
    await browser.close()
  }
}
for (const example of examples) {
  if (!process.env.CAPO || String(example.capo) === process.env.CAPO)
    await verify(example)
}
