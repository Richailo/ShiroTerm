'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {secureAutoFill}=require('../electron/winbox-autofill.cjs');
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shiro-autofill-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const helperPath=path.join(dir,'helper.exe');await fs.writeFile(helperPath,'fixture');
  return {helperPath};
}
const candidate={executable:'C:\\WinBox\\WinBox.exe'};
const opened={launched:true,prefilled:true,pid:1234,target:'192.0.2.1',username:'fixture'};
test('secure autofill never sends a secret before readiness and sends it only on a pipe',async t=>{
  const {helperPath}=await fixture(t);let reads=0,packet;
  const secret='fixture-only-autofill-password';
  const outcome=await secureAutoFill(candidate,opened,{helperPath,platform:'win32',startedAt:Date.now(),
    verifyPublisher:async()=>true,passwordForHost:()=>{reads++;return secret;},run:(file,args,options)=>{
      assert.equal(reads,0);assert.equal(file,helperPath);
      assert.ok(!JSON.stringify({args,options}).includes(secret));
      const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();
      child.kill=()=>{};child.stdin.on('data',bytes=>{packet=Buffer.from(bytes);});
      child.stdin.on('end',()=>{child.stdout.write('SUBMITTED\r\n');child.emit('close',0);});
      setImmediate(()=>{assert.equal(reads,0);child.stdout.write('READY\r\n');});
      return child;
    }});
  assert.equal(outcome,'submitted');assert.equal(reads,1);
  assert.equal(packet.readUInt32LE(0),Buffer.byteLength(secret));assert.equal(packet.subarray(4).toString(),secret);
});
test('unverified publisher or unrecognized window does not access the password',async t=>{
  const {helperPath}=await fixture(t);let reads=0;
  const base={helperPath,platform:'win32',startedAt:Date.now(),passwordForHost:()=>{reads++;throw Error('not allowed');}};
  assert.equal(await secureAutoFill(candidate,opened,{...base,verifyPublisher:async()=>false,
    run:()=>{throw Error('must not launch');}}),'unverified');
  assert.equal(await secureAutoFill(candidate,opened,{...base,verifyPublisher:async()=>true,run:()=>{
    const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.kill=()=>{};
    setImmediate(()=>child.emit('close',4));return child;
  }}),'unsupported');
  assert.equal(reads,0);
});

test('specific refusal does not access the password',async t=>{
  const {helperPath}=await fixture(t);let reason='',reads=0;
  const result=await secureAutoFill(candidate,opened,{helperPath,platform:'win32',startedAt:Date.now(),
    verifyPublisher:async()=>true,onReason:value=>{reason=value;},passwordForHost:()=>{reads++;throw Error('forbidden');},run:()=>{
      const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.kill=()=>{};
      setImmediate(()=>{child.stdout.write('REFUSED remember-password-enabled\r\n');child.emit('close',4);});return child;
    }});
  assert.equal(result,'unsupported');assert.equal(reason,'remember-password-enabled');assert.equal(reads,0);
});

test('saved WinBox profiles never trigger a secret handoff when identity or saved-list protection differs',async t=>{
  const {helperPath}=await fixture(t);let reads=0;
  for(const refusal of ['connection-identity-mismatch','unexpected-password-field','multiple-login-forms','remember-password-enabled']){
    let reason='',verified=0,writes=0;
    const result=await secureAutoFill(candidate,opened,{helperPath,platform:'win32',startedAt:Date.now(),
      verifiedBeforeLaunch:true,verifyPublisher:async()=>{verified++;return true;},
      onReason:value=>{reason=value;},passwordForHost:()=>{reads++;throw Error('forbidden');},run:()=>{
        const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.kill=()=>{};
        child.stdin.on('data',()=>{writes++;});
        setImmediate(()=>{child.stdout.write('REFUSED '+refusal+'\r\n');child.emit('close',4);});return child;
      }});
    assert.equal(result,'unsupported');assert.equal(reason,refusal);assert.equal(writes,0);assert.equal(verified,0);
  }
  assert.equal(reads,0);
});
test('no ShiroTerm password never submits a saved WinBox password implicitly',async t=>{
  const {helperPath}=await fixture(t);let reads=0,writes=0,reason='';
  const result=await secureAutoFill(candidate,opened,{helperPath,platform:'win32',startedAt:Date.now(),
    verifiedBeforeLaunch:true,verifyPublisher:async()=>true,onReason:value=>{reason=value;},
    passwordForHost:()=>{reads++;return '';},run:()=>{
      const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.kill=()=>{};
      child.stdin.on('data',()=>{writes++;});setImmediate(()=>child.stdout.write('READY\r\n'));return child;
    }});
  assert.equal(result,'unsupported');assert.equal(reason,'no-saved-password');assert.equal(reads,1);assert.equal(writes,0);
});
