// BASE_URL=http://127.0.0.1:5387 CAPO=5 node e2e-recording-audit.mjs take.wav > chart.json
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { chromium } from 'playwright'

const file = process.argv[2] ?? process.env.AUDIO_PATH
const capo = Number(process.env.CAPO ?? 0)
const base = new URL(process.env.BASE_URL ?? 'http://127.0.0.1:5202')
assert.ok(file && statSync(file).isFile(), 'Provide a local audio file')
assert.ok(
  Number.isInteger(capo) && capo >= 0 && capo <= 11,
  'CAPO must be 0–11',
)
assert.ok(
  ['http:', 'https:'].includes(base.protocol) &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname),
  'BASE_URL must be local',
)

const browser = await chromium.launch({
  channel: 'chromium',
  executablePath: process.env.CHROMIUM_PATH,
})
try {
  const context = await browser.newContext({
    baseURL: base.origin,
    serviceWorkers: 'block',
  })
  let replay = false
  await context.route('**/*', (route) => {
    const request = route.request()
    const { origin, pathname } = new URL(request.url())
    if (origin !== base.origin || pathname.startsWith('/api/youtube'))
      return route.abort()
    if (pathname.startsWith('/api/songs'))
      return route.fulfill({ status: 404, json: {} })
    if (pathname.startsWith('/api/analysis/v1/jobs')) {
      if (
        replay ||
        (request.method() === 'POST' &&
          request.postDataJSON().source.kind !== 'upload')
      )
        return route.abort()
    }
    return route.continue()
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const click = (name) =>
    page.getByRole('button', { name, exact: true }).click()
  const chips = page.locator('.song-chart button:enabled')
  const selector = page.getByLabel('Guitar shapes')
  const labels = () =>
    chips.evaluateAll((nodes) =>
      nodes.map((n) => n.firstChild.textContent.trim()),
    )
  await page.goto('/songbook')
  await page.getByLabel('Upload recording').setInputFiles(file)
  const uploadError = page.locator('.songbook-warn[role=alert]')
  if (await uploadError.isVisible()) throw Error(await uploadError.innerText())
  await click('Find chords')
  const failure = page
    .locator('.audio-analysis [role=alert]')
    .or(page.getByText(/No clear chords found/))
  await chips.first().or(failure).first().waitFor({ timeout: 450_000 })
  if (!(await chips.count())) throw Error(await failure.first().innerText())
  const original = await labels()
  await selector.selectOption(String(capo))
  const shapes = await labels()

  // The UI rounds to tenths. Use the saved spans for full precision and gaps.
  const song = await page.evaluate(
    () => JSON.parse(localStorage.getItem('fretbloom.songbook.v1'))[0],
  )
  assert.equal(song.rawTab, '')
  assert.equal(song.youtubeId, null)
  assert.equal(song.audioAnalysis.source.kind, 'upload')
  const { analysis, progression } = song.audioAnalysis
  const { duration, engineVersion } = analysis
  const spans =
    progression ?? analysis.harmony.filter((event) => event.kind === 'chord')
  const chart = []
  for (const span of spans) {
    const { start, end } = span
    const sounding = span.label ?? span.primary.label
    const last = chart.at(-1)
    if (last?.sounding === sounding && start <= last.end) last.end = end
    else chart.push({ start, end, sounding, label: shapes[chart.length] })
  }
  assert.deepEqual(
    chart.map((chord) => chord.sounding),
    original,
  )
  assert.equal(shapes.length, chart.length)

  const diagrams = new Set()
  async function checkPlayer(index) {
    const { start, label } = chart[index]
    await chips.nth(index).click()
    await page
      .locator(
        `.song-chart li:nth-child(${index + 1}) button[aria-current="time"]`,
      )
      .waitFor()
    const card = page.locator('.chord-card.now')
    assert.equal(await card.locator('.chord-name').innerText(), label)
    const diagram = card.locator('.diagram')
    if (await diagram.isVisible()) {
      assert.equal(
        await diagram.getAttribute('aria-label'),
        label + ' chord diagram',
      )
      diagrams.add(label)
    }
    const time = await page
      .locator('audio')
      .evaluate((audio) => audio.currentTime)
    assert.ok(
      Math.abs(time - start) < 0.051,
      `Expected ${start}s, got ${time}s`,
    )
    await click('Play song')
    await page.waitForFunction(
      (target) => {
        const audio = document.querySelector('audio')
        return (
          !audio.paused &&
          !audio.muted &&
          audio.volume > 0 &&
          audio.currentTime > target
        )
      },
      time + Math.min(0.35, (duration - time) / 2),
      { timeout: 5000 },
    )
    await click('Pause song')
  }

  // Start away from the first chord, even for a single sustained chord.
  await page
    .getByLabel('Song position', { exact: true })
    .fill(String(Math.round((duration / 4) * 10) / 10))
  await checkPlayer(Math.floor(chart.length / 2))
  replay = true
  await page.reload()
  await page.locator('.songbook-open').click()
  await chips.first().waitFor()
  assert.equal(await selector.inputValue(), String(capo))
  assert.deepEqual(await labels(), shapes)
  await checkPlayer(0)
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      engineVersion,
      duration,
      capo,
      diagrams: [...diagrams],
      chart,
    }),
  )
} finally {
  await browser.close()
}
