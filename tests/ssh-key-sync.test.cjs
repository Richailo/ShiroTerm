'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {Duplex}=require('node:stream');
const {Client,Server,utils}=require('ssh2');
const {Database}=require('../server/lib/database.cjs');
const {Auth,hash}=require('../server/lib/auth.cjs');
const {Store}=require('../electron/storage.cjs');
const {SyncClient}=require('../electron/sync.cjs');
const {generateRecord,editRecord,open}=require('../electron/ssh-keys.cjs');
const {parsePrivateKey}=require('../electron/ssh-auth.cjs');
const {Connections}=require('../electron/ssh.cjs');

function storage(){
  const key=crypto.randomBytes(32);
  return {
    isEncryptionAvailable:()=>true,
    encryptString(value){
      const iv=crypto.randomBytes(12);
      const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
      const body=Buffer.concat([cipher.update(value),cipher.final()]);
      return Buffer.concat([iv,cipher.getAuthTag(),body]);
    },
    decryptString(value){
      const cipher=crypto.createDecipheriv('aes-256-gcm',key,value.subarray(0,12));
      cipher.setAuthTag(value.subarray(12,28));
      return Buffer.concat([cipher.update(value.subarray(28)),cipher.final()]).toString();
    }
  };
}
function link(){
  let a,b;
  const create=peer=>new Duplex({
    read(){},
    write(data,_encoding,done){peer().push(data);done();},
    final(done){peer().push(null);done();}
  });
  a=create(()=>b);b=create(()=>a);
  return [a,b];
}
async function authenticate(store,host,key,passphrase){
  const hostKey=utils.generateKeyPairSync('ed25519').private;
  const expected=utils.parseKey(key.PublicKey);
  const rejected=[];
  const server=new Server({hostKeys:[hostKey]},connection=>{
    connection.on('authentication',ctx=>{
      if(ctx.method==='publickey'&&ctx.username===host.User&&
        ctx.key.data.equals(expected.getPublicSSH())&&
        (!ctx.signature||expected.verify(ctx.blob,ctx.signature,ctx.hashAlgo)===true))ctx.accept();
      else{
        rejected.push([ctx.method,ctx.username===host.User,!!ctx.signature,
          ctx.key?.data.equals(expected.getPublicSSH()),ctx.hashAlgo]);ctx.reject(['publickey']);
      }
    });
    connection.on('error',()=>{});
  });
  const pair=link();
  const client=new Client();
  try{
    const connection=new Connections({},store);
    const options=connection.credentialsFor(host,'test','',passphrase);
    await new Promise((resolve,reject)=>{
      client.once('ready',resolve).once('error',error=>{
        reject(Error(error.message+' '+JSON.stringify(rejected)));
      });
      server.injectSocket(pair[1]);
      client.connect({...options,sock:pair[0],hostVerifier:()=>true});
    });
  }finally{client.end();for(const sock of pair)sock.destroy();}
}
test('independent encrypted vaults sync host bindings, work offline, and authenticate against SSH',
{timeout:30000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'shiro-key-sync-'));
  const db=new Database(path.join(root,'server'));
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
  db.createUser('tester','fixture');db.createUser('other','fixture');
  const vault=db.createVault('tester','SSH servers');
  const auth=new Auth(db,{deviceDays:30});
  function device(name){
    const keyring=storage(),store=new Store(path.join(root,name),keyring);
    store.activateVault(vault.id);
    const client=new SyncClient(store);
    Object.assign(client,{token:auth.issue('tester','device').token,user:'tester',
      endpoint:'https://sync.example.test',passphrase:'test vault recovery passphrase',
      vaultId:vault.id,revision:0});
    client.request=async(method,uri,body)=>{
      if(client.offline)throw Error('Network offline');
      const session=auth.authenticate({headers:{authorization:'Bearer '+client.token}});
      const id=uri.split('/')[3];
      return method==='PUT'?db.saveSnapshot(session.username,id,body):db.snapshot(session.username,id);
    };
    return {client,store,keyring};
  }
  const a=device('device-a'),b=device('device-b');
  const passphrase='only for the key';
  const key=a.store.putSshKey(await generateRecord(a.keyring,{Name:'Administration',
    algorithm:'ed25519',synced:true,passphrase}));
  const local=a.store.putSshKey(await generateRecord(a.keyring,{Name:'Device only',algorithm:'ecdsa'}));
  const host=a.store.saveHost({Name:'Host',User:'fixture',Host:'ssh.example.test',KeyId:key.Id,
    KeyFile:'C:/legacy/.ssh/id_rsa'});
  const localHost=a.store.saveHost({Name:'Device-only host',User:'fixture',Host:'offline.example.test',
    KeyId:local.Id});
  assert.equal(key.SyncPassphrase,false);
  assert.equal(Object.hasOwn(key,'Sealed'),false);
  assert.equal(open(a.keyring,a.store.sshKey(key.Id)).passphrase,'');
  await a.client.upload();
  const remote=db.snapshot('tester',vault.id);
  assert.deepEqual(Object.keys(remote.blob).sort(),['data','iv','salt','tag']);
  const serverBytes=JSON.stringify(remote);
  for(const clear of [key.Name,passphrase,key.PublicKey,host.KeyFile])
    assert.ok(!serverBytes.includes(clear));
  assert.throws(()=>db.snapshot('other',vault.id),/not found/i);
  const intruder=new SyncClient({});
  Object.assign(intruder,{passphrase:a.client.passphrase,user:'other',vaultId:vault.id});
  assert.throws(()=>intruder.decrypt(remote.blob));
  const old=a.client.encrypt({Sessions:[],Folders:[],Credentials:[],Macros:[]});
  assert.throws(()=>db.saveSnapshot('tester',vault.id,{expected_revision:remote.revision,blob:old}),/upgrade/i);
  await b.client.download();
  const synced=b.store.list();
  assert.deepEqual(synced.SshKeys,[key]);
  assert.equal(synced.Sessions.find(row=>row.Id===host.Id).KeyId,key.Id);
  assert.equal(synced.Sessions.find(row=>row.Id===host.Id).KeyFile,'');
  assert.equal(synced.Sessions.find(row=>row.Id===localHost.Id).KeyId,undefined);
  assert.throws(()=>b.store.sshKeyAuthentication(key.Id,'wrong'),/passphrase/i);
  await authenticate(b.store,synced.Sessions[0],key,passphrase);
  const disk=fs.readFileSync(b.store.configFile,'utf8');
  assert.ok(!disk.includes('PRIVATE KEY')&&!disk.includes(passphrase));
  a.client.setAuto(true);b.client.setAuto(true);
  b.client.offline=true;
  b.store.saveHost({...synced.Sessions[1],Name:'Edited offline'});
  assert.equal((await b.client.autoTick()).autoState,'error');
  a.store.putSshKey(editRecord(a.keyring,a.store.sshKey(key.Id),{
    Name:'Admin key',synced:true,syncPassphrase:true,passphrase
  }));
  assert.equal((await a.client.autoTick()).autoState,'idle');
  b.client.offline=false;
  assert.equal((await b.client.autoTick()).autoState,'idle');
  assert.equal(b.store.sshKey(key.Id).SyncPassphrase,true);
  assert.equal(a.client.decrypt(db.snapshot('tester',vault.id).blob).Sessions[1].Name,'Edited offline');
  await authenticate(b.store,b.store.list().Sessions[0],key,'');
  b.store.putSshKey(editRecord(b.keyring,b.store.sshKey(key.Id),{
    Name:'Concurrent rename',synced:true,syncPassphrase:true
  }));
  a.store.removeSshKey(key.Id);
  assert.equal((await a.client.autoTick()).autoState,'idle');
  const conflict=await b.client.autoTick();
  assert.equal(conflict.autoState,'conflict');
  assert.equal(conflict.autoConflicts[0].section,'SshKeys');
  await b.client.download();
  assert.equal(b.store.list().SshKeys.length,0);
  assert.equal(b.store.list().Sessions[0].KeyId,undefined);
  b.client.setAuto(true);
  db.run('DELETE FROM sessions WHERE hash=?',hash(b.client.token));
  assert.equal((await b.client.autoTick()).connected,false);
});

