'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Store,normalizeHost,importLegacyJson}=require('../electron/storage.cjs');

test('legacy profiles import without encrypted credential payloads',()=>{
  const imported=importLegacyJson({Sessions:[
    {Id:'abc',Name:'Router',Host:'192.0.2.1',Port:2022,Protocol:'SSH',
     User:'admin',CredentialId:'creda',Favorite:true,Tags:'network',Secret:'never-copy'},
    {Name:'bad record',Host:''}
  ],Folders:[{Id:'group',Name:'Network'}],Macros:[{Id:'snip-1',Name:'Update',Command:'apt update'}],
    Credentials:[{Id:'creda',Name:'Admin',User:'root',Notes:'from legacy',Secret:'must-not-copy'}]});
  assert.equal(imported.Sessions.length,1);
  assert.equal(imported.Sessions[0].Port,2022);
  assert.equal(imported.Sessions[0].CredentialId,'creda');
  assert.equal(imported.Credentials[0].User,'root');
  assert.equal(imported.Credentials[0].Secret,undefined);
  assert.equal(imported.Sessions[0].Favorite,true);
  assert.equal(imported.Sessions[0].Secret,undefined);
  assert.equal(imported.Folders[0].Name,'Network');
  assert.equal(imported.Macros[0].Command,'apt update');
});
test('invalid ports use default and invalid hosts are rejected',()=>{
  assert.equal(normalizeHost({Host:'host',Port:70000}).Port,22);
  assert.throws(()=>normalizeHost({Host:''}));
  assert.equal(normalizeHost({Host:'router',Protocol:'RDP'}).Protocol,'RDP');
  assert.equal(normalizeHost({Host:'remote',Protocol:'RDP'}).Port,3389);
  assert.equal(normalizeHost({Host:'switch',Protocol:'TELNET'}).Port,23);
  assert.equal(normalizeHost({Host:'linux',Protocol:'SSH'}).Port,22);
});
test('store saves atomically and encrypts credentials only',()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'shiroterm-next-test-'));
  const previous=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=path.join(temp,'no-legacy');
  const crypto={
    isEncryptionAvailable:()=>true,
    encryptString:pw=>Buffer.from('sealed:'+pw),
    decryptString:buffer=>buffer.toString().replace(/^sealed:/,'')
  };
  try{
    const store=new Store(path.join(temp,'userdata'),crypto);
    const host=store.saveHost({Id:'one',Host:'example.org',User:'demo',AutoReconnect:true});
    store.savePassword('one','SENSITIVE-TEST-PASSWORD');
    const credential=store.saveCredential({Id:'shared',Name:'Primary',User:'root'});
    store.saveCredentialPassword(credential.Id,'OTHER-ENCRYPTED-TEST');
    const shared=store.saveHost({Id:'host2',Host:'router.internal',CredentialId:'shared'});
    assert.equal(store.passwordForHost(shared),'OTHER-ENCRYPTED-TEST');
    assert.equal(store.passwordForHost(shared,'one-time'),'one-time');
    assert.equal(store.list().Credentials[0].HasStoredPassword,true);
    assert.equal(store.list().Sessions.find(h=>h.Id==='one').HasStoredPassword,true);
    assert.equal(store.list().Sessions.find(h=>h.Id==='host2').HasStoredPassword,false);
    assert.equal(store.list().Sessions[0].Host,'example.org');
    assert.equal(store.list().Sessions[0].AutoReconnect,true);
    store.saveHostDetection('one',{platform:'proxmox',role:'hypervisor',
      version:'pve-manager/9.1'});
    assert.equal(store.list().Sessions.find(h=>h.Id==='one').DetectedPlatform,'proxmox');
    store.saveHost({...store.list().Sessions.find(h=>h.Id==='one'),
      PlatformOverride:'debian'});
    store.saveHostDetection('one',{platform:'proxmox',role:'hypervisor',
      version:'pve-manager/9.2'});
    assert.equal(store.list().Sessions.find(h=>h.Id==='one').PlatformOverride,'debian',
      'Manual icon override remains intact after automatic detection');
    assert.equal(store.readPassword('one'),'SENSITIVE-TEST-PASSWORD');
    const profile=fs.readFileSync(path.join(temp,'userdata','profiles-v2.json'),'utf8');
    const vault=fs.readFileSync(path.join(temp,'userdata','secrets-v2.json'),'utf8');
    assert.ok(!profile.includes('SENSITIVE-TEST-PASSWORD'));
    assert.ok(!vault.includes('SENSITIVE-TEST-PASSWORD'));
    assert.ok(!vault.includes('OTHER-ENCRYPTED-TEST'));
    assert.equal(JSON.parse(profile).Credentials[0].HasStoredPassword,undefined);
    store.removeCredential('shared');
    assert.equal(store.passwordForHost(store.list().Sessions.find(h=>h.Id==='host2')),'');
    assert.equal(store.list().Sessions.find(h=>h.Id==='host2').CredentialId,'');
    assert.equal(store.readPassword('credential:shared'),'');
    store.saveSnippet({Id:'snippet',Name:'Whoami',Command:'whoami'});
    assert.equal(store.list().Macros[0].Command,'whoami');
    store.removeSnippet('snippet');
    assert.equal(store.list().Macros.length,0);
    store.trustFingerprint('example.org',22,'abcdef');
    assert.equal(store.lookupFingerprint('example.org',22).hash,'abcdef');
    assert.equal(store.knownHosts().length,1);
    store.removeKnownHost('example.org:22');
    assert.equal(store.knownHosts().length,0);
    store.removeHost(host.Id);
    store.removeHost(shared.Id);
    assert.equal(store.list().Sessions.length,0);
    assert.equal(store.readPassword('one'),'');
  } finally {
    if(previous===undefined)delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA=previous;
    fs.rmSync(temp,{recursive:true,force:true});
  }
});

