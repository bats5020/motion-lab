// node tests/heatmap-blur.photo-alpha.browser.cjs (Playwright + pngjs, WebGL2)
// HEATMAP_URL can point to a running copy. Set HEATMAP_CHANNEL=chrome for installed Chrome.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');
const {PNG} = require('pngjs');

const url = process.env.HEATMAP_URL || pathToFileURL(path.resolve(__dirname,'../tools/heatmap-blur.html')).href+'?workspace=media';
const width = 1920, height = 1080;
// Each column has constant RGB. The top 256 rows also cover every possible alpha.
const patches = [
  [255,255,255,0], [0,0,0,255], [16,16,16,255], [128,128,128,255],
  [255,255,255,255], [192,117,81,255], [128,128,128,128], [128,128,128,64],
  [0,0,0,128], [255,255,255,1], [255,255,255,254], [255,255,255,128]
];
const image = new PNG({width,height});
for(let y=0;y<height;y++) for(let x=0;x<width;x++){
  const i=4*(y*width+x);
  image.data.set(patches[Math.floor(x/160)],i);
  if(y<256) image.data[i+3]=y;
}
const input = PNG.sync.write(image);
const samples = data=>patches.map((_,i)=>{
  const p=4*(540*width+160*i+80);
  return [...data.subarray(p,p+4)];
});
function checkAlpha(data){
  let errors=0;
  for(let i=3;i<image.data.length;i+=4) if(image.data[i]!==data[i]) errors++;
  assert.equal(errors,0,'alpha differences vs input');
}

