'use strict';
const fs=require('fs');
const {spawn}=require('child_process');
const {loadCV}=require('./tracker');
const motion=require('../js/motion2d');
const workflow=require('./workflow2');
const os=require('os');
let stopRequested=false,activeDecoder=null;
function checkStop(){if(stopRequested)throw Error('Tracking stopped.');}
function watchStopFile(file){
  if(!file)return()=>{};
  const timer=setInterval(()=>{
    if(stopRequested)return;
    try{
      if(fs.existsSync(file)){
        stopRequested=true;
        if(activeDecoder&&activeDecoder.exitCode===null)activeDecoder.kill();
      }
    }catch(_){}
  },80);
  return()=>clearInterval(timer);
}

// Work in a cropped area. Never allocate full-frame optical flow pyramids for small targets.
function flow(cv,before,after,w,h,q,channels,limit){
  const [cx,cy]=q.p,z=q.region,r=q.r*q.s;
  const extent=r*(z.kind==='poly'?Math.max(...z.pts.map(([a,b])=>Math.hypot(a*z.x,b*z.y))):Math.hypot(z.x,z.y));
  const pad=Math.ceil(extent+q.reach+24);
  const x=Math.max(0,Math.floor(cx-pad)),y=Math.max(0,Math.floor(cy-pad));
  const W=Math.min(w-x,2*pad),H=Math.min(h-y,2*pad);
  if(W<16||H<16)return null;
  const mats=[];
  function mat(...args){const m=new cv.Mat(...args);mats.push(m);return m;}
  function crop(bytes){
    const m=mat(H,W,cv.CV_8UC1),data=m.data;
    for(let j=0;j<H;j++)data.set(bytes.subarray((j+y)*w+x,(j+y)*w+x+W),j*W);
    return m;
  }
  try{
    const a=crop(before),b=crop(after),mask=mat(H,W,cv.CV_8UC1);
    const data=mask.data,src={center:q.p,s:q.s,a:q.a};
    data.fill(0);
    // Fill axis-aligned selection rows without redoing trig at each pixel.
    const aligned=z.kind==='rect'&&q.a+z.angle===0;
    const left=Math.max(0,Math.ceil(cx-x-r*z.x)),right=Math.min(W,Math.floor(cx-x+r*z.x)+1);
    for(let j=Math.max(0,Math.floor(cy-y-extent));j<H&&j<=cy-y+extent;j++){
      if(aligned){
        if(Math.abs(j+y-cy)<=r*z.y)data.fill(255,j*W+left,j*W+right);
      }else{
        for(let i=Math.max(0,Math.floor(cx-x-extent));i<W&&i<=cx-x+extent;i++)
          if(motion.inside(z,src,q.r,i+x,j+y))data[j*W+i]=255;
      }
    }
    const detector=new cv.GFTTDetector(limit,.012,4,3,false,.04),kp=new cv.KeyPointVector();
    mats.push(detector,kp);
    detector.detect(a,kp,mask);
    const pts=mat(kp.size(),1,cv.CV_32FC2);
    for(let i=0;i<kp.size();i++){
      const p=kp.get(i).pt;
      pts.data32F[2*i]=p.x;pts.data32F[2*i+1]=p.y;
    }
    if(pts.rows<4)return null;
    const out=mat(),back=mat(),s=mat(),t=mat(),e=mat(),f=mat();
    const win=new cv.Size(17,17),crit=new cv.TermCriteria(3,24,.01);
    cv.calcOpticalFlowPyrLK(a,b,pts,out,s,e,win,3,crit,0);
    cv.calcOpticalFlowPyrLK(b,a,out,back,t,f,win,3,crit,0);
    const pairs=[];
    for(let i=0;i<pts.rows;i++){
      const j=i*2,u=pts.data32F[j],v=pts.data32F[j+1];
      if(!s.data[i]||!t.data[i]||e.data32F[i]>56||
        Math.hypot(back.data32F[j]-u,back.data32F[j+1]-v)>1.1)continue;
      pairs.push([[u+x-cx,v+y-cy],[out.data32F[j]+x,out.data32F[j+1]+y]]);
    }
    const model=motion.fit(pairs,channels);
    if(!model||model.n<Math.max(4,pts.rows*.45,pairs.length*.6)||Math.abs(model.a)>.5)return null;
    // Compare masked texture after applying the estimated rotation and scale.
    // A coherent flow on a passing foreground object alone is not sufficient.
    const co=Math.cos(model.a)*model.s,si=Math.sin(model.a)*model.s;
    let n=0,sx=0,sy=0,xx=0,yy=0,xy=0;
    const step=Math.max(1,Math.floor(extent/12));
    for(let j=0;j<H;j+=step)for(let i=0;i<W;i+=step){
      if(!mask.data[j*W+i])continue;
      const dx=i+x-cx,dy=j+y-cy;
      const X=model.x+co*dx-si*dy,Y=model.y+si*dx+co*dy;
      if(X<0||Y<0||X>=w-1||Y>=h-1)continue;
      const ix=Math.floor(X),iy=Math.floor(Y),u=X-ix,v=Y-iy,o=iy*w+ix;
      const f=before[(j+y)*w+i+x];
      const g=(1-v)*((1-u)*after[o]+u*after[o+1])+v*((1-u)*after[o+w]+u*after[o+w+1]);
      n++;sx+=f;sy+=g;xx+=f*f;yy+=g*g;xy+=f*g;
    }
    model.appearance=n<12?0:(n*xy-sx*sy)/Math.sqrt(Math.max(1,(n*xx-sx*sx)*(n*yy-sy*sy)));
    return model;
  }finally{for(const m of mats)m.delete();}
}

