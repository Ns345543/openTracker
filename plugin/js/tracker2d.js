window.initTracker2D=function({fs,path,os,cp,evalHost,extRoot,resolveNodeBin,log}){

  const $=id=>document.getElementById(id), cv=$('canvas2'),g=cv.getContext('2d');
  const buffer=document.createElement('canvas'),ctx=buffer.getContext('2d',{willReadFrequently:true});
  const types=[...document.querySelectorAll('#types2 button')];
  let src,meta,dir,count=0,frame=0,ref=0,picture,shape,results,layers=[],undo,drag;
  let pendingSeek=null, seeking=false, seekTarget=null, previewDrawQueued=false;
  let checkingSelection=false, lastAutoSelection=null;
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
    $('viewOut2').disabled=$('viewFit2').disabled=$('viewPan2').disabled=!level;
    $('viewIn2').disabled=level===levels.length-1;
    $('viewPan2').setAttribute('aria-pressed',String(pan));
    cv.classList.toggle('pan',pan);
    moveView(x-(x-tx)*ratio,y-(y-ty)*ratio);
  }
  $('viewIn2').onclick=()=>setZoom(level+1);
  $('viewOut2').onclick=()=>setZoom(level-1);
  $('viewFit2').onclick=()=>setZoom(0);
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
  function controls(){
    const corner=mode==='corner';
    const selected=types.filter(button=>channels[button.dataset.type]);
    const output=outputChannels();
    const hasOutput=Object.values(output).some(Boolean);
    $('hint2').textContent=corner?'Place four handles on a flat surface.':
      'Place the box over a clear detail.';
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
    $('refresh2').disabled=busy||!src;
    $('weak2').hidden=!weak.length;
    $('weak2').textContent='Review uncertain frames ('+weak.length+')';
    [...types,...['motion2','effect2','lightPlayback2','load2','frame2','prev2','next2','reset2','quality2','blur2','shutter2','zoom2','stride2','layers2','mode3','weak2'].map($)].forEach(b=>b.disabled=busy);
    if(loading){
      for(const field of [...types,$('reset2'),$('quality2'),$('mode3')]){
        field.disabled=field.id==='reset2'&&!picture;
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
    if(!item.identity2D||data.identity2D!==item.identity2D)throw Error('Timeline changed. Load the clip and refresh layers again.');
    return data;
  }
  async function refresh(){
    await info(src);
    const list=await host('OT_listLayers',src.track,src.clip);
    setPasteTargets(list.layers.filter(l=>l.above));
    controls();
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
        if(/^(f\d+\.jpg|keys\.json)$/.test(f)){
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
  async function pollSelection(){
    if(!fs||busy||checkingSelection||results||undo)return;
    checkingSelection=true;
    try{
      const clip=await evalHost('OT_getSelection(false)',3000);
      if(!clip||!clip.ok||busy||results||undo||!$('screen2').classList.contains('active'))return;
      const key=selectionKey(clip);
      if(!key||key===lastAutoSelection||key===selectionKey(src))return;
      lastAutoSelection=key;
      const issue=window.otMediaErrors.sourceIssue(clip);
      if(issue){
        if(!src)message(issue,true);
        return;
      }
      await run(load,true,clip);
    }catch(_){
      // Manual Load Clip can report connection or selection errors on demand.
    }finally{checkingSelection=false;}
  }
  async function load(selectedClip){
    if(!fs)throw Error('Open this panel inside Premiere Pro.');
    message('Reading the selected clip…');
    const clip=selectedClip||await host('OT_getSelection',true);
    check();
    lastAutoSelection=selectionKey(clip);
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
      cv.width=buffer.width=first.naturalWidth;cv.height=buffer.height=first.naturalHeight;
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
  function invalidate(){results=null;weak=[];if(!loading)message('');controls();}
  function reset(){
    invalidate();
    const w=cv.width,h=cv.height;
    shape={p:[w/2,h/2],r:Math.max(8,Math.round(Math.min(w,h)*.095)),a:0,s:1,
      c:[[.3*w,.3*h],[.7*w,.3*h],[.7*w,.7*h],[.3*w,.7*h]]};
    draw();
  }
  function draw(){
    if(!picture)return;
    const q=results?results[frame]:shape;
    $('frame2').value=seekTarget===null?frame:seekTarget;
    $('count2').textContent=(frame+1)+' / '+count+(q.weak?' ⚠':'');
    g.setTransform(1,0,0,1,0,0);
    g.clearRect(0,0,cv.width,cv.height);
    g.setTransform(magnify,0,0,magnify,tx,ty);
    g.drawImage(picture,0,0,cv.width,cv.height);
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
      g.strokeRect(-r,-r,2*r,2*r);handle(r,r);
      g.beginPath();g.moveTo(-5*unit,0);g.lineTo(5*unit,0);g.moveTo(0,-5*unit);g.lineTo(0,5*unit);g.stroke();
    }
    g.restore();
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
    if(results){
      const q=results[frame];shape={...q,searchCenter:null,r:q.r*q.s,s:1,a:0,vel:[0,0],weak:false,c:q.c.map(p=>p.slice())};
      invalidate();
    }
    const p=point(e), dist=q=>Math.hypot(q[0]-p[0],q[1]-p[1]);
    drag=mode==='corner'?shape.c.map(dist).indexOf(Math.min(...shape.c.map(dist))):
      dist(shape.p.map(x=>x+shape.r))<Math.min(shape.r,12*cv.width/(cv.clientWidth*magnify))?'size':'move';
    cv.setPointerCapture(e.pointerId);cv.onpointermove(e);
  };
  cv.onpointermove=e=>{
    if(grab){
      const b=cv.getBoundingClientRect();
      moveView(grab.tx+(e.clientX-grab.x)*cv.width/b.width,grab.ty+(e.clientY-grab.y)*cv.height/b.height);
      return;
    }
    if(drag==null||(busy&&!loading))return;
    const p=point(e);
    if(drag==='move')shape.p=p;
    else if(drag==='size')shape.r=clamp(Math.round(Math.max(Math.abs(p[0]-shape.p[0]),Math.abs(p[1]-shape.p[1]))),8,Math.min(cv.width,cv.height)/2);
    else shape.c[drag]=p;
    scheduleDraw();
  };
  cv.onlostpointercapture=cv.onpointerup=cv.onpointercancel=()=>{drag=null;grab=null;cv.classList.remove('panning');};
  function gray(img){
    ctx.drawImage(img,0,0,buffer.width,buffer.height);
    const rgba=ctx.getImageData(0,0,cv.width,cv.height).data;
    const a=new Uint8Array(cv.width*cv.height);
    for(let j=0;j<a.length;j++)a[j]=(rgba[j*4]+2*rgba[j*4+1]+rgba[j*4+2])>>2;
    return a;
  }
  async function track(){
    if(results){
      const q=results[frame];
      shape={...q,p:channels.position||channels.perspective?q.p:q.searchCenter||q.p,
        searchCenter:null,r:q.r*q.s,s:1,a:0,vel:[0,0],weak:false};
    }
    invalidate();version++;ref=frame;
    const first=picture,base=gray(first),list=new Array(count);
    list[ref]=shape;let done=1;
    message('Tracking from frame '+(ref+1)+'…');
    try{
      for(const dir of [1,-1]){
        const pass={};
        let prev=base,last=list[ref];
        for(let i=ref+dir;i>=0&&i<count;i+=dir){
          const img=await image(i);check();
          const next=gray(img);
          last=list[i]=window.Motion2D.advance(prev,next,cv.width,cv.height,last,mode,$('quality2').value,channels,pass);
          prev=next;progress(++done,count);
          if(done%3===0){picture=img;frame=i;shape=last;draw();}
        }
      }
      results=$('quality2').value==='smooth'?window.Motion2D.smooth(list,ref):list;
      weak=list.map((f,i)=>f.weak?i:-1).filter(i=>i>=0);
      message(count+' frames tracked. Reference frame '+(ref+1)+'. '+(weak.length?'Review '+weak.length+' uncertain frames before applying.':'Choose how to use the motion below.'));
    }finally{frame=ref;shape=list[ref];picture=first;draw();}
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
    if(weak.length===count-1)throw Error('No reliable motion found. Pick a clearer detail and track again.');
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
  $('refresh2').onclick=()=>run(refresh);
  $('layers2').onchange=controls;
  $('quality2').onchange=()=>{if(results)message('Track again to use the new quality setting.');};
  $('frame2').oninput=e=>seek(Number(e.target.value));
  $('prev2').onclick=()=>seek((seekTarget===null?frame:seekTarget)-1);
  $('next2').onclick=()=>seek((seekTarget===null?frame:seekTarget)+1);
  $('reset2').onclick=reset;
  $('track2').onclick=async()=>{
    await run(track,true);
    if(results)await run(refresh);
  };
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
  $('lightPlayback2').onclick=()=>{
    $('stride2').value='0';
    $('stride2').dispatchEvent(new Event('change'));
    $('blur2').checked=false;
    $('blur2').dispatchEvent(new Event('change'));
    setOutput(false);
    message('Built-in Motion and Smart keyframes selected for the next apply.');
  };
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
      shape={...q,searchCenter:null,r:q.r*q.s,s:1,a:0,vel:[0,0],weak:false};
    }
    invalidate();
    mode=next;
    controls();draw();
  });
  window.addEventListener('beforeunload',()=>{if(child)child.kill();discard(undo);clean(dir);});
  for(const id of Object.values(outputFields))$(id).onchange=controls;
  prefs.bindFields(['quality2','blur2','shutter2','zoom2','stride2',...Object.values(outputFields)]);
  $('zoomValue2').textContent=$('zoom2').value+'%';
  controls();return {busy:()=>busy&&!loading,pollSelection};
};
