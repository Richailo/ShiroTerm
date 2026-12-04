'use strict';
const fs=require('node:fs/promises');
const syncFs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const cli=require('./bitwarden-cli.cjs');
const {Vaultwarden}=require('../server/lib/vaultwarden.cjs');
const {ServerCertificates}=require('./sync-tls.cjs');

function serverAddress(value){
  let uri;
  try{uri=new URL(String(value||'').trim());}catch{throw Error('Enter the HTTPS address of your Vaultwarden server.');}
  if(uri.protocol!=='https:'||uri.username||uri.password||uri.search||uri.hash||uri.pathname!=='/'||!uri.hostname)
    throw Error('Use an HTTPS server origin without credentials, path or query.');
  return uri.origin;
}
function loginInput(input){
  const server=serverAddress(input?.server);
  const email=typeof input?.email==='string'?input.email.trim():'';
  if(email.length>254||!/^[^\s\x00-\x1f@-][^\s\x00-\x1f@]*@[^\s\x00-\x1f@]+$/.test(email))
    throw Error('Enter a valid Vaultwarden email address.');
  const password=input?.password;
  if(typeof password!=='string'||!password||password.length>1024||/[\x00-\x1f\x7f]/.test(password))
    throw Error('Enter your Vaultwarden master password.');
  const code=input?.code||'';
  if(typeof code!=='string'||(code&&!/^\d{6}$/.test(code)))throw Error('Enter the six-digit authenticator code.');
  return {server,email,password,code};
}
const envNames=['SystemRoot','WINDIR','PATH','PATHEXT','TEMP','TMP','TMPDIR','USERPROFILE','APPDATA','LOCALAPPDATA',
  'PROGRAMDATA','ProgramFiles','HOME','USER','LOGNAME','LANG','LC_ALL','XDG_RUNTIME_DIR','XDG_CONFIG_HOME',
  'XDG_CACHE_HOME','XDG_DATA_HOME','BITWARDENCLI_APPDATA_DIR','BW_SESSION','SHIROTERM_VAULT_PASSWORD','BW_NOINTERACTION'];