// Match preview timing: resample from the clip in-point before cutting the range.
// For long reverse passes, seek with preroll and retain the original FPS grid.
async function* decode(j,w,h,start,n,reverse,settings){
  // If the driver rejects this codec, resume CPU decoding at the next unread frame.
  let emitted=0;
  if(settings.gpu&&n>=48){
    try{
      for await(const frame of frames(j,w,h,start,n,reverse,settings.threads,true,settings.notify)){
        emitted++;yield frame;
      }
      return;
    }catch(err){
      if(stopRequested)throw err;
      settings.gpu=false;
      if(emitted===n)throw err;
    }
  }
  yield* frames(j,w,h,reverse?start:start+emitted,n-emitted,reverse,settings.threads,false,settings.notify);
}
async function* frames(j,w,h,start,n,reverse,threads,gpu,notify){
  checkStop();
  const seek=Math.max(0,start-Math.ceil(j.fps));
  const trim='trim=start_frame='+(start-seek)+':end_frame='+(start-seek+n);
  const report=reverse&&notify&&n>8;
  const filter='fps='+j.fps+(seek?':start_time=0':'')+','+trim+',setpts=PTS-STARTPTS,scale='+w+':'+h+
    ',format=gray'+(report?',showinfo=checksum=0':'')+(reverse?',reverse':'');
  const proc=spawn(j.ffmpeg,['-hide_banner','-nostats','-v',report?'info':'error',...(gpu?['-hwaccel','d3d11va']:[]),'-threads',String(threads),'-ss',String(j.inSec+seek/j.fps),
    '-i',j.input,'-an','-filter_threads','1','-vf',filter,'-frames:v',String(n),
    '-threads','1','-pix_fmt','gray','-f','rawvideo','pipe:1'],{windowsHide:true});
  activeDecoder=proc;
  const closed=new Promise(resolve=>proc.once('close',resolve));
  let error='',offset=0,frame=Buffer.allocUnsafe(w*h);
  let lastReport=0,partial='';
  if(report)notify({buffered:0,batch:n});
  proc.stderr.on('data',b=>{
    error=(error+b).slice(-2048);
    if(!report)return;
    const lines=(partial+b).split('\n');partial=lines.pop().slice(-512);
    for(const line of lines){
      const m=/showinfo.*?\] n:\s*(\d+)/.exec(line);
      if(m&&Date.now()-lastReport>90){
        lastReport=Date.now();
        notify({buffered:Number(m[1])+1,batch:n});
      }
    }
  });
  proc.on('error',e=>error=e.message);
  try{
    for await(const chunk of proc.stdout){
      checkStop();
      for(let i=0;i<chunk.length;){
        const size=Math.min(chunk.length-i,frame.length-offset);
        chunk.copy(frame,offset,i,i+size);i+=size;offset+=size;
        if(offset===frame.length){
          yield frame;n--;offset=0;frame=Buffer.allocUnsafe(w*h);
        }
      }
    }
    checkStop();
    if(n)throw Error(error||'Source ended before the selected range.');
  }finally{
    if(activeDecoder===proc)activeDecoder=null;
    if(proc.exitCode===null&&proc.signalCode===null)proc.kill();
    await closed;
  }
}
function resize(q,k){
  const xy=p=>p&&p.map(x=>x*k);
  return {...q,p:xy(q.p),c:q.c.map(xy),r:q.r*k,reach:q.reach*k,
    searchCenter:xy(q.searchCenter),vel:xy(q.vel)};
}
async function run(j,onFrame){
  checkStop();
  const settings=workflow.profile();
  settings.gpu=process.platform==='win32'&&Math.max(j.width,j.height)>=1920&&j.gpu!==false;
  settings.notify=onFrame;
  // Start decoding before loading the vision runtime. Both can initialize
  // concurrently without blocking the CEP renderer.
  const ready=j.mode==='corner'?null:Promise.resolve().then(loadCV);
  if(ready)ready.catch(()=>{}); // decoding may fail before its first frame
  let cv;
  const out={};
  const [cap,limit]=({fast:[720,12],balanced:[1080,22],accurate:[1440,32],ultra:[2160,44]})[j.quality];
  const k=Math.min(cap,Math.max(j.width,j.height))/Math.max(j.w,j.h);
  const w=Math.round(j.w*k),h=Math.round(j.h*k);
  const quality=j.quality==='ultra'?'accurate':j.quality;
  let done=0,lastUpdate=0;
  for(const d of [1,-1]){
    const total=d>0?j.end-j.pivot:j.pivot-j.start;
    if(!total)continue;
    const pass={recover:j.recover,fps:j.fps};
    let last=resize(j.seed,k),prev=null,i=j.pivot,remaining=total+1;
    while(remaining){
      checkStop();
      const n=d>0?remaining:Math.min(remaining,Math.max(2,Math.floor(settings.reverseBytes/(w*h))));
      const start=d>0?i:i-n+1;
      for await(const next of decode(j,w,h,start,n,d<0,settings)){
        checkStop();
        if(!cv&&ready)cv=await ready;
        if(prev){
          const good=pass.good;
          const base=good?{...last,p:good.center,a:good.a,s:good.s}:last;
          pass.flow=!(pass.gap&&pass.course)&&j.mode!=='corner'&&(!last.lost||j.recover!==false)?
            flow(cv,good?good.image:prev,next,w,h,base,j.channels,limit):null;
          last=motion.advance(prev,next,w,h,last,j.mode,quality,j.channels,pass);
          out[i]=resize(last,1/k);
          // Edge overlap can bias the last few measurements before full loss.
          if(pass.gap===1&&pass.entryFrames){
            for(let n=1;n<=pass.entryFrames;n++){
              const q=out[i-d*n];
              if(!q)break;
              q.searchCenter=out[i].searchCenter.map((x,m)=>x-n*pass.course[m]/k);
              if(j.channels.position)q.p=q.searchCenter;
              q.weak=true;
            }
          }
          // Spread the measured endpoint error across the predicted segment.
          // Leave the confidence flags intact for review in the panel.
          if(!last.weak&&j.mode!=='corner'&&out[i-d]&&out[i-d].lost){
            let count=0;
            while(out[i-d*(count+1)]?.lost)count++;
            count+=pass.entryFrames||0;
            const prevSample=out[i-d],step=prevSample.vel;
            const correction=out[i].searchCenter.map((x,m)=>x-prevSample.searchCenter[m]-step[m]);
            for(let n=1;n<=count;n++){
              const q=out[i-d*n],weight=1-n/(count+1);
              if(!q)break;
              q.searchCenter=q.searchCenter.map((x,m)=>x+weight*correction[m]);
              if(j.channels.position)q.p=q.searchCenter;
            }
          }
          done++;
          const now=Date.now();
          if(onFrame&&(now-lastUpdate>=50||remaining===1||Math.abs(i-j.pivot)===1)){
            lastUpdate=now;
            onFrame({done,i,q:out[i],decoder:settings.gpu&&n>=48?"GPU":"CPU"});
          }
        }
        prev=next;i+=d;remaining--;
      }
    }
  }
  return out;
}
if(require.main===module){
  const file=process.argv[2];
  const job=JSON.parse(fs.readFileSync(file,'utf8'));
  const send=packet=>console.log(JSON.stringify(packet));
  const stopWatching=watchStopFile(job.stopFile);
  async function main(){try{os.setPriority(0,workflow.profile().priority);}catch(_){}return run(job,send);}
  main().then(async out=>{
    await fs.promises.writeFile(file+'.out',JSON.stringify(out));
    send({complete:true});
  })
    .catch(e=>{console.error(e.stack||e);process.exitCode=1;})
    .finally(stopWatching);
}
module.exports={run};
