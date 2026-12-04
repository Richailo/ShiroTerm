'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {DirectVaultwarden,serverAddress,loginInput,cleanEnvironment}=require('../electron/vaultwarden-direct.cjs');
const {build,validArchive,downloadArchive}=require('../electron/bitwarden-cli.cjs');
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shiro-vw-direct-'));
  const bytes=Buffer.from('synthetic pinned cli archive');
  const info={version:'fixture',asset:'fixture.zip',size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
  const calls=[],rows=new Map();
  const id='11111111-1111-1111-1111-111111111111';
  rows.set(id,{id,type:1,name:'fixture login',revisionDate:'revision-1',login:{username:'demo',password:'fixture-item-secret'}});
  let now=1000;
  const run=(file,args,options)=>{
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();child.kill=()=>{};
    let input='';child.stdin.on('data',c=>{input+=c;});
    child.stdin.on('finish',()=>queueMicrotask(()=>{
      calls.push({file,args,options,input});
      let output='';
      if(args[0]==='login')output='A'.repeat(43)+'=';
      if(args[0]==='list')output=JSON.stringify([...rows.values()]);
      if(args[0]==='get')output=JSON.stringify(rows.get(args[2]));
      if(args[0]==='create'||args[0]==='edit'){
        const row=JSON.parse(Buffer.from(input.trim(),'base64'));
        row.id=args[0]==='edit'?args[2]:crypto.randomUUID();row.revisionDate='revision-2';
        rows.set(row.id,row);output=JSON.stringify(row);
      }
      if(args[0]==='delete')rows.set(args[2],{...rows.get(args[2]),deletedDate:'fixture'});
      child.stdout.end(output);child.stderr.end();child.emit('close',0);
    }));
    return child;
  };
  const make=()=>new DirectVaultwarden(dir,{info,run,now:()=>now,
    download:async root=>{await fs.writeFile(path.join(root,info.asset),bytes);},
    extract:async(archive,dest)=>{
      assert.equal(await validArchive(archive,info),true);
      await fs.mkdir(dest);const file=path.join(dest,'bw');await fs.writeFile(file,'fixture');return file;
    }});
  const vault=make();
  t.after(async()=>{vault.close();await fs.rm(dir,{recursive:true,force:true});});
  return {vault,dir,info,calls,rows,id,advance:()=>{now+=3700;},make};
}
test('direct Vaultwarden validates HTTPS origin, email, password and TOTP',()=>{
  assert.equal(serverAddress('https://vault.example.test:8443/'),'https://vault.example.test:8443');
  for(const value of ['http://vault.test','https://user:pass@vault.test','https://vault.test/api','https://vault.test/?q=x','file:///tmp/x'])
    assert.throws(()=>serverAddress(value),/HTTPS/);
  const input={server:'https://vault.example.test',email:'alice@example.test',password:'fixture-master-password'};
  assert.equal(loginInput({...input,code:'123456'}).code,'123456');
  for(const patch of [{email:'--help'},{email:'alice\n@example.test'},{password:''},{code:'bad'}])assert.throws(()=>loginInput({...input,...patch}));
  const env=cleanEnvironment({BW_SESSION:'fixture',SHIROTERM_VAULT_PASSWORD:'fixture-master',BITWARDENCLI_APPDATA_DIR:'fixture-dir',
    NODE_OPTIONS:'--require malicious',NODE_TLS_REJECT_UNAUTHORIZED:'0',BW_CLIENTSECRET:'bad',HTTP_PROXY:'bad'});
  assert.equal(env.NODE_TLS_REJECT_UNAUTHORIZED,'1');
  for(const key of ['NODE_OPTIONS','BW_CLIENTSECRET','HTTP_PROXY'])assert.equal(env[key],undefined);
  assert.equal(env.BW_SESSION,'fixture');
});
test('direct Vaultwarden is off by default, isolated, local-only, and session-scoped',async t=>{
  const f=await fixture(t),v=f.vault;
  assert.equal((await v.status()).enabled,false);
  await assert.rejects(v.install(),/Enable direct/);
  await assert.rejects(v.login({}),/Enable direct/);
  await assert.rejects(v.action('other','items'),/Enable direct/);
  assert.equal(f.calls.length,0);
  await v.setEnabled(true);await v.install();
  assert.equal((await v.status()).installed,true);
  const account={server:'https://vault.fixture.test',email:'alice@example.test',password:'fixture-master-password',code:'123456'};
  await v.login(account);
  const status=await v.status();assert.equal(status.connected,true);assert.equal(status.server,account.server);
  assert.equal(status.account,account.email);assert.ok(status.sessionId);
  assert.equal(f.calls.find(c=>c.args[0]==='config').args[2],account.server);
  const login=f.calls.find(c=>c.args[0]==='login');
  assert.ok(!login.args.includes(account.password));assert.equal(login.options.env.SHIROTERM_VAULT_PASSWORD,account.password);
  for(const call of f.calls)assert.ok(!call.args.includes('A'.repeat(43)+'='));
  const list=await v.action(status.sessionId,'items');
  assert.equal(list.items.length,1);assert.ok(!JSON.stringify(list).includes('fixture-item-secret'));
  assert.ok(!JSON.stringify(status).includes(account.password));
  await assert.rejects(v.action('stale-session','delete',{itemId:f.id}),/session|locked|changed/);
  await assert.rejects(v.login({...account,email:'other@example.test'}),/Lock the current/);
  const created=await v.action(status.sessionId,'create',{name:'new login',username:'demo',password:'fixture-new'});
  const edited=await v.action(status.sessionId,'update',{itemId:created.id,name:'renamed',username:'demo',expectedRevision:created.revisionDate});
  assert.equal(f.rows.get(created.id).login.password,'fixture-new');
  await v.action(status.sessionId,'delete',{itemId:created.id,expectedRevision:edited.revisionDate});
  assert.ok(f.rows.get(created.id).deletedDate);
  const pref=await fs.readFile(v.preference,'utf8');
  assert.deepEqual(JSON.parse(pref),{enabled:true});
  await v.lock();assert.equal((await v.status()).connected,false);
  assert.equal((await fs.readdir(v.root)).filter(n=>n.startsWith('session-')).length,0);
  await v.login({...account,email:'other@example.test'});
  const newState=await v.status();assert.notEqual(newState.sessionId,status.sessionId);
  assert.notEqual(f.calls.filter(c=>c.args[0]==='login')[0].options.env.BITWARDENCLI_APPDATA_DIR,
    f.calls.filter(c=>c.args[0]==='login')[1].options.env.BITWARDENCLI_APPDATA_DIR);
  f.advance();
  await assert.rejects(v.action(newState.sessionId,'items'),/locked/);
  assert.equal((await v.status()).connected,false);
  await v.setEnabled(false);
  assert.equal((await v.status()).enabled,false);
  assert.deepEqual(JSON.parse(await fs.readFile(v.preference,'utf8')),{enabled:false});
});
test('CLI download verifies pinned size, hash, and redirect destinations',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shiro-vw-download-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const data=Buffer.from('pinned fake archive'),info={...build('win32','x64'),size:data.length,sha256:crypto.createHash('sha256').update(data).digest('hex')};
  const result=await downloadArchive(dir,{info,fetcher:async()=>new Response(data)});
  assert.equal(await validArchive(result,info),true);
  await fs.rm(result);
  await assert.rejects(downloadArchive(dir,{info,fetcher:async()=>new Response('wrong')}),/integrity/);
  await assert.rejects(downloadArchive(dir,{info,fetcher:async()=>new Response(null,{status:302,headers:{location:'https://other.invalid/file'}})}),/destination/);
  assert.deepEqual(await fs.readdir(dir),[]);
});
