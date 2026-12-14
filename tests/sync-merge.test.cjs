'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {mergeProfiles}=require('../electron/sync-merge.cjs');
const {SyncClient}=require('../electron/sync.cjs');
const clone=value=>structuredClone(value);
function data(){
  return {Sessions:[{Id:'a',Name:'Router',Host:'a.internal'},{Id:'b',Name:'Node',Host:'b.internal'}],
    Folders:[],Credentials:[{Id:'cred1',Name:'admin',VaultItemId:'fake-uuid'}],
    Macros:[],ThemePreferences:null,imported:true};
}
test('Vaultwarden login changes conflict as a unit and a missing field is not a deletion',()=>{
  const base={...data(),PasswordSync:true,VaultwardenLogin:{version:'a',blob:{data:'sealed'}}};
  const local={...base,VaultwardenLogin:{version:'b',blob:null}};
  const remote={...base,VaultwardenLogin:{version:'c',blob:{data:'other'}}};
  const conflict=mergeProfiles(base,local,remote);
  assert.deepEqual(conflict.conflicts,[{section:'VaultwardenLogin',id:'personal',name:'Vaultwarden login'}]);
  assert.deepEqual(mergeProfiles(base,local,remote,'remote').merged,remote);
  assert.deepEqual(mergeProfiles(base,local,remote,'local').merged,local);
  assert.deepEqual(mergeProfiles(base,local,data()).merged,local);
  assert.deepEqual(mergeProfiles(base,base,data()).merged,base);
});
function fixture(){
  const base=data();let local=clone(base),remote=clone(base),revision=1;
  let writes=0,replaces=0;
  const store={list:()=>clone(local),replaceSynced:next=>{local=clone(next);replaces++;}};
  const client=new SyncClient(store);
  client.user='tester';client.token='fake';client.passphrase='test-passphrase-for-encryption';
  client.revision=1;client.remoteExists=true;client.baseline=clone(base);client.autoEnabled=true;
  client.request=async(method,uri,body)=>{
    if(method==='GET')return {revision,blob:client.encrypt(remote)};
    if(method==='PUT'){
      if(body.expected_revision!==revision)throw Error('Revision conflict');
      remote=client.decrypt(body.blob);revision++;writes++;
      return {revision};
    }
    throw Error('Unexpected API request');
  };
  return {client,get local(){return local},set local(value){local=value},
    get remote(){return remote},set remote(value){remote=value},
    get writes(){return writes},get replaces(){return replaces}};
}
test('merges edits to two different host records and keeps Vaultwarden reference',async()=>{
  const f=fixture();
  f.local.Sessions[0].Name='Router local';
  f.remote.Sessions[1].Name='Node remote';
  const result=await f.client.autoTick();
  assert.equal(result.autoState,'idle');assert.equal(result.changedLocal,true);
  assert.equal(f.remote.Sessions[0].Name,'Router local');
  assert.equal(f.local.Sessions[1].Name,'Node remote');
  assert.equal(f.writes,1);assert.equal(f.replaces,1);
  assert.equal(f.remote.Credentials[0].VaultItemId,'fake-uuid');
});
test('refuses concurrent edits to same entry and changes neither copy',async()=>{
  const f=fixture();
  f.local.Sessions[0].Name='local edit';
  f.remote.Sessions[0].Name='remote edit';
  const r=await f.client.autoTick();
  assert.equal(r.autoState,'conflict');
  assert.equal(r.autoConflicts.length,1);
  assert.equal(f.writes,0);assert.equal(f.replaces,0);
  assert.equal(f.local.Sessions[0].Name,'local edit');
  assert.equal(f.remote.Sessions[0].Name,'remote edit');
});
test('remote-only change is pulled without overwriting local secrets',async()=>{
  const f=fixture();
  f.remote.Folders.push({Id:'folder1',Name:'Other device',ParentId:''});
  const r=await f.client.autoTick();
  assert.equal(r.changedLocal,true);assert.equal(f.writes,0);
  assert.equal(f.local.Folders[0].Name,'Other device');
});
test('local-only change pushes without changing local data',async()=>{
  const f=fixture();f.local.Macros.push({Id:'script1',Name:'Ping',Command:'ping'});
  const r=await f.client.autoTick();
  assert.equal(r.changedLocal,false);assert.equal(f.replaces,0);
  assert.equal(f.writes,1);assert.equal(f.remote.Macros[0].Name,'Ping');
});
test('delete-versus-edit is a conflict',()=>{
  const b=data(),l=clone(b),r=clone(b);
  l.Sessions.shift();r.Sessions[0].Name='new remote name';
  const merged=mergeProfiles(b,l,r);
  assert.equal(merged.conflicts.length,1);
  assert.equal(merged.conflicts[0].section,'Sessions');
});
test('deletes on one device propagate when the other has not changed',()=>{
  const b=data(),l=clone(b),r=clone(b);
  l.Credentials=[];
  const outcome=mergeProfiles(b,l,r);
  assert.deepEqual(outcome.conflicts,[]);
  assert.deepEqual(outcome.merged.Credentials,[]);
});
test('unchanged remote and local does not cause redundant encryption upload',async()=>{
  const f=fixture();
  const r=await f.client.autoTick();
  assert.equal(r.autoState,'idle');assert.equal(f.writes,0);assert.equal(f.replaces,0);
});
test('auto-sync can initialize without a manual upload, but never with an invalid cached baseline',()=>{
  const c=new SyncClient({});
  c.token='fake';c.passphrase='phrase';
  assert.equal(c.setAuto(true).autoEnabled,true);
  c.baselineInvalid=true;
  assert.throws(()=>c.setAuto(true),/unverified/);
});
test('stale conflict resolution never overwrites newer server data',async()=>{
  const f=fixture();
  f.client.autoState='conflict';
  f.client.autoConflicts=[{section:'Sessions',id:'a',name:'Router'}];
  f.client.lastConflictRevision=0;
  await assert.rejects(f.client.resolveKeepLocal(),/changed again/);
  assert.equal(f.writes,0);
});
test('explicit conflict resolution can keep local changes',async()=>{
  const f=fixture();
  f.client.autoState='conflict';
  f.client.autoConflicts=[{section:'Sessions',id:'a',name:'Router'}];
  f.client.lastConflictRevision=1;
  f.local.Sessions[0].Name='current device';
  await f.client.resolveKeepLocal();
  assert.equal(f.writes,1);
  assert.equal(f.remote.Sessions[0].Name,'current device');
  assert.equal(f.client.status().autoConflicts.length,0);
});

