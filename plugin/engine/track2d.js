'use strict';
const fs=require('fs');
const {spawn}=require('child_process');
const {loadCV}=require('./tracker');
const motion=require('../js/motion2d');
const f32=require('./tracker2d_f32');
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
    const a=crop(before),b=crop(after),aBlur=mat(),bBlur=mat(),mask=mat(H,W,cv.CV_8UC1);
    const blurK=extent>=14?5:3, blurSig=blurK===5?1.0:0.85;
    cv.GaussianBlur(a,aBlur,new cv.Size(blurK,blurK),blurSig,0,cv.BORDER_DEFAULT);
    cv.GaussianBlur(b,bBlur,new cv.Size(blurK,blurK),blurSig,0,cv.BORDER_DEFAULT);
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
    const maxPts=Math.max(32,limit||56);
    const minDist=Math.max(3,Math.floor(extent/7));
    const detector=new cv.GFTTDetector(maxPts,.003,minDist,3,false,.04),kp=new cv.KeyPointVector();
    mats.push(detector,kp);
    detector.detect(aBlur,kp,mask);
    const coords=[];
    for(let i=0;i<kp.size();i++){
      const pt=kp.get(i).pt;
      coords.push([pt.x,pt.y]);
    }
    // Blurry targets may lack sharp Harris corners; add an interior grid so LK can track soft gradients.
    if(coords.length<12){
      const step=Math.max(3,Math.floor(extent/3));
      for(let j=Math.max(1,Math.floor(cy-y-extent));j<H-1&&j<=cy-y+extent&&coords.length<24;j+=step){
        for(let i=Math.max(1,Math.floor(cx-x-extent));i<W-1&&i<=cx-x+extent&&coords.length<24;i+=step){
          if(!data[j*W+i])continue;
          if(!coords.some(([px,py])=>Math.hypot(px-i,py-j)<Math.max(2,step*.5)))coords.push([i,j]);
        }
      }
    }
    if(coords.length<4)return null;
    const pts=mat(coords.length,1,cv.CV_32FC2);
    for(let i=0;i<coords.length;i++){
      pts.data32F[2*i]=coords[i][0];pts.data32F[2*i+1]=coords[i][1];
    }
    const out=mat(),back=mat(),s=mat(),t=mat(),e=mat(),f=mat();
    const winSide=extent>=28?23:19;
    const win=new cv.Size(winSide,winSide),crit=new cv.TermCriteria(3,30,.005);
    const vel=q.vel||[0,0];
    const hasVel=Math.hypot(vel[0],vel[1])>.75;
    let flags=0;
    if(hasVel){
      out.create(coords.length,1,cv.CV_32FC2);
      for(let i=0;i<coords.length;i++){
        out.data32F[2*i]=Math.max(0,Math.min(W-1,coords[i][0]+vel[0]));
        out.data32F[2*i+1]=Math.max(0,Math.min(H-1,coords[i][1]+vel[1]));
      }
      flags=cv.OPTFLOW_USE_INITIAL_FLOW||4;
    }
    cv.calcOpticalFlowPyrLK(aBlur,bBlur,pts,out,s,e,win,4,crit,flags);
    if(hasVel){
      let ok=0;
      for(let i=0;i<coords.length;i++)if(s.data[i]&&e.data32F[i]<=120)ok++;
      if(ok<4)cv.calcOpticalFlowPyrLK(aBlur,bBlur,pts,out,s,e,win,4,crit,0);
    }
    cv.calcOpticalFlowPyrLK(bBlur,aBlur,out,back,t,f,win,4,crit,0);
    const raw=[];
    for(let i=0;i<pts.rows;i++){
      const j=i*2,u=pts.data32F[j],v=pts.data32F[j+1];
      const ox=out.data32F[j],oy=out.data32F[j+1];
      if(!s.data[i]||!t.data[i]||!Number.isFinite(ox)||!Number.isFinite(oy)||e.data32F[i]>120)continue;
      const fb=Math.hypot(back.data32F[j]-u,back.data32F[j+1]-v);
      if(fb<=5.5)raw.push({i,u,v,ox,oy,fb});
    }
    if(raw.length<2)return null;
    const fbs=raw.map(r=>r.fb).sort((m,n)=>m-n);
    const medFB=fbs[fbs.length>>1];
    const fbThresh=Math.max(1.2,Math.min(4.2,medFB*1.85));
    const pairs=[];
    for(const r0 of raw){
      if(r0.fb<=fbThresh)pairs.push([[r0.u+x-cx,r0.v+y-cy],[r0.ox+x,r0.oy+y]]);
    }
    if(pairs.length<2)return null;
    const model=motion.fit(pairs,channels);
    const minInliers=pairs.length>=6?Math.max(4,pairs.length*.35):Math.min(pairs.length,3);
    if(!model||model.n<minInliers||Math.abs(model.a)>.5)return null;
    // Compare smoothed masked texture after applying the estimated rotation and scale.
    const aSmooth=aBlur.data,bSmooth=bBlur.data;
    const co=Math.cos(model.a)*model.s,si=Math.sin(model.a)*model.s;
    let n=0,sx=0,sy=0,xx=0,yy=0,xy=0;
    const step=Math.max(1,Math.floor(extent/12));
    for(let j=0;j<H;j+=step)for(let i=0;i<W;i+=step){
      if(!mask.data[j*W+i])continue;
      const dx=i+x-cx,dy=j+y-cy;
      const lx=model.x-x+co*dx-si*dy,ly=model.y-y+si*dx+co*dy;
      if(lx<0||ly<0||lx>=W-1||ly>=H-1)continue;
      const ix=Math.floor(lx),iy=Math.floor(ly),u=lx-ix,v=ly-iy,o=iy*W+ix;
      const f0=aSmooth[j*W+i];
      const g0=(1-v)*((1-u)*bSmooth[o]+u*bSmooth[o+1])+v*((1-u)*bSmooth[o+W]+u*bSmooth[o+W+1]);
      n++;sx+=f0;sy+=g0;xx+=f0*f0;yy+=g0*g0;xy+=f0*g0;
    }
    model.appearance=n<12?0:(n*xy-sx*sy)/Math.sqrt(Math.max(1,(n*xx-sx*sx)*(n*yy-sy*sy)));
    return model;
  }finally{for(const m of mats)m.delete();}
}

