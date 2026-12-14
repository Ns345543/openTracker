window.initTracker2D=function({fs,path,os,cp,evalHost,extRoot,resolveNodeBin,log}){

  const $=id=>document.getElementById(id), cv=$('canvas2'),g=cv.getContext('2d');
  const types=[...document.querySelectorAll('#types2 button')];
  let src,meta,dir,count=0,frame=0,ref=0,picture,shape,results,layers=[],undo,drag;
  let pendingSeek=null, seeking=false, seekTarget=null, previewDrawQueued=false;
  const channels={position:true,rotation:false,scale:false,perspective:false};
  const prefs=window.otPreferences;
  let effect=prefs.get('output2')!=='motion';
  let mode='point',busy=false,loading=false,stopped=false,child,version=0,weak=[];
  for(const key of Object.keys(channels)){
    const saved=prefs.get('channel2.'+key);
    if(typeof saved==='boolean')channels[key]=saved;
  }
  const standardChannels=['position','rotation','scale'];
  const outputFields={position:'writePosition2',rotation:'writeRotation2',scale:'writeScale2'};
  function normalizeChannels(){
    // Position is the base for all standard tracks, including older saved selections.
    channels.position=!channels.perspective;
    if(channels.perspective)channels.rotation=channels.scale=false;
  }
  normalizeChannels();
  function outputChannels(){
    if(channels.perspective)return {...channels};
    const selected={perspective:false};
    for(const key of standardChannels)selected[key]=channels[key]&&$(outputFields[key]).checked;
    return selected;
  }
  const trackingMode=()=>channels.perspective?'corner':channels.rotation||channels.scale?'similarity':'point';
  mode=trackingMode();
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  // Preview transform only. Tracking and export always use full-frame coordinates.
  const levels=[1,1.25,1.5,2,3,4,6,8];
  let level=0,magnify=1,tx=0,ty=0,pan=false,grab=null;
  function moveView(x,y){
    tx=clamp(x,cv.width*(1-magnify),0);
    ty=clamp(y,cv.height*(1-magnify),0);
    scheduleDraw();
  }
  function scheduleDraw(){
    if(previewDrawQueued)return;
    previewDrawQueued=true;
    requestAnimationFrame(()=>{
      previewDrawQueued=false;
      if($('screen2').classList.contains('active'))draw();
    });
  }
  function setZoom(index,x=cv.width/2,y=cv.height/2){
    if(drag!=null||grab)return;
    level=clamp(index,0,levels.length-1);
    const ratio=levels[level]/magnify;
    magnify=levels[level];
    if(!level)pan=false;
    $('viewLevel2').textContent=Math.round(magnify*100)+'%';
    $('viewOut2').disabled=$('viewLevel2').disabled=$('viewPan2').disabled=!level;
    $('viewIn2').disabled=level===levels.length-1;
    $('viewPan2').setAttribute('aria-pressed',String(pan));
    cv.classList.toggle('pan',pan);
    moveView(x-(x-tx)*ratio,y-(y-ty)*ratio);
  }
  $('viewIn2').onclick=()=>setZoom(level+1);
  $('viewOut2').onclick=()=>setZoom(level-1);
  $('viewLevel2').onclick=()=>setZoom(0);
  $('viewPan2').onclick=()=>{pan=!pan;setZoom(level);};
  cv.addEventListener('wheel',e=>{
    if(!picture||!e.deltaY)return;
    e.preventDefault();
    const b=cv.getBoundingClientRect();
    setZoom(level+(e.deltaY<0?1:-1),(e.clientX-b.left)*cv.width/b.width,(e.clientY-b.top)*cv.height/b.height);
  },{passive:false});
  function message(text,bad=false){
    if(bad)window.otMediaErrors.show(text);
    else if(text&&log)log('Tracker 2D: '+text);
  }
  let editing=false,previous=null,lo=0,hi=0;
  function region(){
    return {kind:$('region2').value,x:1,y:1,angle:0,pts:[[-1,-1],[1,-1],[1,1],[-1,1]]};
  }
  function confidence(){
    const bar=$('confidence2'),pen=bar.getContext('2d');
    pen.clearRect(0,0,bar.width,bar.height);
    if(!results)return;
    const dx=bar.width/count;
    for(const [color,test] of [['#47bf92',()=>true],['#efb55b',q=>q.weak],['#fa5967',q=>q.lost]]){
      pen.fillStyle=color;
      results.forEach((q,i)=>{if(!q.untracked&&test(q))pen.fillRect(i*dx,0,Math.ceil(dx),18);});
    }
    pen.strokeStyle='white';pen.strokeRect(lo*dx,1,(hi-lo+1)*dx,16);
    pen.fillStyle='white';pen.fillRect(frame*dx,0,3,18);
  }
  const shapeButtons=[...document.querySelectorAll('#targetShapes2 button')];
  function syncShape(){
    const field=$('region2');
    $('targetBar2').hidden=!picture||mode==='corner';
    for(const button of shapeButtons){
      button.disabled=field.disabled;
      button.setAttribute('aria-pressed',String(button.dataset.shape===field.value));
    }
  }
  for(const button of shapeButtons)button.onclick=()=>{
    const field=$('region2');
    if(field.disabled||field.value===button.dataset.shape)return;
    field.value=button.dataset.shape;
    field.dispatchEvent(new Event('change'));
  };
  function controls(){
    $('repair2').hidden=!results;
    $('range2').textContent=(lo+1)+' – '+(hi+1);
    $('revert2').disabled=busy||!previous;
    for(const id of ['in2','out2','both2','back2','forward2','direction2','stopLost2','smooth2'])$(id).disabled=busy;
    $('region2').disabled=busy||mode==='corner';
    syncShape();
    const corner=mode==='corner';
    const selected=types.filter(button=>channels[button.dataset.type]);
    const output=outputChannels();
    const hasOutput=Object.values(output).some(Boolean);
    $('destination2').hidden=corner;
    $('warpHint2').hidden=!corner;
    $('zoomWrap2').hidden=!output.scale;
    $('outputAdvanced2').hidden=corner;
    for(const key of standardChannels){
      const field=$(outputFields[key]);
      field.parentElement.hidden=!channels[key];
      field.disabled=busy;
    }
    $('blurOptions2').hidden=corner||!effect;
    for(const id of ['motion2','effect2']){
      const active=(id==='effect2')===effect;
      $(id).classList.toggle('active',active);
      $(id).setAttribute('aria-pressed',String(active));
    }
    $('output2').hidden=!results&&!undo;
    $('undo2').hidden=!undo;
    $('scrub2').hidden=!count;
    $('track2').textContent=selected.length===1?'Track '+selected[0].textContent.trim():
      selected.length?'Track selected properties':'Track';
    $('track2').disabled=busy||!count||!selected.length;
    $('track2').hidden=!$('stop2').hidden;
    $('paste2').disabled=busy||!results||!hasOutput;
    $('paste2').title=$('layers2').value==='selection'?'Paste motion onto overlapping clips selected in Premiere':'Paste motion onto the chosen overlay';
    $('stabilize2').disabled=busy||!results||!hasOutput;
    $('stabilize2').title=busy?'Tracker 2D is working':!results?'Finish tracking to enable stabilization':
      !hasOutput?'Select a keyframe property to stabilize':'Stabilize the tracked source clip';
    $('undo2').disabled=busy||!undo;
    $('weak2').hidden=!weak.length;
    $('weak2').textContent='Review uncertain frames ('+weak.length+')';
    [...types,...['motion2','effect2','load2','frame2','prev2','next2','quality2','blur2','shutter2','zoom2','stride2','layers2','mode3','weak2'].map($)].forEach(b=>b.disabled=busy);
    if(loading){
      for(const field of [...types,$('quality2'),$('mode3')]){
        field.disabled=false;
      }
    }
    types.forEach(b=>{
      b.classList.toggle('active',channels[b.dataset.type]);
      b.setAttribute('aria-pressed',String(channels[b.dataset.type]));
      if(b.dataset.type==='position'){
        b.setAttribute('aria-disabled',String(channels.position||b.disabled));
        b.title=channels.position?'Position is included in all standard tracks':'Switch to Position';
      }
    });
  }
  async function run(fn,cancel=false,selectedClip){
    if(busy)return;
    if(seekTarget!==null){
      pendingSeek=null;
      seekTarget=null;
      version++;
      $('frame2').value=frame;
    }
    busy=true; loading=fn===load; stopped=false;drag=null;
    $('stop2').hidden=!cancel;controls();
    try{await fn(selectedClip);}
    catch(e){
      if(stopped)message('Stopped.');
      else{
        const fallback=loading?'Could not prepare the video preview. Try another video clip.':'Tracker 2D could not finish. Check the clip and try again.';
        const brief=window.otMediaErrors.brief(e.message,fallback);
        if(log&&brief!==e.message)log('Tracker 2D: '+e.message);
        message(brief,true);
      }
    }
    finally{
      child=null;busy=false;loading=false;$('stop2').hidden=true;$('progress2').hidden=true;controls();
    }
  }
  function check(){if(stopped)throw Error('Stopped');}
  function progress(n,total){
    $('progress2').hidden=false;$('progress2').value=n/total;
  }
  async function host(name,...args){
    const r=await evalHost(name+'('+args.map(v=>JSON.stringify(v)).join(',')+')',120000);
    if(!r||!r.ok)throw Error(r&&r.error||'Premiere could not complete this action.');
    return r;
  }
  async function info(item){
    const data=await host('OT_getLayerInfo',item.track,item.clip);
    if(!item.identity2D||data.identity2D!==item.identity2D)throw Error('Timeline changed. Load the clip again.');
    return data;
  }
  async function refresh(){
    const source=src,token=version;
    await info(source);
    const list=await host('OT_listLayers',source.track,source.clip);
    if(source!==src||token!==version)return false;
    setPasteTargets(list.layers.filter(l=>l.above));
    controls();
    return true;
  }
  function isSource(item){
    return item && ((item.track===src.track&&item.clip===src.clip)||
      (item.identity2D&&item.identity2D===src.identity2D));
  }
  function setPasteTargets(nextLayers){
    const sel=$('layers2');
    const previous=sel.value;
    const previousLayer=layers[Number(previous)];
    layers=nextLayers.filter(item=>!isSource(item));
    sel.options.length=0;
    sel.add(new Option('Premiere selection','selection'));
    layers.forEach((l,i)=>sel.add(new Option('V'+(l.track+1)+' · '+l.name,String(i))));
    if(layers.length>1)sel.add(new Option('All '+layers.length+' overlays above','all'));
    if(previous==='all'&&layers.length>1)sel.value='all';
    else if(previousLayer){
      const index=layers.findIndex(l=>l.identity2D===previousLayer.identity2D);
      if(index>=0)sel.value=String(index);
    }
  }
  function execute(bin,args,onOutput){
    return new Promise((resolve,reject)=>{
      child=cp.execFile(bin,args,{windowsHide:true,maxBuffer:4194304},(err,out,stderr)=>{
        child=null;
        if(err||stopped)reject(Error(stderr||out||err&&err.message||'Stopped'));
        else resolve(out);
      });
      if(onOutput&&child.stdout)child.stdout.on('data',onOutput);
    });
  }
  const readDirectory=folder=>new Promise((resolve,reject)=>{
    fs.readdir(folder,(error,files)=>error?reject(error):resolve(files));
  });
  async function clean(folder){
    if(!folder||path.dirname(folder)!==os.tmpdir()||!path.basename(folder).startsWith('ot2-'))return;
    try{
      for(const f of await readDirectory(folder)){
        if(/^(f\d+\.jpg|keys\.json|job\.json(?:\.out)?)$/.test(f)){
          await new Promise(resolve=>fs.unlink(path.join(folder,f),resolve));
        }
      }
      fs.rmdir(folder,()=>{});
    }catch(_){}
  }
  function image(i,folder=dir){
    return new Promise((resolve,reject)=>{
      const img=new Image();
      img.onload=()=>resolve(img);
      img.onerror=()=>reject(Error('Cannot read preview frame '+(i+1)));
      fs.readFile(path.join(folder,'f'+i+'.jpg'),'base64',(error,data)=>{
        if(error)reject(error);
        else img.src='data:image/jpeg;base64,'+data;
      });
    });
  }
  function selectionKey(clip){
    if(!clip||clip.none)return null;
    return clip.identity2D||JSON.stringify([clip.track,clip.clip,clip.mediaPath,clip.startSec,clip.inSec,clip.durSec]);
  }
  async function load(){
    if(!fs)throw Error('Open this panel inside Premiere Pro.');
    message('Reading the selected clip…');
    const clip=await host('OT_getSelection',true);
    check();
    const issue=window.otMediaErrors.sourceIssue(clip);
    if(issue)throw Error(issue);
    if(!(clip.durSec>0&&clip.fps>0))throw Error('Select a video with a valid duration.');
    message('Preparing preview frames…');
    const probe=JSON.parse(await execute(resolveNodeBin(),[path.join(extRoot(),'engine','cli.js'),'probe','--input',clip.mediaPath]));
    check();
    const folder=fs.mkdtempSync(path.join(os.tmpdir(),'ot2-'));
    try{
      const max=Math.max(1,Math.round(clip.durSec*clip.fps));
      const frameArgs=['-hide_banner','-loglevel','error','-y','-filter_threads','1','-threads','2',
        '-ss',String(clip.srcInSec||0),'-i',clip.mediaPath,
        '-an','-vf','fps='+clip.fps+',scale=720:720:force_original_aspect_ratio=decrease:force_divisible_by=2',
        '-pix_fmt','yuvj420p','-threads','1','-q:v','3'];
      await execute(probe.ffmpeg,frameArgs.concat('-frames:v','1',path.join(folder,'f0.jpg')));
      const first=await image(0,folder);check();
      version++;clean(dir);dir=folder;src=clip;meta=probe;count=0;picture=first;frame=0;
      setPasteTargets([]);
      cv.width=first.naturalWidth;cv.height=first.naturalHeight;
      $('source2').textContent=clip.name;$('source2').title=clip.name;
      cv.hidden=false;$('empty2').hidden=true;$('viewTools2').hidden=false;
      grab=null;reset();setZoom(0);
      message('Preparing frames. You can position the target and adjust settings now.');
      $('progress2').value=0;
      $('progress2').hidden=false;
      let progressText='';
      await execute(probe.ffmpeg,frameArgs.concat('-progress','pipe:1','-frames:v',String(max),'-start_number','0',path.join(folder,'f%d.jpg')),chunk=>{
        if(stopped)return;
        const lines=(progressText+chunk).split('\n');
        progressText=lines.pop();
        for(const line of lines){
          const match=/^frame=\s*(\d+)/.exec(line);
          if(match)$('progress2').value=Math.min(1,Number(match[1])/max);
        }
      });
      check();
      const n=(await readDirectory(folder)).filter(name=>/^f\d+\.jpg$/.test(name)).length;
      check();
      if(n<2)throw Error('This clip has fewer than two readable frames. Select a longer video clip.');
      count=n;
      $('frame2').max=n-1;
      draw();
      message('Choose a reference frame, then place your target.');
    }finally{if(folder!==dir)clean(folder);}
  }
  function invalidate(){editing=false;previous=null;lo=0;hi=count-1;results=null;weak=[];if(!loading)message('');controls();}
  function reset(){
    invalidate();
    const w=cv.width,h=cv.height;
    shape={region:region(),p:[w/2,h/2],r:Math.max(8,Math.round(Math.min(w,h)*.095)),a:0,s:1,
      c:[[.3*w,.3*h],[.7*w,.3*h],[.7*w,.7*h],[.3*w,.7*h]]};
    draw();
  }
  let liveFrame=null;
  function draw(){
    if(!picture)return;
    const q=liveFrame?liveFrame.q:results?results[frame]:shape;
    const shown=liveFrame?liveFrame.i:frame;
    $('frame2').value=seekTarget===null?shown:seekTarget;
    $('count2').textContent=(shown+1)+' / '+count+(q.untracked?' · skipped':q.weak?' ⚠':'');
    g.setTransform(1,0,0,1,0,0);
    g.clearRect(0,0,cv.width,cv.height);
    g.setTransform(magnify,0,0,magnify,tx,ty);
    g.drawImage(liveFrame?liveFrame.img:picture,0,0,cv.width,cv.height);
    const unit=cv.width/(magnify*Math.max(1,cv.clientWidth));
    g.save();g.lineWidth=1.6*unit;g.strokeStyle=g.fillStyle=q.weak?'#d7a85f':'#ffffff';
    g.shadowColor='#000';g.shadowBlur=3*unit;
    const handle=(x,y)=>{g.fillStyle='#ffffff';g.fillRect(x-4*unit,y-4*unit,8*unit,8*unit);g.fillStyle=q.weak?'#d7a85f':'#ffffff';};
    if(mode==='corner'){
      g.beginPath();q.c.forEach(([x,y])=>g.lineTo(x,y));g.closePath();g.stroke();
      q.c.forEach(([x,y])=>handle(x,y));
    }else{
      g.translate(...q.p);g.rotate(q.a);
      const r=q.r*q.s;
      const z=q.region||region(),u=r*z.x,v=r*z.y;
      const [ax,ay]=q.anchor||[0,0];
      g.save();g.translate(ax*q.s,ay*q.s);
      g.strokeStyle='#49d9ff';g.beginPath();g.arc(0,0,5*unit,0,Math.PI*2);g.stroke();g.restore();
      g.rotate(z.angle);
      g.beginPath();
      if(z.kind==='ellipse')g.ellipse(0,0,u,v,0,0,2*Math.PI);
      else if(z.kind==='poly'){z.pts.forEach(([x,y])=>g.lineTo(x*u,y*v));g.closePath();}
      else g.rect(-u,-v,u*2,v*2);
      g.stroke();
      if(z.kind==='poly'){
        g.fillStyle='rgba(50,200,255,.10)';g.fill();
        z.pts.forEach(([x,y])=>handle(x*u,y*v));
      }
      else {handle(u,0);handle(0,v);handle(u,v);}
      g.beginPath();g.moveTo(0,-v);g.lineTo(0,-v-18*unit);g.stroke();handle(0,-v-18*unit);
      g.beginPath();g.moveTo(-5*unit,0);g.lineTo(5*unit,0);g.moveTo(0,-5*unit);g.lineTo(0,5*unit);g.stroke();
    }
    g.restore();
    if(results)confidence();
  }
  async function seek(i){
    if(!count||busy)return;
    seekTarget=clamp(i,0,count-1);
    pendingSeek={frame:seekTarget,token:++version};
    $('frame2').value=seekTarget;
    if(seeking)return;
    seeking=true;
    try{
      while(pendingSeek&&!busy){
        const request=pendingSeek;
        pendingSeek=null;
        try{
          const img=await image(request.frame);
          if(version!==request.token||busy)continue;
          picture=img;
          frame=request.frame;
          seekTarget=null;
          draw();
        }catch(e){
          if(version!==request.token||busy)continue;
          seekTarget=null;
          $('frame2').value=frame;
          message('Could not preview this frame.',true);
          if(log)log('Tracker 2D preview: '+e.message);
        }
      }
    }finally{seeking=false;}
  }
  function point(e){
    const b=cv.getBoundingClientRect();
    return [clamp(((e.clientX-b.left)*cv.width/b.width-tx)/magnify,0,cv.width-1),clamp(((e.clientY-b.top)*cv.height/b.height-ty)/magnify,0,cv.height-1)];
  }
  cv.onpointerdown=e=>{
    if(level && (pan||e.shiftKey||e.button===1)){
      e.preventDefault();
      grab={x:e.clientX,y:e.clientY,tx,ty};
      cv.classList.add('panning');
      cv.setPointerCapture(e.pointerId);
      return;
    }
    if(e.button!==0)return;
    if((busy&&!loading)||!picture)return;
    if(results&&mode!=='corner'&&e.ctrlKey){
      if(!editing)previous=results;
      editing=true;shape={...results[frame]};drag='anchor';controls();
      cv.setPointerCapture(e.pointerId);cv.onpointermove(e);return;
    }
    if(results){
      if(!editing)previous=results;editing=true;weak=weak.filter(i=>i!==frame);
      const q=results[frame];
      shape={...q,searchCenter:null,vel:[0,0],weak:false,lost:false,untracked:false,halted:false,c:q.c.map(p=>p.slice()),region:JSON.parse(JSON.stringify(q.region||region()))};
      results=results.slice();results[frame]=shape;
      controls();
    }
    const p=point(e),dist=q=>Math.hypot(q[0]-p[0],q[1]-p[1]);
    const z=shape.region||region(),r=shape.r*shape.s,unit=cv.width/(cv.clientWidth*magnify);
    const [x,y]=local(p),u=r*z.x,v=r*z.y;
    const near=(a,b)=>Math.hypot(a-x,b-y)<8*unit;
    drag='move';
    if(mode==='corner')drag=shape.c.map(dist).indexOf(Math.min(...shape.c.map(dist)));
    else if(e.ctrlKey)drag='anchor';
    else if(near(0,-v-18*unit)&&!(z.kind==='poly'&&z.pts.some(([a,b])=>near(a*u,b*v))))drag='rotate';
    else if(z.kind==='poly'){
      const k=z.pts.findIndex(([a,b])=>near(a*u,b*v));
      if(e.altKey){
        if(k>=0&&z.pts.length>3)z.pts.splice(k,1);
        else if(k<0&&z.pts.length<48){
          const vertex=[clamp(x/u,-3,3),clamp(y/v,-3,3)];
          let edge=0,best=Infinity;
          z.pts.forEach(([a,b],i)=>{
            const [c,d]=z.pts[(i+1)%z.pts.length];
            const cost=Math.hypot(x-a*u,y-b*v)+Math.hypot(x-c*u,y-d*v)-Math.hypot((a-c)*u,(b-d)*v);
            if(cost<best){best=cost;edge=i;}
          });
          z.pts.splice(edge+1,0,vertex);
        }
        drag=null;draw();return;
      }
      if(k>=0)drag=k;
    }else if(near(u,v))drag='size';
    else if(near(u,0))drag='width';
    else if(near(0,v))drag='height';
    cv.setPointerCapture(e.pointerId);cv.onpointermove(e);
  };
  function local(p){
    const a=shape.a+(shape.region||region()).angle,c=Math.cos(a),s=Math.sin(a);
    const x=p[0]-shape.p[0],y=p[1]-shape.p[1];
    return [x*c+y*s,y*c-x*s];
  }
  cv.onpointermove=e=>{
    if(grab){
      const b=cv.getBoundingClientRect();
      moveView(grab.tx+(e.clientX-grab.x)*cv.width/b.width,grab.ty+(e.clientY-grab.y)*cv.height/b.height);
      return;
    }
    if(drag==null||(busy&&!loading))return;
    const p=point(e);
    if(drag==='move')shape.p=p;
    else if(drag==='anchor'){
      const x=p[0]-shape.p[0],y=p[1]-shape.p[1],a=shape.a;
      shape.anchor=[(x*Math.cos(a)+y*Math.sin(a))/shape.s,(y*Math.cos(a)-x*Math.sin(a))/shape.s];
      if(results)results=results.map(q=>({...q,anchor:shape.anchor}));
    }
    else if(mode==='corner'){
      shape.c[drag]=p;
      shape.p=[0,1].map(i=>shape.c.reduce((sum,q)=>sum+q[i],0)/4);
    }
    else{
      const z=shape.region,[x,y]=local(p),r=shape.r*shape.s;
      if(drag==='rotate')z.angle=Math.atan2(p[1]-shape.p[1],p[0]-shape.p[0])+Math.PI/2-shape.a;
      else if(typeof drag==='number')z.pts[drag]=[clamp(x/(r*z.x),-3,3),clamp(y/(r*z.y),-3,3)];
      else{
        if(drag!=='height')z.x=clamp(Math.abs(x)/r,6/r,cv.width/(2*r));
        if(drag!=='width')z.y=clamp(Math.abs(y)/r,6/r,cv.height/(2*r));
      }
    }
    scheduleDraw();
  };
  cv.onlostpointercapture=cv.onpointerup=cv.onpointercancel=()=>{drag=null;grab=null;cv.classList.remove('panning');};
  function radius(){
    return ({fast:10,balanced:20,accurate:36,ultra:48}[$('quality2').value]||20);
  }
  $('region2').onchange=()=>{
    if(results){
      if(!editing)previous=results;
      editing=true;shape={...results[frame]};
      results=results.slice();results[frame]=shape;
      controls();
    }
    if(shape){
      const old=shape.region||region();
      shape.region={...region(),x:old.x,y:old.y,angle:old.angle};
      draw();
    }
    syncShape();
  };
  $('confidence2').onclick=e=>seek(Math.floor(count*e.offsetX/e.currentTarget.clientWidth));
  $('in2').onclick=()=>{lo=frame;hi=Math.max(lo,hi);controls();confidence();};
  $('out2').onclick=()=>{hi=frame;lo=Math.min(lo,hi);controls();confidence();};
  function accept(list){
    editing=false;results=list;weak=list.map((q,i)=>q.weak&&!q.untracked?i:-1).filter(i=>i>=0);
    shape=results[frame];controls();draw();
  }
  $('revert2').onclick=()=>{if(previous){const list=previous;previous=null;accept(list);message('Correction undone.');}};
  for(const [id,direction] of [['both2',0],['forward2',1],['back2',-1]]){
    $(id).onclick=()=>run(async()=>{
      if(frame<lo||frame>hi)return message('Move to a frame inside the range.',true);
      const copy=results.slice(),anchor=results[frame];
      const start=direction===1?frame:lo,end=direction===-1?frame:hi;
      const seed={...anchor,vel:[0,0],reach:radius(),lost:false,weak:false,untracked:false,halted:false};
      copy[frame]=seed;
      await analyze(copy,seed,start,end,frame);
      check();if(!editing)previous=results;accept(copy);
      message('Updated frames '+(start+1)+'–'+(end+1)+'. Review before applying.');
    },true);
  }
  async function analyze(list,seed,start,end,pivot){
    const job=path.join(dir,'job.json');
    fs.writeFileSync(job,JSON.stringify({seed,start,end,pivot,mode,channels,quality:$('quality2').value,
      stop:$('stopLost2').checked,recover:true,w:cv.width,h:cv.height,
      width:meta.width,height:meta.height,ffmpeg:meta.ffmpeg,input:src.mediaPath,
      fps:src.fps,inSec:Number(src.srcInSec)||0}));
    // Decode only the newest queued preview so the panel never builds a frame backlog.
    let active=true,reading=false,queued=null,pending='';
    async function preview(packet){
      queued=packet;
      if(reading)return;
      reading=true;
      try{
        while(active&&queued&&!stopped){
          const next=queued;queued=null;
          try{
            const img=await image(next.i);
            if(active&&!stopped){liveFrame={...next,img};draw();}
          }catch(_){/* A missing preview JPEG must not interrupt the source solve. */}
        }
      }finally{reading=false;}
    }
    const meter=$('progress2'),stop=$('stop2'),strip=document.createElement('div');
    strip.className='liveStrip2';
    $('stage2').after(strip);
    strip.append(meter,stop);
    progress(0,Math.max(1,end-start));
    $('stage2').scrollIntoView({block:'nearest'});
    try{
      await new Promise((resolve,reject)=>{
        // Stream stdout instead of buffering the entire preview in execFile.
        const proc=child=cp.spawn(resolveNodeBin(),[path.join(extRoot(),'engine','track2d.js'),job],{windowsHide:true});
        let error='';
        proc.stderr.on('data',chunk=>{error=(error+chunk).slice(-4096);});
        proc.on('error',reject);
        proc.on('close',code=>code===0?resolve():reject(Error(error||'Tracking process stopped.')));
        proc.stdout.on('data',chunk=>{
          if(!active||stopped)return;
          const lines=(pending+chunk).split('\n');pending=lines.pop();
          for(const line of lines){
            if(!line.startsWith('{'))continue;
            let packet;
            try{packet=JSON.parse(line);}catch(_){continue;}
            if(!packet.q||!Number.isInteger(packet.i))continue;
            progress(packet.done,Math.max(1,end-start));
            preview(packet);
          }
        });
      });
    }finally{
      active=false;queued=null;liveFrame=null;child=null;
      $('track2').after(stop,meter);strip.remove();draw();
    }
    check();
    const data=JSON.parse(fs.readFileSync(job+'.out','utf8'));
    for(const i of Object.keys(data)){
      const q=data[i];
      if(![...q.p,q.s,q.a].every(Number.isFinite))throw Error('Invalid tracking coordinates.');
      list[i]=q;
    }
  }
  function rebase(q){
    const [x,y]=q.anchor||[0,0],c=Math.cos(q.a)*q.s,s=Math.sin(q.a)*q.s;
    return {anchor:[x*c-y*s,y*c+x*s],region:{...q.region,angle:q.region.angle+q.a},
      searchCenter:null,r:q.r*q.s,s:1,a:0,vel:[0,0],weak:false};
  }
  async function track(){
    const saved=results&&{results,ref,weak,previous,lo,hi,editing};
    if(results){
      const q=results[frame];
      shape={...q,p:channels.position||channels.perspective?q.p:q.searchCenter||q.p,
        ...rebase(q)};
    }
    invalidate();version++;ref=frame;
    const pivot=frame,first=picture,list=new Array(count);
    hi=count-1;shape={...shape,reach:radius(),lost:false,weak:false,untracked:false,halted:false};list[ref]=shape;
    message('Tracking from frame '+(ref+1)+'…');
    try{
      const direction=$('direction2').value;
      const start=direction==='forward'?ref:0,end=direction==='back'?ref:count-1;
      if(start===end)throw Error('Choose a different direction or reference frame.');
      await analyze(list,shape,start,end,ref);
      let tracked=1;
      for(const d of [1,-1]){
        for(let i=ref+d;i>=0&&i<count;i+=d){
          if(list[i])tracked++;
          else list[i]={...list[i-d],untracked:true,weak:true,lost:false};
        }
      }
      results=$('smooth2').checked?window.Motion2D.smooth(list,ref):list;
      weak=list.map((f,i)=>f.weak&&!f.untracked?i:-1).filter(i=>i>=0);
      message(tracked+' frames analyzed. Reference frame '+(ref+1)+'. '+(weak.length?'Review '+weak.length+' uncertain frames before applying.':'Choose how to use the motion below.'));
    }catch(error){
      if(saved)({results,ref,weak,previous,lo,hi,editing}=saved);
      throw error;
    }finally{frame=pivot;shape=results?results[frame]:list[pivot];picture=first;draw();}
  }
  function discard(record){
    if(!record)return;
    if(Array.isArray(record)){record.forEach(discard);return;}
    try{
      fs.unlinkSync(record.snap);
      const old=path.dirname(record.snap);
      if(old!==dir)clean(old);
    }catch(_){}
  }
  async function restore(record){
    if(Array.isArray(record)){
      for(const r of record)await info(r.item);
      for(const r of record.slice().reverse())await restore(r);
      return;
    }
    await info(record.item);
    await host('OT_restore',record.snap);
  }
  async function apply(stabilize){
    const selection=$('layers2').value;
    let items;
    if(stabilize){
      items=[src];
    }else if(selection==='selection'){
      message('Reading the Premiere selection…');
      await info(src);
      const list=await host('OT_listLayers',src.track,src.clip,true);
      items=list.layers.filter(layer=>layer.selected&&!isSource(layer));
      if(!items.length){
        if(list.nonOverlappingSelected)throw Error('The selected clip does not overlap the tracked video.');
        if(list.sourceSelected||list.layers.some(layer=>layer.selected&&isSource(layer))){
          throw Error('Use Stabilize on the tracked clip. Select another clip to paste tracking.');
        }
        throw Error('Select an overlapping image, graphic, or video clip to paste tracking.');
      }
    }else{
      items=selection==='all'?layers:[layers[Number(selection)]];
    }
    if(!items.length||items.some(item=>!item))throw Error('Choose a clip under Paste to, or select an overlapping clip in Premiere.');
    if(!stabilize&&items.some(isSource))throw Error('Use Stabilize on the tracked clip. Select another clip to paste tracking.');
    const records=[];
    let total=0;
    try{
      for(const item of items){
        const r=await prepare(item,stabilize);
        records.push(r);
        total+=r.payload.keys.length;
      }
    }catch(e){discard(records);throw e;}
    message('Writing '+total+' keyframes...');
    const applied=[];
    try{
      for(const r of records){
        await info(r.item);
        const file=path.join(dir,'keys.json');
        fs.writeFileSync(file,JSON.stringify(r.payload));
        applied.push(r);
        await host(r.payload.effect?'OT_applyBlur2D':mode==='corner'?'OT_applyPlane':'OT_applyChannels2D',file);
        delete r.payload;
      }
    }catch(e){
      try{await restore(applied);}catch(_){
        discard(undo);undo=applied;
        throw Error('Apply failed. Check the timeline and use Undo last apply.');
      }
      discard(records);throw e;
    }
    discard(undo);undo=records;
    message((stabilize?'Stabilized ':'Pasted tracking onto ')+items.map(l=>l.name).join(', ')+' - '+total+' keyframe times');
  }
  async function prepare(item,stabilize){
    const source=await info(src),target=stabilize?source:await info(item);
    const output=outputChannels();
    if(!source.nw||!source.nh){
      source.nw=meta.width;source.nh=meta.height;
      source.motion.anchor=[meta.width/2,meta.height/2];
    }
    const tether=await host('OT_tetherState',item.track,item.clip);
    const editsWholeTransform=mode==='corner'||effect;
    if(source.keyed||tether.cpKeyed||tether.cpOff||(editsWholeTransform&&(target.keyed||tether.motionKeyed)))
      throw Error('Use clips without conflicting Motion or Corner Pin animation. Nest animated footage first.');
    if(!results.some((q,i)=>i!==ref&&!q.untracked&&!q.weak))throw Error('No reliable motion found. Pick a clearer detail and track again.');
    const keys=window.Motion2D.keys(results,ref,source,target,cv.width,cv.height,mode,stabilize,
      Number($('zoom2').value)/100,Number($('stride2').value),output);
    if(!keys.length)throw Error('The clips must overlap on the timeline.');
    const snap=path.join(dir,'undo-'+item.track+'-'+item.clip+'-'+Date.now()+'.json');
    const payload={track:item.track,clip:item.clip,identity2D:item.identity2D,seq:target.seq,nw:target.nw,nh:target.nh,keys};

    payload.operation=stabilize?'stabilize':'paste';
    payload.sourceIdentity2D=src.identity2D;
    payload.channels=output;
    payload.effect=mode!=='corner'&&effect;
    payload.blur=payload.effect&&$('blur2').checked;
    payload.shutter=clamp(Number($('shutter2').value)||180,1,360);
    payload.base=target.motion;
    payload.snap=snap;
    await host('OT_snapshot',item.track,item.clip,snap,item.identity2D);
    if(!fs.existsSync(snap)||!fs.statSync(snap).size)throw Error('Unable to save an undo snapshot.');
    return {snap,item,payload};
  }
  $('load2').onclick=()=>run(load,true);
  $('layers2').beforeOpen=async()=>{
    if(busy||!src)return false;
    try{return await refresh();}
    catch(e){message(window.otMediaErrors.brief(e.message,'Could not load layers. Try again.'),true);return false;}
  };
  $('layers2').onchange=controls;
  $('quality2').onchange=()=>{scheduleDraw();if(results)message('Track again to use the new quality setting.');};
  $('frame2').oninput=e=>seek(Number(e.target.value));
  $('prev2').onclick=()=>seek((seekTarget===null?frame:seekTarget)-1);
  $('next2').onclick=()=>seek((seekTarget===null?frame:seekTarget)+1);

  $('track2').onclick=()=>run(track,true);
  $('weak2').onclick=()=>seek(weak.find(i=>i>frame)||weak[0]);
  $('stop2').onclick=()=>{stopped=true;if(child)child.kill();};
  $('blur2').onchange=()=>{$('shutterRow2').hidden=!$('blur2').checked;};
  $('shutter2').onchange=(event)=>{
    const field=event.currentTarget;
    field.value=String(clamp(Number(field.value)||180,1,360));
  };
  $('zoom2').oninput=e=>{$('zoomValue2').textContent=e.target.value+'%';};
  $('paste2').onclick=()=>run(()=>apply(false));
  $('stabilize2').onclick=()=>run(()=>apply(true));
  $('undo2').onclick=()=>run(async()=>{await restore(undo);discard(undo);undo=null;message('Restored the previous layer settings.');});
  function setOutput(useTransform){
    effect=useTransform;
    prefs.set('output2',effect?'transform':'motion');
    controls();
  }
  $('motion2').onclick=()=>setOutput(false);
  $('effect2').onclick=()=>setOutput(true);
  types.forEach(b=>b.onclick=()=>{
    const key=b.dataset.type;
    if(key==='position'&&channels.position)return;
    if(key==='perspective'){
      channels.perspective=!channels.perspective;
    }else{
      channels[key]=!channels[key];
      channels.perspective=false;
    }
    normalizeChannels();
    for(const name of Object.keys(channels))prefs.set('channel2.'+name,channels[name]);
    const next=trackingMode();
    if(results){
      const q=results[frame];
      shape={...q,...rebase(q)};
    }
    invalidate();
    mode=next;
    controls();draw();
  });
  window.addEventListener('beforeunload',()=>{if(child)child.kill();discard(undo);clean(dir);});
  for(const id of Object.values(outputFields))$(id).onchange=controls;
  if(prefs.get('quality2')==='smooth'){
    prefs.set('quality2','balanced');prefs.set('smooth2',true);
  }
  prefs.bindFields(['direction2','stopLost2','smooth2','region2','quality2','blur2','shutter2','zoom2','stride2',...Object.values(outputFields)]);
  $('zoomValue2').textContent=$('zoom2').value+'%';
  controls();return {busy:()=>busy&&!loading,hasWork:()=>!!(src||busy||undo||results||drag)};
};
