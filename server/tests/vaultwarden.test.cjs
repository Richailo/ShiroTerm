'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {Vaultwarden}=require('../lib/vaultwarden.cjs');

function fixture(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shiroterm-vault-test-'));
  let now=1000;const calls=[],items=new Map();
  const personal={id:'11111111-1111-1111-1111-111111111111',name:'SSH login',type:1,organizationId:null,
    revisionDate:'2026-11-15T10:00:00Z',notes:'Keep this note',login:{username:'demo',password:'private-vault-password',uris:[{uri:'ssh://192.0.2.10'}]}};
  const organization={...personal,id:'22222222-2222-2222-2222-222222222222',organizationId:'org'};
  items.set(personal.id,personal);items.set(organization.id,organization);
  const run=(binary,args,options)=>{
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();
    child.kill=()=>{};let input='';child.stdin.on('data',c=>{input+=c;});
    child.stdin.on('finish',()=>queueMicrotask(()=>{
      const call={binary,args,options,input};calls.push(call);
      let result='';
      if(args[0]==='login')result=crypto.randomBytes(32).toString('base64');
      if(args[0]==='list')result=JSON.stringify([...items.values(),{type:3,name:'Card'}]);
      if(args[0]==='get')result=JSON.stringify(items.get(args[2]));
      if(args[0]==='delete'){
        const row=items.get(args[2]);items.set(args[2],{...row,deletedDate:'2026-11-15T12:00:00Z'});
      }
      if(args[0]==='edit'||args[0]==='create'){
        const value=JSON.parse(Buffer.from(input.trim(),'base64').toString('utf8'));
        value.id=args[0]==='edit'?args[2]:crypto.randomUUID();value.revisionDate='2026-11-15T11:00:00Z';
        items.set(value.id,value);result=JSON.stringify(value);
      }
      child.stdout.end(result);child.stderr.end();child.emit('close',0);
    }));
    return child;
  };
  const vault=new Vaultwarden({vaultUrl:'https://vault.example.test',dataDir:dir,bwPath:'fixture-bw',vaultMinutes:60},{run,now:()=>now});
  return {vault,dir,calls,items,personal,organization,advance:seconds=>{now+=seconds;},close(){vault.close();fs.rmSync(dir,{recursive:true,force:true});}};
}

test('Vaultwarden isolates accounts and passes master passwords and session keys outside argv',async()=>{
  const f=fixture();
  try{
    await f.vault.connect('alice',{email:'alice@example.test',password:'private-master-password'});
    await f.vault.connect('bobby',{email:'bob@example.test',password:'other-master-password'});
    assert.equal(f.vault.status('alice').connected,true);
    assert.equal(f.vault.status('bobby').account,'bob@example.test');
    assert.equal(f.vault.status('alice').itemCount,2);
    const logins=f.calls.filter(c=>c.args[0]==='login');
    assert.notEqual(logins[0].options.env.BITWARDENCLI_APPDATA_DIR,logins[1].options.env.BITWARDENCLI_APPDATA_DIR);
    for(const call of f.calls){
      assert.equal(call.options.shell,false);
      assert.ok(!call.args.join(' ').includes('private-master-password'));
      assert.ok(!call.args.join(' ').includes(f.vault.sessions.get('alice').key));
    }
    const list=await f.vault.items('alice');
    assert.equal(list.items[0].password,undefined);assert.equal(list.items[1].organization,true);
    assert.equal((await f.vault.password('alice',f.personal.id)).password,'private-vault-password');
    await f.vault.disconnect('alice');assert.equal(f.vault.status('alice').connected,false);
    await assert.rejects(f.vault.password('alice',f.personal.id),/Unlock Vaultwarden/);
    assert.equal(f.vault.status('bobby').connected,true);
    f.advance(3601);assert.equal(f.vault.status('bobby').connected,false);
  }finally{f.close();}
});

