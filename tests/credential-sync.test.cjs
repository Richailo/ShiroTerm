'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {Store}=require('../electron/storage.cjs');
const {SyncClient}=require('../electron/sync.cjs');
const {generateRecord}=require('../electron/ssh-keys.cjs');
const {Connections}=require('../electron/ssh.cjs');
const {fixture,login}=require('../server/tests/helpers.cjs');
const {Client,Server,utils}=require('ssh2');
const {Duplex}=require('node:stream');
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
function sockets(){
  let a,b;
  const create=peer=>new Duplex({read(){},write(data,_enc,done){peer().push(data);done();},
    final(done){peer().push(null);done();}});
  a=create(()=>b);b=create(()=>a);return [a,b];
}
async function authenticate(store,host,verify){
  const key=utils.generateKeyPairSync('ed25519').private;
  const server=new Server({hostKeys:[key]},connection=>{
    connection.on('authentication',ctx=>verify(ctx)?ctx.accept():ctx.reject());
    connection.on('error',()=>{});
  });
  const [a,b]=sockets(),client=new Client();
  try{
    const options=new Connections({},store).credentialsFor(host,'fixture','','');
    await new Promise((resolve,reject)=>{
      client.once('ready',resolve).once('error',reject);server.injectSocket(b);
      client.connect({...options,sock:a,hostVerifier:()=>true});
    });
  }finally{client.end();a.destroy();b.destroy();}
}
test('real HTTPS Sync Server transfers passwords and protected SSH keys between independent devices',
{timeout:45000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shiro-credential-tls-'));
  const cert=path.join(dir,'cert.pem'),key=path.join(dir,'key.pem');
  const openssl=process.platform==='win32'?
    ['C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe','C:\\Program Files\\Git\\usr\\bin\\openssl.exe'].find(file=>fs.existsSync(file))||'openssl':'openssl';
  execFileSync(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1,DNS:localhost','-keyout',key,'-out',cert],
    {stdio:'pipe',env:{...process.env,MSYS_NO_PATHCONV:'1'}});
  const oldCA=process.env.SHIROTERM_SYNC_CA;
  process.env.SHIROTERM_SYNC_CA=cert;
  let f;
  try{
    const calls=[];
    f=await fixture({service:{tls:{key:fs.readFileSync(key),cert:fs.readFileSync(cert)},vaultFactory:()=>({
      status:()=>({configured:true,connected:false,server:'https://vault.example.test'}),
      connect(user,input){
        calls.push(input);
        if(input.password!=='fixture-master')throw Object.assign(Error('Invalid login'),{status:400});
        return {configured:true,connected:true,server:input.server,account:input.email};
      },close(){}
    })}});
    const browser=await login(f);
    async function device(name){
      const store=new Store(path.join(dir,name),keyring()),client=new SyncClient(store);
      const pending=await client.pairStart({url:f.base,label:name});
      assert.equal((await f.request('/console/api/device/approve',{headers:browser.headers,body:{code:pending.code}})).status,200);
      assert.equal((await client.pairPoll()).status,'approved');
      await client.unlockProfiles('fixture-shared-encryption-passphrase');
      return {store,client};
    }
    const a=await device('a'),b=await device('b');
    await a.client.setVaultEnabled(true);
    const address={server:'https://vault.example.test',email:'fixture@example.test'};
    const input={...address,syncLogin:true,loginVersion:'',password:'fixture-master',code:'654321'};
    await assert.rejects(a.client.vaultConnect({...input,password:'incorrect'}));
    assert.equal(a.store.config.VaultwardenLogin,undefined);
    await a.client.vaultConnect(input);
    assert.equal((await a.client.autoTick()).autoState,'idle');
    assert.equal((await b.client.autoTick()).autoState,'idle');
    assert.equal((await b.client.vaultStatus()).savedLogin,undefined);
    await b.client.setVaultEnabled(true);
    const state=await b.client.vaultStatus();
    assert.deepEqual(state.savedLogin,address);
    for(const text of [JSON.stringify(state),JSON.stringify(b.store.config),JSON.stringify(a.client.baseline),
      JSON.stringify(f.service.db.snapshot('admin','personal'))])assert.ok(!text.includes(input.password));
    assert.equal(b.store.list().VaultwardenLogin,undefined);
    const record=b.store.config.VaultwardenLogin;
    assert.equal(b.client.readVaultLogin(record).code,undefined);
    const reuse={...address,loginVersion:state.loginVersion,password:'',useSaved:true,code:'456789'};
    const n=calls.length;
    const phrase=b.client.passphrase;
    b.client.passphrase='';
    assert.equal((await b.client.vaultStatus()).savedLogin,null);
    await assert.rejects(b.client.vaultConnect(reuse),/Unlock Personal/);
    b.client.passphrase=phrase;
    assert.throws(()=>b.client.readVaultLogin({...record,version:crypto.randomUUID()}));
    assert.throws(()=>b.client.decrypt(record.blob));
    await assert.rejects(b.client.vaultConnect({...reuse,server:'https://other.example.test'}),/different/);
    await assert.rejects(b.client.vaultConnect({...reuse,email:'other@example.test'}),/different/);
    assert.equal(calls.length,n);
    await b.client.vaultConnect(reuse);
    assert.deepEqual(calls.at(-1),{...address,password:'fixture-master',code:'456789'});
    b.client.forgetVaultLogin(state.loginVersion);
    await assert.rejects(b.client.vaultConnect(reuse),/changed/);
    await b.client.autoTick();await a.client.autoTick();
    assert.equal((await a.client.vaultStatus()).savedLogin,null);
    assert.equal(a.store.config.VaultwardenLogin.blob,null);
    const host=a.store.saveHost({Id:'ssh-host',Name:'SSH',Protocol:'SSH',Host:'192.0.2.10',User:'fixture'});
    const shared=a.store.saveCredential({Id:'shared',Name:'Shared',User:'fixture'});
    const sharedHost=a.store.saveHost({Id:'shared-host',Protocol:'SFTP',Host:'192.0.2.11',CredentialId:shared.Id});
    const local=a.store.saveHost({Id:'local-only',Protocol:'SSH',Host:'192.0.2.12',User:'fixture'});
    const win=a.store.saveHost({Id:'winbox',Protocol:'WINBOX',Host:'192.0.2.13',User:'fixture'});
    a.store.savePassword(local.Id,'fixture-local-only');
    const first='fixture-host-password',sharedPass='fixture-shared-password',keyPass='fixture-key-passphrase';
    const version=a.store.saveSyncedPassword('host',host.Id,first,'',host);
    const sharedVersion=a.store.saveSyncedPassword('credential',shared.Id,sharedPass,'',shared);
    a.store.saveWinBoxPassword(win.Id,'fixture-winbox-password','',win);
    const sshKey=a.store.putSshKey(await generateRecord(a.store.safeStorage,{Name:'Test key',algorithm:'ed25519',
      synced:true,syncPassphrase:true,passphrase:keyPass}));
    const keyed=a.store.saveHost({Id:'keyed',Protocol:'SSH',Host:'192.0.2.14',User:'fixture',KeyId:sshKey.Id});
    assert.equal((await a.client.autoTick()).autoState,'idle');
    assert.equal((await b.client.autoTick()).autoState,'idle');
    const get=id=>b.store.config.Sessions.find(h=>h.Id===id);
    assert.equal(b.store.passwordForHost(get(host.Id)),first);
    assert.equal(b.store.passwordForHost(get(sharedHost.Id)),sharedPass);
    assert.equal(b.store.passwordForHost(get(local.Id)),'');
    assert.equal(b.store.passwordForHost(get(win.Id)),'fixture-winbox-password');
    assert.equal(get(keyed.Id).KeyId,sshKey.Id);
    assert.equal(b.store.sshKey(sshKey.Id).SyncPassphrase,true);
    await authenticate(b.store,get(host.Id),ctx=>ctx.method==='password'&&ctx.username==='fixture'&&ctx.password===first);
    const publicKey=utils.parseKey(sshKey.PublicKey);
    await authenticate(b.store,get(keyed.Id),ctx=>ctx.method==='publickey'&&ctx.username==='fixture'&&
      ctx.key.data.equals(publicKey.getPublicSSH())&&(!ctx.signature||publicKey.verify(ctx.blob,ctx.signature,ctx.hashAlgo)===true));
    const saved=f.service.db.snapshot('admin','personal');
    assert.equal(Buffer.from(saved.blob.salt,'base64').subarray(0,4).toString(),'STP5');
    for(const text of [JSON.stringify(saved),fs.readFileSync(a.store.configFile,'utf8'),
      fs.readFileSync(b.store.configFile,'utf8'),JSON.stringify(b.store.list()),fs.readFileSync(b.client.baselineFile,'utf8')]){
      for(const secret of [first,sharedPass,keyPass,'fixture-local-only','fixture-winbox-password','PRIVATE KEY'])assert.ok(!text.includes(secret));
    }
    assert.equal(b.store.list().SyncedPasswords,undefined);
    assert.equal(b.store.list().Sessions.find(h=>h.Id===host.Id).PasswordVersion,version);
    assert.equal(b.store.list().Credentials.find(c=>c.Id===shared.Id).PasswordVersion,sharedVersion);
    const old=a.client.encrypt({Sessions:[],Folders:[],Credentials:[],Macros:[],WinBoxPasswordSync:true});
    const rejected=await f.request('/v1/snapshot',{method:'PUT',headers:{Authorization:'Bearer '+a.client.token},
      body:{expected_revision:saved.revision,blob:old}});
    assert.equal(rejected.status,409);
    a.store.saveSyncedPassword('host',host.Id,'fixture-update-a',version,host);
    b.store.saveSyncedPassword('host',host.Id,'fixture-update-b',version,get(host.Id));
    await a.client.autoTick();const conflict=await b.client.autoTick();
    assert.equal(conflict.autoState,'conflict');assert.ok(!JSON.stringify(conflict).includes('fixture-update'));
    await b.client.resolveKeepRemote();await a.client.autoTick();
    assert.equal(b.store.passwordForHost(get(host.Id)),'fixture-update-a');
    assert.throws(()=>b.store.saveSyncedPassword('host',host.Id,'stale',version,get(host.Id)),/changed on another device/);
    const current=b.store.passwordRecord('host',host.Id).Version;
    b.store.saveSyncedPassword('host',host.Id,'',current,get(host.Id));
    await b.client.autoTick();await a.client.autoTick();
    assert.equal(a.store.passwordForHost(a.store.config.Sessions.find(h=>h.Id===host.Id)),'');
    // A synchronized deletion masks a preexisting local copy.
    assert.equal(b.store.passwordForHost(get(host.Id)),'');
    const personal=b.store.activeVaultId;b.store.activateVault('f'.repeat(32));
    const same=b.store.saveHost({Id:host.Id,Protocol:'SSH',Host:'192.0.2.99',User:'fixture'});
    assert.equal(b.store.passwordForHost(same),'');assert.equal(b.store.list().SshKeys.length,0);
    b.store.activateVault(personal);
    assert.equal(b.store.passwordForHost(get(sharedHost.Id)),sharedPass);
  }finally{
    if(oldCA===undefined)delete process.env.SHIROTERM_SYNC_CA;else process.env.SHIROTERM_SYNC_CA=oldCA;
    if(f)await f.close();fs.rmSync(dir,{recursive:true,force:true});
  }
});
