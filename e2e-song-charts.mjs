// Opt-in public YouTube imports against the local full-mix server.
// The reference sheets describe shapes. Adjacent repeated strums are one held chord.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const base = process.env.BASE_URL ?? 'http://127.0.0.1:5202'
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname))
const streetVerse = 'C G C G'
const streetChorus = 'C G C A7 D7'
const examples = [
  {
    url: 'https://music.youtube.com/watch?v=iChaEFS0HGo',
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
const browser = await chromium.launch()
try {
  for (const { url, capo, sounding, shapes, changes } of examples) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    // Keep the entire test session in a disposable browser profile.
    await page.route('**/api/songs**', (route) =>
      route.fulfill({ status: 404, json: {} }),
    )
    await page.goto(base + '/songbook', { waitUntil: 'domcontentloaded' })
    await page.getByLabel('YouTube link').fill(url)
    await page.getByRole('button', { name: 'Find chords' }).click()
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
    assert.deepEqual([...new Set(original)].slice(0, sounding.length), sounding)
    const selector = page.getByLabel('Guitar shapes')
    await selector.selectOption(String(capo))
    const expected = shapes.split(' ')
    const chart = await labels()
    assert.deepEqual(chart.slice(0, expected.length), expected)
    const song = await page.evaluate(
      () => JSON.parse(localStorage.getItem('fretbloom.songbook.v1'))[0],
    )
    assert.equal(song.rawTab, '')
    assert.equal(song.chartCapo, capo)
    assert.equal(song.youtubeId, new URL(url).searchParams.get('v'))
    const runs = song.audioAnalysis.progression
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
            (a, t) => Math.abs(a.currentTime - t) < 0.02,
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
    assert.equal(await selector.inputValue(), String(capo))
    assert.deepEqual(await labels(), chart)
    await selector.selectOption('0')
    assert.deepEqual(await labels(), original)
    assert.deepEqual(errors, [])
    console.log(
      'PASS seek, playback, highlighted chord, diagram, reopen, reload and return to original key',
    )
    await page.close()
  }
} finally {
  await browser.close()
}