test('restoring a historical encrypted snapshot creates a new version and updates local',async()=>{
  const client=new SyncClient({list:()=>data(),replaceSynced(value){this.last=value;}});
  client.token='test';client.passphrase='test-passphrase-for-encryption';client.revision=7;
  const previous=data();previous.Sessions[0].Name='historic version';
  const envelope=client.encrypt(previous),currentEnvelope=client.encrypt(data());
  const calls=[];
  client.request=async(method,route,payload)=>{
    calls.push([method,route]);
    if(route==='/v1/history/3')return {revision:3,blob:envelope};
    if(method==='GET')return {revision:7,blob:currentEnvelope};
    if(method==='PUT'){
      assert.equal(payload.expected_revision,7);
      assert.deepEqual(payload.blob,envelope);
      return {revision:8};
    }
    throw Error('Unexpected request');
  };
  const result=await client.restoreVersion(3);
  assert.equal(result.revision,8);
  assert.equal(client.baseline.Sessions[0].Name,'historic version');
  assert.equal(client.store.last.Sessions[0].Name,'historic version');
  assert.deepEqual(calls,[['GET','/v1/history/3'],['GET','/v1/snapshot'],['PUT','/v1/snapshot']]);
});
test('historical restore rejects malformed or unauthenticated data before any write',async()=>{
  const client=new SyncClient({replaceSynced:()=>{}});
  client.token='test';client.passphrase='different-passphrase-but-strong';client.revision=5;
  const another=new SyncClient({});
  another.passphrase='incompatible-strong-passphrase';
  const historyBlob=another.encrypt(data());
  client.request=async(method,uri)=>{
    if(method==='PUT')throw Error('must not overwrite!');
    if(uri.startsWith('/v1/history/'))return {blob:historyBlob};
    return {revision:5,blob:historyBlob};
  };
  await assert.rejects(client.restoreVersion(1),/Cannot decrypt/);
});

