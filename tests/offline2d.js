'use strict';
const {run}=require('../plugin/engine/track2d');
const fs=require('fs'),path=require('path'),assert=require('assert');
const {execFileSync}=require('child_process');
const folder=fs.mkdtempSync(path.join(require('os').tmpdir(),'ot-reg-'));
const ffmpeg=path.resolve(__dirname,'../plugin/bin/win/ffmpeg.exe');
async function test(){
  const w=256,h=192,input=path.join(folder,'motion.mkv');
  let value=3;
  const tex=Buffer.from(Array.from({length:w*h},()=> (value=value*16807%2147483647)%256));
  const frames=[];
  for(let i=-5;i<=8;i++){
    const frame=Buffer.alloc(w*h,120);
    const a=.025*i,s=1+.014*i;
    if(i!==6)for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const u=x-128-3*i,v=y-96-i;
      const X=Math.round(128+(u*Math.cos(a)+v*Math.sin(a))/s);
      const Y=Math.round(96+(v*Math.cos(a)-u*Math.sin(a))/s);
      if(X>=0&&X<w&&Y>=0&&Y<h)frame[y*w+x]=tex[Y*w+X];
    }
    frames.push(frame);
  }
  execFileSync(ffmpeg,['-v','error','-f','rawvideo','-pix_fmt','gray','-s',w+'x'+h,'-r','12','-i','-','-c:v','ffv1',input],{input:Buffer.concat(frames)});
  const job={input,ffmpeg,w,h,width:w,height:h,inSec:0,fps:12,quality:'ultra',start:0,pivot:5,end:13,
    mode:'similarity',channels:{position:true,rotation:true,scale:true},
    seed:{p:[128,96],a:0,s:1,r:44,reach:36,c:[],region:{kind:'ellipse',x:1,y:1,angle:0}}};
  const out=await run(job);
  for(const i of [-5,5,8]){
    const q=out[i+5];
    console.log(i,q.p,q.a,q.s,q.lost);
    assert(!q.lost&&Math.hypot(q.p[0]-128-i*3,q.p[1]-96-i)<1.5);
    assert(Math.abs(q.a-i*.025)<.03&&Math.abs(q.s-1-.014*i)<.04);
  }
  assert(out[11].lost);
  const scaled=await run({...job,w:w/2,h:h/2,seed:{...job.seed,p:[64,48],r:22},start:3,end:8,quality:'accurate'});
  assert(Math.abs(scaled[8].p[0]-68.5)<.5&&!scaled[2]&&!scaled[9]);
  // A 12 fps source produces 28 preview frames at 23.976 fps.
  // Seeking directly to the second copy of a frame can drop the final sample.
  const fractional=await run({...job,fps:24000/1001,pivot:11,end:27,quality:'fast'});
  assert.strictEqual(Object.keys(fractional).length,27);
  assert(fractional[0]&&fractional[27]&&!fractional[11]);
  const short=await run({...job,stop:true,start:5,quality:'balanced'});
  assert(short[11].lost&&!short[12]&&!short[4]);
  console.log('PASS offline tracking, rotation, scale, occlusion, recovery and stop');
}
test().finally(()=>fs.rmSync(folder,{recursive:true,force:true})).catch(e=>{console.error(e);process.exitCode=1;});
