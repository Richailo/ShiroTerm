'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn,execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {channels,checkRelease,downloadPackage,compareVersions}=require('../server/lib/releases.cjs');
const {extractUpdate,isChild}=require('../server/lib/update-archive.cjs');

const defaults={checkOnStartup:true,background:true,autoDownload:false,installOnQuit:false,
  notifications:true,channel:'stable',skipped:''};
const execute=promisify(execFile);
const installTarget=platform=>platform+'-'+process.arch+'-portable';
const executable={win32:'ShiroTerm.exe',linux:'ShiroTerm',darwin:'Contents/MacOS/ShiroTerm'};
function settingsFor(input){
  const result={...defaults};
  for(const name of Object.keys(defaults)){
    if(typeof defaults[name]==='boolean'&&typeof input?.[name]==='boolean')result[name]=input[name];
  }
  if(channels.includes(input?.channel))result.channel=input.channel;
  if(typeof input?.skipped==='string'&&input.skipped.length<=64)result.skipped=input.skipped;
  return result;
}
async function writeJson(filename,data){
  const temporary=filename+'.'+crypto.randomUUID()+'.tmp';
  try{
    await fs.writeFile(temporary,JSON.stringify(data),{mode:0o600,flag:'wx'});
    await fs.rename(temporary,filename);
  }finally{await fs.rm(temporary,{force:true});}
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// The process 'spawn' event only proves CreateProcess succeeded. Wait until
// PowerShell has actually entered the helper, before allowing Electron to exit.
async function startWindowsHelper(launcher,args,{cwd,env,state,nonce,timeout=20000}){
  // Windows PowerShell 5.1 silently exits with DETACHED_PROCESS on some hosts.
  // An attached bootstrap launches an independent hidden process using the
  // Windows process API (Start-Process), outside Node's child-process job.
  const helper=args.at(-1);
  if(!path.isAbsolute(helper)||!helper.toLowerCase().endsWith('.ps1'))throw Error('Invalid Windows update helper.');
  const bootstrap=String.raw`
$ErrorActionPreference='Stop'
$arguments=@('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',([char]34+$env:SHIRO_UPDATE_HELPER+[char]34))
$child=Start-Process -FilePath $env:SHIRO_UPDATE_POWERSHELL -ArgumentList $arguments -WorkingDirectory $env:SHIRO_UPDATE_WORK -WindowStyle Hidden -RedirectStandardOutput $env:SHIRO_UPDATE_LOG -RedirectStandardError $env:SHIRO_UPDATE_ERR_LOG -PassThru
Write-Output $child.Id
`;
  const log=path.join(state,nonce+'.log'),errLog=path.join(state,nonce+'.stderr.log');
  const bootstrapEnv={...env,SHIRO_UPDATE_HELPER:helper,SHIRO_UPDATE_POWERSHELL:launcher,
    SHIRO_UPDATE_WORK:cwd,SHIRO_UPDATE_LOG:log,SHIRO_UPDATE_ERR_LOG:errLog};
  let pid;
  try{
    const result=await execute(launcher,['-NoProfile','-NonInteractive','-Command',bootstrap],
      {cwd,env:bootstrapEnv,timeout:10000,windowsHide:true,maxBuffer:16384});
    pid=Number(result.stdout.trim());
    if(!Number.isSafeInteger(pid)||pid<1)throw Error('Invalid Windows update process identifier.');
  }catch(error){
    await fs.writeFile(path.join(state,nonce+'.launcher.log'),String(error.stderr||error.message),{mode:0o600}).catch(()=>{});
    throw Error('Could not launch the Windows update helper. ShiroTerm was not closed.');
  }
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){
    const started=await fs.readFile(path.join(state,nonce+'.started'),'utf8').catch(()=>null);
    if(started===nonce){
      await fs.writeFile(path.join(state,nonce+'.commit'),nonce,{mode:0o600,flag:'wx'});
      return;
    }
    try{process.kill(pid,0);}catch(error){
      if(error.code==='ESRCH')throw Error('Windows update helper stopped before becoming ready.');
    }
    await sleep(100);
  }
  throw Error('Windows update helper did not become ready. ShiroTerm was not closed.');
}
class Updater {
  constructor({app,dialog,Notification,getWindow,activeSessions}){
    Object.assign(this,{app,dialog,Notification,getWindow,activeSessions});
    this.version=app.getVersion();
    this.preferences={...defaults};
    this.directory=path.join(app.getPath('userData'),'desktop-updates');
    this.settings=path.join(this.directory,'settings.json');
    this.pendingPath=path.join(this.directory,'pending.json');
    this.program=executable[process.platform];
    this.installDir=process.platform==='darwin'?
      path.resolve(process.execPath,'../../..'):path.dirname(process.execPath);
    this.target=installTarget(process.platform);
    this.phase='idle';this.error='';this.lastInstallError='';this.progress=null;this.release=null;this.stage=null;
    this.installing=false;this.publicKey=null;
    this.installType=process.platform==='linux'&&this.installDir==='/opt/shiroterm'?'debian-package':'portable';
  }
  status(){
    return {phase:this.phase,error:this.error||this.lastInstallError,current:this.version,latest:this.release?.manifest.version||'',
      notes:this.release?.manifest.notes||'',size:this.release?.artifact.size||0,
      progress:this.progress,preferences:this.preferences,supported:!!this.app.isPackaged&&!!this.program&&!!this.publicKey,
      installType:this.installType,target:this.target};
  }
  emit(){
    const window=this.getWindow();
    if(window&&!window.isDestroyed())window.webContents.send('updates:status',this.status());
    return this.status();
  }
  async init(){
    await fs.mkdir(this.directory,{recursive:true,mode:0o700});
    if(this.app.isPackaged&&process.platform==='win32'){
      const entries=await fs.readdir(this.installDir).catch(()=>[]);
      if(entries.some(file=>/^unins[0-9]{3}\.dat$/i.test(file)))this.installType='windows-installer';
    }
    try{this.preferences=settingsFor(JSON.parse(await fs.readFile(this.settings,'utf8')));}
    catch{}
    try{
      const key=crypto.createPublicKey(await fs.readFile(path.join(__dirname,'update-public.pem')));
      if(key.asymmetricKeyType==='ed25519')this.publicKey=key;
    }
    catch{}
    const pending=await this.readPending();
    if(pending){
      try{
        const result=await fs.readFile(path.join(this.directory,pending.nonce+'.result'),'utf8');
        if(result!=='installed'||pending.version!==this.version){
          this.lastInstallError=result==='rolled-back'?'The previous update failed; the prior version was restored.':
            result==='rollback-failed'?'The previous update could not be rolled back completely. Use the retained backup.':
            'The previous update did not install the requested version.';
          this.lastInstallError+=' Log: '+pending.nonce+'.log in desktop-updates.';
        }
        await fs.rm(this.pendingPath,{force:true});
      }catch{
        const healthy=process.argv.includes('--shiro-update-health')&&pending.version===this.version;
        if(!healthy&&this.version!==pending.version){
          this.lastInstallError='The previous update has not completed. If the application remains unchanged, see '+pending.nonce+'.log in desktop-updates.';
        }
      }
    }
    if(!this.status().supported)return;
    if(this.preferences.checkOnStartup)
      setTimeout(()=>void this.check(false),4000).unref();
    this.timer=setInterval(()=>{if(this.preferences.background)void this.check(false);},4*60*60*1000);
    this.timer.unref();
  }
  async readPending(){
    try{
      const state=JSON.parse(await fs.readFile(this.pendingPath,'utf8'));
      return /^[0-9a-f]{32}$/.test(state.nonce)&&typeof state.version==='string'?state:null;
    }catch{return null;}
  }
  async markHealthy(){
    const index=process.argv.indexOf('--shiro-update-health');
    if(index<0)return;
    const pending=await this.readPending();
    if(pending&&pending.nonce===process.argv[index+1]&&pending.version===this.version)
      await fs.writeFile(path.join(this.directory,pending.nonce+'.ready'),pending.nonce,{mode:0o600,flag:'wx'});
  }
  async configure(input){
    const updated=settingsFor({...this.preferences,...input,skipped:this.preferences.skipped});
    if(updated.channel!==this.preferences.channel){
      if(['checking','downloading','installing'].includes(this.phase))throw Error('Wait for the current update operation.');
      await this.discardStage();
      this.release=null;this.phase='idle';this.error='';
    }
    await writeJson(this.settings,updated);
    this.preferences=updated;
    return this.emit();
  }
  async skip(){
    if(!this.release||['checking','downloading','installing'].includes(this.phase))return this.status();
    const updated={...this.preferences,skipped:this.release.manifest.version};
    await writeJson(this.settings,updated);
    await this.discardStage();
    this.preferences=updated;
    this.phase='current';
    return this.emit();
  }
  async check(manual=true){
    if(['checking','downloading','ready','installing'].includes(this.phase))return this.emit();
    if(!this.status().supported){
      if(manual){this.phase='error';this.error='Updates require a packaged ShiroTerm release with a trusted signing key.';}
      return this.emit();
    }
    this.phase='checking';this.error='';this.emit();
    try{
      this.release=await checkRelease({product:'desktop',channel:this.preferences.channel,current:this.version,
        target:this.target,publicKey:this.publicKey,includeCurrent:true});
      const latest=this.release?.manifest.version;
      if(!latest||compareVersions(latest,this.version)<=0||(!manual&&latest===this.preferences.skipped)){
        this.phase='current';return this.emit();
      }
      this.phase='available';this.emit();
      // The renderer displays update notifications in the application, not as OS toasts.
      if(!manual&&this.preferences.autoDownload)return await this.download();
    }catch(error){this.phase='error';this.error=error.message;}
    return this.emit();
  }
  async discardStage(){
    if(!this.stage)return;
    const {work}=this.stage;
    if(isChild(path.dirname(this.installDir),work)&&path.basename(work).startsWith('.shiroterm-stage-'))
      await fs.rm(work,{recursive:true,force:true});
    this.stage=null;this.progress=null;
  }
  async download(){
    if(this.phase!=='available'||!this.release)return this.status();
    if(this.installType==='debian-package'){
      this.phase='error';
      this.error='Update this Debian installation with the signed .deb package from GitHub Releases.';
      return this.emit();
    }
    this.phase='downloading';this.progress=null;this.error='';this.emit();
    try{
      if(path.relative(this.installDir,process.execPath)!==path.normalize(this.program))
        throw Error('This installation layout does not support in-place updates.');
      const parent=path.dirname(this.installDir);
      if(isChild(this.installDir,this.app.getPath('userData')))
        throw Error('Move the user profile outside the installation directory before updating.');
      const work=await fs.mkdtemp(path.join(parent,'.shiroterm-stage-'));
      this.stage={work};
      let nextProgress=0;
      const archive=await downloadPackage(this.release,work,{onProgress:progress=>{
        this.progress=progress;
        if(Date.now()>nextProgress){this.emit();nextProgress=Date.now()+150;}
      }});
      const incoming=await extractUpdate(archive,path.join(work,'extracted'),this.release.artifact.expandedSize,
        {allowLinks:process.platform==='darwin'});
      const binary=path.join(incoming,this.program);
      if(!(await fs.lstat(binary)).isFile())throw Error('The update package has an invalid application layout.');
      if(process.platform==='darwin'){
        // Verify Apple's bundle signature too, after verifying the pinned release signature.
        await execute('/usr/bin/codesign',['--verify','--deep','--strict',incoming],{timeout:30000});
      }
      if(process.platform!=='win32')await fs.access(binary,fs.constants.X_OK);
      await fs.rm(archive);
      this.stage.incoming=incoming;
      this.phase='ready';
    }catch(error){
      await this.discardStage().catch(()=>{});
      this.phase='error';this.error=error.message;
    }
    return this.emit();
  }
  async install(){
    if(this.phase!=='ready'||this.installing)return false;
    this.installing=true;
    try{
      if(this.activeSessions()){
        const result=await this.dialog.showMessageBox(this.getWindow(),{type:'warning',
          message:'Restart ShiroTerm to install the update?',
          detail:'Active terminal and file-transfer sessions will close. Save work in any external connection apps.',
          buttons:['Cancel','Update and restart'],defaultId:0,cancelId:0});
        if(result.response!==1)return false;
      }
      const nonce=crypto.randomBytes(16).toString('hex');
      const previous=path.join(path.dirname(this.installDir),'.shiroterm-previous-'+nonce);
      const windows=process.platform==='win32';
      const script=windows?'update-install.ps1':'update-install.sh';
      const helper=path.join(this.stage.work,nonce+'-'+script);
      await fs.writeFile(helper,await fs.readFile(path.join(__dirname,script)),{mode:0o700,flag:'wx'});
      await writeJson(this.pendingPath,{nonce,version:this.release.manifest.version});
      const env={...process.env,SHIRO_UPDATE_INSTALL:this.installDir,SHIRO_UPDATE_INCOMING:this.stage.incoming,
        SHIRO_UPDATE_PREVIOUS:previous,SHIRO_UPDATE_EXE:this.program,SHIRO_UPDATE_NONCE:nonce,
        SHIRO_UPDATE_STATE:this.directory,SHIRO_UPDATE_PID:String(process.pid),
        SHIRO_UPDATE_PROFILE:this.app.getPath('userData')};
      // Do not accidentally start the replacement Electron executable in Node mode.
      delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;delete env.NODE_CHANNEL_FD;
      const launcher=windows?path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'):'/bin/sh';
      const args=windows?['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',helper]:[helper];
      if(windows)await startWindowsHelper(launcher,args,{cwd:this.stage.work,env,state:this.directory,nonce});
      else await new Promise((resolve,reject)=>{
        const child=spawn(launcher,args,{cwd:this.stage.work,env,detached:true,windowsHide:true,stdio:'ignore'});
        child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});
      });
      this.lastInstallError='';
      this.phase='installing';this.emit();
      this.app.quit();
      return true;
    }catch(error){
      this.phase='error';this.error=error.message+' Check desktop-updates for the installation log.';this.emit();
      return false;
    }finally{this.installing=this.phase==='installing';}
  }
}
function registerUpdates(ipcMain,updater){
  ipcMain.handle('updates:status',()=>updater.status());
  ipcMain.handle('updates:check',()=>updater.check());
  ipcMain.handle('updates:configure',(_event,input)=>updater.configure(input));
  ipcMain.handle('updates:download',()=>updater.download());
  ipcMain.handle('updates:skip',()=>updater.skip());
  ipcMain.handle('updates:install',()=>updater.install());
  ipcMain.handle('updates:healthy',()=>updater.markHealthy());
}
module.exports={Updater,registerUpdates,startWindowsHelper};
