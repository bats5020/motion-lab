// Sponsor Frame の実ブラウザ確認。Run: PLAYWRIGHT_MODULE=/path/to/playwright node tests/sponsor-frame.browser.cjs
// H.264 のエンコードが要るので、インストール済みの Google Chrome を使う（Playwright 同梱の Chromium には無い）。
// 素材はページ内で作る合成画像だけ。書き出した MP4 はリポジトリの外（SPONSOR_FRAME_QA_OUTPUT）に置く。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const output = process.env.SPONSOR_FRAME_QA_OUTPUT || '/tmp/motion-lab-sponsor-frame-qa';
fs.mkdirSync(output, { recursive: true });
const types = {'.css':'text/css','.js':'text/javascript','.html':'text/html'};
const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.resolve(root, '.' + (pathname.endsWith('/') ? pathname + 'index.html' : pathname));
  if (!file.startsWith(root + path.sep)) {res.writeHead(403).end();return;}
  fs.readFile(file, (error, data) => {if(error){res.writeHead(404).end();return;}res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');res.end(data);});
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/tools/sponsor-frame.html`;
  const browser = await chromium.launch({ headless: true, channel: process.env.SPONSOR_FRAME_CHANNEL || 'chrome' });
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}, acceptDownloads:true});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => {if(m.type()==='error'&&!/404/.test(m.text()))errors.push(m.text());});
    await page.goto(url, {waitUntil:'load'});
    assert.equal(await page.isVisible('#empty'), true);
    assert.match(await page.textContent('#exStatus'), /枠の画像/);

    // 合成素材：500×200 の枠 1 枚、ロゴ 3 枚、設定JSON。まとめて渡して自動で振り分けられること
    await page.evaluate(async () => {
      const png = (w, h, paint, name) => new Promise(res => {const c=document.createElement('canvas');c.width=w;c.height=h;paint(c.getContext('2d'));c.toBlob(b=>res(new File([b],name,{type:'image/png'})),'image/png');});
      const files = [
        await png(500,200,g=>{g.fillStyle='#000';g.fillRect(0,0,500,200);g.strokeStyle='#52d0e1';g.lineWidth=2;g.strokeRect(6,6,488,188);},'frame.png'),
        await png(600,240,g=>{g.fillStyle='#fff';g.fillRect(0,0,600,240);},'a.png'),
        await png(300,300,g=>{g.fillStyle='#f0a';g.beginPath();g.arc(150,150,140,0,7);g.fill();},'b.png'),
        await png(200,60,g=>{g.fillStyle='#fff';g.font='bold 48px sans-serif';g.fillText('LOGO',20,48);},'ロゴ.png'),
        new File([JSON.stringify({logos:[{file:'b.png',scale:40,x:0,y:0},{file:'ロゴ.png'.normalize('NFD'),scale:100,x:1,y:.5},{file:'a.png',scale:25,x:0,y:0}],secondsPerLogo:1,fadeSeconds:.25,frame:'frame.png'})],'sponsor-frame.json',{type:'application/json'})
      ];
      // 設定JSON と一緒に入れたときは、JSON に無い画像（控えの枠・確認用の画像）を使わない
      files.push(await png(500,200,g=>{g.fillStyle='#f00';g.fillRect(0,0,500,200);},'frame_spare.png'), await png(80,80,g=>{g.fillStyle='#0f0';g.fillRect(0,0,80,80);},'note.png'));
      const result = await window.SponsorFrame.addFiles(files);
      if (result.skipped !== 2 || result.failed.length) throw new Error('unexpected load result ' + JSON.stringify(result));
    });
    assert.equal(await page.isVisible('#empty'), false);
    assert.deepEqual(await page.evaluate(() => SponsorFrame.state.logos.map(l => [l.file, l.scale, !!l.src])), [['b.png',40,true],['ロゴ.png',100,true],['a.png',25,true]]);
    assert.match(await page.textContent('#meta'), /ロゴ 3 点 × 1 秒 ＝ 3\.00 秒（180 コマ）/);
    assert.equal(await page.textContent('#frameName'), '枠：frame.png');

    // コマの中身：切り替わりは枠だけ、表示中は中央が白（a.png は 3 番目）
    const centre = f => page.evaluate(f => {const out=new Uint8Array(500*200*3);SponsorFrame.composeFrame(f,out);return [out[(100*500+250)*3],out[(100*500+250)*3+1],out[(100*500+250)*3+2]];}, f);
    assert.deepEqual(await centre(120), [0,0,0]);
    assert.deepEqual(await centre(150), [255,255,255]);
    assert.deepEqual(await centre(127), [119,119,119]);   // 7/15 → 255×7/15 = 119
    assert.deepEqual(await centre(30), [255,0,170]);

    // 0コマ目からの再生。画面更新の時刻がクリックより前でも（実機の Chrome ではこれが普通）進むこと
    const played = await page.evaluate(async () => {
      const seek=document.querySelector('#seek'),play=document.querySelector('#play');
      seek.value=0;seek.dispatchEvent(new Event('input',{bubbles:true}));
      const real=window.requestAnimationFrame;window.requestAnimationFrame=cb=>real(t=>cb(t-20));
      play.click();await new Promise(r=>setTimeout(r,600));window.requestAnimationFrame=real;
      const frame=Number(seek.value),label=play.textContent;play.click();
      return {frame,label,after:play.textContent,time:document.querySelector('#time').textContent};
    });
    assert.ok(played.frame > 10 && played.frame < 70, 'played ' + JSON.stringify(played));
    assert.match(played.label, /停止/);assert.match(played.after, /再生/);

    // 並べ替え・削除・数値
    await page.locator('#logos .logo').nth(0).getByRole('button',{name:'下へ'}).click();
    assert.deepEqual(await page.evaluate(() => SponsorFrame.state.logos.map(l => l.file)), ['ロゴ.png','b.png','a.png']);
    await page.locator('#logos .logo').nth(2).dragTo(page.locator('#logos .logo').nth(0));
    assert.deepEqual(await page.evaluate(() => SponsorFrame.state.logos.map(l => l.file)), ['a.png','ロゴ.png','b.png']);
    await page.locator('#logos .logo').nth(0).locator('input').nth(0).fill('30');
    assert.equal(await page.evaluate(() => SponsorFrame.state.logos[0].scale), 30);
    await page.locator('#logos .logo').nth(2).getByRole('button',{name:'削除'}).click();
    assert.equal(await page.evaluate(() => SponsorFrame.state.logos.length), 2);

    // 設定JSON の保存
    let download = page.waitForEvent('download');
    await page.click('#saveJson');
    const saved = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'));
    assert.equal(saved.tool, 'motion-lab/sponsor-frame');
    assert.deepEqual(saved.logos.map(l => [l.file, l.scale]), [['a.png',30],['ロゴ.png',100]]);

    // 共通ダイアログから MP4 を書き出す
    await page.click('#mlExport');
    download = page.waitForEvent('download', {timeout:120000});
    await page.locator('#mlUnifiedExport').getByRole('button',{name:/MP4 を書き出す/}).click();
    const file = path.join(output, 'sponsor-frame-qa.mp4');
    await (await download).saveAs(file);
    const mp4 = fs.readFileSync(file);
    assert.equal(mp4.subarray(4,8).toString('latin1'), 'ftyp');
    for (const box of ['moov','avc1','avcC','colr','mp4a','mdat']) assert.ok(mp4.includes(Buffer.from(box,'latin1')), box);
    const probe = spawnSync('ffprobe', ['-v','error','-show_entries','stream=codec_name,width,height,avg_frame_rate,nb_frames,duration,color_space,color_range,sample_rate,channels','-of','json',file], {encoding:'utf8'});
    if (probe.status === 0) {
      const [v, a] = JSON.parse(probe.stdout).streams;
      assert.deepEqual([v.codec_name,v.width,v.height,v.avg_frame_rate,v.nb_frames,Number(v.duration)], ['h264',500,200,'60/1','120',2]);
      assert.deepEqual([v.color_space,v.color_range], ['smpte170m','tv']);
      assert.deepEqual([a.codec_name,a.sample_rate,a.channels], ['aac','48000',2]);
      // 音声は映像より長くしない（AAC の 1 コマ ≒ 21ms 単位で切り捨て）
      assert.ok(Number(a.duration) <= 2 && Number(a.duration) > 1.95, 'audio ' + a.duration);
      console.log('ffprobe: h264 500x200 60fps 120 frames 2.000 s + aac 48 kHz stereo ' + a.duration + ' s');
    } else console.log('ffprobe が無いので MP4 の箱だけ確認しました');
    assert.equal(await page.textContent('#exStatus'), '');

    // 透明：枠の内側だけ黒。プレビューの角が透明になり、MP4 は選べなくなる
    await page.keyboard.press('Escape');
    await page.selectOption('#bg', 'inside');
    assert.deepEqual(await page.evaluate(() => {const d=document.querySelector('#cv').getContext('2d').getImageData(0,0,500,200).data;return [d[3],d[(100*500+250)*4+3],d[(6*500+250)*4+3]];}), [0,255,255]);
    assert.equal(await page.isDisabled('#btnMp4'), true);
    await page.click('#mlExport');
    await page.locator('#mlUnifiedExport select').first().selectOption('webm');
    download = page.waitForEvent('download', {timeout:120000});
    await page.locator('#mlUnifiedExport').getByRole('button',{name:/WebM（透過）を書き出す/}).click();
    const webmFile = path.join(output, 'sponsor-frame-qa.webm');
    await (await download).saveAs(webmFile);
    const webm = fs.readFileSync(webmFile);
    assert.equal(webm.readUInt32BE(0), 0x1A45DFA3);
    assert.ok(webm.includes(Buffer.from('V_VP9')) && webm.includes(Buffer.from([0x53,0xC0,0x81,0x01])), 'VP9 + AlphaMode');
    const wprobe = spawnSync('ffprobe', ['-v','error','-show_entries','stream=codec_name,width,height,avg_frame_rate:stream_tags=alpha_mode:format=duration','-of','json',webmFile], {encoding:'utf8'});
    if (wprobe.status === 0) {
      const info = JSON.parse(wprobe.stdout), v = info.streams[0];
      assert.deepEqual([v.codec_name,v.width,v.height,v.avg_frame_rate,v.tags.alpha_mode,Number(info.format.duration)], ['vp9',500,200,'60/1','1',2]);
      console.log('ffprobe: vp9 500x200 60fps alpha_mode=1 2.000 s');
    }
    await page.locator('#mlUnifiedExport select').first().selectOption('png-sequence');
    download = page.waitForEvent('download', {timeout:120000});
    await page.locator('#mlUnifiedExport').getByRole('button',{name:/PNG 連番/}).click();
    const zipFile = path.join(output, 'sponsor-frame-qa.zip');
    await (await download).saveAs(zipFile);
    const zip = fs.readFileSync(zipFile);
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    assert.equal(zip.readUInt16LE(zip.length - 22 + 10), 120);
    assert.ok(zip.includes(Buffer.from('sponsor-frame_0120.png')));
    await page.keyboard.press('Escape');

    // この端末のブラウザへの保存：開き直すと、枠・ロゴ・並び・背景がそのまま戻り、すぐ書き出せる
    const before = await page.evaluate(async () => {await SponsorFrame.saveNow();return JSON.stringify(SponsorFrame.config());});
    await page.reload({waitUntil:'load'});
    await page.evaluate(() => SponsorFrame.storeReady);
    assert.equal(await page.evaluate(() => JSON.stringify(SponsorFrame.config())), before);
    assert.equal(await page.evaluate(() => SponsorFrame.timing().count), 2);
    assert.equal(await page.inputValue('#bg'), 'inside');
    assert.match(await page.textContent('#storeNote'), /この端末のブラウザ/);
    assert.equal(await page.evaluate(async () => (await SponsorFrame.buildWebm()).size > 1000), true);
    page.once('dialog', d => d.accept());
    await page.click('#storeClear');
    await page.waitForFunction(() => !SponsorFrame.state.frame && SponsorFrame.state.logos.length === 0);
    await page.reload({waitUntil:'load'});
    await page.evaluate(() => SponsorFrame.storeReady);
    assert.equal(await page.isVisible('#empty'), true);
    assert.deepEqual(errors, []);
    console.log('PASS: sponsor-frame — load, auto-sort, compose, play, reorder, JSON, MP4 / alpha WebM / PNG zip export, browser storage');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => {console.error(error);process.exitCode = 1;});