test('existing Next store receives legacy credential metadata without copying secrets',()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'shiroterm-credential-migration-'));
  const previous=process.env.LOCALAPPDATA;
  const local=path.join(temp,'local');
  const legacyDir=path.join(local,'ShiroTerm','ProfileData');
  const userData=path.join(temp,'app');
  fs.mkdirSync(legacyDir,{recursive:true});
  fs.mkdirSync(userData,{recursive:true});
  const legacy={Sessions:[{Id:'host',Host:'router',CredentialId:'legacy'}],
    Credentials:[{Id:'legacy',Name:'Router Admin',User:'admin',Secret:'DO-NOT-IMPORT'}]};
  const legacyPath=path.join(legacyDir,'config.json');
  fs.writeFileSync(legacyPath,JSON.stringify(legacy));
  const legacyBefore=fs.readFileSync(legacyPath,'utf8');
  fs.writeFileSync(path.join(userData,'profiles-v2.json'),JSON.stringify({
    Sessions:[{Id:'host',Host:'router',CredentialId:'legacy'}],
    Folders:[],Macros:[],imported:true
  }));
  process.env.LOCALAPPDATA=local;
  try{
    const store=new Store(userData,{isEncryptionAvailable:()=>false});
    assert.equal(store.list().Credentials.length,1);
    assert.equal(store.list().Credentials[0].Name,'Router Admin');
    assert.equal(store.list().Credentials[0].HasStoredPassword,false);
    assert.equal(store.list().Credentials[0].Secret,undefined);
    assert.equal(fs.readFileSync(legacyPath,'utf8'),legacyBefore);
    assert.ok(!fs.readFileSync(store.configFile,'utf8').includes('DO-NOT-IMPORT'));
  }finally{
    if(previous===undefined)delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA=previous;
    fs.rmSync(temp,{recursive:true,force:true});
  }
});

