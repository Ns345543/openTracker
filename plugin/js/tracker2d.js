window.initTracker2D=function({nodeReq,fs,path,os,cp,evalHost,extRoot,resolveNodeBin,log}){

  const $=id=>document.getElementById(id), cv=$('canvas2'),g=cv.getContext('2d');
  const types=[...document.querySelectorAll('#types2 button')];
  let src,meta,dir,count=0,frame=0,ref=0,picture,shape,results,layers=[],undo,drag;
  let pendingSeek=null, seeking=false, seekTarget=null, previewDrawQueued=false;
  const channels={position:true,rotation:false,scale:false,perspective:false};
  const prefs=window.otPreferences;
  let effect=prefs.get('output2')!=='motion';
  let posAxis=prefs.get('posAxis2');
  if(!['both','x','y'].includes(posAxis))posAxis='both';
  let mode='point',busy=false,loading=false,stopped=false,child,version=0,weak=[],activeStopFile=null;
  for(const key of Object.keys(channels)){
    const saved=prefs.get('channel2.'+key);
    if(typeof saved==='boolean')channels[key]=saved;
  }
  const standardChannels=['position','rotation','scale'];
  const outputFields={position:'writePosition2',rotation:'writeRotation2',scale:'writeScale2',anchor:'writeAnchor2'};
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
    selected.anchor=$(outputFields.anchor).checked;
    selected.positionX=selected.position&&posAxis!=='y';
    selected.positionY=selected.position&&posAxis!=='x';
    selected.positionAxis=posAxis;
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
    $('repair2').hidden=!count;
    $('reviewTitle2').hidden=$('confidence2').hidden=$('reviewActions2').hidden=!results;
    $('allFrames2').disabled=busy||(!lo&&hi===count-1);
    $('range2').textContent=(lo+1)+' – '+(hi+1);
    $('revert2').disabled=busy||!previous;
    for(const id of ['in2','out2','both2','back2','forward2','direction2','stopLost2','smooth2'])$(id).disabled=busy;
    $('region2').disabled=busy||mode==='corner';
    syncShape();
    const corner=mode==='corner';
    const selected=types.filter(button=>channels[button.dataset.type]);
    const output=outputChannels();
    const hasOutput=Boolean(output.perspective||output.position||output.rotation||output.scale||output.anchor);
    $('posAxisRow2').hidden=corner||!output.position;
    for(const b of document.querySelectorAll('#posAxis2 button')){
      const on=b.dataset.axis===posAxis;
      b.classList.toggle('active',on);
      b.setAttribute('aria-pressed',String(on));
      b.disabled=busy&&!loading;
    }
    $('destination2').hidden=corner;
    $('warpHint2').hidden=!corner;
    $('zoomWrap2').hidden=!output.scale;
    $('outputAdvanced2').hidden=corner;
    for(const key of standardChannels){
      const field=$(outputFields[key]);
      field.parentElement.hidden=!channels[key];
      field.disabled=busy;
    }
    $(outputFields.anchor).parentElement.hidden=corner;
    $(outputFields.anchor).disabled=busy;
    $('blurOptions2').hidden=corner||!effect;
    for(const id of ['motion2','effect2']){
      const active=(id==='effect2')===effect;
      $(id).classList.toggle('active',active);
      $(id).setAttribute('aria-pressed',String(active));
    }
    $('output2').hidden=!results&&!undo;
    $('undo2').hidden=!undo;
    $('scrub2').hidden=!count;
    const singleLabel=selected.length===1?selected[0].textContent.trim():'';
    $('track2').textContent=analyzing?'Stop':results?'Track again':selected.length===1?'Track '+singleLabel:
      selected.length?'Track selected properties':'Track';
    $('track2').disabled=analyzing?false:busy||!count||!selected.length;
    $('track2').hidden=false;
    $('track2').classList.toggle('is-stopping',analyzing);
    $('track2').title=analyzing?'Stop tracking. You can start another run afterward.':'Track from the current frame in the chosen direction';
    $('track2').setAttribute('aria-label',analyzing?'Stop tracking':$('track2').textContent);
    $('paste2').disabled=busy||!results||!hasOutput;
    $('paste2').title=$('layers2').value==='selection'?'Paste motion onto overlapping clips selected in Premiere':'Paste motion onto the chosen overlay';
    $('stabilize2').disabled=busy||!results||!hasOutput;
    $('stabilize2').title=busy?'Tracker 2D is working':!results?'Finish tracking to enable stabilization':
      !hasOutput?'Select a keyframe property to stabilize':'Stabilize the tracked source clip';
    $('undo2').disabled=busy||!undo;
    $('weak2').hidden=!weak.length;
    $('weak2').textContent='Review uncertain frames ('+weak.length+')';
    [...types,...['motion2','effect2','load2','frame2','prev2','next2','quality2','blur2','shutter2','zoom2','stride2','layers2','weak2'].map($)].forEach(b=>b.disabled=busy);
    $('load2').disabled=busy&&!analyzing;
    $('load2').title='Load the selected Premiere clip';
    $('newTrack2').disabled=busy;
    $('mode3').disabled=busy&&!loading&&!analyzing;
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
  let queuedClip=false,jobNumber=0;
  // Give CEP a paint before any worker startup or filesystem work. A hidden
  // panel can throttle animation frames, so also allow the timer to release it.
  function paint(){
    return new Promise(resolve=>{
      const timer=setTimeout(resolve,65);
      requestAnimationFrame(()=>setTimeout(()=>{clearTimeout(timer);resolve();},0));
    });
  }
  function cancelJob(notify=false){
    stopped=true;
    if(activeStopFile)try{fs.writeFileSync(activeStopFile,'stop');}catch(_){}
    if(child){
      const active=child;
      const fallback=setTimeout(()=>{if(child===active)active.kill();},1500);
      active.once('close',()=>clearTimeout(fallback));
    }
    if(notify)message('Tracking stopped. You can start again.');
  }
  async function run(fn){
    if(busy)return;
    if(seekTarget!==null){
      pendingSeek=null;
      seekTarget=null;
      version++;
      $('frame2').value=frame;
    }
    busy=true; loading=fn===load; stopped=false;drag=null;
    try{
      controls();
      await fn();
    }
    catch(e){
      if(!stopped){
        const fallback=loading?'Could not prepare the video preview. Try another video clip.':'Tracker 2D could not finish. Check the clip and try again.';
        const brief=window.otMediaErrors.brief(e.message,fallback);
        if(log&&brief!==e.message)log('Tracker 2D: '+e.message);
        message(brief,true);
      }
    }
    finally{
      child=null;busy=false;loading=false;$('progress2').hidden=true;controls();
      if(queuedClip){
        queuedClip=false;
        run(load);
      }
    }
  }
  function check(){if(stopped)throw Error('Stopped');}
  function progress(n,total){
    $('progress2').hidden=false;$('progress2').value=n/total;
  }
  async function host(name,...args){
    const r=await evalHost(name+'('+args.map(v=>JSON.stringify(v)).join(',')+')',name==='OT_getSelection'?8000:120000);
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
  let warming=null,previewJob=null;
  const workflow=nodeReq&&nodeReq(path.join(extRoot(),'engine','workflow2.js'));
  const settings=workflow&&workflow.profile();
  function clean(folder){if(folder)workflow.release(folder);}
  function stopPreview(){
    for(const task of [warming,previewJob])if(task)task.kill();
    warming=previewJob=null;
  }
  // Generate only a small working set. Seek requests outside it use short
  // batches, with the same frame-rate grid as the tracking worker.
  function preparePreview(clip,probe,folder,i,n,warm=false){
    const startSec=Math.max(0,(Number(clip.srcInSec)||0)+i/clip.fps);
    const filter='fps='+clip.fps+',scale=720:720:force_original_aspect_ratio=decrease:force_divisible_by=2';
    const args=['-hide_banner','-loglevel','error','-y','-filter_threads','1','-threads',String(settings.threads),
      '-ss',startSec.toFixed(6),'-i',clip.mediaPath,'-an','-vf',filter,
      '-pix_fmt','yuvj420p','-threads','1','-q:v','3','-frames:v',String(n),'-start_number',String(i),
      '-atomic_writing','1',path.join(folder,'f%d.jpg')];
    if(!warm&&!i&&folder!==dir)return execute(probe.ffmpeg,args);
    return new Promise((resolve,reject)=>{
      const task=cp.execFile(probe.ffmpeg,args,{windowsHide:true},err=>{
        if(warming===task)warming=null;
        if(previewJob===task)previewJob=null;
        if(err)reject(err);else resolve();
      });
      if(warm)warming=task;else previewJob=task;
      try{os.setPriority(task.pid,settings.priority);}catch(_){}
    });
  }
  async function image(i,folder=dir,live=false,reverse=false){
    const file=path.join(folder,'f'+i+'.jpg');
    if(!fs.existsSync(file)&&folder===dir){
      if(live&&(warming||previewJob))return null;
      if(warming){warming.kill();warming=null;}
      // Read the upcoming frames in the direction of travel, including
      // backward passes. Never block the worker on missing preview JPEGs.
      const start=reverse?Math.max(0,i-31):i;
      const n=reverse?i-start+1:Math.min(live?32:10,count-i);
      await preparePreview(src,meta,folder,start,n,live);
    }
    return new Promise((resolve,reject)=>{
      const img=new Image();
      img.onload=()=>resolve(img);
      img.onerror=()=>reject(Error('Cannot read preview frame '+(i+1)));
      fs.readFile(file,'base64',(error,data)=>{
        if(error)reject(error);
        else img.src='data:image/jpeg;base64,'+data;
      });
    });
  }
  async function load(){
    if(!fs)throw Error('Open this panel inside Premiere Pro.');
    if(!workflow)throw Error('Temporary tracking storage is unavailable. Reopen the panel and try again.');
    message('Reading the selected clip…');
    const clip=await host('OT_getSelection',true,src&&src.identity2D||'');
    check();
    const issue=window.otMediaErrors.sourceIssue(clip);
    if(issue)throw Error(issue);
    if(!(clip.durSec>0&&clip.fps>0))throw Error('Select a video with a valid duration.');
    message('Preparing preview frames…');
    await paint();check();
    const probe=JSON.parse(await execute(resolveNodeBin(),[path.join(extRoot(),'engine','cli.js'),'probe','--input',clip.mediaPath]));
    check();
    const folder=workflow.temporary();
    try{
      const available=probe.duration>0?Math.max(0,probe.duration-(Number(clip.srcInSec)||0)):clip.durSec;
      const max=Math.max(1,Math.round(Math.min(clip.durSec,available)*clip.fps));
      await preparePreview(clip,probe,folder,0,1);
      const first=await image(0,folder);
      check();
      if(max<2)throw Error('Select a longer video clip.');
      stopPreview();
      version++;clean(dir);dir=folder;src=clip;meta=probe;count=max;picture=first;frame=ref=0;
      discard(undo);undo=null;
      setPasteTargets([]);
      cv.width=first.naturalWidth;cv.height=first.naturalHeight;
      cv.style.aspectRatio=first.naturalWidth+' / '+first.naturalHeight;
      cv.classList.toggle('is-portrait',first.naturalHeight>first.naturalWidth);
      $('source2').textContent=clip.name;$('source2').title=clip.name;
      cv.hidden=false;$('empty2').hidden=true;$('viewTools2').hidden=false;
      $('frame2').max=count-1;
      grab=null;reset();setZoom(0);
      if(count>1)preparePreview(clip,probe,folder,1,Math.min(settings.warm,count-1),true).catch(()=>{});
    }finally{if(folder!==dir)clean(folder);}
  }
  function invalidate(){editing=false;previous=null;results=null;weak=[];if(!loading)message('');controls();}
  function reset(){
    lo=0;hi=count-1;invalidate();
    const w=cv.width,h=cv.height;
    shape={region:region(),p:[w/2,h/2],r:Math.max(8,Math.round(Math.min(w,h)*.095)),a:0,s:1,
      c:[[.3*w,.3*h],[.7*w,.3*h],[.7*w,.7*h],[.3*w,.7*h]]};
    draw();
  }
  let liveFrame=null,liveTrail=null;
  const liveCanvas=document.createElement('canvas');
  const liveCtx=liveCanvas.getContext('2d');
  let liveImageData=null;
  function renderLiveFrame(packet){
    const pw=packet&&packet.pw|0,ph=packet&&packet.ph|0;
    if(pw<2||ph<2)return null;
    if(liveCanvas.width!==pw||liveCanvas.height!==ph||!liveImageData){
      liveCanvas.width=pw;liveCanvas.height=ph;
      liveImageData=liveCtx.createImageData(pw,ph);
    }
    const rgba=liveImageData.data,nPx=pw*ph;
    if(packet.yuv){
      const cw=pw>>1,ch=ph>>1,uvOff=nPx,vOff=nPx+cw*ch;
      const raw=Buffer.from(packet.yuv,'base64');
      if(raw.length<nPx+cw*ch*2)return null;
      for(let y=0;y<ph;y++){
        const yRow=y*pw,uvRow=(y>>1)*cw;
        for(let x=0;x<pw;x++){
          const Y=raw[yRow+x];
          const uvIdx=uvRow+(x>>1);
          const U=raw[uvOff+uvIdx]-128;
          const V=raw[vOff+uvIdx]-128;
          let r=Y+((1436*V)>>10);
          let gr=Y-((352*U+731*V)>>10);
          let b=Y+((1815*U)>>10);
          const px=(yRow+x)<<2;
          rgba[px]=r<0?0:r>255?255:r;
          rgba[px+1]=gr<0?0:gr>255?255:gr;
          rgba[px+2]=b<0?0:b>255?255:b;
          rgba[px+3]=255;
        }
      }
    }else if(packet.luma){
      const raw=Buffer.from(packet.luma,'base64');
      if(raw.length<nPx)return null;
      for(let idx=0,px=0;idx<nPx;idx++,px+=4){
        const v=raw[idx];
        rgba[px]=rgba[px+1]=rgba[px+2]=v;rgba[px+3]=255;
      }
    }else{
      return null;
    }
    liveCtx.putImageData(liveImageData,0,0);
    return liveCanvas;
  }
  function pointOf(item){
    if(!item||item.untracked||item.lost)return null;
    if(mode==='corner'&&Array.isArray(item.c)&&item.c.length===4){
      return [(item.c[0][0]+item.c[1][0]+item.c[2][0]+item.c[3][0])*0.25,(item.c[0][1]+item.c[1][1]+item.c[2][1]+item.c[3][1])*0.25];
    }
    return Array.isArray(item.p)?item.p:null;
  }
  function drawTrail(list,unit){
    if(!list)return;
    g.save();
    g.strokeStyle='rgba(255,255,255,.62)';
    g.shadowColor='rgba(0,0,0,.65)';
    g.shadowBlur=2*unit;
    g.lineWidth=1.5*unit;
    g.lineJoin='round';g.lineCap='round';
    g.beginPath();
    let penDown=false;
    const pts=[];
    for(let idx=0;idx<list.length;idx++){
      const pt=pointOf(list[idx]);
      if(!pt){penDown=false;continue;}
      if(penDown)g.lineTo(pt[0],pt[1]);
      else{g.moveTo(pt[0],pt[1]);penDown=true;}
      pts.push([idx,pt[0],pt[1]]);
    }
    g.stroke();
    // Mark keyframes/reference points along finished paths in the plugin's monochrome + cyan theme.
    if(!liveFrame&&pts.length>1){
      const strideVal=Number($('stride2').value)||0;
      const step=strideVal>0?strideVal:Math.max(1,Math.round(pts.length/18));
      for(let k=0;k<pts.length;k++){
        const [idx,px,py]=pts[k];
        if(idx===ref){
          g.fillStyle='#49d9ff';
          g.beginPath();g.arc(px,py,2.7*unit,0,Math.PI*2);g.fill();
        }else if(k%step===0||k===pts.length-1){
          g.fillStyle='rgba(255,255,255,.88)';
          g.beginPath();g.arc(px,py,1.5*unit,0,Math.PI*2);g.fill();
        }
      }
    }
    g.restore();
  }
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
    drawTrail(liveFrame?liveTrail:results,unit);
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
      const movedAnchor=Math.hypot(ax,ay)>.5;
      g.save();
      if(movedAnchor){
        g.save();g.strokeStyle='rgba(73,217,255,.72)';g.setLineDash([4*unit,3*unit]);
        g.beginPath();g.moveTo(0,0);g.lineTo(ax*q.s,ay*q.s);g.stroke();g.restore();
      }
      g.translate(ax*q.s,ay*q.s);
      g.strokeStyle='#49d9ff';g.beginPath();g.arc(0,0,5.5*unit,0,Math.PI*2);g.stroke();
      if(movedAnchor){
        g.beginPath();g.moveTo(-4*unit,0);g.lineTo(4*unit,0);g.moveTo(0,-4*unit);g.lineTo(0,4*unit);g.stroke();
      }
      g.restore();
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
    if(results&&!liveFrame)confidence();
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
    const p=point(e),dist=q=>Math.hypot(q[0]-p[0],q[1]-p[1]);
    const activeQ=results?results[frame]:shape;
    const unit=cv.width/(Math.max(1,cv.clientWidth)*magnify);
    const [rawAx,rawAy]=activeQ.anchor||[0,0];
    const cosA=Math.cos(activeQ.a||0)*(activeQ.s||1),sinA=Math.sin(activeQ.a||0)*(activeQ.s||1);
    const anchorScreen=[activeQ.p[0]+rawAx*cosA-rawAy*sinA,activeQ.p[1]+rawAx*sinA+rawAy*cosA];
    const grabAnchor=mode!=='corner'&&(e.ctrlKey||(Math.hypot(rawAx,rawAy)>.5&&dist(anchorScreen)<9*unit));
    if(results&&grabAnchor){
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
    const z=shape.region||region(),r=shape.r*shape.s;
    const [x,y]=local(p),u=r*z.x,v=r*z.y;
    const near=(a,b)=>Math.hypot(a-x,b-y)<8*unit;
    drag='move';
    if(mode==='corner')drag=shape.c.map(dist).indexOf(Math.min(...shape.c.map(dist)));
    else if(grabAnchor)drag='anchor';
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
  $('allFrames2').onclick=()=>{lo=0;hi=count-1;controls();confidence();};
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
      if(start===end)throw Error('Choose a frame with room to track in this direction.');
      const seed={...anchor,searchCenter:null,vel:[0,0],reach:radius(),lost:false,weak:false,untracked:false,halted:false};
      copy[frame]=seed;
      await analyze(copy,seed,start,end,frame);
      check();if(!editing)previous=results;accept(copy);
      message('Updated frames '+(start+1)+'–'+(end+1)+'. Review before applying.');
    });
  }
  let analyzing=false;
  async function analyze(list,seed,start,end,pivot){
    const job=path.join(dir,'job-'+(++jobNumber)+'.json');
    const stopFile=job+'.stop';
    activeStopFile=stopFile;
    const payload={seed,start,end,pivot,mode,
      channels:{...channels,positionX:channels.position,positionY:channels.position},
      quality:$('quality2').value,stop:$('stopLost2').checked,
      recover:true,previewStream:true,w:cv.width,h:cv.height,
      width:meta.width,height:meta.height,ffmpeg:meta.ffmpeg,input:src.mediaPath,
      fps:src.fps,inSec:Number(src.srcInSec)||0,stopFile};
    // Render live preview directly from in-memory decoded color YUV frames (zero JPEG/disk delay).
    stopPreview();
    let active=true,pending='';
    liveTrail=list.slice();
    function preview(packet){
      if(!active||stopped||!$('screen2').classList.contains('active'))return;
      if(Array.isArray(packet.trail)){
        for(const [ti,tq] of packet.trail)liveTrail[ti]=tq;
      }else{
        liveTrail[packet.i]=packet.q;
      }
      const img=packet&&(packet.yuv||packet.luma)?renderLiveFrame(packet):liveFrame&&liveFrame.img||picture;
      if(img){liveFrame={...packet,img};scheduleDraw();}
    }
    const meter=$('progress2'),strip=document.createElement('div');
    strip.className='liveStrip2';
    $('stage2').after(strip);
    const status=document.createElement('output');
    status.className='eta2';
    strip.append(status,meter);
    const total=Math.max(1,end-start);
    let started=Date.now(),lastDone=0,rate=0,lastTime=started,lastUiUpdate=0;
    function update(n,force=false){
      const now=Date.now();
      if(!force&&now-lastUiUpdate<100)return;
      lastUiUpdate=now;
      progress(n,total);
      if(n>lastDone&&lastDone){
        const instant=(now-lastTime)/(n-lastDone);
        rate=rate?rate*.8+instant*.2:instant;
      }
      lastDone=n;lastTime=now;
      const seconds=Math.ceil((total-n)*rate/1000);
      const eta=seconds>0&&now-started>600?(seconds>=60?Math.floor(seconds/60)+'m ':'')+(seconds%60)+'s left':'';
      status.textContent=Math.round(100*n/total)+'%'+(eta?'  ~'+eta:'');
      $('mode2').textContent='2D '+Math.round(100*n/total)+'%';
    }
    analyzing=true;controls();update(0,true);
    status.textContent='Starting...';
    meter.removeAttribute('value');
    try{
      const scroller=$('screen2').querySelector('.tracker-scroll2');
      if(scroller)scroller.scrollTo({top:0,behavior:'smooth'});
      else $('stage2').scrollIntoView({block:'start',behavior:'smooth'});
      await paint();check();
      await fs.promises.writeFile(job,JSON.stringify(payload));
      check();
      await new Promise((resolve,reject)=>{
        // Stream stdout instead of buffering the entire preview in execFile.
        const proc=child=cp.spawn(resolveNodeBin(),[path.join(extRoot(),'engine','track2d.js'),job],{windowsHide:true});
        let error='';
        proc.stderr.on('data',chunk=>{error=(error+chunk).slice(-4096);});
        proc.on('error',reject);
        const finish=code=>code===0?resolve():reject(Error(error||'Tracking process stopped.'));
        proc.on('close',finish);
        proc.on('exit',finish);
        proc.stdout.on('data',chunk=>{
          if(!active||stopped)return;
          const lines=(pending+chunk).split('\n');pending=lines.pop();
          for(const line of lines){
            if(!line.startsWith('{'))continue;
            let packet;
            try{packet=JSON.parse(line);}catch(_){continue;}
            if(packet.complete){
              resolve();
              return;
            }
            if(packet.batch){
              status.textContent='Reading '+packet.buffered+' / '+packet.batch;
              continue;
            }
            if(!packet.q||!Number.isInteger(packet.i))continue;
            update(packet.done);
            status.title=packet.decoder+' video decoding';
            preview(packet);
          }
        });
      });
      check();
      update(total,true);
      const data=JSON.parse(await fs.promises.readFile(job+'.out','utf8'));
      check();
      for(const i of Object.keys(data)){
        const q=data[i];
        if(![...q.p,q.s,q.a].every(Number.isFinite))throw Error('Invalid tracking coordinates.');
        list[i]=q;
      }
    }finally{
      for(const file of [job,job+'.out',stopFile])fs.unlink(file,()=>{});
      if(activeStopFile===stopFile)activeStopFile=null;
      analyzing=false;
      $('mode2').textContent='Tracker 2D';
      active=false;liveFrame=null;liveTrail=null;child=null;
      $('track2').after(meter);strip.remove();draw();
    }
  }
  function rebase(q){
    const [x,y]=q.anchor||[0,0],c=Math.cos(q.a)*q.s,s=Math.sin(q.a)*q.s;
    return {anchor:[x*c-y*s,y*c+x*s],region:{...q.region,angle:q.region.angle+q.a},
      searchCenter:null,r:q.r*q.s,s:1,a:0,vel:[0,0],weak:false};
  }
  async function track(){
    if(frame<lo||frame>hi)throw Error('Move the playhead inside the selected range.');
    const saved=results&&{results,ref,weak,previous,lo,hi,editing};
    if(results){
      const q=results[frame];
      shape={...q,p:channels.position||channels.perspective?q.p:q.searchCenter||q.p,
        ...rebase(q)};
    }
    invalidate();version++;ref=frame;
    const pivot=frame,first=picture,list=new Array(count);
    shape={...shape,reach:radius(),lost:false,weak:false,untracked:false,halted:false};list[ref]=shape;
    message('Tracking from frame '+(ref+1)+'…');
    try{
      const direction=$('direction2').value;
      const start=direction==='forward'?ref:lo,end=direction==='back'?ref:hi;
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
  $('load2').onclick=()=>{
    if(analyzing){queuedClip=true;cancelJob();return;}
    run(load);
  };
  $('newTrack2').onclick=()=>{
    if(!busy&&picture){reset();controls();}
  };
  $('layers2').beforeOpen=async()=>{
    if(busy||!src)return false;
    try{return await refresh();}
    catch(e){message(window.otMediaErrors.brief(e.message,'Could not load layers. Try again.'),true);return false;}
  };
  $('layers2').onchange=controls;
  $('quality2').onchange=()=>{scheduleDraw();if(results)message('Track again to use the new quality setting.');};
  let scrubPending=false;
  $('frame2').oninput=()=>{
    if(scrubPending)return;
    scrubPending=true;
    requestAnimationFrame(()=>{scrubPending=false;seek(Number($('frame2').value));});
  };
  $('prev2').onclick=()=>seek((seekTarget===null?frame:seekTarget)-1);
  $('next2').onclick=()=>seek((seekTarget===null?frame:seekTarget)+1);

  $('track2').onclick=()=>analyzing?cancelJob(true):run(track);
  $('weak2').onclick=()=>seek(weak.find(i=>i>frame)||weak[0]);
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
  for(const button of document.querySelectorAll('#posAxis2 button')){
    button.onclick=()=>{
      const nextAxis=button.dataset.axis;
      if((busy&&!loading)||posAxis===nextAxis)return;
      posAxis=nextAxis;
      prefs.set('posAxis2',posAxis);
      controls();
    };
  }
  if(typeof ResizeObserver!=='undefined'&&$('stage2')){
    new ResizeObserver(()=>{if(picture&&$('screen2').classList.contains('active'))scheduleDraw();}).observe($('stage2'));
  }
  window.addEventListener('resize',()=>{if(picture&&$('screen2').classList.contains('active'))scheduleDraw();});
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
  window.addEventListener('beforeunload',()=>{stopPreview();if(analyzing)cancelJob();else if(child)child.kill();});
  for(const id of Object.values(outputFields))$(id).onchange=controls;
  if(prefs.get('quality2')==='smooth'){
    prefs.set('quality2','balanced');prefs.set('smooth2',true);
  }
  prefs.bindFields(['direction2','stopLost2','smooth2','region2','quality2','blur2','shutter2','zoom2','stride2',...Object.values(outputFields)]);
  $('zoomValue2').textContent=$('zoom2').value+'%';
  controls();return {busy:()=>busy&&!loading&&!analyzing,hasWork:()=>!!(src||busy||undo||results||drag)};
};
