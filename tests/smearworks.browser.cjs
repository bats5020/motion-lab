// PLAYWRIGHT_MODULE=/path/to/playwright node tests/smearworks.browser.cjs
// SMEARWORKS_BASELINE に変更前の HTML を指定すると、既存の配色の全画素も比較する。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = 'https://smearworks.test/tools/smearworks.html';
const root = path.resolve(__dirname, '..');

async function loadBars(page) {
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 800; c.height = 1200;
    const g = c.getContext('2d');
    // 緑と青は R が同じ。赤成分だけ参照する実装では境界を検出できない。
    for (const [x, y, color] of [[0,0,'#e43529'],[224,0,'#1ac982'],[496,0,'#1a42d8'],[0,876,'#e4b01a']]) {
      g.fillStyle = color;
      g.fillRect(x, y, c.width, c.height);
    }
    return c.toDataURL().split(',')[1];
  });
  await page.setInputFiles('#file', {name:'bars.png', mimeType:'image/png', buffer:Buffer.from(png, 'base64')});
  await page.locator('#info').filter({hasText:'bars.png'}).waitFor();
}

async function download(page, selector) {
  const pending = page.waitForEvent('download');
  await page.click(selector);
  return fs.readFileSync(await (await pending).path());
}

// プレビューは再描画と同じフレームで取得。PNG は実際のダウンロードをデコードする。
async function pixels(page, png) {
  return page.evaluate(async base64 => {
    let image;
    if (base64) {
      image = await createImageBitmap(await (await fetch('data:image/png;base64,' + base64)).blob());
    } else {
      document.querySelector('#blur').dispatchEvent(new Event('input'));
      await new Promise(requestAnimationFrame);
      image = document.querySelector('#gl');
    }
    const {width, height} = image, canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const g = canvas.getContext('2d');
    g.drawImage(image, 0, 0);
    const data = g.getImageData(0,0,width,height).data;
    const rgb = (x,y) => {
      const start = 4*(Math.floor(y*height)*width + Math.floor(x*width));
      return Array.from(data.subarray(start, start+3));
    };
    const hash = await crypto.subtle.digest('SHA-256', data);
    return {width, height, hash:Array.from(new Uint8Array(hash)).join(','),
      ramp:Array.from({length:256}, (_, i) => rgb(.9, (i+.5)/256)),
      center:rgb(.24,.47), inside:rgb(.3,.65), tail:rgb(.73,.47), bottom:rgb(.73,.82)};
  }, png?.toString('base64'));
}

async function checkBoth(page, label, check) {
  const preview = await pixels(page);
  await page.click('#mlExport');
  const png = await pixels(page, await download(page, '#mlUnifiedExport .ml-export-primary button'));
  assert.deepEqual([preview.width, preview.height, png.width, png.height], [1000,1500,1333,2000]);
  console.log(label, 'PNG', png.center, png.inside, png.tail, png.bottom);
  for (const image of [preview, png]) check(image);
  return png.hash;
}

async function compareLegacy(page, baseline) {
  const old = await page.context().newPage();
  await old.route(url, route => route.fulfill({path:baseline, contentType:'text/html'}));
  await old.goto(url);
  assert.equal((await pixels(page)).hash, (await pixels(old)).hash, 'サンプルのプレビュー');
  const exported = async p => pixels(p, await download(p, '#export'));
  assert.equal((await exported(page)).hash, (await exported(old)).hash, 'サンプルのPNG');
  await loadBars(old); await loadBars(page);
  for (const mode of ['0','1','2','3','4','5','solid']) {
    for (const p of [page, old]) {
      if (mode === 'solid') await p.click('[data-cmode=solid]');
      else await p.selectOption('#gradSel', mode);
    }
    assert.equal((await pixels(page)).hash, (await pixels(old)).hash, '白黒のプレビュー ' + mode);
    if (mode === '0' || mode === 'solid') {
      assert.equal((await exported(page)).hash, (await exported(old)).hash, '白黒のPNG ' + mode);
    }
  }
  console.log('サンプルと合成素材で白黒のプレビュー8種、PNG 3種は変更前と全画素一致');
  if (await old.locator('[data-photo=color]').count()) {
    for (const p of [page, old]) {
      await p.click('[data-photo=color]'); await p.click('[data-cmode=grad]');
    }
    for (const mode of ['0','1','2','3','4','5']) {
      for (const p of [page, old]) await p.selectOption('#gradSel', mode);
      assert.equal((await pixels(page)).hash, (await pixels(old)).hash, 'カラーのプレビュー ' + mode);
    }
    assert.equal((await exported(page)).hash, (await exported(old)).hash, 'カラーのPNG');
    console.log('カラーの既存6配色のプレビュー、PNG 1種も全画素一致');
  }
  await old.close();
  await page.click('#reset');
}

