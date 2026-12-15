'use strict';
const assert=require('assert');
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
const root=path.resolve(__dirname,'..','plugin');
const store=require('../plugin/engine/workflow2');
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'ot-session-check-'));
process.env.LOCALAPPDATA=scratch;
const input=path.join(scratch,'source.mkv'),file=path.join(scratch,'job.json');
const ffmpeg=require('../plugin/engine/video').resolveBinary('ffmpeg');
const job={ffmpeg,input,fps:24,inSec:0,width:320,height:180,w:320,h:180,start:5,pivot:12,end:42,
  quality:'balanced',mode:'point',channels:{position:true},recover:true,
  seed:{p:[80,80],a:0,s:1,r:16,reach:18,c:[],region:{kind:'rect',x:1,y:1,angle:0}}};
function run(){
  fs.writeFileSync(file,JSON.stringify(job));
  return new Promise((resolve,reject)=>{
    const proc=cp.spawn(process.execPath,[path.join(root,'engine','track2d.js'),file],{windowsHide:true});
    let cached=false,paused=false,err='';
    const timeout=setTimeout(()=>proc.kill(),30000);
    proc.on('error',reject);
    proc.stderr.on('data',b=>err+=b);
    require('readline').createInterface({input:proc.stdout}).on('line',line=>{
      const packet=JSON.parse(line);
      cached=cached||!!packet.cached;
      paused=paused||packet.paused!==undefined;
    });
    proc.on('close',code=>{
      clearTimeout(timeout);
      if(code!==0||err)return reject(Error(err||'Worker failed'));
      resolve({out:JSON.parse(fs.readFileSync(file+'.out','utf8')),cached,paused});
    });
  });
}
function stopRun(){
  const stopFile=file+'.stop';
  job.stopFile=stopFile;
  for(const suffix of ['', '.out', '.stop'])fs.rmSync(file+suffix,{force:true});
  fs.writeFileSync(file,JSON.stringify(job));
  return new Promise((resolve,reject)=>{
    const proc=cp.spawn(process.execPath,[path.join(root,'engine','track2d.js'),file],{windowsHide:true});
    let stopSent=false,complete=false,err='';
    const timeout=setTimeout(()=>proc.kill(),30000);
    proc.on('error',reject);
    proc.stderr.on('data',b=>err+=b);
    require('readline').createInterface({input:proc.stdout}).on('line',line=>{
      const packet=JSON.parse(line);
      if(packet.complete)complete=true;
      if(packet.q&&!stopSent){
        stopSent=true;
        fs.writeFileSync(stopFile,'stop');
      }
    });
    proc.on('close',code=>{
      clearTimeout(timeout);
      if(!stopSent||complete||code===0)return reject(Error(err||'Tracking did not stop after the stop signal.'));
      if(fs.existsSync(file+'.out'))return reject(Error('Stopped tracking wrote a partial result file.'));
      resolve();
    });
  });
}
async function waitUntilGone(folder){
  const until=Date.now()+4000;
  while(fs.existsSync(folder)&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,50));
  assert(!fs.existsSync(folder),'Temporary working folder was not removed');
}
(async()=>{
  cp.execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=24:duration=2','-c:v','ffv1',input],{windowsHide:true});
  const first=await run(),second=await run();
  assert(!first.cached&&!second.cached,'tracking results must not be read from a disk cache');
  assert(!first.paused&&!second.paused,'the worker must not expose pause controls or protocol');
  assert.equal(Object.keys(first.out).length,37);
  assert.deepStrictEqual(second.out,first.out,'retracking the same source should produce a fresh equivalent result');
  assert(first.out[5]&&first.out[42]&&!first.out[4]&&!first.out[43]&&!first.out[12]);
  await stopRun();
  delete job.stopFile;
  const GB=1024**3;
  assert(store.profile(8*GB,GB,4).reverseBytes<store.profile(32*GB,12*GB,12).reverseBytes);
  const folder=store.temporary();
  assert.equal(path.dirname(folder),path.resolve(os.tmpdir()));
  assert.equal(fs.readFileSync(path.join(folder,'.ot-work'),'utf8'),String(process.pid));
  fs.writeFileSync(path.join(folder,'session-data.bin'),'temporary');
  store.release(folder);
  await waitUntilGone(folder);
  const abandonedByCrash=fs.mkdtempSync(path.join(os.tmpdir(),'openTracker-work-'));
  fs.writeFileSync(path.join(abandonedByCrash,'.ot-work'),'2147483647');
  await store.cleanupStale();
  await waitUntilGone(abandonedByCrash);
  const abandoned=store.temporary();
  store.close(process.execPath);
  await waitUntilGone(abandoned);
  console.log('PASS: fresh 2D retracks, responsive stop signal, no pause/cache protocol, temporary cleanup');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  if(path.dirname(scratch)===os.tmpdir()&&path.basename(scratch).startsWith('ot-session-check-'))fs.rmSync(scratch,{recursive:true,force:true});
});
