// Pixel coordinates in preview space. Fit a similarity transform with pairwise consensus.
(function(scope){
  'use strict';
  const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
  function transform(p,a,s){
    const c=Math.cos(a)*s,d=Math.sin(a)*s;
    return [p[0]*c-p[1]*d,p[0]*d+p[1]*c];
  }
  function fit(pairs,{rotation,scale}={rotation:true,scale:true}){
    function coefficients(dot,cross,den){
      const angle=rotation?Math.atan2(cross,dot):0;
      const size=scale?(rotation?Math.hypot(dot,cross):dot)/den:1;
      return {angle,size,co:Math.cos(angle)*size,si:Math.sin(angle)*size};
    }
    let best=[];
    for(let i=0;i<pairs.length;i++)for(let j=i+1;j<pairs.length;j++){
      const [a,b]=pairs[i],[c,d]=pairs[j];
      const u=c[0]-a[0],v=c[1]-a[1],x=d[0]-b[0],y=d[1]-b[1],den=u*u+v*v;
      if(den<36)continue;
      const {co,si,size}=coefficients(x*u+y*v,y*u-x*v,den);
      if(Math.abs(size-1)>.35)continue;
      const inliers=pairs.filter(([p,q])=>{
        const dx=p[0]-a[0],dy=p[1]-a[1];
        return Math.hypot(b[0]+dx*co-dy*si-q[0],b[1]+dx*si+dy*co-q[1])<2.6;
      });
      if(inliers.length>best.length)best=inliers;
    }
    if(best.length<3)return null;
    let u=0,v=0,x=0,y=0;
    for(const [a,b] of best){u+=a[0];v+=a[1];x+=b[0];y+=b[1];}
    const n=best.length;u/=n;v/=n;x/=n;y/=n;
    let co=0,si=0,den=0;
    for(const [a,b] of best){
      const dx=a[0]-u,dy=a[1]-v;
      den+=dx*dx+dy*dy;co+=dx*(b[0]-x)+dy*(b[1]-y);si+=dx*(b[1]-y)-dy*(b[0]-x);
    }
    if(!den)return null;
    const model=coefficients(co,si,den);
    if(Math.abs(model.size-1)>.35)return null;
    return {a:model.angle,s:model.size,x:x-u*model.co+v*model.si,y:y-u*model.si-v*model.co,n};
  }
  // Normalized correlation with a coarse search followed by pixel and subpixel refinement.
  function match(prev,next,w,h,p,r,velocity,quality){
    const x=Math.round(p[0]),y=Math.round(p[1]);
    r=Math.min(r,x,y,w-x-1,h-y-1);
    if(r<4)return null;
    const step=Math.max(1,Math.floor(r/(quality==="accurate"?10:6))), offsets=[],values=[];
    let mean=0,energy=0;
    for(let j=-r;j<=r;j+=step)for(let i=-r;i<=r;i+=step){
      offsets.push(j*w+i);const t=prev[(y+j)*w+x+i];values.push(t);mean+=t;
    }
    const n=values.length;mean/=n;
    for(let i=0;i<n;i++){values[i]-=mean;energy+=values[i]*values[i];}
    if(energy<n*6)return null;
    function score(a,b){
      if(a<r||b<r||a>=w-r||b>=h-r)return -1;
      const base=b*w+a;let sum=0,sq=0,dot=0;
      for(let k=0;k<n;k++){const t=next[base+offsets[k]];sum+=t;sq+=t*t;dot+=values[k]*t;}
      return dot/Math.sqrt(Math.max(1,energy*(sq-sum*sum/n)));
    }
    const cx=x+Math.round(velocity[0]),cy=y+Math.round(velocity[1]);
    let bx=x,by=y,high=score(x,y);
    function search(a,b,rad,stride){
      for(let j=b-rad;j<=b+rad;j+=stride)for(let i=a-rad;i<=a+rad;i+=stride){
        const s=score(i,j);
        if(s>high){high=s;bx=i;by=j;}
      }
    }
    search(cx,cy,3,1);
    if(high<.93){
      if(quality==='accurate')search(cx,cy,36,1);
      else search(cx,cy,quality==='fast'?10:20,2);
    }
    search(bx,by,2,1);
    if(high<.5)return null;
    function sub(l,r){return clamp((l-r)/(2*(l+r-2*high)||1),-.5,.5);}
    return {p:[p[0]+bx-x+sub(score(bx-1,by),score(bx+1,by)),p[1]+by-y+sub(score(bx,by-1),score(bx,by+1))],score:high};
  }
  function advance(prev,next,w,h,last,mode,quality,channels){
    const vel=last.vel||[0,0], center=last.searchCenter||last.p;
    let p=center,a=last.a,s=last.s,c=last.c,weak=false;
    if(mode==='corner'){
      c=c.map((q,i)=>{
        const t=match(prev,next,w,h,q,12,vel,quality);
        if(!t||t.score<.72)weak=true;
        return t?t.p:q;
      });
      p=[0,1].map(i=>c.reduce((sum,q)=>sum+q[i],0)/4);
    }else{
      let m=null;
      if(mode==='similarity'){
        const pairs=[],spacing=Math.max(6,last.r*s*.65);
        for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
          const q=[center[0]+i*spacing,center[1]+j*spacing];
          const t=match(prev,next,w,h,q,clamp(Math.round(spacing*.65),5,14),vel,quality);
          if(t&&t.score>.64)pairs.push([[i*spacing,j*spacing],t.p]);
        }
        // Position locates the detail between frames, including during rotation-only or scale-only analysis.
        m=fit(pairs,channels);
      }
      if(m){p=[m.x,m.y];a+=m.a;s*=m.s;weak=m.n<5;}
      else{
        const t=match(prev,next,w,h,center,Math.round(last.r),vel,quality);
        if(t)p=t.p;
        weak=!t||t.score<.72||mode==='similarity';
      }
    }
    const keepPosition=mode==='corner'||!channels||channels.position;
    return {p:keepPosition?p:last.p,a,s,c,r:last.r,weak,
      searchCenter:p,vel:p.map((x,i)=>x-center[i])};
  }
  function smooth(samples,ref){
    return samples.map((f,i)=>{
      if(i===ref||!i||i===samples.length-1)return f;
      const avg=get=>(get(samples[i-1])+2*get(f)+get(samples[i+1]))/4;
      return {...f,p:f.p.map((_,j)=>avg(q=>q.p[j])),a:avg(q=>q.a),s:avg(q=>q.s),
        c:f.c.map((pt,k)=>pt.map((_,j)=>avg(q=>q.c[k][j])))};
    });
  }
  // Keep endpoints, the reference and any samples that exceed interpolation tolerance.
  function simplify(out,ref){
    if(out.length<3)return out.map(o=>o.key);
    const keep=new Set([0,out.length-1]);
    const pivot=out.findIndex(o=>o.i===ref);
    if(pivot>=0)keep.add(pivot);
    const stack=pivot>0?[[0,pivot],[pivot,out.length-1]]:[[0,out.length-1]];
    const values=out.map(({key:k})=>k.c||[...k.pos,k.rot*5,k.scale*3]);
    while(stack.length){
      const [lo,hi]=stack.pop();
      let worst=.65,cut=-1;
      for(let i=lo+1;i<hi;i++){
        const t=(i-lo)/(hi-lo);
        for(let j=0;j<values[i].length;j++){
          const d=Math.abs(values[i][j]-values[lo][j]*(1-t)-values[hi][j]*t);
          if(d>worst){worst=d;cut=i;}
        }
      }
      if(cut>0){keep.add(cut);stack.push([lo,cut],[cut,hi]);}
    }
    return out.filter((_,i)=>keep.has(i)).map(o=>o.key);
  }
  // Separate the four-point distortion from translation, rotation and uniform scale.
  function warp(reference,current,channels,stabilize,zoom,dst){
    const logic=typeof window==='undefined'?require('./logic'):window.OtLogic;
    const center=pts=>[0,1].map(k=>pts.reduce((sum,p)=>sum+p[k],0)/4);
    const a=center(reference),b=center(current);
    let dot=0,cross=0,norm=0;
    for(let i=0;i<4;i++){
      const x=reference[i][0]-a[0],y=reference[i][1]-a[1];
      const u=current[i][0]-b[0],v=current[i][1]-b[1];
      dot+=x*u+y*v;cross+=x*v-y*u;norm+=x*x+y*y;
    }
    const scale=Math.hypot(dot,cross)/norm;
    if(!(scale>1e-5))throw Error('Perspective lost. Choose four distinct points.');
    const filtered=current.map(p=>{
      const d=transform([p[0]-b[0],p[1]-b[1]],channels.rotation?0:-Math.atan2(cross,dot),channels.scale?1:1/scale);
      return d.map((v,i)=>v+(channels.position?b:a)[i]);
    });
    const H=stabilize?logic.homography(filtered,reference):logic.homography(reference,filtered);
    if(!H)throw Error('The perspective handles must form a valid surface.');
    const m=dst.motion,w=dst.nw||dst.seq.w,h=dst.nh||dst.seq.h;
    const angle=m.rot*Math.PI/180;
    if(!(m.scale>0))throw Error('The target must have a positive scale.');
    const corners=[[0,0],[w,0],[w,h],[0,h]];
    let sign=0;
    return [].concat(...corners.map(p=>{
      const d=transform([p[0]-m.anchor[0],p[1]-m.anchor[1]],angle,m.scale/100);
      const v=logic.hApply(H,d[0]+m.pos[0],d[1]+m.pos[1]);
      if(!v||sign*v[2]<0||!v.every(Number.isFinite))throw Error('Perspective crosses the horizon. Check the four points.');
      sign=v[2];
      const local=transform([v[0]-m.pos[0],v[1]-m.pos[1]],-angle,100/m.scale);
      return local.map((x,i)=>m.anchor[i]+x*(stabilize&&channels.scale?zoom:1));
    }));
  }
  function keys(samples,ref,src,dst,w,h,mode,stabilize,zoom,stride,channels){
    const use=channels||{position:true,scale:true,rotation:true};
    const motion=src.motion, layer=dst.motion;
    const nw=src.nw||w,nh=src.nh||h;
    function project(q){
      const d=transform([q[0]*nw/w-motion.anchor[0],q[1]*nh/h-motion.anchor[1]],motion.rot*Math.PI/180,motion.scale/100);
      return d.map((v,i)=>v+motion.pos[i]);
    }
    const origin=project(samples[ref].p),out=[];
    for(let i=0;i<samples.length;i++){
      const t=src.startSec+i/src.seq.fps;
      if(t<dst.startSec-1e-6||t>=dst.endSec-1e-6)continue;
      const f=samples[i],key={t:dst.inSec+Math.max(0,t-dst.startSec)};
      if(mode==='corner')key.c=warp(samples[ref].c.map(project),f.c.map(project),use,stabilize,zoom,dst);
      else{
        const q=project(f.p),a=use.rotation?(stabilize?-f.a:f.a):0;
        const s=use.scale?(stabilize?zoom/f.s:f.s):1;
        const offset=transform(layer.pos.map((x,k)=>x-(stabilize?q:origin)[k]),a,s);
        key.pos=use.position?offset.map((v,k)=>v+(stabilize?origin:q)[k]):layer.pos.slice();
        key.rot=layer.rot+a*180/Math.PI;key.scale=layer.scale*s;
      }
      out.push({key,i});
    }
    if(!stride)return simplify(out,ref);
    return out.filter((o,j)=>j%stride===0||o.i===ref||j===out.length-1).map(o=>o.key);
  }
  const api={advance,keys,fit,smooth};
  if(scope)scope.Motion2D=api;else module.exports=api;
})(typeof window==='undefined'?null:window);