test('stale host, credential and snippet editors cannot silently overwrite incoming sync',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shiro-editor-cas-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const previous=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=dir;
  let store;
  try{store=new Store(path.join(dir,'data'));}
  finally{if(previous===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=previous;}
  const host=store.saveHost({Id:'host',Host:'example.test',Name:'Initial'},null);
  const credential=store.saveCredential({Id:'cred',Name:'Initial',User:'root'},null);
  const snippet=store.saveSnippet({Id:'macro',Name:'Initial',Command:'echo ok'},null);
  store.saveHost({...host,Name:'Remote'});
  store.saveCredential({...credential,Name:'Remote'});
  store.saveSnippet({...snippet,Name:'Remote'});
  assert.throws(()=>store.saveHost({...host,Name:'Stale draft'},host),/changed on another device/);
  assert.throws(()=>store.removeHost(host.Id,host),/changed on another device/);
  assert.throws(()=>store.saveCredential({...credential,Name:'Stale draft'},credential),/changed on another device/);
  assert.throws(()=>store.removeCredential(credential.Id,credential),/changed on another device/);
  assert.throws(()=>store.saveSnippet({...snippet,Name:'Stale draft'},snippet),/changed on another device/);
  assert.throws(()=>store.removeSnippet(snippet.Id,snippet),/changed on another device/);
  const current=store.list();
  assert.equal(current.Sessions[0].Name,'Remote');
  assert.equal(current.Credentials[0].Name,'Remote');
  assert.equal(current.Macros[0].Name,'Remote');
});

test('host editor tolerates detection and rebases independent edits without losing live metadata',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shiro-editor-rebase-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'profiles-v2.json'),JSON.stringify({Sessions:[],Folders:[],Credentials:[],Macros:[]}));
  const store=new Store(dir);
  const base=store.saveHost({Id:'host',Host:'example.test',Name:'Initial'},null);
  store.saveHostDetection('host',{platform:'linux',role:'server',version:'1'});
  store.saveHost({...base,Favorite:true});
  const saved=store.saveHost({...base,Name:'Renamed'},base);
  assert.equal(saved.Name,'Renamed');assert.equal(saved.Favorite,true);
  assert.equal(saved.DetectedPlatform,'linux');assert.ok(saved.DetectedAt);
  assert.equal(saved.PasswordVersion,'');assert.equal(saved.LocalVaultId,'personal');
  // Identical edits are idempotent, including retries after a separate password failure.
  assert.equal(store.saveHost({...base,Name:'Renamed'},base).Name,'Renamed');
  assert.throws(()=>store.saveHost({...base,Name:'Conflict'},base),/changed on another device/);
  store.removeHost('host',saved);
  assert.throws(()=>store.saveHost({...saved,Notes:'Cannot resurrect'},saved),/changed on another device/);
  store.saveHost(base,null);
  assert.throws(()=>store.saveHost(base,null),/changed on another device/);
});

test('credentials, snippets and serial presets keep independent concurrent edits',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shiro-editor-records-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'profiles-v2.json'),JSON.stringify({Sessions:[],Folders:[],Credentials:[],Macros:[]}));
  const store=new Store(dir);
  const cred=store.saveCredential({Id:'cred',Name:'Initial',User:'root'},null);
  store.saveCredential({...cred,Notes:'Remote note'});
  assert.equal(store.saveCredential({...cred,Name:'Local name'},cred).Notes,'Remote note');
  store.saveCredential({...cred,User:'someone-else'});
  assert.throws(()=>store.saveCredential({...cred,Notes:'Local'},cred),/connection identity/);
  const host=store.saveHost({Id:'server',Host:'one.example.test',User:'alice'},null);
  store.saveHost({...host,Host:'two.example.test'});
  assert.throws(()=>store.saveHost({...host,User:'bob'},host),/connection identity/);
  assert.equal(store.list().Sessions[0].User,'alice');
  const snippet=store.saveSnippet({Id:'snippet',Name:'Initial',Command:'echo ok'},null);
  store.saveSnippet({...snippet,Command:'echo remote'});
  assert.equal(store.saveSnippet({...snippet,Name:'Local name'},snippet).Command,'echo remote');
  const preset=store.saveConnectionPreset({Id:'custom',Name:'Initial',Serial:{}},null);
  store.saveConnectionPreset({...preset,Note:'Remote note'});
  assert.equal(store.saveConnectionPreset({...preset,Name:'Local name'},preset).Note,'Remote note');
});

