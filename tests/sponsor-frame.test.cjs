const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const html=fs.readFileSync(path.resolve(__dirname,'../tools/sponsor-frame.html'),'utf8');
const core=html.match(/\/\* SF_CORE_BEGIN[\s\S]*?\*\/([\s\S]*?)\/\* SF_CORE_END \*\//)[1];
const C=vm.runInNewContext(core+'\nSFCore;');
const solid=(w,h,rgba)=>{const data=new Uint8ClampedArray(w*h*4);for(let i=0;i<w*h;i++)data.set(rgba,i*4);return {w,h,data};};
const near=(a,b,eps=1e-4)=>assert.ok(Math.abs(a-b)<=eps,`${a} ≉ ${b}`);

test('timing: 5 s per logo at 60 fps, 0.5 s linear fades, frame-only at every boundary',()=>{
  const n=C.segFrames(5),f=C.fadeFrames(.5,n);
  assert.equal(n,300);assert.equal(f,30);assert.equal(8*n,2400);
  assert.equal(C.opacityAt(0,n,f),0);near(C.opacityAt(1,n,f),1/30);near(C.opacityAt(15,n,f),.5);
  assert.equal(C.opacityAt(30,n,f),1);assert.equal(C.opacityAt(150,n,f),1);assert.equal(C.opacityAt(270,n,f),1);
  near(C.opacityAt(271,n,f),29/30);near(C.opacityAt(299,n,f),1/30);
  assert.deepEqual({...C.locate(0,8,n)},{index:0,k:0});assert.deepEqual({...C.locate(299,8,n)},{index:0,k:299});
  assert.deepEqual({...C.locate(300,8,n)},{index:1,k:0});assert.deepEqual({...C.locate(2399,8,n)},{index:7,k:299});
});
test('timing: a frame number before the start or past the end still resolves to a real logo',()=>{
  assert.deepEqual({...C.locate(-1,8,300)},{index:0,k:0});assert.deepEqual({...C.locate(-500,8,300)},{index:0,k:0});
  assert.deepEqual({...C.locate(2400,8,300)},{index:7,k:300});assert.equal(C.opacityAt(300,300,30),0);
});
test('timing: fade never exceeds half a segment and zero fade is a hard cut',()=>{
  assert.equal(C.fadeFrames(10,C.segFrames(1)),30);assert.equal(C.opacityAt(0,60,0),1);assert.equal(C.segFrames(0),1);
});
test('resample: 100% at whole-pixel positions copies pixels exactly',()=>{
  const src=solid(4,2,[10,20,30,255]);src.data.set([200,100,50,128],0);
  const l=C.resampleLayer(src,1,250,100);
  assert.deepEqual([l.x,l.y,l.w,l.h],[248,99,4,2]);
  near(l.data[0],200*128/255,1e-3);near(l.data[3],128/255);near(l.data[4],10);near(l.data[7],1);
});
test('resample: shrinking is an exact area average and keeps total coverage at sub-pixel positions',()=>{
  const src=solid(40,20,[255,255,255,255]);
  for(const [s,cx,cy] of [[.5,250,100],[.26,250,101.5],[.085,250.5,100.5],[.29,251,100]]){
    const l=C.resampleLayer(src,s,cx,cy);let sum=0,max=0;
    for(let i=3;i<l.data.length;i+=4){sum+=l.data[i];max=Math.max(max,l.data[i]);}
    near(sum,40*20*s*s,1e-2);assert.ok(max<=1+1e-6);
    for(let i=0;i<l.data.length;i+=4)near(l.data[i],255*l.data[i+3],1e-2);
  }
  const half=C.resampleLayer(solid(2,2,[255,255,255,255]),1,250.5,100);
  assert.deepEqual([half.x,half.w],[249,3]);near(half.data[3],.5);near(half.data[7],1);near(half.data[11],.5);
});
test('resample: layers larger than the canvas are clipped, off-canvas layers are empty',()=>{
  const big=C.resampleLayer(solid(1180,1180,[255,255,255,255]),.26,250,101.5);
  assert.deepEqual([big.y,big.h],[0,200]);assert.equal(big.w,308);near(big.data[3+4*(100*big.w+150)],1,1e-4);
  assert.equal(C.resampleLayer(solid(4,4,[255,255,255,255]),1,-50,-50).w,0);
});
test('compose: opacity blends over the frame and rounds half up like the reference render',()=>{
  const frame=new Uint8Array(500*200*3),out=new Uint8Array(frame.length),layer=C.resampleLayer(solid(2,2,[255,255,255,255]),1,250,100);
  const at=op=>C.composeRGB(frame,layer,op,out)[(99*500+249)*3];
  assert.equal(at(1/30),9);assert.equal(at(7/30),60);assert.equal(at(.5),128);assert.equal(at(1),255);assert.equal(at(0),0);
  frame.fill(100);C.composeRGB(frame,layer,.5,out);assert.equal(out[(99*500+249)*3],178);assert.equal(out[0],100);
});
test('colour: BT.601 limited-range 4:2:0 values',()=>{
  const px=(r,g,b)=>{const rgb=new Uint8Array(12);for(let i=0;i<4;i++)rgb.set([r,g,b],i*3);return Array.from(C.rgbToI420(rgb,2,2,new Uint8Array(6)));};
  assert.deepEqual(px(0,0,0),[16,16,16,16,128,128]);assert.deepEqual(px(255,255,255),[235,235,235,235,128,128]);
  assert.deepEqual(px(82,208,225),[164,164,164,164,154,71]);assert.deepEqual(px(255,0,0),[81,81,81,81,90,240]);
  const mixed=new Uint8Array([255,255,255,0,0,0,0,0,0,255,255,255]);
  assert.deepEqual(Array.from(C.rgbToI420(mixed,2,2,new Uint8Array(6))),[235,16,16,235,128,128]);
});
test('auto fit: visible part fits the default box and is centred',()=>{
  const src=solid(400,400,[0,0,0,0]);for(let y=100;y<200;y++)for(let x=0;x<400;x++)src.data.set([255,255,255,255],(y*400+x)*4);
  const b=C.alphaBounds(src);assert.deepEqual([b.x,b.y,b.w,b.h],[0,100,400,100]);
  const fit=C.autoFit(src);assert.equal(fit.scale,74);assert.equal(fit.x,0);assert.equal(fit.y,37);
  assert.equal(C.autoFit(solid(50,20,[255,255,255,255])).scale,100);
});
test('config: round trip, clamping, unknown keys ignored, non-config rejected',()=>{
  const state={secondsPerLogo:5,fadeSeconds:.5,audio:true,frame:'frame.png',logos:[{file:'a.png',scale:26,x:0,y:1.5,src:{}},{file:'ロゴ.png',scale:8.5,x:1,y:0}]};
  const json=JSON.stringify(C.buildConfig(state)),cfg=C.parseConfig(json);
  assert.equal(JSON.parse(json).tool,'motion-lab/sponsor-frame');assert.ok(!json.includes('src'));
  assert.equal(cfg.secondsPerLogo,5);assert.equal(cfg.fadeSeconds,.5);assert.equal(cfg.frame,'frame.png');
  assert.equal(JSON.stringify(cfg.logos),JSON.stringify([{file:'a.png',scale:26,x:0,y:1.5},{file:'ロゴ.png',scale:8.5,x:1,y:0}]));
  const odd=C.parseConfig({secondsPerLogo:'x',fadeSeconds:99,logos:[{file:'a.png',scale:-5},{nofile:1},null],extra:1});
  assert.equal(odd.secondsPerLogo,5);assert.equal(odd.fadeSeconds,10);assert.equal(odd.logos.length,1);assert.equal(odd.logos[0].scale,.1);
  assert.throws(()=>C.parseConfig('{"hello":1}'));assert.throws(()=>C.parseConfig('not json'));
});
test('file names match across macOS (NFD) and JSON (NFC) spellings',()=>{
  assert.ok(C.sameName('ロゴ.png'.normalize('NFD'),'ロゴ.png'.normalize('NFC')));assert.ok(!C.sameName('a.png','b.png'));
});
test('page: pinned muxer with integrity, shared export block, and no bundled artwork',()=>{
  assert.match(html,/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/mp4-muxer@5\.2\.2\/build\/mp4-muxer\.js" integrity="sha384-[A-Za-z0-9+\/=]+" crossorigin="anonymous" defer><\/script>/);
  assert.equal([...html.matchAll(/<!-- ML_EXPORT_ASSETS_BEGIN -->/g)].length,1);
  assert.ok(html.includes('id="mlab-home"'));
  assert.doesNotMatch(html,/data:image\//);assert.doesNotMatch(html,/fetch\(|XMLHttpRequest/);
  assert.match(html,/primaries:'smpte170m',transfer:'smpte170m',matrix:'smpte170m',fullRange:false/);
});