test('Vaultwarden writes use stdin, preserve metadata and reject stale or organization changes',async()=>{
  const f=fixture();
  try{
    await f.vault.connect('alice',{email:'alice@example.test',password:'private-master-password'});
    const input={itemId:f.personal.id,name:'Updated login',username:'root',password:'new-private-password',expectedRevision:f.personal.revisionDate};
    await assert.rejects(f.vault.write('alice',{...input,expectedRevision:'stale'},true),/changed/);
    await assert.rejects(f.vault.write('alice',{...input,itemId:f.organization.id},true),/personal login/);
    await f.vault.write('alice',input,true);
    assert.equal(f.items.get(f.personal.id).notes,'Keep this note');
    assert.equal(f.items.get(f.personal.id).login.uris[0].uri,'ssh://192.0.2.10');
    const edit=f.calls.find(c=>c.args[0]==='edit');
    assert.ok(!edit.args.join(' ').includes('new-private-password'));
    assert.equal(JSON.parse(Buffer.from(edit.input.trim(),'base64').toString('utf8')).login.password,'new-private-password');
    const created=await f.vault.write('alice',{name:'New login',username:'demo',password:'fixture-new-password'});
    assert.match(created.id,/^[a-f0-9-]{36}$/);
    await assert.rejects(f.vault.password('alice','../../private'),/Invalid Vaultwarden/);
  }finally{f.close();}
});

test('Vaultwarden metadata-only edit, username matching, protected items and trash are guarded',async()=>{
  const f=fixture();
  try{
    await f.vault.connect('alice',{email:'alice@example.test',password:'fixture-master'});
    const item=f.personal;
    const updated=await f.vault.write('alice',{itemId:item.id,name:'Renamed',username:'demo',expectedRevision:item.revisionDate},true);
    assert.equal(f.items.get(item.id).login.password,item.login.password);
    await assert.rejects(f.vault.password('alice',item.id,'other-user'),/username does not match/);
    assert.equal((await f.vault.password('alice',item.id,'demo')).password,item.login.password);
    f.items.set(item.id,{...f.items.get(item.id),reprompt:1});
    await assert.rejects(f.vault.password('alice',item.id,'demo'),/master-password confirmation/);
    await assert.rejects(f.vault.write('alice',{itemId:item.id,name:'x',username:'demo',expectedRevision:updated.revisionDate},true),/master-password confirmation/);
    await assert.rejects(f.vault.remove('alice',{itemId:item.id,expectedRevision:updated.revisionDate}),/master-password confirmation/);
    f.items.set(item.id,{...f.items.get(item.id),reprompt:0});
    await assert.rejects(f.vault.remove('alice',{itemId:f.organization.id,expectedRevision:f.organization.revisionDate}),/Only personal/);
    await assert.rejects(f.vault.remove('alice',{itemId:item.id,expectedRevision:'stale'}),/changed/);
    assert.equal(f.calls.filter(c=>c.args[0]==='delete').length,0);
    assert.equal((await f.vault.remove('alice',{itemId:item.id,expectedRevision:updated.revisionDate})).deleted,true);
    const deletion=f.calls.find(c=>c.args[0]==='delete');
    assert.deepEqual(deletion.args,['delete','item',item.id,'--nointeraction']);
    assert.ok(!(await f.vault.items('alice')).items.some(i=>i.id===item.id));
    await assert.rejects(f.vault.password('alice',item.id),/not found/);
  }finally{f.close();}
});

