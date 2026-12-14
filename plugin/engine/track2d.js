'use strict';
const fs=require('fs');
const {spawn}=require('child_process');
const {loadCV}=require('./tracker');
const motion=require('../js/motion2d');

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
    for(let j=Math.max(0,Math.floor(cy-y-extent));j<H&&j<=cy-y+extent;j++)
      for(let i=Math.max(0,Math.floor(cx-x-extent));i<W&&i<=cx-x+extent;i++)
        if(motion.inside(z,src,q.r,i+x,j+y))data[j*W+i]=255;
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
    return model;
  }finally{for(const m of mats)m.delete();}
}

// Match preview timing: resample from the clip in-point before cutting the range.
// For long reverse passes, seek with preroll and retain the original FPS grid.
async function* decode(j,w,h,start,n,reverse){
  const seek=reverse&&start>j.fps*10?start-Math.ceil(j.fps):0;
  const trim='trim=start_frame='+(start-seek)+':end_frame='+(start-seek+n);
  const filter='fps='+j.fps+(seek?':start_time=0':'')+','+trim+',setpts=PTS-STARTPTS,scale='+w+':'+h+
    ',format=gray'+(reverse?',reverse':'');
  const proc=spawn(j.ffmpeg,['-v','error','-threads','2','-ss',String(j.inSec+seek/j.fps),
    '-i',j.input,'-an','-filter_threads','1','-vf',filter,'-frames:v',String(n),
    '-threads','1','-pix_fmt','gray','-f','rawvideo','pipe:1'],{windowsHide:true});
  const closed=new Promise(resolve=>proc.once('close',resolve));
  let error='',offset=0,frame=Buffer.allocUnsafe(w*h);
  proc.stderr.on('data',b=>error+=b);
  proc.on('error',e=>error=e.message);
  try{
    for await(const chunk of proc.stdout){
      for(let i=0;i<chunk.length;){
        const size=Math.min(chunk.length-i,frame.length-offset);
        chunk.copy(frame,offset,i,i+size);i+=size;offset+=size;
        if(offset===frame.length){
          yield frame;n--;offset=0;frame=Buffer.allocUnsafe(w*h);
        }
      }
    }
    if(n)throw Error(error||'Source ended before the selected range.');
  }finally{proc.kill();await closed;}
}
function resize(q,k){
  const xy=p=>p&&p.map(x=>x*k);
  return {...q,p:xy(q.p),c:q.c.map(xy),r:q.r*k,reach:q.reach*k,
    searchCenter:xy(q.searchCenter),vel:xy(q.vel)};
}
async function run(j,onFrame){
  const cv=await loadCV(),out={};
  const [cap,limit]=({fast:[720,12],balanced:[1080,22],accurate:[1440,32],ultra:[2160,44]})[j.quality];
  const k=Math.min(cap,Math.max(j.width,j.height))/Math.max(j.w,j.h);
  const w=Math.round(j.w*k),h=Math.round(j.h*k);
  const quality=j.quality==='ultra'?'accurate':j.quality;
  let done=0,lastUpdate=0;
  for(const d of [1,-1]){
    const total=d>0?j.end-j.pivot:j.pivot-j.start;
    if(!total)continue;
    const pass={recover:j.recover};
    let last=resize(j.seed,k),prev=null,i=j.pivot,remaining=total+1;
    while(remaining){
      const n=d>0?remaining:Math.min(remaining,Math.max(2,Math.floor(64000000/(w*h))));
      const start=d>0?i:i-n+1;
      for await(const next of decode(j,w,h,start,n,d<0)){
        if(prev){
          const good=pass.good;
          const base=good?{...last,p:good.center,a:good.a,s:good.s}:last;
          pass.flow=j.mode!=='corner'&&(!last.lost||j.recover!==false)?
            flow(cv,good?good.image:prev,next,w,h,base,j.channels,limit):null;
          last=motion.advance(prev,next,w,h,last,j.mode,quality,j.channels,pass);
          out[i]=resize(last,1/k);
          if(last.lost&&j.stop)out[i].halted=true;
          done++;
          const now=Date.now();
          if(onFrame&&(now-lastUpdate>=50||remaining===1||Math.abs(i-j.pivot)===1||out[i].halted)){
            lastUpdate=now;
            onFrame({done,i,q:out[i]});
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
  run(JSON.parse(fs.readFileSync(file,'utf8')),packet=>console.log(JSON.stringify(packet))).then(out=>fs.writeFileSync(file+'.out',JSON.stringify(out)))
    .catch(e=>{console.error(e.stack||e);process.exitCode=1;});
}
module.exports={run};
