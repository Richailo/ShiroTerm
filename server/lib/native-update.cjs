'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const https=require('node:https');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const exec=promisify(execFile);
const unit=/^[a-zA-Z0-9][a-zA-Z0-9_.@-]{0,80}\.service$/;
const extractScript=String.raw`
import os,sys,tarfile,pathlib
archive,dest,limit=sys.argv[1:]; limit=int(limit)
with tarfile.open(archive,'r:gz') as t:
    members=t.getmembers()
    seen=set(); total=0
    for m in members:
        parts=m.name.rstrip('/').split('/')
        if parts[0]!='app' or any(not p or p in ('.','..') or any(ord(c)<32 or c in '\\:' for c in p) for p in parts):
            raise ValueError('Unsafe archive path')
        if m.name.rstrip('/') in seen or not (m.isfile() or m.isdir()):
            raise ValueError('Unsupported or duplicate archive entry')
        seen.add(m.name.rstrip('/')); total+=m.size
        if total>limit: raise ValueError('Archive exceeds signed size')
    if 'app/package.json' not in seen or 'app/main.cjs' not in seen or 'app/native-main.cjs' not in seen:
        raise ValueError('Incomplete native package')
    for m in members:
        m.uid=0; m.gid=0; m.uname=''; m.gname=''; m.mode=0o755 if m.isdir() else 0o644
    t.extractall(dest,members=members,filter='data')
# The worker deliberately runs with umask 077. Explicitly set modes after
# extraction, including implicitly created parent directories. The entire
# staging parent remains private until the validated app is renamed.
for root,dirs,files in os.walk(os.path.join(dest,'app')):
    os.chmod(root,0o755)
    for name in files:
        os.chmod(os.path.join(root,name),0o644)
`;
async function rootDirectory(value){
  if(typeof value!=='string'||!path.isAbsolute(value)||value===path.parse(value).root)throw Error('Dedicated absolute path required.');
  const real=await fs.realpath(value);
  if(real!==value)throw Error('Native updater paths must not be symbolic links.');
  return real;
}
async function trusted(file){
  const s=await fs.lstat(file);
  if(s.uid!==0||s.isSymbolicLink()||(s.mode&0o022))throw Error('Native updater paths must be root-owned and non-writable.');
}
async function verifyBackupTree(root){
  const pending=[root];
  while(pending.length){
    const file=pending.pop(),stat=await fs.lstat(file);
    if(stat.isSymbolicLink()||(!stat.isDirectory()&&!stat.isFile()))
      throw Error('Unsupported file in native data backup.');
    if(stat.isDirectory())for(const entry of await fs.readdir(file))pending.push(path.join(file,entry));
  }
}
async function extractNative(artifact,destination,expandedSize,run=exec){
  await fs.mkdir(destination,{mode:0o700});
  await run('/usr/bin/python3',['-c',extractScript,artifact,destination,String(expandedSize)],{timeout:180000});
  return path.join(destination,'app');
}
async function nativeAdapter(config,{retryHealth,run=exec}={}){
  const install=await rootDirectory(config.installDir);
  const data=await rootDirectory(config.dataDir);
  const parent=path.dirname(install);
  const relation=path.relative(install,data),reverse=path.relative(data,install);
  if(!relation||(!path.isAbsolute(relation)&&!relation.startsWith('..'+path.sep)&&relation!=='..')||(!path.isAbsolute(reverse)&&!reverse.startsWith('..'+path.sep)&&reverse!=='..')||
     !unit.test(config.service))throw Error('Application and data paths must be separate.');
  await trusted(parent);await trusted(install);await trusted(path.dirname(data));await trusted(config.healthCa);
  if(path.dirname(data)==='/var/lib'||path.dirname(data)==='/var'||path.dirname(data)==='/')throw Error('Use a dedicated root-owned parent for native data and rollback.');
  const uri=new URL(config.healthUrl);
  if(uri.protocol!=='https:'||uri.pathname!=='/healthz'||uri.username||uri.password||uri.search||uri.hash)
    throw Error('A fixed HTTPS health endpoint is required.');
  const ca=await fs.readFile(config.healthCa);
  const read=()=>new Promise((resolve,reject)=>{
    const req=https.get(uri,{ca,timeout:3000},res=>{
      if(res.statusCode!==200){res.resume();reject(Error('Health endpoint unavailable.'));return;}
      let body='';
      res.on('data',chunk=>{body+=chunk;if(body.length>4096)req.destroy(Error('Health response too large.'));});
      res.on('end',()=>{try{resolve(JSON.parse(body));}catch(e){reject(e);}});
      res.on('error',reject);
    });
    req.on('timeout',()=>req.destroy(Error('Health request timed out.')));req.on('error',reject);
  });
  const control=(verb)=>run('/usr/bin/systemctl',[verb,config.service],{timeout:120000});
  return {target:'linux-native-node',read,async install(artifact,work,manifest,current,expandedSize){
    const staging=await fs.mkdtemp(path.join(parent,'.shiroterm-native-'));
    const next=await extractNative(artifact,path.join(staging,'release'),expandedSize,run);
    const version=JSON.parse(await fs.readFile(path.join(next,'package.json'),'utf8')).version;
    if(version!==manifest.version)throw Error('Native package version mismatch.');
    // Runtime and TLS launcher are fixed by the administrator; native releases update application code.
    await fs.chmod(next,0o755);
    const previous=path.join(staging,'previous'),backup=path.join(work,'data');
    let stopped=false,moved=false,installed=false,backedUp=false;
    try{
      await control('stop');stopped=true;
      await run('/bin/cp',['-a','--',data,backup],{timeout:600000});
      await verifyBackupTree(backup);
      const database=path.join(backup,'shiroterm.sqlite');
      const stat=await fs.lstat(database);
      if(!stat.isFile()||stat.isSymbolicLink())throw Error('Invalid SQLite backup.');
      await run('/usr/bin/python3',['-c',"import sqlite3,sys; c=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True); assert c.execute('pragma integrity_check').fetchone()==('ok',); assert not c.execute('pragma foreign_key_check').fetchall(); c.close()",database],{timeout:120000});
      backedUp=true;
      await fs.rename(install,previous);moved=true;
      await fs.rename(next,install);installed=true;
      await control('start');
      await retryHealth(read,manifest.version,manifest.syncProtocol);
    }catch(error){
      try{
        if(installed){
          await control('stop');
          await fs.rename(install,next);
          if(backedUp){
            // Preserve any failed-release data for recovery; never overwrite it.
            await fs.rename(data,path.join(path.dirname(data),'.shiroterm-failed-'+path.basename(staging)));
            await run('/bin/cp',['-a','--',backup,data],{timeout:600000});
          }
        }
        if(moved)await fs.rename(previous,install);
        if(stopped)await control('start');
        await retryHealth(read,current.version,current.syncProtocol);
      }catch{throw Object.assign(Error('Native update and rollback failed. Use the private backup.'),{rollbackFailed:true});}
      throw Object.assign(Error(error.message),{rolledBack:true});
    }
  }};
}
module.exports={nativeAdapter,extractNative};
