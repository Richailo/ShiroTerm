'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {Store}=require('../electron/storage.cjs');
const {SyncClient}=require('../electron/sync.cjs');
const {Database}=require('../server/lib/database.cjs');
function keyring(){
  const key=crypto.randomBytes(32);
  return {isEncryptionAvailable:()=>true,encryptString(value){
    const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
    const data=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
    return Buffer.concat([iv,cipher.getAuthTag(),data]);
  },decryptString(value){
    const decipher=crypto.createDecipheriv('aes-256-gcm',key,value.subarray(0,12));
    decipher.setAuthTag(value.subarray(12,28));
    return Buffer.concat([decipher.update(value.subarray(28)),decipher.final()]).toString('utf8');
  }};
}
test('WinBox credentials synchronize, remain sealed on disk, conflict safely, and support history and deletion',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'shiro-winbox-password-'));
  const db=new Database(path.join(root,'server'),{historyLimit:100});
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
  db.createUser('tester','fixture');db.createUser('other','fixture');
  const vault=db.createVault('tester','Routers');
  function device(name){
    const ring=keyring(),store=new Store(path.join(root,name),ring);store.activateVault(vault.id);
    const client=new SyncClient(store);
    Object.assign(client,{token:'fixture-'+name,user:'tester',endpoint:'https://example.test',vaultId:vault.id,revision:0,passphrase:'fixture-recovery-passphrase',autoEnabled:true});
    client.request=async(method,uri,payload)=>{
      if(uri==='/v1/capabilities')return {syncProtocol:4};
      if(uri==='/v1/profile-vaults')return {vaults:db.listVaults('tester')};
      return method==='PUT'?db.saveSnapshot('tester',vault.id,payload):db.snapshot('tester',vault.id);
    };
    return {client,store};
  }
  const a=device('a'),b=device('b');
  const host=a.store.saveHost({Id:'router',Name:'Router',Protocol:'WINBOX',Host:'192.0.2.10',User:'admin'});
  await a.client.autoTick();
  const first=db.snapshot('tester',vault.id);
  assert.equal(Buffer.from(first.blob.salt,'base64').subarray(0,4).toString(),'STC3');
  await b.client.autoTick();
  const firstPassword='fixture-only-password-initial';
  const originalVersion=a.store.saveWinBoxPassword(host.Id,firstPassword,'',host);
  assert.ok(originalVersion);
  assert.equal((await a.client.autoTick()).autoState,'idle');
  assert.equal((await b.client.autoTick()).autoState,'idle');
  const saved=db.snapshot('tester',vault.id);
  assert.equal(Buffer.from(saved.blob.salt,'base64').subarray(0,4).toString(),'STP4');
  assert.equal(b.store.passwordForHost(b.store.config.Sessions[0]),firstPassword);
  assert.equal(b.store.list().Sessions[0].WinBoxPasswordVersion,originalVersion);
  assert.equal(b.store.list().WinBoxSecrets,undefined);
  for(const s of [a.store,b.store]){
    assert.ok(!fs.readFileSync(s.configFile,'utf8').includes(firstPassword));
    assert.ok(!JSON.stringify(s.list()).includes(firstPassword));
  }
  assert.ok(!JSON.stringify(saved).includes(firstPassword));
  assert.ok(!fs.readFileSync(a.client.baselineFile,'utf8').includes(firstPassword));
  assert.throws(()=>db.snapshot('other',vault.id),/not found/i);
  assert.throws(()=>db.saveSnapshot('tester',vault.id,{expected_revision:saved.revision,blob:first.blob}),/Upgrade/);
  assert.throws(()=>db.restoreSnapshot('tester',vault.id,{expected_revision:saved.revision,revision:first.revision}),/older encryption format/i);
  const wrong=new SyncClient({});
  Object.assign(wrong,{user:'other',vaultId:vault.id,passphrase:a.client.passphrase});
  assert.throws(()=>wrong.decrypt(saved.blob));
  const otherVault=new SyncClient({});
  Object.assign(otherVault,{user:'tester',vaultId:'f'.repeat(32),passphrase:a.client.passphrase});
  assert.throws(()=>otherVault.decrypt(saved.blob));
  a.store.saveWinBoxPassword(host.Id,'fixture-only-password-a',originalVersion,a.store.config.Sessions[0]);
  b.store.saveWinBoxPassword(host.Id,'fixture-only-password-b',originalVersion,b.store.config.Sessions[0]);
  assert.equal((await a.client.autoTick()).autoState,'idle');
  const conflict=await b.client.autoTick();
  assert.equal(conflict.autoState,'conflict');
  assert.equal(conflict.autoConflicts.length,1);
  assert.ok(!JSON.stringify(conflict).includes('fixture-only-password'));
  assert.equal(b.store.passwordForHost(b.store.config.Sessions[0]),'fixture-only-password-b');
  await b.client.resolveKeepRemote();await a.client.autoTick();
  assert.equal(b.store.passwordForHost(b.store.config.Sessions[0]),'fixture-only-password-a');
  assert.throws(()=>b.store.saveWinBoxPassword(host.Id,'stale',originalVersion),/changed on another device/);
  assert.throws(()=>b.store.saveHost({...b.store.config.Sessions[0],Host:'192.0.2.99'}),/Forget/);
  const revision=db.snapshot('tester',vault.id).revision;
  db.restoreSnapshot('tester',vault.id,{revision:saved.revision,expected_revision:revision});
  await a.client.autoTick();await b.client.autoTick();
  assert.equal(b.store.passwordForHost(b.store.config.Sessions[0]),firstPassword);
  b.store.saveWinBoxPassword(host.Id,'',originalVersion);
  await b.client.autoTick();await a.client.autoTick();
  assert.equal(a.store.passwordForHost(a.store.config.Sessions[0]),'');
  assert.equal(a.store.list().Sessions[0].HasStoredPassword,false);
  assert.equal(Buffer.from(db.snapshot('tester',vault.id).blob.salt,'base64').subarray(0,4).toString(),'STP4');
});
test('WinBox password writes fail closed without OS encryption and when the host identity is stale',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'shiro-winbox-seal-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new Store(root,{isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'basic_text'});
  const host=store.saveHost({Id:'router',Protocol:'WINBOX',Host:'192.0.2.5'});
  assert.throws(()=>store.saveWinBoxPassword(host.Id,'fixture-password','',host),/Secure credential/);
  assert.equal(store.winBoxSecret(host.Id),undefined);
  store.safeStorage=keyring();
  store.saveHost({...host,Host:'192.0.2.6'});
  assert.throws(()=>store.saveWinBoxPassword(host.Id,'fixture-password','',host),/changed on another device/);
  assert.equal(store.winBoxSecret(host.Id),undefined);
});
