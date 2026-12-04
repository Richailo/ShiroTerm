#!/usr/bin/env node
'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {setTimeout:delay}=require('node:timers/promises');
const {checkRelease,compareVersions,downloadPackage,parseVersion}=require('./lib/releases.cjs');
const {extractUpdate,isChild}=require('./lib/update-archive.cjs');
const {nativeAdapter}=require('./lib/native-update.cjs');
const exec=promisify(execFile);
const digest=/^ghcr\.io\/richailo\/shiroterm-server@sha256:[0-9a-f]{64}$/;
const unit=/^[a-zA-Z0-9][a-zA-Z0-9_.@-]{0,80}\.service$/;
const healthScript="fetch('http://127.0.0.1:8080/healthz',{signal:AbortSignal.timeout(3000)}).then(async r=>{if(!r.ok)throw Error();console.log(JSON.stringify(await r.json()))}).catch(()=>process.exit(1))";

async function writeAtomic(file,value,mode=0o600){
  const temp=file+'.'+crypto.randomUUID()+'.tmp';
  try{
    await fs.writeFile(temp,value,{mode,flag:'wx'});
    await fs.chmod(temp,mode); // systemd's restrictive umask must not hide public status from the web service.
    await fs.rename(temp,file);
  }finally{await fs.rm(temp,{force:true});}
}
async function localDir(value){
  if(typeof value!=='string'||!path.isAbsolute(value)||value===path.parse(value).root)
    throw Error('A dedicated absolute directory is required.');
  return fs.realpath(value);
}
async function trusted(file){
  const stat=await fs.lstat(file);
  if(stat.uid!==0||(stat.mode&0o022)||stat.isSymbolicLink())
    throw Error('Updater configuration must be root-owned and non-writable by other accounts.');
}
async function consume(inbox){
  const file=path.join(inbox,'request.json');
  let handle;
  try{
    const flags=require('node:fs').constants;
    handle=await fs.open(file,flags.O_RDONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK);
  }catch(error){
    if(error.code==='ENOENT')return null;
    await fs.unlink(file).catch(()=>{});
    throw Error('Invalid update request file.');
  }
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.size>4096)throw Error('Invalid update request file.');
    const request=JSON.parse(await handle.readFile('utf8'));
    if(!['check','install'].includes(request.command)||!/^[a-z][a-z0-9_.-]{2,47}$/.test(request.user)||
      !Number.isSafeInteger(request.created)||Math.abs(Date.now()-request.created)>15*60*1000)
      throw Error('Invalid or expired update request.');
    if(request.command==='install')parseVersion(request.release);
    return request;
  }finally{
    await handle.close();
    await fs.unlink(file).catch(()=>{});
  }
}
async function retryHealth(read,expected,protocol){
  for(let i=0;i<30;i++){
    try{
      const state=await read();
      if(state.status==='ok'&&state.version===expected&&(!protocol||state.syncProtocol===protocol))return;
    }catch{}
    await delay(2000);
  }
  throw Error('The updated service did not pass its version and protocol health check.');
}
async function dockerAdapter(config){
  const directory=await localDir(config.composeDir);
  const file=path.join(directory,'compose.yml');
  const updatesFile=path.join(directory,'compose.updates.yml');
  const envFile=path.join(directory,'.env');
  await trusted(directory);await trusted(file);await trusted(updatesFile);await trusted(envFile);
  const run=(args,timeout=90000)=>exec('/usr/bin/docker',args,{cwd:directory,timeout});
  const compose=(...args)=>run(['compose','--project-directory',directory,'-f',file,'-f',updatesFile,...args],600000);
  const read=async()=>JSON.parse((await compose('exec','-T','server','node','-e',healthScript)).stdout);
  return {
    target:process.arch==='x64'?'linux-amd64-docker':'linux-arm64-docker',
    read,
    async install(artifact,work,manifest,current){
      const {image}=JSON.parse(await fs.readFile(artifact,'utf8'));
      if(!digest.test(image))throw Error('Invalid signed Docker image digest.');
      await run(['pull',image],600000);
      const oldEnv=await fs.readFile(envFile,'utf8');
      const nextEnv=oldEnv.split(/\r?\n/).filter(line=>!/^\s*(?:export\s+)?SHIROTERM_IMAGE\s*=/.test(line))
        .join('\n').trimEnd()+'\nSHIROTERM_IMAGE='+image+'\n';
      const id=(await compose('ps','-q','server')).stdout.trim();
      if(!/^[a-f0-9]{12,64}$/.test(id))throw Error('Could not identify the running sync container.');
      const oldImage=(await run(['inspect','--format','{{.Image}}',id])).stdout.trim();
      if(!/^sha256:[a-f0-9]{64}$/.test(oldImage))throw Error('Could not identify the previous container image.');
      const rollbackTag='shiroterm-local-rollback:'+crypto.randomBytes(8).toString('hex');
      await run(['tag',oldImage,rollbackTag]);
      await writeAtomic(path.join(work,'previous.env'),oldEnv);
      const backup=path.join(work,'data');
      await fs.mkdir(backup,{mode:0o700});
      let stopped=false,backedUp=false,touched=false;
      try{
        await compose('stop','https');
        await compose('stop','server');stopped=true;
        await run(['cp','-a',id+':/data/.',backup],600000);
        backedUp=true;
        await writeAtomic(envFile,nextEnv);touched=true;
        await compose('up','-d','--no-deps','--no-build','--pull','never','server');
        await retryHealth(read,manifest.version,manifest.syncProtocol);
        await compose('up','-d','--wait','https');
      }catch(error){
        try{
          if(touched&&backedUp){
            await compose('stop','https','server');
            const clear="const fs=require('node:fs');for(const file of ['shiroterm.sqlite-wal','shiroterm.sqlite-shm'])fs.rmSync('/data/'+file,{force:true});";
            await compose('run','--rm','--no-deps','--entrypoint','node','server','-e',clear);
            await writeAtomic(envFile,oldEnv.split(/\r?\n/).filter(line=>!/^\s*(?:export\s+)?SHIROTERM_IMAGE\s*=/.test(line))
              .join('\n').trimEnd()+'\nSHIROTERM_IMAGE='+rollbackTag+'\n');
            await compose('create','--no-deps','--no-build','--pull','never','server');
            const previous=(await compose('ps','-aq','server')).stdout.trim();
            if(!/^[a-f0-9]{12,64}$/.test(previous))throw Error('Could not locate rollback container.');
            await run(['cp','-a',backup+'/.',previous+':/data'],600000);
            await compose('start','server');
          }else if(stopped)await compose('start','server');
          await retryHealth(read,current.version,current.syncProtocol);
          await compose('up','-d','--wait','https');
        }catch{throw Object.assign(Error('Update and automatic rollback failed. Use the private host backup.'),{rollbackFailed:true});}
        throw Object.assign(Error(error.message),{rolledBack:true});
      }
    }
  };
}
async function systemdAdapter(config){
  const install=await localDir(config.installDir);
  const data=await localDir(config.dataDir);
  if(isChild(install,data)||isChild(data,install)||data===install||!unit.test(config.service)||
     !unit.test(config.ingressService)||config.service===config.ingressService)
    throw Error('Use separate systemd services and separate application and data directories.');
  await trusted(install);await trusted(path.dirname(install));
  const uri=new URL(config.healthUrl);
  if(uri.protocol!=='http:'||uri.hostname!=='127.0.0.1'||uri.pathname!=='/healthz'||
     uri.username||uri.password||uri.search||uri.hash)throw Error('A loopback /healthz endpoint is required.');
  const systemctl=(verb,service)=>exec('/usr/bin/systemctl',[verb,service],{timeout:120000});
  const read=async()=>{
    const response=await fetch(uri,{signal:AbortSignal.timeout(3000),redirect:'error'});
    if(!response.ok)throw Error('Service is unavailable.');
    return response.json();
  };
  return {
    target:'linux-systemd-python',read,
    async install(artifact,work,manifest,current,expandedSize){
      const staging=await fs.mkdtemp(path.join(path.dirname(install),'.shiroterm-systemd-'));
      const next=await extractUpdate(artifact,path.join(staging,'release'),expandedSize);
      const backup=path.join(work,'data');
      const previous=path.join(staging,'previous');
      let stopped=false,moved=false,installed=false;
      try{
        await systemctl('stop',config.ingressService);
        await systemctl('stop',config.service);stopped=true;
        await exec('/bin/cp',['-a','--',data,backup],{timeout:600000});
        await fs.rename(install,previous);moved=true;
        await fs.rename(next,install);installed=true;
        await systemctl('start',config.service);
        await retryHealth(read,manifest.version,manifest.syncProtocol);
        await systemctl('start',config.ingressService);
      }catch(error){
        try{
          if(installed){
            await systemctl('stop',config.service);
            await fs.rename(install,next);
            await fs.rename(data,path.join(path.dirname(data),'.shiroterm-failed-'+crypto.randomUUID()));
            await exec('/bin/cp',['-a','--',backup,data],{timeout:600000});
          }
          if(moved)await fs.rename(previous,install);
          if(stopped)await systemctl('start',config.service);
          await retryHealth(read,current.version,current.syncProtocol);
          await systemctl('start',config.ingressService);
        }catch{throw Object.assign(Error('Update and automatic rollback failed. Use the private host backup.'),{rollbackFailed:true});}
        throw Object.assign(Error(error.message),{rolledBack:true});
      }
    }
  };
}
async function main(filename){
  if(process.platform!=='linux'||process.getuid()!==0)throw Error('The updater runs on the Linux host as a dedicated system service.');
  await trusted(filename);
  const config=JSON.parse(await fs.readFile(filename,'utf8'));
  const inbox=await localDir(config.inbox);
  const statusDir=await localDir(config.statusDir);
  const privateDir=await localDir(config.privateDir);
  if(new Set([inbox,statusDir,privateDir]).size!==3||isChild(inbox,statusDir)||isChild(inbox,privateDir))
    throw Error('Separate inbox, private and public status directories are required.');
  await trusted(config.publicKey);await trusted(statusDir);await trusted(privateDir);
  const statusFile=path.join(statusDir,'status.json');
  const lockDir=config.lockDir?await localDir(config.lockDir):privateDir;
  await trusted(lockDir);
  const lock=path.join(lockDir,'update.lock');
  const lockHandle=await fs.open(lock,'wx',0o600);
  try{
    let request=await consume(inbox),history=[],lastChecked=0;
    try{const state=JSON.parse(await fs.readFile(statusFile,'utf8'));history=state.history.slice(-29);lastChecked=state.checkedAt||0;}
    catch{}
    // Scheduled checks never install anything; installation always requires an explicit request.
    if(!request&&Number.isInteger(config.autoCheckHours)&&config.autoCheckHours>=1&&config.autoCheckHours<=168&&
       Date.now()-lastChecked>=config.autoCheckHours*3600000)request={command:'check',user:'automatic'};
    if(!request)return;
    const publish=(state)=>writeAtomic(statusFile,JSON.stringify({...state,history,checkedAt:Date.now()}),0o644);
    let latest='',notes='';
    try{
      const adapter=config.mode==='docker'?await dockerAdapter(config):
        config.mode==='python-systemd'?await systemdAdapter(config):
        config.mode==='native-systemd'?await nativeAdapter(config,{retryHealth}):null;
      if(!adapter)throw Error('Unknown deployment mode.');
      const current=await adapter.read();
      parseVersion(current.version);
      const release=await checkRelease({product:'server',channel:'stable',current:current.version,
        target:adapter.target,publicKey:await fs.readFile(config.publicKey),includeCurrent:true});
      latest=release?.manifest.version||'';
      notes=release?.manifest.notes||'';
      if(!release||compareVersions(latest,current.version)<=0){
        await publish({phase:'current',latest,notes,message:'No newer verified update.'});
        return;
      }
      const nextProtocol=release.manifest.syncProtocol;
      if(nextProtocol<(current.syncProtocol||1)||nextProtocol>5)
        throw Error('Update protocol is incompatible with the installed updater.');
      if(request.command==='check'){
        await publish({phase:'available',latest,notes,nextProtocol});
        return;
      }
      if(request.release!==latest)throw Error('The verified release changed. Check again.');
      await publish({phase:'installing',latest,notes,nextProtocol});
      const work=await fs.mkdtemp(path.join(privateDir,'update-'+latest+'-'));
      const artifact=await downloadPackage(release,work);
      await adapter.install(artifact,work,release.manifest,current,release.artifact.expandedSize);
      history.push({version:latest,result:'installed',time:Date.now(),user:request.user});
      await publish({phase:'installed',latest,notes,nextProtocol});
    }catch(error){
      history.push({version:latest||request.release||'—',result:error.rollbackFailed?'rollback failed':
        error.rolledBack?'rolled back':'failed',time:Date.now(),user:request.user});
      await publish({phase:'error',latest,notes,message:error.rollbackFailed?
        'Update and rollback failed. Check host logs and the private backup.':
        error.rolledBack?'Update failed. The previous service version and data were restored.':
        'Update failed. Review the host updater log.'});
      throw error;
    }
  }finally{
    await lockHandle.close();
    await fs.unlink(lock);
  }
}
if(require.main===module)main(process.argv[2]||'/etc/shiroterm-updater.json')
  .catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={consume,retryHealth};
