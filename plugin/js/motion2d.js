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
  function match(prev,next,w,h,p,r,target,quality,range,mask,allow){
    const x=Math.round(p[0]),y=Math.round(p[1]);
    if(!mask)r=Math.min(r,x,y,w-x-1,h-y-1);
    if(r<4)return null;
    const step=Math.max(1,Math.floor(r/(quality==="accurate"?10:6))), offsets=[],values=[];
    let mean=0,energy=0;
    for(let j=-r;j<=r;j+=step)for(let i=-r;i<=r;i+=step){
      if(mask&&(x+i<0||y+j<0||x+i>=w||y+j>=h||!mask(x+i,y+j)))continue;
      offsets.push(j*w+i);const t=prev[(y+j)*w+x+i];values.push(t);mean+=t;
    }
    const n=values.length;if(n<12)return null;mean/=n;
    for(let i=0;i<n;i++){values[i]-=mean;energy+=values[i]*values[i];}
    if(energy<n*6)return null;
    function fits(a,b){
      return a>=r&&b>=r&&a<w-r&&b<h-r;
    }
    function score(a,b){
      if(allow&&!allow(a-cx,b-cy))return -1;
      if(!fits(a,b)){
        if(!mask)return -1;
        for(const offset of offsets){
          const row=Math.floor((offset+x)/w),col=offset-row*w;
          if(a+col<0||a+col>=w||b+row<0||b+row>=h)return -1;
        }
      }
      const base=b*w+a;let sum=0,sq=0,dot=0;
      for(let k=0;k<n;k++){const t=next[base+offsets[k]];sum+=t;sq+=t*t;dot+=values[k]*t;}
      return dot/Math.sqrt(Math.max(1,energy*(sq-sum*sum/n)));
    }
    const cx=Math.round(target[0]+x-p[0]),cy=Math.round(target[1]+y-p[1]);
    let bx=cx,by=cy,high=score(cx,cy);
    function search(a,b,rad,stride){
      for(let j=b-rad;j<=b+rad;j+=stride)for(let i=a-rad;i<=a+rad;i+=stride){
        const s=score(i,j);
        if(s>high){high=s;bx=i;by=j;}
      }
    }
    search(cx,cy,Math.min(3,range),1);
    if(range>3&&high<.93){
      // Scan odd displacements too. A two-pixel stride misses fine, fast-moving details.
      const stride=Math.floor(n/48);
      if(stride<2||mask&&!fits(cx,cy))search(cx,cy,range,1);
      else{
        // Screen wide searches with sparse normalized correlation.
        let count=0,total=0,power=0;
        for(let k=0;k<n;k+=stride){count++;total+=values[k];power+=values[k]*values[k];}
        power-=total*total/count;
        for(let j=Math.max(r,cy-range);j<=Math.min(h-r-1,cy+range);j++){
          for(let i=Math.max(r,cx-range);i<=Math.min(w-r-1,cx+range);i++){
            if(allow&&!allow(i-cx,j-cy))continue;
            const base=j*w+i;
            let sum=0,sq=0,dot=0;
            for(let k=0;k<n;k+=stride){
              const t=next[base+offsets[k]];
              sum+=t;sq+=t*t;dot+=values[k]*t;
            }
            if(power>count*6&&dot-total*sum/count<.38*Math.sqrt(power*Math.max(0,sq-sum*sum/count)))continue;
            const candidate=score(i,j);
            if(candidate>high){high=candidate;bx=i;by=j;}
          }
        }
      }
    }
    if(high<.62)return null;
    function sub(l,r){return clamp((l-r)/(2*(l+r-2*high)||1),-.5,.5);}
    return {p:[p[0]+bx-x+sub(score(bx-1,by),score(bx+1,by)),p[1]+by-y+sub(score(bx,by-1),score(bx,by+1))],score:high};
  }
  const add=(p,q)=>[p[0]+q[0],p[1]+q[1]];
  const delta=(p,q)=>[p[0]-q[0],p[1]-q[1]];
  const distance=(p,q)=>Math.hypot(...delta(p,q));
  function validQuad(before,after){
    function turn(c,i){
      const u=delta(c[(i+1)%4],c[i]),v=delta(c[(i+2)%4],c[i]);
      return u[0]*v[1]-u[1]*v[0];
    }
    return after.every((q,i)=>{
      const ratio=turn(after,i)/turn(before,i);
      return ratio>.35&&ratio<2.8;
    });
  }
  // Estimate motion from measured positions only. Ignore a noisy final
  // velocity at the edge of an obstruction if recent motion was steady.
  function trajectory(samples){
    const n=samples.length;
    if(n<4)return null;
    const mid=(n-1)/2,den=n*(n*n-1)/12;
    const v=[0,1].map(d=>samples.reduce((sum,p,i)=>sum+(i-mid)*p[d],0)/den);
    const speed=Math.hypot(...v);
    if(speed<.35)return null;
    // Frame-rate conversion can double a step every few frames. Fit the
    // full cadence instead of treating the last short step as the speed.
    const mean=n>=12?[0,1].map(d=>samples.reduce((sum,p)=>sum+p[d],0)/n):add(samples[0],v.map(x=>x*mid));
    const err=Math.max(...samples.map((p,i)=>distance(p,add(mean,v.map(x=>x*(i-mid))))));
    if(err<=Math.max(.8,speed*(n>=12 ? .42:.16)))return v;
    return n>4?trajectory(samples.slice(n>8?-8:-4)):null;
  }

  // Constant-velocity Kalman filter. Both axes share a 2x2 covariance
  // because the pixel noise model is isotropic. Keep the measured output
  // independent of the predictor so the visible track has no filter lag.
  function forecast(pass,center,vel,radius){
    const k=pass.filter||(pass.filter={p:center,v:vel,xx:1,xv:0,vv:radius*radius,hits:0});
    const gap=pass.gap;
    const noise=clamp(radius*.055,.6,3)**2;
    k.xx+=2*k.xv+k.vv+noise*.25;
    k.xv+=k.vv+noise*.5;
    k.vv+=noise;
    if(!gap){
      pass.entryFrames=0;
      const v=pass.recover===false?null:trajectory(pass.samples);
      if(v){
        pass.course=v;
        pass.departure=center;
        pass.age=0;
      }else if(pass.course&&++pass.age>5)pass.course=null;
    }
    if(pass.course){
      const horizon=clamp(Math.round((Number(pass.fps)||30)*4),48,360);
      if(gap>=horizon)k.v=[0,0];
      else if(gap){
        k.v=pass.course;
        k.p=pass.departure.map((x,i)=>x+(gap+pass.age)*pass.course[i]);
      }
    }else if(gap>=8)k.v=k.v.map(v=>gap<14?v*.6:0);
    k.p=add(k.p,k.v);
    return k;
  }
  function correct(k,p,weak){
    const residual=delta(p,k.p);
    const variance=k.xx+(weak?9:.36);
    const kp=k.xx/variance,kv=k.xv/variance;
    k.p=add(k.p,residual.map(v=>kp*v));
    k.v=add(k.v,residual.map(v=>kv*v));
    k.vv-=kv*k.xv;
    k.xv*=1-kp;
    k.xx*=1-kp;
    if(!weak)k.hits++;
  }

  // Keep a bounded set of reference frames per direction.
  function advance(prev,next,w,h,last,mode,quality,channels,pass={}){
    const center=last.searchCenter||last.p,vel=last.vel||[0,0];
    if(!pass.origin){
      pass.origin=pass.good={image:prev,center,c:last.c,a:last.a,s:last.s};
      pass.gap=0;
      pass.samples=[center];
    }
    const gap=pass.gap;
    const radius=Math.max(1,Math.round(Number(last.reach)|| (quality==='accurate'?36:quality==='fast'?10:20)));
    const k=forecast(pass,center,vel,radius);
    const predicted=k.p.map((v,i)=>clamp(v,0,(i?h:w)-1));
    const travel=delta(predicted,center);
    const uncertainty=Math.sqrt(k.xx),speed=Math.hypot(...k.v);
    const adaptive=Math.ceil(radius*.48+speed*.85+uncertainty*2);
    const reach=pass.recover===false?radius:clamp(adaptive,k.hits<2?radius:Math.ceil(radius*.6),2*radius);
    // A nearby copy can be a better pixel match than the moving target.
    // After a loss, limit the innovation until the trajectory becomes uncertain.
    const gate=gap&&k.hits>=3?Math.min(reach,Math.max(6,radius*.32+2*uncertainty)):reach;
    // Keep the search wider along the direction of travel than across it.
    // In particular, reject copies in nearby lanes before choosing the best peak.
    const course=pass.course;
    const length=course&&Math.hypot(...course);
    const across=Math.min(gate,Math.max(4,last.r*last.s*.4)+gap*.24);
    const along=Math.min(gate,Math.max(6,length*.8)+gap*(.5+length*.15));
    const corridor=gap&&course&&mode!=='corner'?(dx,dy)=>
      Math.abs(dx*course[1]-dy*course[0])<=across*length&&
      Math.abs(dx*course[0]+dy*course[1])<=along*length:null;
    const flow=gap&&course?null:pass.flow;
    const guided=flow&&distance([flow.x,flow.y],predicted)<=gate;
    const guess=guided?[flow.x,flow.y]:predicted;
    function locate(source,from,to,r,range){
      const mask=last.region&&mode!=='corner'?(x,y)=>inside(last.region,source, last.r,x,y):null;
      const t=match(source.image,next,w,h,from,r,to,quality,range,mask,range>3?corridor:null);
      if(!t||t.score<(gap ? .76 : .64))return null;
      // Reject a candidate that leads back to a different detail.
      const back=match(next,source.image,w,h,t.p,r,from,quality,3,mask?((x,y)=>mask(x-t.p[0]+from[0],y-t.p[1]+from[1])):null);
      return back&&distance(back.p,from)<1.5?t:null;
    }
    function anchored(from,original,to,r){
      const range=guided?Math.min(5,Math.floor(gate)):Math.ceil(corridor?Math.hypot(across,along):gate);
      // At the entrance the most recent template may already be mostly
      // obstruction. Reacquire against a clean view from before the overlap.
      if(corridor){
        const clean=pass.clean||pass.origin;
        const candidate=locate(clean,clean.center,predicted,r,range);
        if(candidate||clean===pass.origin)return candidate;
        return locate(pass.origin,original,predicted,r,range);
      }
      let hit=locate(pass.good,from,to,r,range);
      if(!hit&&guided)hit=locate(pass.good,from,predicted,r,Math.floor(gate));
      if(!hit&&!guided&&!gap&&reach<radius)hit=locate(pass.good,from,to,r,radius);
      const local=hit&&hit.score>=.68?hit:null;
      if(pass.good===pass.origin||pass.recover===false)return local;
      const fixed=locate(pass.origin,original,local?local.p:guided?predicted:to,r,local?3:range);
      if(fixed&&fixed.score>=.78&&(!local||fixed.score>=local.score-.13))return fixed;
      return local;
    }
    let p=predicted,a=last.a,s=last.s,c=last.c,weak=false,accepted=false;
    if(!next.some(value=>value!==next[0])){
      if(mode==='corner')c=c.map(q=>add(q,travel));
    }else if(mode==='corner'){
      const expected=c.map((q,i)=>add(q,!gap&&pass.speeds?pass.speeds[i]:travel));
      const hits=expected.map((q,i)=>anchored(pass.good.c[i],pass.origin.c[i],q,12));
      const found=hits.filter(Boolean);
      if(found.length>=3){
        // Estimate one obscured corner from the residual motion of its neighbours.
        const correction=[0,1].map(k=>hits.reduce((v,t,i)=>v+(t?t.p[k]-expected[i][k]:0),0)/found.length);
        const quad=hits.map((t,i)=>t?t.p:add(expected[i],correction));
        if(validQuad(c,quad)){
          pass.speeds=quad.map((q,i)=>delta(q,c[i]));
          c=quad;accepted=true;
          weak=found.length<4||found.some(t=>t.score<.75);
        }
      }
      if(!accepted)c=c.map(q=>add(q,travel));
      p=[0,1].map(i=>c.reduce((sum,q)=>sum+q[i],0)/4);
    }else{
      const z=last.region;
      const bounds=z?(z.kind==='poly'?Math.max(...z.pts.map(([x,y])=>Math.hypot(x*z.x,y*z.y))):
        z.kind==='ellipse'?Math.max(z.x,z.y):Math.max(Math.abs(Math.cos(a+z.angle))*z.x+Math.abs(Math.sin(a+z.angle))*z.y,Math.abs(Math.cos(a+z.angle))*z.y+Math.abs(Math.sin(a+z.angle))*z.x)):1;
      const r=Math.max(4,Math.ceil(last.r*s*bounds));
      // Prefer the selected detail over a stationary border around it.
      const inner=last.region?r:Math.max(6,Math.round(r*.65));
      let t=anchored(pass.good.center,pass.origin.center,guess,inner);
      const verified=guided&&(flow.appearance>= (gap ? .62:.42) || (t&&distance(t.p,guess)<2));
      if(verified&&(!t||distance(t.p,guess)<2||t.score<.8)){
        p=guess;accepted=true;
        if(mode==='similarity'){a=pass.good.a+flow.a;s=pass.good.s*flow.s;}
        if(t&&distance(t.p,p)<1.5&&t.score>.92)p=p.map((v,i)=>v*.75+t.p[i]*.25);
      }else{
        if(inner<r&&(!t||t.score<.8)){
          const full=anchored(pass.good.center,pass.origin.center,predicted,r);
          if(full&&(!t||full.score>t.score+.08))t=full;
        }
        if(t){p=t.p;accepted=true;weak=t.score<.75;}
        if(mode==='similarity'){
          // Fit the selected channels using patches inside the rotated target.
          function estimate(src,at,angle,size,range){
            const pairs=[],spacing=last.r*.56;
            const patch=clamp(Math.round(last.r*src.s*.35),4,14);
            for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
              const grid=z?transform([i*spacing*z.x,j*spacing*z.y],z.angle,1):[i*spacing,j*spacing];
              const from=add(src.center,transform(grid,src.a,src.s));
              const offset=transform(grid,angle,size);
              const hit=locate(src,from,add(at,offset),patch,range);
              if(hit&&hit.score>=.7)pairs.push([offset,hit.p]);
            }
            const m=fit(pairs,channels);
            if(!m||m.n<Math.max(4,pairs.length*.55)||Math.abs(m.a)>.55)return null;
            return {p:[m.x,m.y],a:angle+m.a,s:size*m.s,n:m.n};
          }
          let model=estimate(pass.good,p,a,s,t?Math.min(radius,Math.ceil(r*.3)+3):Math.floor(gate));
          if(model&&pass.good!==pass.origin){
            const fixed=estimate(pass.origin,model.p,model.a,model.s,3);
            if(fixed&&fixed.n>=6&&distance(fixed.p,model.p)<3)model=fixed;
          }
          if(model&&model.s>.05&&model.s<20){
            p=model.p;a=model.a;s=model.s;weak=model.n<5;accepted=true;
          }else weak=true;
        }
      }
    }
    // A partially covered vehicle can produce a convincing stationary flow
    // on the bridge. Require independent texture support for an abrupt stop.
    const abrupt=course&&mode!=='corner'&&!gap&&length>1&&
      distance(p,center)<length*.4;
    const outside=gap&&corridor&&!corridor(...delta(p,predicted));
    if(accepted&&(outside||(gap&&k.hits>=3&&distance(p,predicted)>gate)||
      (abrupt&&!locate(pass.origin,pass.origin.center,p,Math.max(4,Math.round(last.r)),2)))){

      accepted=false;p=predicted;a=last.a;s=last.s;
      c=mode==='corner'?last.c.map(q=>add(q,travel)):last.c;
      pass.speeds=null;
    }
    if(accepted){
      if(gap){
        // Reset the covariance after a gap so the first measured correction
        // does not turn into a spurious burst of velocity.
        pass.samples=[];
        pass.course=null;
        if(course)pass.filter={p,v:course,xx:.36,xv:0,vv:1,hits:k.hits};
      }
      if(pass.filter===k)correct(k,p,weak);
      if(weak)pass.samples=[];
      else{
        pass.samples.push(p);
        if(pass.samples.length>20)pass.samples.shift();
      }
      if(!weak){
        pass.good={image:next,center:p,c,a,s};
        if(gap)pass.snapshot=null;
        if(!pass.snapshot||++pass.interval>=12){
          pass.clean=pass.snapshot||pass.origin;
          pass.snapshot=pass.good;
          pass.interval=0;
        }
      }
      pass.gap=0;
    }else{
      if(course&&!gap&&mode!=='corner'){
        p=pass.departure.map((x,i)=>clamp(x+(1+pass.age)*course[i],0,(i?h:w)-1));
        pass.entryFrames=pass.age;
      }
      k.p=p;
      pass.gap++;
      weak=true;
      p=[clamp(p[0],0,w-1),clamp(p[1],0,h-1)];
    }
    const keepPosition=mode==='corner'||!channels||channels.position;
    return {anchor:last.anchor,region:last.region,reach:last.reach,lost:!accepted,p:keepPosition?p:last.p,a,s,c,r:last.r,weak,
      searchCenter:p,vel:delta(p,center)};
  }
  function smooth(samples,ref){
    return samples.map((f,i)=>{
      if(i===ref||!i||i===samples.length-1||[samples[i-1],f,samples[i+1]].some(q=>q.untracked||q.lost))return f;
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
    function attached(f){
      const offset=transform(f.anchor||[0,0],f.a,f.s);
      return project(f.p.map((v,i)=>v+offset[i]));
    }
    const origin=attached(samples[ref]),out=[];
    for(let i=0;i<samples.length;i++){
      if(samples[i].untracked||samples[i].halted)continue;
      const t=src.startSec+i/src.seq.fps;
      if(t<dst.startSec-1e-6||t>=dst.endSec-1e-6)continue;
      const f=samples[i],key={t:dst.inSec+Math.max(0,t-dst.startSec)};
      if(mode==='corner')key.c=warp(samples[ref].c.map(project),f.c.map(project),use,stabilize,zoom,dst);
      else{
        const q=attached(f),a=use.rotation?(stabilize?-f.a:f.a):0;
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
  function inside(region,src,r,x,y){
    const [u,v]=transform([x-src.center[0],y-src.center[1]],-src.a-region.angle,1/(r*src.s));
    const a=u/region.x,b=v/region.y;
    if(region.kind==='ellipse')return a*a+b*b<=1;
    if(region.kind==='rect')return Math.abs(a)<=1&&Math.abs(b)<=1;
    let hit=false;
    const pts=region.pts;
    for(let i=0,j=pts.length-1;i<pts.length;j=i++){
      const [x1,y1]=pts[i],[x2,y2]=pts[j];
      if((y1>b)!==(y2>b)&&a<(x2-x1)*(b-y1)/(y2-y1)+x1)hit=!hit;
    }
    return hit;
  }
  const api={inside,advance,keys,fit,smooth};
  if(scope)scope.Motion2D=api;else module.exports=api;
})(typeof window==='undefined'?null:window);