async function checkVortex(page, mode, range) {
  const gradient = () => page.locator('#gradSel option:checked').textContent();
  const choose = label => page.selectOption('#gradSel', {label});
  const name = 'U19 Vortex';
  await page.goto(url+'?photo=color&gradient=u19-vortex');
  await mode('[data-photo=color]', true);
  assert.equal(await gradient(), name);
  assert.equal(await page.getAttribute('[data-gsrc=lum]', 'aria-pressed'), 'true');
  assert.equal(await page.inputValue('#goff'), '-0.02');
  assert.equal(await page.inputValue('#hl'), '0');
  const initial = (await pixels(page)).hash;
  await choose('VALO ペーパー');
  const highlight = page.getByRole('spinbutton', {name:'明るい部分の抜け', exact:true});
  await highlight.fill('60'); await highlight.press('Enter');
  assert.equal(await page.inputValue('#hl'), '0.6');
  await choose(name);
  assert.equal((await pixels(page)).hash, initial, 'メニュー選択と直リンク');
  await page.keyboard.press('Control+z');
  assert.equal(await gradient(), 'VALO ペーパー');
  assert.equal(await page.inputValue('#hl'), '0.6');
  await page.keyboard.press('Control+Shift+z');
  assert.equal((await pixels(page)).hash, initial);
  for (const src of ['dir','ring','lum']) {
    await page.click('[data-gsrc='+src+']');
    assert.equal((await pixels(page)).hash === initial, src === 'lum', 'グラデーションの基準 ' + src);
  }

  // 左は色を残す赤、右は黒から白まで256段階。各帯の中央で輝度と配色の対応を調べる。
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1024; c.height = 1536;
    const g = c.getContext('2d');
    g.fillStyle = '#e43529'; g.fillRect(0,0,512,c.height);
    for (let i=0; i<256; i++) {
      g.fillStyle = 'rgb('+[i,i,i]+')'; g.fillRect(512,i*6,512,6);
    }
    return c.toDataURL().split(',')[1];
  });
  const loadRamp = async () => {
    await page.setInputFiles('#file', {name:'ramp.png', mimeType:'image/png', buffer:Buffer.from(png, 'base64')});
    await page.locator('#info').filter({hasText:'ramp.png'}).waitFor();
  };
  await loadRamp();
  const blurred = await checkBoth(page, 'U19 Vortex＋ブラー・残像', p => {
    assert.deepEqual(p.center, [228,53,41]);
    assert.notEqual(new Set(p.tail).size, 1);
  });
  await range('blur', 0); await range('echo', 0);
  // 参照元の色テーブルを直接使い、共有されたトーンとテクセル間の線形補間で期待値を計算。
  const source = fs.readFileSync(path.join(root, 'tools/u19-vortex.html'), 'utf8');
  const lut = vm.runInNewContext(source.slice(source.indexOf('const STOPS='), source.indexOf('/* ================= WebGL'))+';lutPx');
  assert.equal(lut.length, 512*4);
  const plain = await checkBoth(page, name, p => {
    assert.deepEqual(p.center, [228,53,41]);
    let maxError = 0;
    p.ramp.forEach((rgb,i) => {
      const t = Math.min(1, Math.max(0, (i/255-.5)*1.15+.5-.02))*511;
      const j = Math.min(510, Math.floor(t));
      rgb.forEach((value,ch) => {
        const expected = Math.round(lut[4*j+ch]*(1-(t-j)) + lut[4*(j+1)+ch]*(t-j));
        maxError = Math.max(maxError, Math.abs(value - expected));
      });
    });
    console.log(p.width, '256階調の最大誤差', maxError, 'RGB', [0,128,166,203,255].map(i => p.ramp[i]));
    assert.ok(maxError <= 2, 'GPUの半精度と8bit丸めの許容差を超えている');
  });
  assert.notEqual(blurred, plain);
  await highlight.fill('24'); await highlight.press('Enter');
  await range('goff', .1);
  const adjusted = (await pixels(page)).hash;
  await page.fill('#presetName', '渦の配色'); await page.click('#presetSave');
  const json = await download(page, '#presetOut');
  const saved = JSON.parse(json).presets.find(p => p.name === '渦の配色');
  assert.deepEqual([saved.grad.gamma, saved.grad.con, saved.grad.off, saved.look.vortexHl], [1,1.15,.1,.24]);
  await page.goto(url); await mode('[data-photo=mono]', true);
  await page.selectOption('#presetSel', {label:'渦の配色'});
  assert.equal(await gradient(), name);
  await loadRamp();
  assert.equal((await pixels(page)).hash, adjusted, 'ブラウザに保存したプリセット復元');
  await page.click('#reset');
  saved.name = 'JSON再読込';
  await page.setInputFiles('#presetFile', {name:'vortex.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(saved))});
  await page.selectOption('#presetSel', {label:saved.name});
  await mode('[data-photo=color]', true);
  assert.equal((await pixels(page)).hash, adjusted, '色の位置と抜けを含むプリセット復元');
  assert.equal(await page.locator('#gradSel option').count(), 7);
}

(async () => {
  const browser = await chromium.launch({channel:process.env.SMEARWORKS_CHANNEL || 'chrome'});
  try {
    const context = await browser.newContext({viewport:{width:1440,height:900}, acceptDownloads:true});
    await context.route('**/*', route => {
      const name = new URL(route.request().url()).pathname;
      if (name === '/tools/smearworks.html' || /^\/shared\/[\w-]+\.(css|js)$/.test(name))
        return route.fulfill({path:path.join(root,name)});
      return route.abort();
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    if (process.env.SMEARWORKS_BASELINE) await compareLegacy(page, process.env.SMEARWORKS_BASELINE);
    else await loadBars(page);

    const color = '[data-photo=color]', mono = '[data-photo=mono]';
    const red = [228,53,41], green = [26,201,130], blue = [26,66,216], yellow = [228,176,26];
    const range = (id, value) => page.locator('#' + id).evaluate((el, v) => {
      el.value = v; el.dispatchEvent(new Event('input', {bubbles:true}));
    }, value);
    const mode = async (name, overlay) => {
      assert.equal(await page.getAttribute(name, 'aria-pressed'), 'true');
      assert.equal(await page.isChecked('#overlay'), overlay);
      assert.equal(await page.isVisible('#colorPanel'), overlay);
      assert.equal(await page.locator('#ov ellipse').count(), overlay ? 2 : 0);
      assert.equal(await page.locator('#ov [data-h=center]').count(), 1);
    };
    await mode(mono, true);
    const legacy = await checkBoth(page, '白黒＋グラデーション', p => {
      assert.equal(new Set(p.center).size, 1);
      assert.equal(new Set(p.inside).size, 1);
      assert.notDeepEqual(p.tail, blue);
    });
    await page.click(color);
    await mode(color, true);
    await page.keyboard.press('Control+z'); await mode(mono, true);
    await page.keyboard.press('Control+Shift+z'); await mode(color, true);
    await checkBoth(page, 'カラー＋グラデーション', p => {
      assert.deepEqual(p.center, red); assert.notDeepEqual(p.tail, blue);
    });
    await page.click('[data-cmode=solid]');
    await checkBoth(page, 'カラー＋単色', p => {
      assert.deepEqual(p.center, red); assert.ok(p.tail[0] > 175 && p.tail[1] === 0);
    });
    await page.uncheck('#overlay'); await mode(color, false);
    await page.keyboard.press('Control+z'); await mode(color, true);
    await page.keyboard.press('Control+Shift+z'); await mode(color, false);
    await range('echo', 0); await range('blur', 0);
    await checkBoth(page, '全面カラー・効果なし', p => {
      assert.deepEqual([p.center,p.inside,p.tail,p.bottom], [red,green,blue,yellow]);
    });
    await range('focus', 0); await range('blur', .8); await range('flat', 1);
    const smear = await checkBoth(page, '横への流れ', p => {
      assert.deepEqual(p.center, red); assert.deepEqual(p.bottom, yellow);
      assert.ok(p.tail[0] === 26 && p.tail[1] > 130 && p.tail[2] < 180);
    });
    await range('flat', 0);
    await checkBoth(page, '放射ブラー', p => {
      assert.ok(p.bottom[0] < 160 && p.bottom[2] > 60);
      assert.ok(p.inside[0] > 60 && p.inside[1] < 185);
    });
    await page.check('#overlay');
    await checkBoth(page, '楕円内の放射ブラー＋単色', p => {
      assert.ok(p.inside[0] > 60 && p.inside[1] < 185);
      assert.ok(p.tail[0] > 175 && p.tail[1] === 0);
    });
    await page.uncheck('#overlay');
    await page.locator('#before').hover(); await page.mouse.down();
    assert.deepEqual((await pixels(page)).tail, blue);
    await page.mouse.up();
    assert.notDeepEqual((await pixels(page)).tail, blue);
    await range('blur', 0); await range('echo', .9);
    await checkBoth(page, '残像のみ', p => {
      assert.deepEqual(p.center, red); assert.ok(p.tail[1] > 170 && p.tail[2] < 155);
    });

    const contrast = page.getByRole('spinbutton', {name:'コントラスト', exact:true});
    await contrast.fill('1.25'); await contrast.press('Enter');
    await page.click(mono); assert.equal(await page.inputValue('#con'), '1.7');
    await page.click(color); assert.equal(await page.inputValue('#con'), '1.25');
    await page.fill('#presetName', '色テスト'); await page.click('#presetSave');
    const json = await download(page, '#presetOut');
    const saved = JSON.parse(json).presets[0].look;
    assert.deepEqual([saved.photo,saved.overlay,saved.colorCon,saved.con], ['color',false,1.25,1.7]);
    await page.reload(); await page.selectOption('#presetSel', {label:'色テスト'});
    await mode(color, false); assert.equal(await page.inputValue('#con'), '1.25');
    await page.click('#reset'); await mode(mono, true);
    await page.setInputFiles('#presetFile', {name:'v1.json',mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify([{name:'旧版',v:1,look:{cmode:'grad'}}, ...JSON.parse(json).presets]))});
    await page.selectOption('#presetSel', {label:'色テスト'}); await mode(color,false);
    await page.selectOption('#presetSel', {label:'旧版'}); await mode(mono,true);
    await loadBars(page);
    assert.equal((await pixels(page, await download(page, '#export'))).hash, legacy);
    await page.goto(url+'?photo=color'); await mode(color, false);
    await loadBars(page); await mode(color, false);
    await range('focus',0); await range('blur',.8); await range('flat',1); await range('echo',0);
    assert.equal((await pixels(page, await download(page, '#export'))).hash, smear);
    console.log('Before、履歴、仕上げ、プリセット再読込と旧版JSON、初期化、直リンクを確認');
    await checkVortex(page, mode, range);
    for (const width of [1440,1024,821,390]) {
      await page.setViewportSize({width,height:800});
      for (const overlay of [true,false]) {
        await page.setChecked('#overlay', overlay);
        const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('#panel, #panel .seg, #panel .check, #panel button, #gradSel, #lutbar')]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.id || el.textContent.slice(0,24)));
        assert.deepEqual(overflow, [], '表示幅 ' + width);
      }
    }
    assert.deepEqual(errors, []);
    console.log('4幅 × 色面オン・オフで横はみ出しなし');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