(async()=>{
  const browser=await chromium.launch({headless:true,channel:process.env.HEATMAP_CHANNEL});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route(/^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net)\//,r=>r.abort());
    await page.goto(url);
    assert.equal(await page.evaluate(()=>window.HMB?.state.src),'image');
    await page.evaluate(()=>{HMB.pause(); HMB.set('fit',100); HMB.set('q','1');});
    const click=(id,v)=>page.click('#'+id+' [data-v="'+v+'"]');
    const load=async(buffer,name='cutout.png',mimeType='image/png')=>{
      await page.evaluate(()=>{window.previous=userImage;});
      await page.setInputFiles('#fileImg',{name,mimeType,buffer});
      await page.waitForFunction(()=>userImage!==window.previous && !dirtySrc);
    };
    const mode=()=>page.evaluate(()=>[imageHeat(),document.querySelector('#bgSeg .on').dataset.v,view.classList.contains('alpha')]);
    const preview=async()=>{
      const base64=await page.evaluate(()=>{
        const pixels=new Uint8Array(view.width*view.height*4);
        gl.readPixels(0,0,view.width,view.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        if(gl.getError()) throw Error('WebGL readback failed');
        const topDown=new Uint8Array(pixels.length), stride=view.width*4;
        for(let y=0;y<view.height;y++) topDown.set(pixels.subarray(y*stride,(y+1)*stride),(view.height-1-y)*stride);
        return new Promise(resolve=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(new Blob([topDown]));});
      });
      return Buffer.from(base64,'base64');
    };
    const exportPng=async()=>{
      await page.click('#wbExport');
      assert.equal(await page.locator('#mlUnifiedExport [aria-label="書き出し形式"]').inputValue(),'png');
      assert.equal(await page.locator('#mlUnifiedExport option[value="video"]').isDisabled(),true);
      const [download]=await Promise.all([page.waitForEvent('download'),page.click('#mlUnifiedExport #png')]);
      assert.match(download.suggestedFilename(),/\.png$/);
      const file=fs.readFileSync(await download.path());
      await page.click('#mlUnifiedExport .ml-export-close');
      const png=PNG.sync.read(file);
      assert.deepEqual([png.width,png.height],[width,height]);
      checkAlpha(png.data);
      return {file,data:png.data};
    };

    await click('vfxSeg','map');
    await load(input);
    assert.deepEqual(await mode(),['luma','alpha',true]);
    for(const w of [1440,1024,390]){
      await page.setViewportSize({width:w,height:900});
      const layout=await page.evaluate(()=>['#panel','#imageHeatSeg','#imageHeatSeg button','#vfxSeg','#imageHint','#bgSeg'].flatMap(s=>
        [...document.querySelectorAll(s)].filter(el=>!el.clientWidth||el.scrollWidth>el.clientWidth+1).map(el=>[s,el.clientWidth,el.scrollWidth])));
      assert.deepEqual(layout,[],w+'px overflow');
    }
    await page.setViewportSize({width:1440,height:900});
    for(const palette of ['U19','IRONBOW']){
      await page.click('#presets [data-n="'+palette+'"]');
      const pixels=await preview(), colors=samples(pixels);
      checkAlpha(pixels);
      assert.deepEqual(colors[1],[0,0,0,255]);
      assert.deepEqual(colors[4],palette==='U19'?[255,216,115,255]:[255,251,232,255]);
      assert.equal(new Set(colors.slice(1,6).map(p=>p.slice(0,3).join())).size,5);
      for(const edge of [6,7]) for(let i=0;i<3;i++) assert.ok(Math.abs(colors[3][i]-colors[edge][i])<=4,'edge RGB must not scale with alpha');
      const {file,data}=await exportPng();
      assert.ok(data.equals(pixels),'PNG and WebGL differ');
      await load(file,'roundtrip.png');
      checkAlpha(await preview());
      console.log(palette,colors,'PNG and preview match, reloaded alpha OK');
      await load(input);
    }
    await click('imageHeatSeg','shape');
    assert.deepEqual(await mode(),['shape','black',false]);
    const shape=samples(await preview());
    assert.deepEqual(shape[1],shape[4]);
    assert.notDeepEqual(shape[1],shape[6]);
    await page.click('#wbUndo');
    assert.deepEqual(await mode(),['luma','alpha',true]);
    await page.click('#wbRedo');
    assert.deepEqual(await mode(),['shape','black',false]);
    await click('imageHeatSeg','auto');
    await click('bgSeg','color');
    const color=samples(await preview());
    assert.deepEqual(color[0],[20,24,58,255]);
    assert.deepEqual(color[1],[0,0,0,255]);
    assert.deepEqual(color[8],[10,12,29,255]);
    await click('bgSeg','black');
    assert.deepEqual(samples(await preview())[0],[0,0,0,255]);
    await click('bgSeg','alpha');
    await page.check('#partial');
    await page.check('#invert');
    await page.evaluate(()=>{HMB.set('lo',.2); HMB.set('hi',.8); HMB.set('phase',.15);});
    checkAlpha(await preview());
    await click('vfxSeg','heat');
    await page.evaluate(()=>HMB.set('mszAdapt',.7));
    const blurred=await preview();
    checkAlpha(blurred);
    assert.ok((await exportPng()).data.equals(blurred),'blur / partial PNG differs');
    console.log('PASS shape, history, backgrounds, partial, invert, levels, blur, DOM widths');

    await page.evaluate(()=>applyPreset({name:'legacy',state:{src:'image',ivfx:'map',fit:100,q:'1'}}));
    assert.deepEqual(await mode(),['shape','black',false]);
    await click('imageHeatSeg','auto');
    const logo=new PNG({width:64,height:64});
    for(let i=3;i<logo.data.length/2;i+=4) logo.data[i]=255;
    await load(PNG.sync.write(logo),'black-logo.png');
    assert.deepEqual(await mode(),['shape','black',false]);
    await load(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="32" height="64"/><circle cx="32" cy="32" r="12" fill="white"/></svg>'),'logo.svg','image/svg+xml');
    assert.deepEqual(await mode(),['shape','black',false]);
    await click('imageHeatSeg','luma');
    assert.deepEqual(await mode(),['luma','alpha',true]);
    const solid=PNG.sync.read(input);
    for(let i=3;i<solid.data.length;i+=4) solid.data[i]=255;
    const opaquePng=PNG.sync.write(solid);
    await load(opaquePng,'opaque.png');
    assert.deepEqual(await mode(),[null,'black',false]);
    assert.equal(await page.locator('#imageHeatBox').isVisible(),false);
    const opaque=samples(await preview());
    assert.notDeepEqual(opaque[1],opaque[4]);
    solid.data[solid.data.length-1]=254;
    await load(PNG.sync.write(solid),'single-edge.png');
    assert.deepEqual(await mode(),['luma','alpha',true]);
    assert.equal((await preview()).at(-1),254);
    await page.click('button[data-workspace="type"]');
    assert.deepEqual(await mode(),[null,'black',false]);
    assert.equal(await page.locator('#imageHeatBox').isVisible(),false);
    const movie=await page.evaluate(async bytes=>{
      const frame=new Uint8Array(bytes);
      const mov=makeLosslessMov([frame,frame],1920,1080,30);
      return [...new Uint8Array(await mov.arrayBuffer())];
    },[...opaquePng]);
    await page.setInputFiles('#fileVid',{name:'test.mov',mimeType:'video/quicktime',buffer:Buffer.from(movie)});
    await page.waitForFunction(()=>userVideo?.frame && S.src==='video');
    await page.evaluate(()=>HMB.pause());
    await page.waitForFunction(()=>userVideo.paused && !videoDirty);
    assert.deepEqual(await mode(),[null,'black',false]);
    assert.deepEqual(samples(await preview()),opaque);
    assert.equal(await page.evaluate(()=>gl.getError()),0);
    assert.deepEqual(errors,[]);
    console.log('PASS legacy preset, PNG/SVG logos, opaque image, single translucent pixel, text and MOV');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