test('first unlock safely combines disjoint populated copies without inferring deletions',async()=>{
  const f=fixture();
  f.client.baseline=null;f.client.autoEnabled=false;f.client.passphrase='';
  f.local={...data(),Sessions:[{Id:'local-only',Name:'Local'}]};
  f.remote={...data(),Sessions:[{Id:'remote-only',Name:'Remote'}]};
  // The fake server encrypts using the client phrase when called.
  const unlocked=await f.client.unlockProfiles('test-passphrase-for-encryption');
  assert.equal(unlocked.autoEnabled,true);
  const outcome=await f.client.autoTick();
  assert.equal(outcome.autoState,'idle');
  assert.deepEqual(f.local.Sessions.map(s=>s.Id).sort(),['local-only','remote-only']);
  assert.deepEqual(f.remote.Sessions.map(s=>s.Id).sort(),['local-only','remote-only']);
});
test('first sync refuses different records with the same identifier',async()=>{
  const f=fixture();
  f.client.baseline=null;
  f.local.Sessions[0].Name='local';
  f.remote.Sessions[0].Name='remote';
  const outcome=await f.client.autoTick();
  assert.equal(outcome.autoState,'conflict');
  assert.equal(f.writes,0);assert.equal(f.replaces,0);
});
test('empty remote initializes with a single revision-checked upload',async()=>{
  const f=fixture();
  f.client.baseline=null;f.client.revision=0;f.client.remoteExists=false;
  let writes=0;
  f.client.request=async(method,uri,payload)=>{
    if(method==='GET')return {revision:0,blob:null};
    assert.equal(payload.expected_revision,0);
    assert.deepEqual(f.client.decrypt(payload.blob).Sessions,data().Sessions);
    writes++;return {revision:1};
  };
  assert.equal((await f.client.autoTick()).autoState,'idle');
  assert.equal(writes,1);assert.equal(f.client.revision,1);
});
test('concurrent CAS writes reconcile after a 409 without dropping either device edit',async()=>{
  const a=fixture(),b=fixture();
  let remote=data(),revision=1,writes=0,arrivals=0,release;
  const barrier=new Promise(resolve=>{release=resolve;});
  for(const f of [a,b])f.client.request=async(method,route,body)=>{
    if(method==='GET')return {revision,blob:f.client.encrypt(remote)};
    if(++arrivals<=2){if(arrivals===2)release();await barrier;}
    if(body.expected_revision!==revision)throw Object.assign(Error('Conflict'),{status:409});
    remote=f.client.decrypt(body.blob);writes++;return {revision:++revision};
  };
  a.local.Sessions[0].Name='Device A';
  b.local.Sessions[1].Name='Device B';
  const results=await Promise.all([a.client.autoTick(),b.client.autoTick()]);
  assert.equal(results.filter(x=>x.autoState==='retrying').length,1);
  assert.equal(writes,1);
  const loser=results[0].autoState==='retrying'?a:b;
  assert.equal((await loser.client.autoTick()).autoState,'idle');
  assert.deepEqual(remote.Sessions.map(s=>s.Name),['Device A','Device B']);
  assert.equal(writes,2);
});
test('choosing server for conflicts retains unrelated local changes',async()=>{
  const f=fixture();
  f.local.Sessions[0].Name='local conflict';
  f.remote.Sessions[0].Name='remote conflict';
  f.local.Sessions[1].Name='local independent change';
  assert.equal((await f.client.autoTick()).autoState,'conflict');
  await f.client.resolveKeepRemote();
  assert.deepEqual(f.remote.Sessions.map(s=>s.Name),['remote conflict','local independent change']);
  assert.deepEqual(f.local.Sessions,f.remote.Sessions);
});
test('edits made during a network write are rebased onto the acknowledged merge',async()=>{
  const f=fixture();
  f.local.Sessions[0].Name='before write';
  f.remote.Folders.push({Id:'remote-folder',Name:'Remote',ParentId:''});
  const send=f.client.request;
  f.client.request=async(method,...args)=>{
    if(method==='PUT')f.local.Sessions[0].Name='during write';
    return send(method,...args);
  };
  assert.equal((await f.client.autoTick()).autoState,'idle');
  assert.equal(f.local.Sessions[0].Name,'during write');
  assert.equal(f.local.Folders[0].Id,'remote-folder');
  assert.equal(f.client.baseline.Sessions[0].Name,'before write');
  f.client.request=send;
  assert.equal((await f.client.autoTick()).autoState,'idle');
  assert.equal(f.remote.Sessions[0].Name,'during write');
});
test('no local or remote upload happens when an established server snapshot vanishes',async()=>{
  const f=fixture();
  f.client.request=async(method)=>{
    assert.equal(method,'GET');return {revision:0,blob:null};
  };
  assert.equal((await f.client.autoTick()).autoState,'error');
  assert.equal(f.replaces,0);
});

