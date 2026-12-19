// PLAYWRIGHT_MODULE=/path/to/playwright node tests/heatmap-media.browser.cjs
// Google Chrome, ffmpeg, ffprobe を使用。テスト素材・保存結果は一時ディレクトリだけに置く。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {execFileSync} = require('node:child_process');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = pathToFileURL(path.resolve(__dirname,'../tools/heatmap-blur.html')).href;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'heatmap-media-'));
const file = name => path.join(tmp,name);
const ffmpeg = (...args) => execFileSync('ffmpeg',['-v','error',...args],{maxBuffer:32*1024*1024});
const probe = name => JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',file(name)])).streams;
const delta = (a,b) => a.reduce((sum,c,i)=>sum+Math.abs(c-b[i]),0)/a.length;

async function exercise(page) {
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route(/^https?:/,route=>route.abort());
  const click = selector=>page.locator(selector).click();
  const mode = name=>click('#colorModes [data-v='+name+']');
  const state = ()=>page.evaluate(()=>HMB.state);
  const range = (id,value)=>page.locator('#'+id).evaluate((el,value)=>{
    el.value=value; el.dispatchEvent(new Event('input',{bubbles:true}));
  },value);
  async function download(format,name) {
    await click('#wbExport');
    await page.selectOption('#mlUnifiedExport [aria-label="書き出し形式"]',format);
    const saving=page.waitForEvent('download');
    await click('#mlUnifiedExport .ml-export-primary button');
    await (await saving).saveAs(file(name));
    await click('#mlUnifiedExport .ml-export-close');
  }
  // タイムラインをシークし、プレビューの中央の横一列を読む。
  async function row(t) {
    return page.evaluate(async t=>{
      HMB.seek(t);
      const until=performance.now()+5000;
      while (userVideo && S.src==='video' && (userVideo.seeking||videoDirty||userVideo.readyState<2)) {
        if(performance.now()>until) throw new Error('seek timeout at '+t);
        await new Promise(requestAnimationFrame);
      }
      const c=document.createElement('canvas');
      c.width=320; c.height=1;
      const ctx=c.getContext('2d');
      ctx.drawImage(view,0,Math.floor(view.height/2),view.width,1,0,0,320,1);
      return Array.from(ctx.getImageData(0,0,320,1).data).filter((_,i)=>i%4!==3);
    },t);
  }
  await page.goto(url+'?workspace=media');
  assert.equal((await state()).colorMode,'off');
  // 中央ボタンから画像も動画も取り込める。旧設定の静止画、濃淡、周期、戻す操作。
  const chooser=page.waitForEvent('filechooser');
  await click('#emptyUpload'); await (await chooser).setFiles(file('still.png'));
  await page.waitForFunction(()=>!!userImage);
  await click('#vfxSeg [data-v=map]');
  const old=await row(0);
  assert.deepEqual(await row(.7),old);
  await mode('thermal');
  const first=await row(0);
  const other=await row(.45);
  assert.ok(delta(first,other)>20);
  assert.ok(delta(first.slice(0,3),other.slice(0,3))<10,'dark background stays cool');
  assert.deepEqual(await row(1.5),first);
  await range('colorCycles',8);
  assert.deepEqual(await row(.75),first);
  await range('colorDepth',0);
  assert.deepEqual(await row(.5),await row(0));
  await mode('off');
  assert.deepEqual(await row(0),old);
  await click('#wbUndo'); assert.equal((await state()).colorMode,'thermal');
  await click('#wbRedo'); assert.equal((await state()).colorMode,'off');
  await mode('thermal');
  await range('colorDepth',90);
  await click('[data-tab=save]');
  await page.fill('#psName','waves');
  await click('#psSave');
  await click('[data-tab=edit]');
  await click('#presets [data-n=ICE]');
  assert.equal((await state()).colorMode,'palette');
  assert.notDeepEqual(await row(.3),await row(0));
  await click('[data-tab=save]');
  await click('#psList .nm');
  assert.equal((await state()).colorMode,'thermal');
  assert.equal((await state()).colorCycles,8);
  await click('[data-tab=edit]');
  await click('#partial');
  const originalHalf=await row(.3);
  assert.deepEqual(originalHalf.slice(720,723),(await row(.6)).slice(720,723));
  await click('#partial');
  await click('#vfxSeg [data-v=heat]');
  assert.notDeepEqual(await row(.3),await row(0));
  await click('[data-workspace=type]'); assert.equal(await page.isVisible('#colorModes'),false);
  await page.goto(url+'?workspace=media&motion=thermal');
  assert.equal((await state()).colorMode,'thermal');
  const picker=page.waitForEvent('filechooser');
  await click('#emptyUpload'); await (await picker).setFiles(file('moving.mp4'));
  await page.waitForFunction(()=>videoMode()&&playing&&playhead>.05);
  await click('#play');
  await page.waitForFunction(()=>userVideo.paused);
  assert.equal(await page.evaluate(()=>userVideo.muted),true);
  assert.equal((await state()).size,'320x240');
  assert.equal((await state()).len,2);
  await row(1.85); await click('#play');
  await page.waitForFunction(()=>playing&&playhead<.5);
  await click('#play');
  await click('#ruler');
  await page.waitForFunction(()=>!playing&&!userVideo.seeking&&Math.abs(playhead-1)<.03);
  await page.keyboard.press('Home');
  await page.waitForFunction(()=>playhead===0);
  await page.keyboard.press('PageDown');
  await page.waitForFunction(()=>Math.abs(playhead-1/30)<.001);
  // 書き出しは等倍。映像の動きと色の両方を、同じ時刻のプレビューと比較。
  await page.evaluate(()=>HMB.set('q','1'));
  const preview=[];
  for(let f=0;f<60;f++) preview.push(await row(f/30));
  assert.ok(delta(preview[0],preview[15])>20);
  assert.deepEqual(await row(.5),preview[15]);
  await download('video','out.mp4');
  assert.equal(await page.evaluate(()=>!playing&&Math.abs(playhead-.5)<.001),true);
  const streams=probe('out.mp4');
  assert.equal(streams.length,1);
  const v=streams[0];
  assert.deepEqual([v.codec_name,v.width,v.height,v.r_frame_rate,+v.nb_frames,+v.duration],['h264',320,240,'30/1',60,2]);
  const decoded=ffmpeg('-i',file('out.mp4'),'-vf','scale=in_color_matrix=bt709,format=rgb24,crop=320:1:0:120','-f','rawvideo','-');
  const differences=preview.map((pixels,i)=>delta(pixels,decoded.subarray(i*960,(i+1)*960)));
  console.log('MP4',v.width,v.height,'frames',v.nb_frames,'max row MAE',Math.max(...differences));
  assert.ok(Math.max(...differences)<8);
  // 24fps 素材の白帯は毎コマ5px右へ移動。無彩色の背景が変化しても位置は維持される。
  for(const f of [0,15,30,45]){
    const center=40+5*(f*24/30);
    const pixel=x=>decoded.subarray(f*960+x*3,f*960+x*3+3);
    assert.ok(delta(pixel(center-5),pixel(center-11))>15);
    assert.ok(delta(pixel(center+5),pixel(center+11))>15);
  }
  await page.setInputFiles('#fileVid',file('out.mp4'));
  await page.waitForFunction(()=>videoMode()&&playing&&playhead>.2&&$('vidInfo').textContent.includes('out.mp4'));
  await range('len',1);
  await row(.85);
  await click('#play');
  await page.waitForFunction(()=>playing&&playhead<.25);
  assert.equal(await page.evaluate(()=>totalDur()),1);
  // 透明な画像を動画にしても、配色の動きはアルファに干渉しない。
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><circle fill="white" cx="160" cy="120" r="95"/></svg>';
  await page.setInputFiles('#fileImg',{name:'mask.svg',mimeType:'image/svg+xml',buffer:Buffer.from(svg)});
  await page.waitForFunction(()=>S.src==='image'&&userImageAlpha);
  await click('#vfxSeg [data-v=map]');
  await range('len',1);
  await click('#bgSeg [data-v=alpha]');
  await row(.2);
  await download('png','alpha.png');
  await download('mov','alpha.mov');
  for(const name of ['alpha.png','alpha.mov']){
    const rgba=ffmpeg('-i',file(name),'-pix_fmt','rgba','-f','rawvideo','-');
    const stride=320*240*4;
    assert.equal(rgba.length,name.endsWith('png')?stride:30*stride);
    for(let i=0;i<rgba.length;i+=stride){
      assert.equal(rgba[i+3],0); assert.equal(rgba[i+stride/2+160*4+3],255);
    }
    if(name.endsWith('mov')) assert.notDeepEqual(rgba.subarray(0,stride),rgba.subarray(15*stride,16*stride));
  }
  await page.setInputFiles('#fileVid',file('alpha.mov'));
  await page.waitForFunction(()=>userVideo?.isPngMov&&playing&&playhead>.1);
  await row(.5);
  await page.waitForFunction(()=>userVideo.frameTime===.5&&playhead===.5);
  assert.deepEqual(errors,[]);
  console.log('PASS still, controls, 24→30 fps, seek, loop, silent MP4 playback, alpha PNG/MOV');
}

(async()=>{
  // 静止した中間調の上を白い帯が流れる音声付き4:3映像。素材と効果が別々に動くことを検証する。
  ffmpeg('-f','lavfi','-i',"nullsrc=size=320x240:rate=24:duration=2,geq=lum='if(lt(X,16),16,if(between(X,32+5*N,47+5*N),225,122))':cb=128:cr=128",
    '-f','lavfi','-i','sine=frequency=440:duration=2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',file('moving.mp4'));
  ffmpeg('-i',file('moving.mp4'),'-frames:v','1',file('still.png'));
  assert.ok(probe('moving.mp4').some(s=>s.codec_type==='audio'));
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try { await exercise(await browser.newPage({acceptDownloads:true})); }
  finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;})
  .finally(()=>fs.rmSync(tmp,{recursive:true,force:true}));