function cleanEnvironment(source){
  const entries=Object.fromEntries(envNames.filter(k=>typeof source[k]==='string').map(k=>[k,source[k]]));
  // No inherited tokens, proxy overrides, NODE_OPTIONS or TLS bypass flags.
  return {...entries,NODE_TLS_REJECT_UNAUTHORIZED:'1'};
}
class DirectVaultwarden {
  constructor(directory,{download=cli.downloadArchive,extract=cli.extractCli,run=spawn,info,now=()=>Math.floor(Date.now()/1000),ttl=60}={}){
    this.root=path.join(directory,'vaultwarden-direct');this.preference=path.join(this.root,'preference.json');
    this.certificates=new ServerCertificates(this.root);
    this.download=download;this.extract=extract;this.spawn=run;this.now=now;this.ttl=ttl;
    this.children=new Set();this.working=false;this.session=null;this.closed=false;
    try{this.info=info||cli.build();}catch{this.info=null;}
    try{this.enabled=JSON.parse(syncFs.readFileSync(this.preference,'utf8')).enabled===true;}catch{this.enabled=false;}
    // Old per-login caches belong only to this desktop. Never reuse them.
    try{
      for(const row of syncFs.readdirSync(this.root,{withFileTypes:true}))
        if(row.isDirectory()&&/^session-[a-f0-9-]{36}$/.test(row.name))
          syncFs.rmSync(path.join(this.root,row.name),{recursive:true,force:true});
    }catch{}
  }
  archive(){return this.info?path.join(this.root,this.info.asset):'';}
  async status(){
    const installed=!!this.enabled&&!!this.info&&await cli.validArchive(this.archive(),this.info);
    if(this.session&&!this.session.core.active('direct')&&!this.working)await this.exclusive(()=>this.clear());
    const connected=!!(this.enabled&&this.session&&this.session.core.active('direct'));
    const state=connected?this.session.core.status('direct'):{configured:!!this.info,connected:false,server:'',account:'',
      lastSync:0,lastAttempt:0,lastError:'',expiresInSeconds:0,itemCount:0,syncIntervalSeconds:300};
    return {...state,enabled:this.enabled,supported:!!this.info,installed,
      cliVersion:this.info?.version||'',sessionId:connected?this.session?.id||'':''};
  }
  requireEnabled(){
    if(this.closed||!this.enabled)throw Error('Enable direct Vaultwarden integration first.');
    if(!this.info)throw Error('Direct Vaultwarden is not supported on this platform.');
  }
  async exclusive(task){
    if(this.closed)throw Error('Direct Vaultwarden is closed.');
    if(this.working)throw Error('Another Vaultwarden operation is in progress.');
    this.working=true;
    try{return await task();}finally{
      try{if(this.session&&!this.session.core.active('direct'))await this.clear();}finally{this.working=false;}
    }
  }
  async setEnabled(value){return this.exclusive(async()=>{
    if(typeof value!=='boolean')throw Error('Invalid Vaultwarden preference.');
    if(value&&!this.info)throw Error('Direct Vaultwarden is not supported on this platform.');
    if(!value)await this.clear();
    await fs.mkdir(this.root,{recursive:true,mode:0o700});
    const tmp=this.preference+'.'+crypto.randomUUID()+'.tmp';
    try{await fs.writeFile(tmp,JSON.stringify({enabled:value}),{flag:'wx',mode:0o600});await fs.rename(tmp,this.preference);}
    finally{await fs.rm(tmp,{force:true});}
    this.enabled=value;
    return value;
  });}
  async install(){return this.exclusive(async()=>{
    this.requireEnabled();await this.download(this.root,{info:this.info});return true;
  });}
  certificateInfo(server){return this.certificates.info(serverAddress(server));}
  async importCertificate(server,raw,confirm){return this.exclusive(async()=>{
    this.requireEnabled();if(this.session)throw Error('Lock Vaultwarden before changing its certificate.');
    const origin=serverAddress(server);
    const pems=await this.certificates.verify(origin,raw);
    if(!await confirm(pems))return null;
    if(this.closed)throw Error('Direct Vaultwarden is closed.');
    return this.certificates.set(origin,pems.join('\n'));
  });}
  async removeCertificate(server){return this.exclusive(async()=>{
    this.requireEnabled();if(this.session)throw Error('Lock Vaultwarden before changing its certificate.');
    return this.certificates.remove(serverAddress(server));
  });}
  async login(input){return this.exclusive(async()=>{
    this.requireEnabled();
    if(this.session&&this.session.core.active('direct'))throw Error('Lock the current Vaultwarden account before signing in again.');
    const data=loginInput(input);
    await this.clear();
    await fs.mkdir(this.root,{recursive:true,mode:0o700});
    const id=crypto.randomUUID(),folder=path.join(this.root,'session-'+id);
    await fs.mkdir(folder,{mode:0o700});
    let core;
    try{
      const executable=await this.extract(this.archive(),path.join(folder,'bin'),{info:this.info});
      if(this.closed)throw Error('Direct Vaultwarden is closed.');
      const pems=this.certificates.servers[data.server];
      let caFile='';
      if(pems?.length){
        await this.certificates.verify(data.server,pems.join('\n'));
        caFile=path.join(folder,'ca.pem');await fs.writeFile(caFile,pems.join('\n'),{flag:'wx',mode:0o600});
      }
      const launcher=(file,args,options)=>{
        if(this.closed)throw Error('Direct Vaultwarden is closed.');
        if(file!==executable)throw Error('Unexpected CLI executable.');
        const child=this.spawn(file,args,{...options,cwd:folder,env:{...cleanEnvironment(options.env),...(caFile?{NODE_EXTRA_CA_CERTS:caFile}:{})}});
        this.children.add(child);
        child.once('close',()=>this.children.delete(child));
        child.once('error',()=>this.children.delete(child));
        return child;
      };
      core=new Vaultwarden({vaultUrl:data.server,dataDir:path.join(folder,'cache'),bwPath:executable,vaultMinutes:this.ttl},{run:launcher,now:this.now});
      await core.connect('direct',{email:data.email,password:data.password,code:data.code});
      if(this.closed)throw Error('Direct Vaultwarden is closed.');
      this.session={id,folder,core};
      // The master password is never persisted. The CLI session key only lives
      // in the controller and child environments until lock or expiration.
      this.timer=setTimeout(()=>{if(!this.working)void this.exclusive(()=>this.clear()).catch(()=>{});},this.ttl*60000);
      this.timer.unref?.();
      return true;
    }catch(error){core?.close();await fs.rm(folder,{recursive:true,force:true}).catch(()=>{});throw error;}
  });}
  async clear(){
    clearTimeout(this.timer);
    const previous=this.session;this.session=null;
    if(!previous)return;
    try{await previous.core.disconnect('direct');await previous.core.command('direct',['logout']).catch(()=>{});}
    finally{previous.core.close();await fs.rm(previous.folder,{recursive:true,force:true}).catch(()=>{});}
  }
  async lock(){return this.exclusive(async()=>{await this.clear();return true;});}
  async action(id,kind,input){return this.exclusive(async()=>{
    this.requireEnabled();
    const session=this.session;
    if(!session||session.id!==id||!session.core.active('direct'))throw Error('Vaultwarden is locked or the account changed. Sign in again.');
    const core=session.core;
    let result;
    if(kind==='items')result=await core.items('direct');
    else if(kind==='refresh')result=await core.refresh('direct');
    else if(kind==='create')result=await core.write('direct',input);
    else if(kind==='update')result=await core.write('direct',input,true);
    else if(kind==='delete')result=await core.remove('direct',input);
    else throw Error('Unsupported Vaultwarden operation.');
    if(this.closed||this.session!==session||!core.active('direct'))throw Error('The active Vaultwarden session changed.');
    return result;
  });}
  close(){
    this.closed=true;clearTimeout(this.timer);
    const previous=this.session;this.session=null;previous?.core.close();
    for(const child of this.children){try{child.kill();}catch{}}
    this.children.clear();
    if(previous)try{syncFs.rmSync(previous.folder,{recursive:true,force:true});}catch{}
  }
}
module.exports={DirectVaultwarden,serverAddress,loginInput,cleanEnvironment};