test('editing during GET or protocol negotiation schedules a fresh sync without stale conflicts',async()=>{
  for(const phase of ['GET','protocol']){
    const f=fixture(),request=f.client.request;
    f.local.Sessions[0].Name='in progress';
    f.remote.Sessions[1].Name='peer';
    if(phase==='GET')f.remote.Sessions[0].Name='finished';
    f.client.request=async(...args)=>{
      if(phase==='GET'&&args[0]==='GET')f.local.Sessions[0].Name='finished';
      return request(...args);
    };
    f.client.requireConnectionProtocol=async()=>{
      if(phase==='protocol')f.local.Sessions[0].Name='finished';
    };
    const state=await f.client.autoTick();
    assert.equal(state.autoState,'retrying');
    assert.equal(state.autoError,'');
    assert.deepEqual(state.autoConflicts,[]);
    assert.equal(f.writes+f.replaces,0);
    assert.equal((await f.client.autoTick()).autoState,'idle');
    assert.equal(f.local.Sessions[1].Name,'peer');
    assert.equal(f.remote.Sessions[0].Name,'finished');
  }
});
test('live detection merges with independent edits and does not trigger a repeat upload',async()=>{
  const f=fixture();
  Object.assign(f.local.Sessions[0],{Name:'New name',DetectedAt:'2026-01-02T00:00:00Z',DetectedPlatform:'linux'});
  Object.assign(f.remote.Sessions[0],{Favorite:true,DetectedAt:'2026-01-01T00:00:00Z',DetectedVersion:'old'});
  const result=await f.client.autoTick();
  assert.equal(result.autoState,'idle');
  assert.deepEqual(f.local.Sessions[0],f.remote.Sessions[0]);
  assert.equal(f.local.Sessions[0].Name,'New name');
  assert.equal(f.local.Sessions[0].Favorite,true);
  assert.equal(f.local.Sessions[0].DetectedPlatform,'linux');
  assert.equal(f.local.Sessions[0].DetectedVersion,undefined);
  await f.client.autoTick();
  assert.equal(f.writes,1);
});
test('deleting a host wins over background detection alone, never over a user edit',()=>{
  const b=data(),l=clone(b),r=clone(b);
  l.Sessions.shift();r.Sessions[0].DetectedAt='2026-02-01T00:00:00Z';
  for(const [one,two] of [[l,r],[r,l]]){
    const result=mergeProfiles(b,one,two);
    assert.deepEqual(result.conflicts,[]);
    assert.deepEqual(result.merged.Sessions,l.Sessions);
  }
  r.Sessions[0].Notes='keep';
  assert.equal(mergeProfiles(b,l,r).conflicts.length,1);
});
test('never combine a new destination with a concurrent secret or identity change',()=>{
  const b=data(),l=clone(b),r=clone(b);
  l.Sessions[0].Host='other.test';
  r.Sessions[0].PasswordAuth={Version:'fixture-v2',Password:'fixture-only'};
  r.Credentials[0].VaultItemId='new-id';
  l.Credentials[0].User='different-user';
  const result=mergeProfiles(b,l,r);
  assert.equal(result.conflicts.length,2);
  assert.ok(!JSON.stringify(result.conflicts).includes('fixture-only'));
  assert.deepEqual(mergeProfiles(b,l,r,'remote').merged.Sessions,r.Sessions);
  assert.deepEqual(mergeProfiles(b,l,r,'local').merged.Sessions,l.Sessions);
});

test('a change of SSH gateway invalidates detection from the previous route',()=>{
  const b=data(),l=clone(b),r=clone(b);
  l.Sessions[0].JumpHost='b';
  Object.assign(r.Sessions[0],{DetectedPlatform:'linux',DetectedAt:'2026-01-02T00:00:00Z'});
  for(const [one,two] of [[l,r],[r,l]]){
    const result=mergeProfiles(b,one,two);
    assert.deepEqual(result.conflicts,[]);
    assert.deepEqual(result.merged.Sessions,l.Sessions);
  }
});
