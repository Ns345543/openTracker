'use strict';
const fs=require('fs'),os=require('os'),path=require('path');
const MB=1024*1024;
function profile(total=os.totalmem(),free=os.freemem(),cores=os.cpus().length){
  const small=total<=8*1024*MB||free<2*1024*MB||cores<=4;
  return {threads:small?1:Math.min(4,Math.floor(cores/3)),reverseBytes:Math.max(16*MB,Math.min(small?64*MB:320*MB,Math.floor(free/16))),
    warm:small?90:360,priority:os.constants.priority?os.constants.priority.PRIORITY_BELOW_NORMAL:10};
}
// The panel owns these folders only until a clip is replaced or the panel closes.
const owned=new Set();
let closing=false;
function temporary(){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'openTracker-work-'));
  try{fs.writeFileSync(path.join(folder,'.ot-work'),String(process.pid));}
  catch(e){fs.rmdirSync(folder);throw e;}
  owned.add(folder);
  return folder;
}
async function removeWork(folder){
  const absolute=path.resolve(folder);
  if(path.dirname(absolute)!==path.resolve(os.tmpdir())||
     !/^openTracker-work-[a-zA-Z0-9]{6}$/.test(path.basename(absolute)))return;
  const st=await fs.promises.lstat(absolute);
  const real=await fs.promises.realpath(absolute);
  const normalize=value=>process.platform==='win32'?value.toLowerCase():value;
  if(!st.isDirectory()||st.isSymbolicLink()||normalize(real)!==normalize(absolute))return;
  const owner=Number(await fs.promises.readFile(path.join(absolute,'.ot-work'),'utf8'));
  if(!Number.isSafeInteger(owner)||owner<1)return;
  await fs.promises.rm(absolute,{recursive:true,force:true,maxRetries:8,retryDelay:120});
}
function release(folder){
  if(!owned.has(folder))return;
  removeWork(folder).then(()=>owned.delete(folder)).catch(()=>{});
}
async function cleanupStale(){
  let entries=[];
  try{entries=await fs.promises.readdir(os.tmpdir());}catch(_){return;}
  for(const name of entries){
    if(!/^openTracker-work-[a-zA-Z0-9]{6}$/.test(name))continue;
    const folder=path.join(os.tmpdir(),name);
    if(owned.has(folder))continue;
    try{
      const marker=path.join(folder,'.ot-work');
      const st=await fs.promises.lstat(folder);
      const pid=Number(await fs.promises.readFile(marker,'utf8'));
      if(!st.isDirectory()||st.isSymbolicLink()||!Number.isSafeInteger(pid)||pid<1)continue;
      try{process.kill(pid,0);continue;}catch(error){if(error.code==='EPERM')continue;}
      await removeWork(folder);
    }catch(_){}
  }
}
function close(node){
  if(closing||!owned.size)return;
  closing=true;
  // CEP can tear down its event loop before file deletion completes.
  const child=require('child_process').spawn(node,[__filename,...owned],{
    windowsHide:true,stdio:'ignore',detached:true
  });
  child.on('error',()=>{for(const folder of owned)release(folder);});
  child.unref();
}
if(require.main===module){
  setTimeout(()=>{for(const folder of process.argv.slice(2))removeWork(folder).catch(()=>{});},400);
}
module.exports={profile,temporary,release,cleanupStale,close};
