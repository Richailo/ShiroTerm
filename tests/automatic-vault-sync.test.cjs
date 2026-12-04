'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {SyncClient}=require('../electron/sync.cjs');
const clone=value=>structuredClone(value);
const vault='a'.repeat(32);
const phrase='a long unique recovery phrase';
const blank=()=>({Sessions:[],Folders:[],Credentials:[],Macros:[],ThemePreferences:null,imported:true});
function keyring(){
  const key=crypto.randomBytes(32);
  return {
    isEncryptionAvailable:()=>true,
    encryptString(value){
      const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
      const bytes=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
      return Buffer.concat([iv,cipher.getAuthTag(),bytes]);
    },
    decryptString(value){
      const cipher=crypto.createDecipheriv('aes-256-gcm',key,value.subarray(0,12));
      cipher.setAuthTag(value.subarray(12,28));
      return Buffer.concat([cipher.update(value.subarray(28)),cipher.final()]).toString('utf8');
    }
  };
}
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shiro-auto-vault-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const configs=new Map([['personal',blank()],[vault,blank()]]);
  const states=new Map([['personal',{revision:0,blob:null}],[vault,{revision:0,blob:null}]]);
  const safeStorage=keyring();
  const makeStore=id=>({
    dir,safeStorage,activeVaultId:id,
    get config(){return configs.get(this.activeVaultId);},
    list(){return clone(this.config);},
    replaceSynced(next){configs.set(this.activeVaultId,clone(next));},
    activateVault(id){this.activeVaultId=id;},
    forkVault(id){assert.notEqual(id,this.activeVaultId);return makeStore(id);}
  });
  const calls=[];
  function makeClient(){
    const store=makeStore('personal'),client=new SyncClient(store);
    Object.assign(client,{token:'test-token',user:'tester',endpoint:'https://example.test'});
    client.request=async(method,uri,payload)=>{
      calls.push([method,uri]);
      if(uri==='/v1/profile-vaults')return {vaults:[
        {id:'personal',name:'Personal',revision:states.get('personal').revision},
        {id:vault,name:'Other',revision:states.get(vault).revision}]};
      const id=uri==='/v1/snapshot'?'personal':uri.split('/')[3];
      assert.ok(states.has(id));
      const state=states.get(id);
      if(method==='GET')return clone(state);
      assert.equal(method,'PUT');
      if(payload.expected_revision!==state.revision)throw Object.assign(Error('Conflict'),{status:409});
      state.blob=clone(payload.blob);return {revision:++state.revision};
    };
    return client;
  }
  return {makeClient,configs,states,calls};
}
test('inactive unlocked vault synchronizes independently while selected vault stays unchanged',async t=>{
  const f=fixture(t),c=f.makeClient();
  f.configs.get('personal').Sessions.push({Id:'personal-host',Name:'Personal'});
  await c.unlockProfiles(phrase);
  await c.autoSweep();
  assert.equal(f.states.get('personal').revision,1);
  await c.selectProfileVault(vault);
  f.configs.get(vault).Sessions.push({Id:'other-host',Name:'Private'});
  await c.unlockProfiles(phrase+' other');
  await c.autoSweep();
  assert.equal(f.states.get(vault).revision,1);
  // Simulate a change on the server for the parked Personal vault.
  const remote=f.makeClient();
  remote.passphrase=phrase;
  const state=f.states.get('personal');
  const data=remote.decrypt(state.blob);
  data.Sessions.push({Id:'added-on-another-device',Name:'Remote'});
  state.blob=remote.encrypt(data);state.revision++;
  await c.autoSweep();
  assert.equal(c.vaultId,vault);
  assert.equal(c.store.activeVaultId,vault);
  assert.deepEqual(f.configs.get(vault).Sessions.map(s=>s.Id),['other-host']);
  assert.deepEqual(f.configs.get('personal').Sessions.map(s=>s.Id),['personal-host','added-on-another-device']);
  await c.selectProfileVault('personal');
  assert.equal(c.status().encryptionReady,true);
  assert.equal(c.status().autoEnabled,true);
});
test('opt-in remembered vault unlock is encrypted and resumes after restart; logout clears it',async t=>{
  const f=fixture(t),c=f.makeClient();
  f.configs.get('personal').Sessions.push({Id:'a',Name:'Initial'});
  await c.unlockProfiles(phrase,true);
  await c.autoSweep();
  const file=c.unlockFile;
  assert.ok(fs.existsSync(file));
  assert.equal(fs.readFileSync(file).includes(Buffer.from(phrase)),false);
  const restarted=f.makeClient();
  assert.equal(restarted.passphrase,'');
  f.configs.get('personal').Sessions.push({Id:'b',Name:'Offline edit'});
  await restarted.autoSweep();
  assert.equal(restarted.status().encryptionReady,true);
  assert.equal(f.states.get('personal').revision,2);
  assert.equal(restarted.decrypt(f.states.get('personal').blob).Sessions.length,2);
  restarted.logout();
  assert.equal(fs.existsSync(file),false);
});
test('without opt-in a restart never silently unlocks encryption',async t=>{
  const f=fixture(t),c=f.makeClient();
  await c.unlockProfiles(phrase,false);
  await c.autoSweep();
  const restarted=f.makeClient();
  await restarted.autoSweep();
  assert.equal(restarted.status().encryptionReady,false);
  assert.equal(fs.existsSync(restarted.unlockFile),false);
});
test('explicit pause survives restart and does not upload offline modifications',async t=>{
  const f=fixture(t),c=f.makeClient();
  await c.unlockProfiles(phrase,true);
  await c.autoSweep();
  c.setAuto(false);
  f.configs.get('personal').Sessions.push({Id:'unsent',Name:'Local'});
  const restarted=f.makeClient();
  await restarted.autoSweep();
  assert.equal(restarted.status().encryptionReady,true);
  assert.equal(restarted.status().autoEnabled,false);
  assert.equal(f.states.get('personal').revision,1);
});
test('manual action waits for in-flight sweep and prevents a second sweep',async t=>{
  const f=fixture(t),c=f.makeClient();
  await c.unlockProfiles(phrase);
  const request=c.request;
  let entered,release;
  const atGet=new Promise(ok=>{entered=ok;});
  const wait=new Promise(ok=>{release=ok;});
  c.request=async(method,uri,...rest)=>{
    if(method==='GET'&&uri==='/v1/snapshot'){entered();await wait;}
    return request(method,uri,...rest);
  };
  const sweep=c.autoSweep();
  await atGet;
  let manualRan=false;
  const manual=c.runManual(()=>{manualRan=true;return true;});
  assert.equal(manualRan,false);
  await c.autoSweep();
  assert.equal(manualRan,false);
  release();await sweep;assert.equal(await manual,true);assert.equal(manualRan,true);
});

