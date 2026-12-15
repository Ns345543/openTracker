// Run from the repository root with the bundled Windows runtimes.
// A matching truck in another lane stays visible throughout the crossing.
const fs=require('fs'),path=require('path'),cp=require('child_process'),assert=require('assert');
const dir=fs.mkdtempSync(path.join(require('os').tmpdir(),'otbridge-'));
const ffmpeg=path.resolve('plugin/bin/win/ffmpeg.exe'),input=path.join(dir,'road.mkv');
const w=480,h=160,n=91,bytes=Buffer.alloc(w*h*n);
for(let i=0;i<n;i++){
 let im=bytes.subarray(w*h*i,w*h*(i+1));im.fill(75);
 function truck(x,y){
  let seed=3;
  for(let j=-7;j<=7;j++)for(let u=-18;u<=18;u++){
   seed=(Math.imul(seed,1664525)+1013904223)>>>0;
   im[(y+j)*w+x+u]=u>=10?220:((seed>>>24)*.65+25);
  }
 }
 truck(60+4*i,90);
 for(let y=0;y<h;y++)for(let x=175;x<=305;x++)im[y*w+x]=x%16===0?180:38+((x*y)%30);
 truck(60+4*i,64);
}
const enc=cp.spawnSync(ffmpeg,['-loglevel','error','-f','rawvideo','-pix_fmt','gray','-s',w+'x'+h,'-r','30','-i','pipe:0','-c:v','ffv1',input],{input:bytes,windowsHide:true});
if(enc.error)throw enc.error;
if(enc.status)throw Error(enc.stderr.toString());
try{
for(const pivot of [0,n-1]){
 const job=path.join(dir,'job.json');
 fs.writeFileSync(job,JSON.stringify({ffmpeg,input,fps:30,inSec:0,width:w,height:h,w,h,start:0,end:n-1,pivot,quality:'balanced',mode:'point',channels:{position:true},recover:true,seed:{p:[60+4*pivot,90],r:18,a:0,s:1,reach:20,c:[],region:{kind:'rect',x:1,y:.39,angle:0}}}));
 const run=cp.spawnSync(path.resolve('plugin/bin/win/node.exe'),['plugin/engine/track2d.js',job],{windowsHide:true});
 if(run.error)throw run.error;
 if(run.status)throw Error(run.stderr.toString().slice(-800));
 const out=JSON.parse(fs.readFileSync(job+'.out'));
 const err=Object.entries(out).map(([i,q])=>Math.hypot(q.p[0]-60-4*i,q.p[1]-90));
 assert.equal(err.length,n-1);
 assert(Math.max(...err)<2,'Wrong lane or drift, pivot '+pivot);
 assert(out[45].lost&&out[45].weak,'Hidden frames must remain flagged');
 assert(!out[n-1-pivot].lost,'Target was not recovered');
 console.log('Bridge crossing from frame',pivot,'max error',Math.max(...err));
}
}finally{for(const file of ['job.json','job.json.out','road.mkv'])if(fs.existsSync(path.join(dir,file)))fs.unlinkSync(path.join(dir,file));fs.rmdirSync(dir)}