test('authenticated desktop Vaultwarden management routes expose metadata, enforce username, and soft-delete',async()=>{
  const fake=fixture();
  const {fixture:serverFixture,login,ADMIN_PASSWORD}=require('./helpers.cjs');
  const f=await serverFixture({service:{vaultFactory:()=>fake.vault}});
  try{
    const browser=await login(f);
    const credentials={email:'fixture@example.test',password:'fixture-master'};
    const rejected=await f.request('/console/api/vault/connect',{headers:browser.headers,
      body:{...credentials,server:'https://unapproved.example.test'}});
    assert.equal(rejected.status,400);
    assert.equal(fake.calls.length,0);
    assert.equal((await f.request('/console/api/vault/connect',{headers:browser.headers,body:credentials})).status,200);
    const desktop=await f.request('/v1/auth/login',{body:{username:'admin',password:ADMIN_PASSWORD}});
    assert.equal(desktop.status,200);
    const headers={Authorization:'Bearer '+desktop.body.token};
    const request=(route,body)=>f.request(route,{headers,...(body===undefined?{}:{body})});
    assert.equal((await request('/v1/capabilities')).body.vaultManagement,1);
    assert.equal((await f.request('/v1/vault/items')).status,401);
    const items=await request('/v1/vault/items');
    assert.equal(items.status,200);
    assert.equal(items.body.items.find(i=>i.id===fake.personal.id).username,'demo');
    assert.ok(!JSON.stringify(items.body).includes('private-vault-password'));
    assert.equal((await request('/v1/vault/password',{itemId:fake.personal.id,expectedUsername:'wrong'})).status,409);
    const secret=await request('/v1/vault/password',{itemId:fake.personal.id,expectedUsername:'demo'});
    assert.equal(secret.status,200);
    assert.equal(secret.headers['cache-control'],'no-store');
    assert.equal(secret.body.password,'private-vault-password');
    const created=await request('/v1/vault/item/create',{name:'fixture API',username:'demo',password:'fixture-api-only'});
    assert.equal(created.status,201);
    assert.ok(!JSON.stringify(created.body).includes('fixture-api-only'));
    const edit=await request('/v1/vault/item/update',{itemId:created.body.id,name:'renamed fixture',username:'demo',expectedRevision:created.body.revisionDate});
    assert.equal(edit.status,200);
    assert.equal(fake.items.get(created.body.id).login.password,'fixture-api-only');
    assert.equal((await request('/v1/vault/item/delete',{itemId:created.body.id,expectedRevision:'stale'})).status,409);
    assert.equal((await request('/v1/vault/item/delete',{itemId:created.body.id,expectedRevision:edit.body.revisionDate})).status,200);
    assert.ok(fake.items.get(created.body.id).deletedDate);
    assert.equal((await request('/v1/vault/disconnect',{})).status,200);
    assert.equal((await request('/v1/vault/items')).status,423);
  }finally{await f.close();fake.close();}
});

test('desktop login authenticates, validates allowed HTTPS address before CLI and supports TOTP',async()=>{
  const fake=fixture();
  const {fixture:serverFixture,login,ADMIN_PASSWORD}=require('./helpers.cjs');
  const f=await serverFixture({service:{vaultFactory:()=>fake.vault}});
  const input={server:'https://vault.example.test/',email:'fixture@example.test',password:'fixture-master',code:'123456'};
  try{
    assert.equal((await f.request('/v1/vault/connect',{body:input})).status,401);
    const browser=await login(f);
    assert.equal((await f.request('/v1/vault/connect',{headers:{Cookie:browser.cookie},body:input})).status,403);
    const desktop=await f.request('/v1/auth/login',{body:{username:'admin',password:ADMIN_PASSWORD}});
    const headers={Authorization:'Bearer '+desktop.body.token};
    assert.equal((await f.request('/v1/capabilities',{headers})).body.vaultConnect,1);
    for(const server of ['http://vault.example.test','https://other.example.test','https://vault.example.test/path','https://user:pass@vault.example.test']){
      assert.equal((await f.request('/v1/vault/connect',{headers,body:{...input,server}})).status,400);
    }
    assert.equal(fake.calls.length,0);
    const result=await f.request('/v1/vault/connect',{headers,body:input});
    assert.equal(result.status,200);assert.equal(result.body.connected,true);
    assert.equal(result.body.server,'https://vault.example.test');
    assert.equal(result.headers['cache-control'],'no-store');
    assert.ok(!JSON.stringify(result.body).includes(input.password));
    const call=fake.calls.find(c=>c.args[0]==='login');
    assert.ok(call.args.includes('--passwordenv'));assert.ok(call.args.includes('--method'));
    assert.ok(!call.args.includes(input.password));
  }finally{await f.close();fake.close();}
});
