'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {SyncClient}=require('../electron/sync.cjs');

function fixture(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shiro-vault-optin-'));
  const client=new SyncClient({dir}),calls=[];
  Object.assign(client,{token:'fixture-token',user:'alice',endpoint:'https://fixture.example.test'});
  let capabilities={vaultManagement:1};
  client.request=async(method,route,payload)=>{
    calls.push({method,route,payload});
    if(route==='/v1/capabilities')return capabilities;
    if(route==='/v1/vault/password')return {password:'fixture-only'};
    if(route==='/v1/vault/status')return {configured:true,connected:true,account:'fixture@example.test'};
    return {ok:true,items:[]};
  };
  return {dir,client,calls,setCapabilities:value=>{capabilities=value;},close:()=>fs.rmSync(dir,{recursive:true,force:true})};
}
test('Vaultwarden is disabled by default and every disabled operation stays offline',async()=>{
  const f=fixture();
  try{
    assert.equal(f.client.vaultEnabled(),false);
    assert.equal((await f.client.vaultStatus()).enabled,false);
    for(const action of [
      ()=>f.client.vaultSync(),()=>f.client.vaultItems(),()=>f.client.vaultDisconnect(),
      ()=>f.client.vaultPassword('fixture','alice'),()=>f.client.vaultCreateItem({}),
      ()=>f.client.vaultUpdateItem({}),()=>f.client.vaultDeleteItem({})
    ])await assert.rejects(action,/Enable Vaultwarden integration/);
    assert.equal(f.calls.length,0);
    f.setCapabilities({syncProtocol:5});
    await assert.rejects(f.client.setVaultEnabled(true),/Upgrade/);
    assert.equal(f.client.vaultEnabled(),false);
  }finally{f.close();}
});
test('Opt-in is local and scoped to the paired server and account; off does not contact the server',async()=>{
  const f=fixture();
  try{
    assert.equal(await f.client.setVaultEnabled(true),true);
    assert.equal((await f.client.vaultStatus()).connected,true);
    const fresh=new SyncClient({dir:f.dir});
    Object.assign(fresh,{token:'another-token',user:'alice',endpoint:f.client.endpoint});
    assert.equal(fresh.vaultEnabled(),true);
    fresh.user='bob';assert.equal(fresh.vaultEnabled(),false);
    fresh.user='alice';fresh.endpoint='https://other.example.test';assert.equal(fresh.vaultEnabled(),false);
    fresh.endpoint=f.client.endpoint;fresh.token='';assert.equal(fresh.vaultEnabled(),false);
    await f.client.vaultPassword('fixture-id','fixture-user');
    assert.deepEqual(f.calls.at(-1),{method:'POST',route:'/v1/vault/password',payload:{itemId:'fixture-id',expectedUsername:'fixture-user'}});
    f.setCapabilities({syncProtocol:5});
    await assert.rejects(f.client.vaultPassword('fixture-id','fixture-user'),/Upgrade/);
    assert.equal(f.calls.at(-1).route,'/v1/capabilities');
    const before=f.calls.length;
    assert.equal(await f.client.setVaultEnabled(false),false);
    assert.equal(f.calls.length,before);
    assert.equal((await f.client.vaultStatus()).enabled,false);
    assert.equal(f.calls.length,before);
  }finally{f.close();}
});
test('A pending operation prevents concurrent opt-out and discards results after an account switch',async()=>{
  const f=fixture();
  try{
    await f.client.setVaultEnabled(true);
    let resolve;
    f.client.request=()=>new Promise(r=>{resolve=r;});
    const pending=f.client.vaultItems();
    await assert.rejects(f.client.setVaultEnabled(false),/in progress/);
    f.client.user='other';
    resolve({items:[{name:'fixture'}]});
    await assert.rejects(pending,/account changed/);
    assert.equal(f.client.vaultEnabled(),false);
  }finally{f.close();}
});

test('Desktop login checks opt-in and server capability before sending secrets; never persists them',async()=>{
  const f=fixture();
  const input={server:'https://vault.example.test/',email:'fixture@example.test',password:'fixture-master',code:'123456'};
  try{
    await assert.rejects(f.client.vaultConnect(input),/Enable Vaultwarden integration/);
    assert.equal(f.calls.length,0);
    await f.client.setVaultEnabled(true);
    await assert.rejects(f.client.vaultConnect(input),/Upgrade/);
    assert.ok(!f.calls.some(c=>c.route==='/v1/vault/connect'));
    f.setCapabilities({vaultManagement:1,vaultConnect:1});
    await f.client.vaultConnect(input);
    assert.deepEqual(f.calls.at(-1),{method:'POST',route:'/v1/vault/connect',payload:{...input,server:'https://vault.example.test'}});
    for(const name of fs.readdirSync(f.dir))assert.ok(!fs.readFileSync(path.join(f.dir,name),'utf8').includes(input.password));
    await assert.rejects(f.client.vaultConnect({...input,server:'http://vault.example.test'}),/HTTPS/);
    await assert.rejects(f.client.vaultConnect({...input,code:'not-a-code'}),/authenticator/);
    const request=f.client.request;
    f.client.request=async(...args)=>{const result=await request(...args);if(args[1]==='/v1/capabilities')f.client.user='other';return result;};
    const count=f.calls.filter(c=>c.route==='/v1/vault/connect').length;
    await assert.rejects(f.client.vaultConnect(input),/account changed/);
    assert.equal(f.calls.filter(c=>c.route==='/v1/vault/connect').length,count);
  }finally{f.close();}
});