// Match preview timing: resample from the clip in-point before cutting the range.
// For long reverse passes, seek with preroll and retain the original FPS grid.
async function* decode(j,w,h,start,n,reverse,settings){
  yield* frames(j,w,h,start,n,reverse,settings.threads,settings.notify,settings.color);
}
async function* frames(j,w,h,start,n,reverse,threads,notify,color){
  checkStop();
  const report=reverse&&notify&&n>8;
  const startSec=Math.max(0,j.inSec+start/j.fps);
  const pixFmt=color?'yuvj420p':'gray';
  const filter='fps='+j.fps+(reverse?',trim=end_frame='+n+',reverse':'')+',scale='+w+':'+h+
    ':flags=bilinear,format='+pixFmt+(report?',showinfo=checksum=0':'');
  const proc=spawn(j.ffmpeg,['-hide_banner','-nostats','-v',report?'info':'error','-threads',String(threads),'-ss',startSec.toFixed(6),
    '-i',j.input,'-an','-vf',filter,'-frames:v',String(n),
    '-pix_fmt',pixFmt,'-f','rawvideo','pipe:1'],{windowsHide:true});
  activeDecoder=proc;
  const closed=new Promise(resolve=>proc.once('close',resolve));
  const frameSize=color?(w*h*3)>>1:w*h;
  let error='',offset=0,frame=Buffer.allocUnsafe(frameSize);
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
          yield frame;n--;offset=0;frame=Buffer.allocUnsafe(frameSize);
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
function packPreview(bytes,w,h,color){
  const step=Math.max(1,Math.ceil(Math.max(w,h)/360));
  const pw=Math.max(2,Math.floor(w/step)&~1),ph=Math.max(2,Math.floor(h/step)&~1);
  if(!color){
    const out=Buffer.allocUnsafe(pw*ph);
    for(let y=0,k=0;y<ph;y++){
      const row=Math.min(h-1,y*step)*w;
      for(let x=0;x<pw;x++,k++)out[k]=bytes[row+Math.min(w-1,x*step)];
    }
    return {luma:out.toString('base64'),pw,ph};
  }
  const cw=pw>>1,ch=ph>>1,hw=w>>1,hh=h>>1,ySize=w*h,uvSize=hw*hh;
  const out=Buffer.allocUnsafe(pw*ph+cw*ch*2);
  let k=0;
  for(let y=0;y<ph;y++){
    const row=Math.min(h-1,y*step)*w;
    for(let x=0;x<pw;x++,k++)out[k]=bytes[row+Math.min(w-1,x*step)];
  }
  for(const base of [ySize,ySize+uvSize]){
    for(let y=0;y<ch;y++){
      const row=base+Math.min(hh-1,y*step)*hw;
      for(let x=0;x<cw;x++,k++)out[k]=bytes[row+Math.min(hw-1,x*step)];
    }
  }
  return {yuv:out.toString('base64'),pw,ph};
}
async function run(j,onFrame){
  checkStop();
  const settings=workflow.profile();
  settings.gpu=false;
  settings.color=Boolean(j.previewStream);
  settings.notify=onFrame;
  const out={};
  const [cap,limit]=({fast:[720,60],balanced:[960,80],accurate:[1280,100],ultra:[1600,120]})[j.quality];
  const k=Math.min(cap,Math.max(j.width,j.height))/Math.max(j.w,j.h);
  const w=Math.max(2,Math.round(j.w*k/2)*2),h=Math.max(2,Math.round(j.h*k/2)*2);
  const quality=j.quality==='ultra'?'accurate':j.quality;
  let done=0,lastUpdate=0,trailBatch=[];
  for(const d of [1,-1]){
    const total=d>0?j.end-j.pivot:j.pivot-j.start;
    if(!total)continue;
    const pass={recover:j.recover,fps:j.fps,f32Active:true};
    let last=resize(j.seed,k),prev=null,i=j.pivot,remaining=total+1;
    const f32Pass=f32.createPassTracker(w,h,resize(j.seed,k),j.mode,j.channels,limit);
    while(remaining){
      checkStop();
      const maxRev=done===0?24:64;
      const n=d>0?remaining:Math.min(remaining,maxRev,Math.max(2,Math.floor(settings.reverseBytes/(w*h))));
      const start=d>0?i:i-n+1;
      for await(const raw of decode(j,w,h,start,n,d<0,settings)){
        checkStop();
        const next=settings.color?raw.subarray(0,w*h):raw;
        if(prev){
          pass.flow=f32Pass.step(prev,next,last);
          last=motion.advance(prev,next,w,h,last,j.mode,quality,j.channels,pass);
          out[i]=resize(last,1/k);
          if(last.lost&&j.stop)out[i].halted=true;
          done++;
          if(onFrame&&j.previewStream)trailBatch.push([i,out[i]]);
          const now=Date.now();
          const minTick=j.previewStream?33:50;
          if(onFrame&&(now-lastUpdate>=minTick||remaining===1||Math.abs(i-j.pivot)===1||out[i].halted)){
            lastUpdate=now;
            const packet={done,i,q:out[i],decoder:'CPU'};
            if(j.previewStream){
              packet.trail=trailBatch;
              trailBatch=[];
              Object.assign(packet,packPreview(raw,w,h,true));
            }
            onFrame(packet);
          }
          if(last.lost&&j.stop)break;
        }
        prev=next;i+=d;remaining--;
      }
      if(last.lost&&j.stop)break;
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
module.exports={run,flow};
