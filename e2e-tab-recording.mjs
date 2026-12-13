// Run against npm run dev:full. Simulate one connection failure before the real upload.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { renderPcm, wav16 } from './validation/live/fixtures.mjs'

const base = new URL(process.env.BASE_URL ?? 'http://127.0.0.1:5202')
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))
const videoId = 'triadsCGAmF'
const sourceTitle = 'Fretbloom synthetic guitar'
const chords = [
  ['C', [48, 52, 55, 60, 64]],
  ['G', [43, 47, 50, 55, 59, 67]],
  ['Am', [45, 52, 57, 60, 64]],
  ['F', [41, 48, 53, 57, 60, 65]],
]
const seconds = chords.length * 2
const buffer = Buffer.from(
  wav16(
    renderPcm({
      seconds,
      concertAHz: 440,
      events: chords.map(([, midis], i) => ({
        kind: 'pluck',
        midis,
        start: i * 2,
        end: i * 2 + 2,
      })),
    }),
  ),
)

const browser = await chromium.launch({
  // Set CHROMIUM_PATH to a recent full Chromium if v143 crashes on stop.
  channel: 'chromium',
  executablePath: process.env.CHROMIUM_PATH,
  // Muting Chromium silences the captured tab too. Disable speaker output only.
  ignoreDefaultArgs: ['--mute-audio'],
  args: [
    '--disable-audio-output',
    '--autoplay-policy=no-user-gesture-required',
    '--auto-select-tab-capture-source-by-title=' + sourceTitle,
  ],
})
async function analyze(capture) {
  const context = await browser.newContext({ baseURL: base.origin })
  const errors = []
  const jobs = []
  await context.route('**/*', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== base.origin || url.pathname.startsWith('/api/youtube')) {
      if (url.href.includes('youtube')) errors.push(url.href)
      return route.abort()
    }
    if (
      url.pathname === '/api/analysis/v1/jobs' &&
      request.method() === 'POST'
    ) {
      const source = request.postDataJSON().source
      jobs.push(source.kind)
      if (source.kind !== 'upload') return route.abort()
      if (capture && jobs.length === 1) return route.abort('connectionfailed')
    }
    return route.continue()
  })
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  try {
    await page.goto('/songbook')
    if (capture) {
      const source = await context.newPage()
      await source.route('**/guitar', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: `<title>${sourceTitle}</title><audio src="/guitar.wav"></audio>`,
        }),
      )
      await source.route('**/guitar.wav', (route) =>
        route.fulfill({ contentType: 'audio/wav', body: buffer }),
      )
      await source.goto('/guitar')
      await page.bringToFront()
      await page
        .locator('#song-video-link')
        .fill('https://music.youtube.com/watch?v=' + videoId)
      await button('Record tab audio').click()
      const finish = button('Finish & find chords')
      await finish.waitFor({ timeout: 10000 })
      await button('Pause recording').click()
      await page.getByText('Recording paused', { exact: true }).waitFor()
      await button('Resume recording').click()
      await source.locator('audio').evaluate((audio) => audio.play())
      await page
        .getByText('Recording tab audio', { exact: true })
        .waitFor({ timeout: 5000 })
      await source.waitForFunction(() => document.querySelector('audio').ended)
      await finish.click()
      await button('Keep a copy of this recording').waitFor({ timeout: 10000 })
      assert.equal(
        await page.evaluate(
          () =>
            JSON.parse(localStorage.getItem('fretbloom.songbook.v1') ?? '[]')
              .length,
        ),
        0,
      )
      await button('Try again').click()
    } else {
      await page.getByLabel('Upload recording').setInputFiles({
        name: 'guitar.wav',
        mimeType: 'audio/wav',
        buffer,
      })
      await button('Find chords').click()
    }
    const chips = page.locator('.song-chart button:enabled')
    await chips.first().waitFor({ timeout: 30000 })
    const chart = await chips.evaluateAll((nodes) =>
      nodes.map((node) => {
        const [minutes, seconds] = node
          .querySelector('span')
          .textContent.split(':')
          .map(Number)
        return {
          label: node.firstChild.textContent.trim(),
          start: minutes * 60 + seconds,
        }
      }),
    )
    const labels = chart.map((chord) => chord.label)
    const song = await page.evaluate(
      () => JSON.parse(localStorage.getItem('fretbloom.songbook.v1'))[0],
    )
    const { analysis } = song.audioAnalysis
    console.log(
      capture ? 'Tab' : 'Upload',
      analysis.engineVersion,
      analysis.duration.toFixed(2) + 's',
      labels.join(' '),
      chart.map((c) => c.start),
      analysis.polyphonicNotes.length,
      'notes',
    )
    for (const [i, [label]] of chords.entries()) {
      assert.ok(
        analysis.harmony.some(
          (event) =>
            event.primary?.label === label &&
            event.start < i * 2 + 1.75 &&
            event.end > i * 2 + 0.25,
        ),
        'Missing ' + label + ' in raw harmony',
      )
    }
    assert.ok(analysis.polyphonicNotes.length > 0)
    assert.equal(song.audioAnalysis.source.kind, 'upload')
    assert.equal(await page.locator('iframe').count(), 0)
    assert.equal(song.youtubeId, null)
    assert.equal(song.referenceVideoId, capture ? videoId : undefined)
    assert.deepEqual(
      labels,
      chords.map(([label]) => label),
    )
    assert.ok(Math.abs(analysis.duration - seconds) < 0.35)
    await button('Play song').click()
    await page.waitForFunction(
      () =>
        document.querySelector('audio')?.currentTime > 2 &&
        document
          .querySelector('.song-chart button[aria-current="time"]')
          ?.firstChild.textContent.trim() === 'G' &&
        document.querySelector('.chord-card.now .chord-name')?.textContent ===
          'G',
      undefined,
      { timeout: 5000 },
    )
    await button('Pause song').click()
    if (capture) {
      await page.reload()
      await page.locator('.songbook-open').click()
      await chips.nth(2).click({ timeout: 5000 })
      await button('Play song').click()
      await page.waitForFunction(
        () =>
          document.querySelector('audio')?.currentTime > 4.2 &&
          document.querySelector('.chord-card.now .chord-name')?.textContent ===
            'Am',
        undefined,
        { timeout: 5000 },
      )
    }
    assert.deepEqual(jobs, capture ? ['upload', 'upload'] : ['upload'])
    assert.deepEqual(errors, [])
    return chart
  } catch (error) {
    console.error(
      errors,
      jobs,
      await page
        .locator('body')
        .innerText({ timeout: 2000 })
        .catch(() => 'closed'),
    )
    throw error
  } finally {
    await context.close()
  }
}
try {
  const direct = await analyze(false)
  const tab = await analyze(true)
  for (const [i, chord] of direct.entries()) {
    assert.equal(tab[i].label, chord.label)
    assert.ok(Math.abs(tab[i].start - chord.start) < 0.25)
  }
  console.log(
    'PASS tab audio survives a failed upload, matches direct upload and replays with chords after reload',
  )
} finally {
  await browser.close()
}
