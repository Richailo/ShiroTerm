'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Client,Server,utils}=require('ssh2');
const {Duplex}=require('node:stream');
const {Connections}=require('../electron/ssh.cjs');
const {generateRecord,authentication,snapshotRecord,fromSnapshot}=require('../electron/ssh-keys.cjs');
const keys=require('../electron/ssh-pq-keys.cjs');
const kem=require('../electron/ssh-pq-kex.cjs');
const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};

// Public test fields from openssh-portable V_10_6_P2,
// regress/unittests/crypto/testdata/draft-ietf-lamps-pq-composite-sigs.json.
test('verify the OpenSSH ML-DSA-44 + Ed25519 composite signature vector',()=>{
  const {m,pk,s}=require('./helpers/openssh-composite.json');
  const pub=keys.material('ssh-mldsa44-ed25519',Buffer.from(pk,'base64'));
  assert.equal(pub.verify(Buffer.from(m,'base64'),Buffer.from(s,'base64')),true);
});

async function login(kex,type,policy={},trust=true){
  const classic=type==='ssh-ed25519';
  const create=()=>classic?utils.generateKeyPairSync('ed25519'):keys.generate(type,{});
  const host=create(),user=create(),pub=utils.parseKey(user.public);
  const server=new Server({hostKeys:[host.private],algorithms:{kex}},conn=>{
    conn.on('error',()=>{});
    conn.on('authentication',ctx=>{
      if(ctx.method==='publickey'&&ctx.key.algo===type&&ctx.key.data.equals(pub.getPublicSSH())&&
        (!ctx.signature||pub.verify(ctx.blob,ctx.signature)===true))ctx.accept();
      else ctx.reject(['publickey']);
    });
  });
  const manager=new Connections({},{passwordForHost:()=>'',sshKeyAuthentication:()=>({
    privateKey:utils.parseKey(user.private)})});
  const options=manager.credentialsFor({Host:'localhost',User:'fixture',KeyId:'k',...policy},'test');
  const stream=peer=>new Duplex({read(){},write(data,enc,cb){peer().push(data);cb();},
    final(cb){peer().push(null);cb();}});
  const a=stream(()=>b),b=stream(()=>a);
  const client=new Client();
  try{
    let agreed;
    await new Promise((resolve,reject)=>{
      client.on('handshake',result=>{agreed=result;});
      client.once('ready',resolve).on('error',reject);
      server.injectSocket(b);
      client.connect({...options,readyTimeout:3000,sock:a,hostHash:undefined,
        hostVerifier:key=>trust&&key.equals(utils.parseKey(host.public).getPublicSSH())});
    });
    assert.equal(agreed.serverHostKey,type);
    return agreed.kex;
  }finally{client.end();a.destroy();b.destroy();}
}
for(const [i,name] of kem.names.entries()){
  const type=keys.names[i];
  test(name+' with '+type+' host and user authentication',async()=>{
    assert.equal(await login([name],type,{RequirePqHostKey:true}),name);
    const suite=kem.suites.get(name);
    assert.throws(()=>kem.initiate(suite).complete(Buffer.alloc(suite.ct+1)),/length/);
  });
  test(type+' private key round trip, signature checks and vault sync',async()=>{
    const row=await generateRecord(storage,{Name:'Test',algorithm:type,synced:true,
      passphrase:'only for test',syncPassphrase:true});
    const restored=fromSnapshot(storage,snapshotRecord(storage,row));
    assert.throws(()=>authentication(storage,restored,'wrong'),/passphrase/);
    const key=authentication(storage,restored).privateKey;
    const pub=utils.parseKey(row.PublicKey);
    const message=Buffer.from('SSH fixture');
    const sig=key.sign(message);
    assert.equal(pub.verify(message,sig),true);
    assert.equal(pub.verify(message,sig.subarray(1)),false);
    assert.equal(pub.verify(Buffer.of(0),sig),false);
    for(const index of [0,sig.length-1]){
      const invalid=Buffer.from(sig);
      invalid[index]^=1;
      assert.equal(pub.verify(message,invalid),false);
    }
    const malformed=Buffer.concat([pub.getPublicSSH(),Buffer.of(0)]);
    assert.ok(utils.parseKey(malformed) instanceof Error);
  });
}
test('hybrid preference, compatible fallback and independent strict policies',async()=>{
  const classic='curve25519-sha256',key='ssh-ed25519';
  assert.equal(await login([classic,...kem.names],key),kem.names[0]);
  assert.equal(await login([classic],key),classic);
  await assert.rejects(login([classic],key,{RequireHybridKex:true}),/no matching|handshake/i);
  await assert.rejects(login([kem.names[0]],key,{RequirePqHostKey:true}),/no matching|handshake/i);
  await assert.rejects(login(kem.names,keys.names[0],{},false),/denied|verification failed/i);
});