test('legacy profiles keep local paths and encrypted PKCS#8 keys remain readable',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'shiro-key-legacy-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const store=new Store(directory,storage());
  const saved=store.saveHost({Name:'Legacy',Host:'local.test',KeyFile:'C:/old/key.pem'});
  store.replaceSynced({Sessions:[{...saved,KeyFile:''}],Folders:[],Credentials:[],Macros:[]});
  assert.equal(store.list().Sessions[0].KeyFile,saved.KeyFile);
  const pem=crypto.generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8',
    passphrase:'fixture passphrase',cipher:'aes-256-cbc'});
  assert.equal(parsePrivateKey(Buffer.from(pem),'fixture passphrase').type,'ssh-ed25519');
  assert.throws(()=>parsePrivateKey(Buffer.from(pem),'wrong'),/passphrase/i);
});

test('imports authenticated PuTTY v2/v3 and rejects wrong passwords and altered files',()=>{
  const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
  const pub=Buffer.from(publicKey.export({format:'jwk'}).x,'base64url');
  const seed=Buffer.from(privateKey.export({format:'jwk'}).d,'base64url');
  const field=buffer=>{
    const header=Buffer.alloc(4);
    header.writeUInt32BE(buffer.length);
    return Buffer.concat([header,buffer]);
  };
  const algorithm=Buffer.from('ssh-ed25519');
  const pubBlob=Buffer.concat([field(algorithm),field(pub)]);
  const privBlob=field(seed[0]&128?Buffer.concat([Buffer.alloc(1),seed]):seed);
  const text=(version,derived,encrypted,argonLines=[])=>{
    const encryption=Buffer.from(encrypted?'aes256-cbc':'none');
    let plain=privBlob;
    let cipherBlob=plain;
    if(encrypted){
      plain=Buffer.concat([privBlob,Buffer.alloc((16-privBlob.length%16)%16,0x24)]);
      const aes=crypto.createCipheriv('aes-256-cbc',derived.subarray(0,32),derived.subarray(32,48));
      aes.setAutoPadding(false);
      cipherBlob=Buffer.concat([aes.update(plain),aes.final()]);
    }
    const encodedMac=Buffer.concat([algorithm,encryption,Buffer.from('Fixture'),pubBlob,plain].map(field));
    const mac=crypto.createHmac(version===2?'sha1':'sha256',derived.subarray(48)).update(encodedMac).digest('hex');
    return Buffer.from(['PuTTY-User-Key-File-'+version+': ssh-ed25519','Encryption: '+encryption,
      'Comment: Fixture','Public-Lines: 1',pubBlob.toString('base64'),...argonLines,
      'Private-Lines: 1',cipherBlob.toString('base64'),'Private-MAC: '+mac,''].join('\n'));
  };
  const v2=text(2,Buffer.concat([Buffer.alloc(48),
    crypto.createHash('sha1').update('putty-private-key-file-mac-key').digest()]),false);
  assert.deepEqual(parsePrivateKey(v2).getPublicSSH(),pubBlob);
  const password='test ppk three';
  const nonce=Buffer.from('54d96ada34082c9969bcd49e6825d33e','hex');
  const argon=crypto.argon2Sync('argon2id',{message:password,nonce,tagLength:80,
    memory:8192,parallelism:1,passes:2});
  const v3=text(3,argon,true,['Key-Derivation: Argon2id','Argon2-Memory: 8192',
    'Argon2-Passes: 2','Argon2-Parallelism: 1','Argon2-Salt: '+nonce.toString('hex')]);
  assert.deepEqual(parsePrivateKey(v3,password).getPublicSSH(),pubBlob);
  assert.throws(()=>parsePrivateKey(v3,'wrong'),/authentication failed/i);
  assert.throws(()=>parsePrivateKey(Buffer.from(v3.toString().replace('Comment: Fixture','Comment: Tampered')),password),
    /authentication failed/i);
});
