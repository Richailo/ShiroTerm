'use strict';
// A connection's target and credentials form a single unit. Only merge
// independent display fields and the automatic detection snapshot separately.
const SECTIONS=['Sessions','Folders','Credentials','Macros'];
const copy=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));
function canonical(value){
  if(value===undefined)return '__missing__';
  if(value===null || typeof value!=='object')return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
}
const equal=(a,b)=>canonical(a)===canonical(b);
function rowsMap(rows,label){
  if(!Array.isArray(rows))throw Error('Invalid '+label+' in synchronized profile');
  const result=new Map();
  for(const row of rows){
    if(!row || typeof row!=='object' || typeof row.Id!=='string' ||
       !row.Id || row.Id.length>100 || result.has(row.Id))
      throw Error('Invalid or duplicate '+label+' identifier');
    result.set(row.Id,row);
  }
  return result;
}
const metadata={
  Sessions:['Name','Favorite','Notes','FolderId','Tags','PlatformOverride'],
  Credentials:['Name','Notes'],
  ConnectionPresets:['Name','Note']
};
const detection=['DetectedAt','DetectedPlatform','DetectedRole','DetectedVersion'];
const sameTarget=(a,b)=>['Protocol','Host','Port','JumpHost','SerialIdentity'].every(key=>a[key]===b[key]);
const without=(row,keys)=>Object.fromEntries(Object.entries(row).filter(([key])=>!keys.includes(key)));
function reconcileRecord(base,local,remote,label){
  const fields=metadata[label];
  if(!base||!fields)return null;
  if(!local||!remote){
    // Polling a host must not resurrect it after deletion on the other device.
    return label==='Sessions'&&equal(without(base,detection),without(local||remote,detection))?{value:undefined}:null;
  }
  const split=label==='Sessions'?[...fields,...detection]:fields;
  const [before,left,right]=[base,local,remote].map(row=>without(row,split));
  if(!equal(before,left)&&!equal(before,right)&&!equal(left,right))return null;
  const value=copy(equal(before,left)?right:left);
  for(const key of fields){
    const changed=!equal(local[key],base[key]);
    if(changed&&!equal(remote[key],base[key])&&!equal(local[key],remote[key]))return null;
    const source=changed?local:remote;
    if(Object.hasOwn(source,key))value[key]=copy(source[key]);
  }
  if(label==='Sessions'){
    // Keep an entire detection result from one device, for this target only.
    const candidates=[remote,local].filter(row=>sameTarget(row,value));
    const latest=candidates.sort((a,b)=>(Date.parse(b.DetectedAt)||0)-(Date.parse(a.DetectedAt)||0))[0];
    for(const key of detection)if(latest&&Object.hasOwn(latest,key))value[key]=copy(latest[key]);
  }
  return {value};
}
function mergeRecords(baseRows,localRows,remoteRows,label,conflicts,preference){
  const b=rowsMap(baseRows,label),l=rowsMap(localRows,label),r=rowsMap(remoteRows,label);
  const ids=new Set([...l.keys(),...r.keys(),...b.keys()]);
  const picked=new Map();
  for(const id of ids){
    const before=b.get(id),local=l.get(id),remote=r.get(id);
    const localChanged=!equal(before,local),remoteChanged=!equal(before,remote);
    if(localChanged && remoteChanged && !equal(local,remote)){
      const resolution=reconcileRecord(before,local,remote,label);
      if(resolution){
        if(resolution.value!==undefined)picked.set(id,resolution.value);
        continue;
      }
      conflicts.push({section:label,id,
        name:String(local?.Name||remote?.Name||before?.Name||id).slice(0,128)});
      if(preference==='local'&&local!==undefined)picked.set(id,copy(local));
      if(preference==='remote'&&remote!==undefined)picked.set(id,copy(remote));
    }else{
      const value=localChanged?local:remote;
      if(value!==undefined)picked.set(id,copy(value));
    }
  }
  // Keep server ordering stable; append locally created records.
  const ordered=[];
  for(const id of [...r.keys(),...l.keys()]){
    if(picked.has(id)){ordered.push(picked.get(id));picked.delete(id);}
  }
  return ordered;
}
function mergeProfiles(base,local,remote,preference){
  const conflicts=[],merged={imported:true};
  // An older client can omit the login. Only a versioned null blob deletes it.
  const saved=base.VaultwardenLogin,left=local.VaultwardenLogin??saved,right=remote.VaultwardenLogin??saved;
  if(left||right){
    const edited=!equal(left,saved),concurrent=edited&&!equal(right,saved)&&!equal(left,right);
    if(concurrent)conflicts.push({section:'VaultwardenLogin',id:'personal',name:'Vaultwarden login'});
    merged.VaultwardenLogin=copy(concurrent&&preference==='remote'?right:edited?left:right);
    merged.PasswordSync=true;
  }
  if([base,local,remote].some(profile=>profile.PasswordSync===true))merged.PasswordSync=true;
  if([base,local,remote].some(profile=>profile.WinBoxPasswordSync===true))merged.WinBoxPasswordSync=true;
  for(const section of SECTIONS)
    merged[section]=mergeRecords(base[section],local[section],remote[section],section,conflicts,preference);
  if([base,local,remote].some(profile=>profile.ConnectionPresets!==undefined))
    merged.ConnectionPresets=mergeRecords(base.ConnectionPresets??[],local.ConnectionPresets??[],
      remote.ConnectionPresets??[],'ConnectionPresets',conflicts,preference);
  if([base,local,remote].some(profile=>profile.SshKeys!==undefined)){
    merged.SshKeys=mergeRecords(base.SshKeys??[],local.SshKeys??[],remote.SshKeys??[],'SshKeys',conflicts,preference);
    const ids=new Set(merged.SshKeys.map(key=>key.Id));
    for(const host of merged.Sessions){
      if(host.KeyId&&!ids.has(host.KeyId)){
        conflicts.push({section:'Sessions',id:host.Id,name:host.Name||host.Id});
        if(preference==='local'||preference==='remote')delete host.KeyId;
      }
    }
  }
  const key='ThemePreferences';
  const localChanged=!equal(base[key],local[key]);
  const remoteChanged=!equal(base[key],remote[key]);
  if(localChanged && remoteChanged && !equal(local[key],remote[key]))
    conflicts.push({section:key,id:'theme',name:'Application themes'});
  merged[key]=copy(preference==='remote'&&localChanged&&remoteChanged?remote[key]:localChanged?local[key]:remote[key])??null;
  return {merged,conflicts};
}
module.exports={mergeProfiles,equal,SECTIONS,sameTarget};