function isolatedStore(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shiro-save-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'profiles-v2.json'),JSON.stringify({Sessions:[],Folders:[],Credentials:[],Macros:[]}));
  return new Store(dir,{isEncryptionAvailable:()=>true,encryptString:value=>Buffer.from(value),
    decryptString:bytes=>bytes.toString()});
}
test('a late probe cannot label a new SSH target or overwrite a manual override',t=>{
  const store=isolatedStore(t);
  const host=store.saveHost({Id:'h',Host:'one.test',PlatformOverride:'debian'},null);
  const probe={platform:'linux',role:'server',version:'1'};
  store.saveHostDetection(host.Id,probe,host);
  const renamed=store.saveHost({...host,Name:'Renamed'},host);
  assert.equal(renamed.DetectedPlatform,'linux');
  const changed=store.saveHost({...renamed,Host:'two.test'},renamed);
  assert.equal(changed.DetectedPlatform,'');
  assert.equal(store.saveHostDetection(host.Id,probe,host),null);
  assert.equal(store.list().Sessions[0].DetectedAt,'');
  assert.equal(store.list().Sessions[0].PlatformOverride,'debian');
  store.saveHostDetection(host.Id,probe,changed);
  const moved=store.saveHost({...changed,JumpHost:'other-gateway'},changed);
  assert.equal(moved.DetectedAt,'');
  assert.equal(store.saveHostDetection(host.Id,probe,changed),null);
});
test('local password writes require the saved host or credential in the same vault',t=>{
  const store=isolatedStore(t);
  const host=store.saveHost({Id:'h',Host:'one.test'},null);
  const cred=store.saveCredential({Id:'c',User:'alice'},null);
  store.saveHostDetection(host.Id,{platform:'linux'},host);
  store.saveLocalPassword('host',host.Id,'original',host);
  store.saveLocalPassword('credential',cred.Id,'original',cred);
  store.saveHost({...host,Host:'two.test'},host);
  store.saveCredential({...cred,User:'bob'},cred);
  assert.throws(()=>store.saveLocalPassword('host',host.Id,'new',host),/changed/);
  assert.throws(()=>store.saveLocalPassword('credential',cred.Id,'',cred),/changed/);
  assert.equal(store.readPassword(host.Id),'original');
  assert.equal(store.readPassword('credential:c'),'original');
  store.activateVault('1'.repeat(32));
  store.saveHost({Id:'h',Host:'one.test'},null);
  assert.throws(()=>store.saveLocalPassword('host',host.Id,'new',host),/vault/);
  assert.throws(()=>store.saveLocalPassword('host',host.Id,'new'),/vault/);
  assert.equal(store.readPassword(host.Id),'');
});
test('failed file writes leave local passwords, snippets and detection unchanged for retries',t=>{
  const store=isolatedStore(t);
  const host=store.saveHost({Id:'h',Host:'one.test'},null);
  const snippet=store.saveSnippet({Id:'s',Command:'echo old'},null);
  store.savePassword(host.Id,'old');
  const {configFile,secretFile}=store;
  store.secretFile=store.configFile=path.join(configFile,'blocked');
  assert.throws(()=>store.savePassword(host.Id,'new'));
  assert.equal(store.readPassword(host.Id),'old');
  assert.throws(()=>store.savePassword(host.Id,''));
  assert.equal(store.readPassword(host.Id),'old');
  assert.throws(()=>store.saveHostDetection(host.Id,{platform:'linux'},host));
  assert.equal(store.list().Sessions[0].DetectedAt,'');
  assert.throws(()=>store.saveSnippet({...snippet,Command:'echo new'},snippet));
  assert.throws(()=>store.removeSnippet(snippet.Id,snippet));
  assert.deepEqual(store.list().Macros,[snippet]);
  Object.assign(store,{secretFile,configFile});
  store.savePassword(host.Id,'new');
  assert.equal(store.readPassword(host.Id),'new');
  store.saveSnippet({...snippet,Command:'echo new'},snippet);
  assert.equal(store.list().Macros[0].Command,'echo new');
});
