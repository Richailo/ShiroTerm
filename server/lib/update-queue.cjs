'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {fail}=require('./errors.cjs');
const {parseVersion}=require('./releases.cjs');

async function updateStatus(config,version){
  const base={configured:!!config.updateInbox&&!!config.updateStatus,current:version,syncProtocol:4,
    phase:'idle',latest:'',notes:'',history:[]};
  if(!base.configured)return base;
  try{
    const data=JSON.parse(await fs.readFile(config.updateStatus,'utf8'));
    return {...base,...data,current:version,configured:true};
  }catch(error){
    if(error.code==='ENOENT')return base;
    throw Error('Could not read the server updater status.');
  }
}
async function queueUpdate(config,command,input,user,version){
  const state=await updateStatus(config,version);
  if(!state.configured)fail(503,'The isolated server updater is not configured.');
  if(state.phase==='installing')fail(409,'A server update is already running.');
  let release='';
  if(command==='install'){
    try{release=parseVersion(input.version).version;}
    catch{fail(400,'Invalid release version');}
    if(state.phase!=='available'||release!==state.latest)fail(409,'Check for updates again before installing.');
  }
  const temp=path.join(config.updateInbox,'request-'+crypto.randomUUID()+'.tmp');
  try{
    await fs.writeFile(temp,JSON.stringify({command,release,user,created:Date.now()}),{mode:0o640,flag:'wx'});
    await fs.link(temp,path.join(config.updateInbox,'request.json'));
  }catch(error){
    if(error.code==='EEXIST')fail(409,'An update request is already queued.');
    throw Error('Could not queue the server update request.');
  }finally{await fs.rm(temp,{force:true}).catch(()=>{});}
  return {queued:true};
}
module.exports={updateStatus,queueUpdate};