test('unchanged vaults use metadata polling only; local and remote changes trigger reconciliation',async t=>{
  const f=fixture(t),c=f.makeClient();
  await c.unlockProfiles(phrase);
  await c.autoSweep();
  f.calls.length=0;
  await c.autoSweep();
  assert.deepEqual(f.calls,[['GET','/v1/profile-vaults']]);
  f.configs.get('personal').Sessions.push({Id:'local',Name:'New local'});
  await c.autoSweep();
  assert.equal(f.states.get('personal').revision,2);
  const remote=f.states.get('personal');
  const content=c.decrypt(remote.blob);
  content.Sessions.push({Id:'other',Name:'New remote'});
  remote.blob=c.encrypt(content);remote.revision++;
  const result=await c.autoSweep();
  assert.equal(result.changedLocal,true);
  assert.deepEqual(f.configs.get('personal').Sessions.map(x=>x.Id),['local','other']);
});
test('a remote historical restore is pulled without re-uploading the superseded data',async t=>{
  const f=fixture(t),c=f.makeClient();
  f.configs.get('personal').Sessions.push({Id:'original',Name:'Original'});
  await c.unlockProfiles(phrase);
  await c.autoSweep();
  const old=clone(f.states.get('personal').blob);
  f.configs.get('personal').Sessions.push({Id:'later',Name:'Later'});
  await c.autoSweep();
  const state=f.states.get('personal');assert.equal(state.revision,2);
  state.blob=old;state.revision++;
  await c.autoSweep();
  assert.equal(state.revision,3);
  assert.deepEqual(f.configs.get('personal').Sessions.map(x=>x.Id),['original']);
});
