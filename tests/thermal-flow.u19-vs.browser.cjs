// Serve the repository on localhost and run with THERMAL_URL and THERMAL_PLAYWRIGHT_MODULE.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.env.THERMAL_PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.THERMAL_URL || 'http://127.0.0.1:8766/tools/thermal-flow.html';

(async () => {
  const browser = await chromium.launch({ headless: true, channel: process.env.THERMAL_CHROME_CHANNEL });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const open = async url => {
      await page.goto(url);
      await page.waitForFunction(() => document.querySelectorAll('[data-look][data-ready=true]').length === PRESETS.length,
        null, { timeout: 90000 });
    };
    const quick = name => page.locator('#quickPalettes [data-palette="' + name + '"]');
    const selected = async name => {
      await page.waitForFunction(() => !_dirty && !_recording);
      assert.equal(await page.locator('#paletteName').textContent(), name);
      assert.equal(await quick(name).getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#paletteChoices [aria-pressed=true]').textContent(), name);
    };
    const composition = () => page.evaluate(() => {
      const record = stateRecord();
      delete record.lut.stops;
      return { record, time: playback.time, playing: playback.playing, frame: _frameTime, phase: _animT };
    });
    // At 800 × 800 the native preview and saved PNG have the same resolution.
    const pixels = base64 => page.evaluate(async data => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 800;
      const ctx = canvas.getContext('2d');
      if (data) {
        const img = new Image();
        img.src = 'data:image/png;base64,' + data;
        await img.decode();
        ctx.drawImage(img, 0, 0);
      } else ctx.drawImage(view, 0, 0);
      const rgba = ctx.getImageData(0, 0, 800, 800).data;
      const linear = Array.from({ length: 256 }, (_, i) => {
        const v = i / 255;
        return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      });
      let luminance = 0, blue = 0, orange = 0, dark = 0, upperDark = 0, bright = 0;
      const heights = Array(16).fill(0);
      const count = rgba.length / 4;
      for (let i = 0; i < rgba.length; i += 4) {
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        const y = .2126 * linear[r] + .7152 * linear[g] + .0722 * linear[b];
        luminance += y;
        if (y > .12) heights[Math.floor(((i / 4) % 800) / 50)]++;
        if (y < .01) { dark++; if (i < rgba.length / 2) upperDark++; }
        if (y > .4) bright++;
        if (b > g && g > r && b - r > 30) blue++;
        if (r > g && g > b && r - b > 30) orange++;
      }
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', rgba)));
      return { hash, luminance: luminance / count, blue, orange, heights: heights.map(n => n / 40000),
        dark: dark / count, upperDark: upperDark * 2 / count, bright: bright / count };
    }, base64);
    const exportTeam = async name => {
      await selected(name);
      const preview = await pixels();
      const pending = page.waitForEvent('download');
      await page.locator('#btnPng1').click();
      const png = fs.readFileSync(await (await pending).path());
      assert.equal(png.subarray(1, 4).toString(), 'PNG');
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [800, 800]);
      assert.deepEqual(await pixels(png.toString('base64')), preview);
      return preview;
    };

    await open(base + '?size=square800&palette=u19-blue');
    const before = await composition();
    const blue = await exportTeam('U19 VS 青');
    await quick('U19 VS 橙').click();
    const orange = await exportTeam('U19 VS 橙');
    assert.deepEqual(await composition(), before);
    const minTeamPixels = 800 * 800 * .1;
    assert.ok(blue.blue > minTeamPixels && !blue.orange && orange.orange > minTeamPixels && !orange.blue);
    assert.ok(Math.abs(blue.luminance - orange.luminance) < .01);
    console.log('PASS identical composition, separate hues, matching PNGs. Mean luminance', blue.luminance, orange.luminance);

    const project = await page.evaluate(() => projectSnapshot());
    const hash = await page.evaluate(() => encodeState());
    await page.locator('#btnUndo').click();
    await selected('U19 VS 青');
    assert.deepEqual(await pixels(), blue);
    await page.locator('#btnRedo').click();
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), orange);
    await quick('U19 VS 青').click();
    await page.evaluate(data => loadProject(data), project);
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), orange);

    await open(base + '?size=square800&palette=u19-orange');
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), orange);
    await open(base + '?palette=u19-blue#' + hash);
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), orange);
    console.log('PASS undo/redo, project, both palette URLs and shared-state priority');

    await open(base + '?size=square800&p=U19+Wave');
    await selected('U19');
    const wave = await composition();
    assert.equal(wave.record.field.linShape, 'wave');
    const mixed = await pixels();
    assert.ok(mixed.blue && mixed.orange);
    const teams = [];
    for (const name of ['U19 VS 青', 'U19 VS 橙']) {
      await quick(name).click();
      teams.push(await exportTeam(name));
      assert.deepEqual(await composition(), wave);
    }
    for (const frame of [mixed, ...teams]) {
      assert.ok(frame.dark > .48 && frame.upperDark > .8 && frame.bright > .16);
    }
    assert.ok(Math.abs(teams[0].luminance - teams[1].luminance) < .01);
    console.log('PASS U19 Wave keeps a dark upper half and a bright band across palettes');

    await page.locator('#btnShape').click();
    await selected('U19 VS 橙');
    const varied = await composition();
    assert.notEqual(varied.record.seed, wave.record.seed);
    assert.ok(varied.record.field.waveLayout > 0);
    delete varied.record.field.waveLayout;
    varied.record.seed = wave.record.seed;
    assert.deepEqual(varied, wave);
    await page.locator('#btnUndo').click();
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), teams[1]);
    await page.locator('#advanced > summary').click();
    await page.locator('#seed').fill('7');
    await page.locator('#seed').press('Enter');
    await selected('U19 VS 橙');
    assert.equal((await composition()).record.seed, 7);
    const alt = await pixels();
    assert.ok(alt.dark > .48 && alt.upperDark > .8);
    // A change in grain alone would not move the band by 10% of the canvas.
    assert.ok(alt.heights.some((h, i) => Math.abs(h - teams[1].heights[i]) > .1));
    const altUrl = base + '?size=square800&p=U19+Wave&seed=7&palette=u19-orange';
    await open(altUrl);
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), alt);
    console.log('PASS seed entry, shape-only shuffle, undo and direct URL reproduce distinct waves');

    await page.evaluate(() => { state.motion.on = true; seekTime(0); });
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), alt);
    await page.evaluate(() => seekTime(state.motion.loopSec));
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), alt);
    await page.evaluate(() => seekTime(2.5));
    const pausedWave = await exportTeam('U19 VS 橙');
    assert.notDeepEqual(pausedWave.hash, alt.hash);
    const saved = await page.evaluate(() => ({ url: encodeState(), project: projectSnapshot() }));
    await quick('U19 VS 青').click();
    await selected('U19 VS 青');
    const blueWave = await pixels();
    assert.ok(blueWave.heights.every((h, i) => Math.abs(h - pausedWave.heights[i]) < .025));
    await open(base + '?p=U19+Wave&seed=42#' + saved.url);
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), pausedWave);
    await page.locator('#btnShape').click();
    await page.evaluate(data => { seekTime(1); loadProject(data); }, saved.project);
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), pausedWave);
    console.log('PASS seamless loop, paused PNG, palette alignment and paused URL/project restoration');

    // The gallery borrows the actual preview renderer and must not commit any edits until selection.
    const initial = await composition();
    const history = () => page.evaluate(() => [UNDO.length, REDO.length]);
    const initialHistory = await history();
    const layouts = () => page.locator('#waveCards button').evaluateAll(cards => cards.map(b => b.dataset.layout));
    await page.locator('#btnWaveGallery').click();
    const first = await layouts();
    await page.locator('#waveNext').click();
    const second = await layouts();
    assert.equal(first.length, 6);
    assert.equal(new Set([...first, ...second]).size, 12);
    await page.locator('#wavePrev').click();
    assert.deepEqual(await layouts(), first);
    await page.keyboard.press('Escape');
    assert.deepEqual(await composition(), initial);
    assert.deepEqual(await history(), initialHistory);
    assert.deepEqual(await pixels(), pausedWave);
    await page.locator('#btnWaveGallery').click();
    const card = page.locator('#waveCards button').first();
    const expected = await card.evaluate(b => b.querySelector('canvas').toDataURL().split(',')[1]);
    await card.click();
    const chosen = await exportTeam('U19 VS 橙');
    assert.deepEqual(chosen, await pixels(expected));
    assert.equal((await composition()).time, initial.time);
    await page.locator('#btnUndo').click();
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), pausedWave);
    await page.locator('#btnRedo').click();
    await selected('U19 VS 橙');
    assert.deepEqual(await pixels(), chosen);
    const chosenHash = await page.evaluate(() => encodeState());
    await open(base + '?p=U19+Wave&layout=ring&gallery=1#' + chosenHash);
    await selected('U19 VS 橙');
    assert.equal(await page.locator('#waveGallery').isVisible(), false);
    assert.deepEqual(await pixels(), chosen);
    console.log('PASS two distinct pages, cancel, selection, PNG, history and saved layout');

    await open(base + '?size=square800&p=melt&palette=u19-blue&seed=19');
    await selected('U19 VS 青');
    const ribbon = await pixels();
    const setBlack = value => page.locator('input[type=range][aria-label="黒の面積"]').evaluate((el,v) => {
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await setBlack(80);
    const darker = await exportTeam('U19 VS 青');
    assert.ok(darker.dark > ribbon.dark + .1);
    const ribbonHash = await page.evaluate(() => encodeState());
    await setBlack(0);
    await selected('U19 VS 青');
    assert.deepEqual(await pixels(), ribbon);
    await open(base + '?p=U19+Wave&seed=7&black=20#' + ribbonHash);
    await selected('U19 VS 青');
    assert.equal((await composition()).record.field.mode, 'ribbon');
    assert.deepEqual(await pixels(), darker);
    console.log('PASS ribbon black area, zero reset and custom hash precedence');

    await open(base + '?size=square800&palette=u19-orange');
    await page.locator('[data-look="サーモフレーム"]').click();
    await page.locator('#framePlay').click();
    await page.waitForFunction(() => playback.time > .1);
    await page.locator('#framePlay').click();
    const paused = await composition();
    assert.ok(!paused.playing && paused.time > 0);
    await quick('U19 VS 青').click();
    await selected('U19 VS 青');
    assert.deepEqual(await composition(), paused);
    assert.deepEqual(errors, []);
    console.log('PASS paused motion retains its playhead and animation settings');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
