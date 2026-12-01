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
const frameRGB=(w,h,paint)=>{const rgb=new Uint8Array(w*h*3);for(let y=0;y<h;y++)for(let x=0;x<w;x++)rgb.set(paint(x,y),(y*w+x)*3);return rgb;};
test('mask: everything reachable from the border through dark pixels is outside; lines and interior stay opaque',()=>{
  // 20×12、(3,3)-(16,8) に 1px の枠線。線の外は透明、線と中は不透明
  const w=20,h=12,line=(x,y)=>x>=3&&x<=16&&y>=3&&y<=8&&(x===3||x===16||y===3||y===8);
  const rgb=frameRGB(w,h,(x,y)=>line(x,y)?[82,208,225]:[0,0,0]),m=C.insideMask(rgb,w,h);
  assert.equal(m[0],0);assert.equal(m[2*w+10],0);assert.equal(m[3*w+3],255);assert.equal(m[5*w+10],255);assert.equal(m[9*w+10],0);
  assert.equal(m.reduce((n,a)=>n+(a===255),0),14*6);
  // 斜めにつながった 1px の線でも中へ漏れない（上下左右だけをたどる）
  const diag=frameRGB(9,9,(x,y)=>(Math.abs(x-4)+Math.abs(y-4)===3)?[255,255,255]:[0,0,0]),dm=C.insideMask(diag,9,9);
  assert.equal(dm[4*9+4],255);assert.equal(dm[0],0);
  // 線が切れていると中まで外になる（ツールはこれを見て警告する）
  const open=rgb.slice();open.set([0,0,0],(3*w+10)*3);assert.equal(C.insideMask(open,w,h)[5*w+10],0);
});
test('mask: an anti-aliased outer edge becomes partial alpha, and RGBA output is premultiplied or straight on request',()=>{
  const w=8,h=5,rgb=frameRGB(w,h,(x,y)=>x===2?[41,104,112]:x>=3&&x<=5?[82,208,225]:x===6?[82,208,225]:[0,0,0]);
  // 左端の列 x=2 は半分の明るさ（にじみ）。右は x=7 が外
  const m=C.insideMask(rgb,w,h);assert.equal(m[2*w+1],0);assert.equal(m[2*w+2],127);assert.equal(m[2*w+3],255);assert.equal(m[2*w+7],0);
  const composed=rgb.slice();composed.set([255,255,255],(2*w+4)*3);
  const pre=C.maskRGBA(composed,rgb,m,new Uint8Array(w*h*4),false),str=C.maskRGBA(composed,rgb,m,new Uint8Array(w*h*4),true);
  const at=(buf,x)=>Array.from(buf.subarray((2*w+x)*4,(2*w+x)*4+4));
  assert.deepEqual(at(pre,1),[0,0,0,0]);assert.deepEqual(at(pre,2),[41,104,112,127]);assert.deepEqual(at(pre,4),[255,255,255,255]);
  assert.deepEqual(at(str,2),[82,209,225,127]);assert.deepEqual(at(str,7),[0,0,0,0]);
  const yuv=C.rgbToI420(Uint8Array.from([255,255,255,9,255,255,255,9,255,255,255,9,255,255,255,9]),2,2,new Uint8Array(6),4);
  assert.deepEqual(Array.from(yuv),[235,235,235,235,128,128]);
});
test('zip: stored entries with correct CRC, sizes and directory',()=>{
  assert.equal(C.crc32(Uint8Array.from(Buffer.from('123456789'))),0xCBF43926);
  const a=Uint8Array.from(Buffer.from('hello')),b=new Uint8Array(1000).fill(7);
  const zip=Buffer.concat(C.zipStore([{name:'a_0001.png',data:a},{name:'a_0002.png',data:b}],new Date(2026,11,1,12,0,0)).map(p=>Buffer.from(p)));
  assert.equal(zip.readUInt32LE(0),0x04034b50);assert.equal(zip.readUInt32LE(14),C.crc32(a));assert.equal(zip.readUInt32LE(18),5);
  const end=zip.length-22;assert.equal(zip.readUInt32LE(end),0x06054b50);assert.equal(zip.readUInt16LE(end+10),2);
  const dir=zip.readUInt32LE(end+16);assert.equal(zip.readUInt32LE(dir),0x02014b50);assert.equal(dir,30+10+5+30+10+1000);
  assert.equal(zip.readUInt32LE(dir+46+10+42),45);assert.equal(zip.subarray(45+30+10,45+30+10+3).toString('hex'),'070707');
});
test('webm: alpha track header, one block group per frame with alpha side data, cues point at clusters',()=>{
  const frames=Array.from({length:150},(_,i)=>({color:Uint8Array.from([0xC0,i&255,1]),alpha:Uint8Array.from([0xA0,i&255]),key:i%60===0}));
  const webm=Buffer.concat(C.muxWebmAlpha({width:500,height:200,fps:60,frames}).map(p=>Buffer.from(p)));
  assert.equal(webm.readUInt32BE(0),0x1A45DFA3);assert.ok(webm.includes(Buffer.from('webm')));assert.ok(webm.includes(Buffer.from('V_VP9')));
  assert.ok(webm.includes(Buffer.from([0x53,0xC0,0x81,0x01])),'AlphaMode=1');assert.ok(webm.includes(Buffer.from([0xB0,0x82,0x01,0xF4])),'PixelWidth=500');
  const seg=webm.indexOf(Buffer.from([0x18,0x53,0x80,0x67])),count=(needle,from=0)=>{let n=0,i=from;while((i=webm.indexOf(needle,i))>=0){n++;i+=needle.length;}return n;};
  const size=webm[seg+4],len=size&0x80?1:size&0x40?2:size&0x20?3:4,data=seg+4+len;
  let declared=size&(0xFF>>len);for(let i=1;i<len;i++)declared=declared*256+webm[seg+4+i];assert.equal(declared,webm.length-data);
  const clusters=[];for(let i=webm.indexOf(Buffer.from([0x1F,0x43,0xB6,0x75]));i>=0;i=webm.indexOf(Buffer.from([0x1F,0x43,0xB6,0x75]),i+4))clusters.push(i-data);
  assert.equal(clusters.length,3);
  const cues=webm.indexOf(Buffer.from([0x1C,0x53,0xBB,0x6B]));assert.ok(cues>0&&cues-data<clusters[0]);
  const positions=[];for(let i=webm.indexOf(Buffer.from([0xF1,0x84]),cues);i>=0&&i-data<clusters[0];i=webm.indexOf(Buffer.from([0xF1,0x84]),i+6))positions.push(webm.readUInt32BE(i+2));
  assert.deepEqual(positions,clusters);
  assert.equal(count(Buffer.from([0xEE,0x81,0x01,0xA5,0x82,0xA0])),150);       // BlockAddID=1 + アルファのデータ
  assert.equal(count(Buffer.from([0xFB,0x81])),147);                          // キーフレーム以外は前のコマを参照
  assert.ok(webm.includes(Buffer.from([0xE7,0x82,0x03,0xE8])),'2 つ目のクラスターは 1000ms から');
});
test('config: background and preset name survive a round trip and default safely',()=>{
  const cfg=C.parseConfig(JSON.stringify(C.buildConfig({name:'Team 2026.12',secondsPerLogo:5,fadeSeconds:.5,audio:true,background:'inside',frame:'frame.png',logos:[]})));
  assert.equal(cfg.background,'inside');assert.equal(cfg.name,'Team 2026.12');
  const plain=C.parseConfig({logos:[],background:'weird',name:42});assert.equal(plain.background,'black');assert.equal(plain.name,'');
  assert.ok(!('name' in C.buildConfig({secondsPerLogo:5,fadeSeconds:.5,logos:[]})));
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
