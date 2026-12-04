'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {execFile,spawn}=require('node:child_process');
const {promisify}=require('node:util');
const {once}=require('node:events');
const crypto=require('node:crypto');
const run=promisify(execFile);
const {startWindowsHelper}=require('../electron/updater.cjs');
const windows=process.platform==='win32';
const windowsRoot=process.env.SystemRoot||'C:\\Windows';
const program=windows?'ShiroTerm.exe':'ShiroTerm';

async function fixtureBinary(root){
  if(!windows){
    const file=path.join(root,program);
    await fs.writeFile(file,`#!/bin/sh
if [ "$#" -lt 2 ] || [ "$1" != --shiro-update-health ]; then exit 0; fi
if [ "$SHIRO_TEST_MIGRATION" = fail ]; then
  printf 'Failed migration' > "$SHIRO_UPDATE_PROFILE/profiles-v2.json"
  exit 2
fi
printf '%s' "$2" > "$SHIRO_UPDATE_STATE/$2.ready"
sleep 2
`,{mode:0o700});
    return file;
  }
  const compiler=path.join(windowsRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  await fs.access(compiler);
  const source=path.join(root,'TestApplication.cs');
  const file=path.join(root,program);
  await fs.writeFile(source,`using System;
using System.IO;
using System.Threading;
class TestApplication {
  static int Main(string[] args) {
    if (args.Length < 2 || args[0] != "--shiro-update-health") return 0;
    if (Environment.GetEnvironmentVariable("SHIRO_TEST_MIGRATION") == "fail") {
      File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("SHIRO_UPDATE_PROFILE"),
        "profiles-v2.json"), "Failed migration");
      return 2;
    }
    File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("SHIRO_UPDATE_STATE"),
      args[1] + ".ready"), args[1]);
    Thread.Sleep(1500);
    return 0;
  }
}`);
  await run(compiler,['/nologo','/target:winexe','/out:'+file,source],{windowsHide:true,timeout:10000});
  return file;
}

for(const outcome of ['installed','rolled-back']){
  test('portable handoff '+outcome+' preserves the desktop profile',{timeout:25000},async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'shiro handoff '));
    t.after(async()=>{
      await new Promise(resolve=>setTimeout(resolve,2000));
      await fs.rm(root,{force:true,recursive:true});
    });
    const binary=await fixtureBinary(root);
    const install=path.join(root,'app');
    const next=path.join(root,'incoming');
    const previous=path.join(root,'previous');
    const profile=path.join(root,'profile');
    const state=path.join(profile,'desktop-updates');
    await Promise.all([fs.mkdir(install),fs.mkdir(next),fs.mkdir(state,{recursive:true})]);
    for(const dir of [install,next])await fs.copyFile(binary,path.join(dir,program));
    await fs.writeFile(path.join(install,'version'),'old');
    await fs.writeFile(path.join(next,'version'),'new');
    if(windows)await fs.writeFile(path.join(install,'unins000.dat'),'Installer registration fixture');
    const profileFile=path.join(profile,'profiles-v2.json');
    await fs.writeFile(profileFile,'Existing profile fixture');
    await fs.writeFile(path.join(profile,'server-device-session.bin'),'Existing encrypted session fixture');
    const nonce=crypto.randomBytes(16).toString('hex');
    const old=spawn(process.execPath,['-e','setTimeout(()=>{},250)'],{stdio:'ignore',windowsHide:true});
    t.after(()=>{if(old.exitCode===null)old.kill();});
    await once(old,'exit');
    const executable=windows?path.join(windowsRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'):'/bin/sh';
    const helper=path.resolve(__dirname,'../electron',windows?'update-install.ps1':'update-install.sh');
    const args=windows?['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',helper]:[helper];
    const env={...process.env,SHIRO_UPDATE_INSTALL:install,SHIRO_UPDATE_INCOMING:next,
      SHIRO_UPDATE_PREVIOUS:previous,SHIRO_UPDATE_EXE:program,SHIRO_UPDATE_NONCE:nonce,
      SHIRO_UPDATE_STATE:state,SHIRO_UPDATE_PROFILE:profile,SHIRO_UPDATE_PID:String(old.pid),
      SHIRO_TEST_MIGRATION:outcome==='rolled-back'?'fail':'pass'};
    if(windows){
      // Exercise the real child lifecycle: a launcher exits immediately after
      // the helper handshake, just as the Electron main process does.
      const launcherSource=path.join(root,'launcher.cjs');
      await fs.writeFile(launcherSource,`const {startWindowsHelper}=require(${JSON.stringify(path.resolve(__dirname,'../electron/updater.cjs'))});
const env={...process.env,SHIRO_UPDATE_PID:String(process.pid)};
startWindowsHelper(${JSON.stringify(executable)},${JSON.stringify(args)},{
cwd:${JSON.stringify(root)},env,state:${JSON.stringify(state)},nonce:${JSON.stringify(nonce)},timeout:10000
}).then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});`);
      await run(process.execPath,[launcherSource],{env,timeout:15000,windowsHide:true});
      assert.equal(await fs.readFile(path.join(state,nonce+'.started'),'utf8'),nonce);
      assert.equal(await fs.readFile(path.join(state,nonce+'.commit'),'utf8'),nonce);
      const deadline=Date.now()+15000;
      while(Date.now()<deadline){
        if(await fs.stat(path.join(state,nonce+'.result')).catch(()=>null))break;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      const log=await fs.readFile(path.join(state,nonce+'.log'),'utf8');
      assert.match(log,/Update helper ready/);
      assert.ok(await fs.stat(path.join(state,nonce+'.result')).catch(()=>null),'Helper did not finish: '+log);
    }else{
      try{await run(executable,args,{env,timeout:15000,windowsHide:true});assert.equal(outcome,'installed');}
      catch(error){if(outcome==='installed'||error.code!==1)throw error;}
    }
    assert.equal(await fs.readFile(path.join(state,nonce+'.result'),'utf8'),outcome);
    assert.equal(await fs.readFile(path.join(install,'version'),'utf8'),outcome==='installed'?'new':'old');
    if(windows)assert.equal(await fs.readFile(path.join(install,'unins000.dat'),'utf8'),'Installer registration fixture');
    assert.equal(await fs.readFile(profileFile,'utf8'),'Existing profile fixture');
    assert.equal(await fs.readFile(path.join(profile,'server-device-session.bin'),'utf8'),
      'Existing encrypted session fixture');
    assert.equal(await fs.readFile(path.join(state,nonce+'.profile-backup','profiles-v2.json'),'utf8'),
      'Existing profile fixture');
  });
}

test('failed helper startup does not approve installation',{skip:!windows},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shiro failed helper '));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const nonce=crypto.randomBytes(16).toString('hex');
  const script=path.join(root,'failed.ps1');await fs.writeFile(script,"Write-Error 'fixture startup failure'; exit 7");
  const powershell=path.join(windowsRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  await assert.rejects(startWindowsHelper(powershell,['-File',script],{cwd:root,env:process.env,state:root,nonce,timeout:3000}),/stopped before becoming ready|did not become ready/);
  assert.equal(await fs.stat(path.join(root,nonce+'.commit')).catch(()=>null),null);
  assert.ok(await fs.stat(path.join(root,nonce+'.log')));
});
