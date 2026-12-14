'use strict';
const https=require('node:https');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {URL}=require('node:url');
const {secureStorageAvailable}=require('./secure-storage.cjs');
const {ServerCertificates,tlsMessage}=require('./sync-tls.cjs');
const envelopeMarkers=['','', '53544b32','53544333','53545034','53545035']; // STK2, STC3, STP4, STP5.
const profileSchema=data=>data.PasswordSync===true?5:data.WinBoxPasswordSync===true?4:data.ConnectionPresets!==undefined?3:data.SshKeys!==undefined?2:1;
const envelopeSchema=salt=>Math.max(1,envelopeMarkers.indexOf(salt.subarray(0,4).toString('hex')));
function preserveSchema(data,existing){
  if(existing.VaultwardenLogin&&!data.VaultwardenLogin)data.VaultwardenLogin=existing.VaultwardenLogin;
  if(existing.PasswordSync===true)data.PasswordSync=true;
  if(existing.WinBoxPasswordSync===true)data.WinBoxPasswordSync=true;
  for(const key of ['SshKeys','ConnectionPresets'])
    if(existing[key]!==undefined&&data[key]===undefined)data[key]=[];
}
function serverOrigin(value) {
  let url;
  try { url=new URL(String(value||'')); } catch { throw Error('Enter an HTTPS ShiroTerm Server address'); }
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')
    throw Error('Enter an HTTPS server address without credentials, paths or query parameters');
  return url.origin;
}
const {mergeProfiles,equal}=require('./sync-merge.cjs');
const emptyProfile=()=>({Sessions:[],Folders:[],Credentials:[],Macros:[],ThemePreferences:null,imported:true});
const validProfile=data=>data&&['Sessions','Folders','Credentials','Macros'].every(k=>Array.isArray(data[k]));
const vaultStateFields=['passphrase','baseline','autoEnabled','autoPaused','autoState','autoError','autoConflicts','lastAutoSync','lastConflictRevision','revision','remoteExists','retryAt','retryCount','baselineInvalid'];
class SyncClient {
  constructor(store) {
    this.store=store;
    this.certificates=new ServerCertificates(store?.dir);
    this.settingsFile=store?.dir?path.join(store.dir,'server-settings.json'):null;
    this.endpoint='';
    try {
      const saved=this.settingsFile?JSON.parse(fs.readFileSync(this.settingsFile,'utf8')):{};
      if(saved.url)this.endpoint=serverOrigin(saved.url);
    } catch { /* A missing or invalid optional server never prevents local startup. */ }
    this.user='';
    this.token='';
    this.passphrase='';
    this.revision=null;
    this.remoteExists=false;
    this.baseline=null;
    this.autoEnabled=false;
    this.autoPaused=false;this.baselineInvalid=false;
    this.retryAt=0;this.retryCount=0;
    this.vaultStates=new Map();
    this.sweepBusy=false;this.manualBusy=false;this.sweepCursor=0;
    this.autoBusy=false;
    this.autoState='off';
    this.autoError='';
    this.autoConflicts=[];
    this.lastAutoSync=0;
    this.pairing=null;
    this.pairPollInFlight=null;
    this.vaultId='personal';
    this.vaultName='Personal';
    this.sessionExpires=0;
    this.restoreBusy=null;
    this.restoringSession=false;
    this.restoreEpoch=0;
    this.sessionFile=store?.dir?path.join(store.dir,'server-device-session.bin'):null;
  }
  status() {
    return {connected:!!this.token&&!this.restoringSession,user:this.user,url:this.endpoint,
      remembered:!!this.token&&!!this.sessionFile&&
        secureStorageAvailable(this.store?.safeStorage)&&fs.existsSync(this.sessionFile),
      expiresAt:this.sessionExpires,
      reconnectAvailable:!this.token&&!!this.sessionFile&&fs.existsSync(this.sessionFile)&&
        secureStorageAvailable(this.store?.safeStorage),
      encryptionReady:!!this.passphrase,
      pairingCode:this.pairing?.code||'',
      pairingExpiresIn:this.pairing?Math.max(0,Math.ceil((this.pairing.deadline-Date.now())/1000)):0,
      vaultId:this.vaultId,vaultName:this.vaultName,
      revision:this.revision,remoteExists:this.remoteExists,
      autoEnabled:this.autoEnabled,autoReady:!!this.baseline,
      autoState:this.autoState,autoError:this.autoError,
      autoConflicts:this.autoConflicts,lastAutoSync:this.lastAutoSync,
      vaultSyncStates:Object.fromEntries([...this.vaultStates].filter(([id])=>id!==this.vaultId)
        .map(([id,s])=>[id,{autoEnabled:s.autoEnabled,autoState:s.autoState,lastAutoSync:s.lastAutoSync,conflictCount:s.autoConflicts?.length||0}])),
      canRememberUnlock:secureStorageAvailable(this.store?.safeStorage),
      vaultwarden:'Vaultwarden is connected only through ShiroTerm Server; the desktop has no Bitwarden CLI dependency'};
  }
  logout() {
    this.restoreEpoch++;
    this.restoringSession=false;
    this.clearSessionFile();
    this.clearRememberedUnlocks();
    this.vaultStates.clear();this.authorizedVaults=null;this.vaultListAt=0;
    this.metadataFailures=0;this.metadataRetryAt=0;
    this.autoPaused=false;this.baselineInvalid=false;this.retryAt=0;this.retryCount=0;
    this.token='';this.sessionExpires=0;this.passphrase='';this.user='';this.revision=null;
    this.remoteExists=false;this.baseline=null;this.autoEnabled=false;
    this.autoBusy=false;this.autoState='off';this.autoError='';
    this.autoConflicts=[];this.lastAutoSync=0;
    this.pairing=null;
    this.pairPollInFlight=null;
    this.vaultId='personal';this.vaultName='Personal';
    if(this.store?.activeVaultId && this.store.activeVaultId!=='personal')
      this.store.activateVault('personal');
    return this.status();
  }
  clearSessionFile(){
    if(!this.sessionFile)return;
    try{fs.rmSync(this.sessionFile,{force:true});}catch{}
  }
  get keyScope(){
    return JSON.stringify([this.endpoint,this.user,this.vaultId]);
  }
  captureContext(){
    const token=this.token,scope=this.keyScope;
    return ()=>{
      if(this.token!==token||this.keyScope!==scope)
        throw Error('The active Sync Server account or vault changed.');
    };
  }
  checkKeyScope(){
    if(this.store.config?.KeySyncScope&&this.store.config.KeySyncScope!==this.keyScope)
      throw Error('This local SSH key vault is linked to a different Sync Server account.');
  }
  get unlockFile(){
    if(!this.store?.dir||!this.user||!this.endpoint)return null;
    return path.join(this.store.dir,'sync-unlocks-'+crypto.createHash('sha256')
      .update(JSON.stringify([this.endpoint,this.user])).digest('hex')+'.bin');
  }
  rememberedUnlocks(){
    const file=this.unlockFile,storage=this.store?.safeStorage;
    if(!file||!secureStorageAvailable(storage))return {};
    try{
      if(fs.statSync(file).size>500000)return {};
      const saved=JSON.parse(storage.decryptString(fs.readFileSync(file)));
      if(saved.version!==1||saved.endpoint!==this.endpoint||saved.user!==this.user)return {};
      return Object.fromEntries(Object.entries(saved.vaults||{}).filter(([id,phrase])=>
        (id==='personal'||/^[a-f0-9]{32}$/.test(id))&&typeof phrase==='string'&&phrase.length>=12&&phrase.length<=512));
    }catch{return {};}
  }
  rememberUnlock(remember){
    const file=this.unlockFile,storage=this.store?.safeStorage;
    if(!file)return;
    if(!secureStorageAvailable(storage)){
      if(remember)throw Error('Secure system keyring is unavailable; the vault was not remembered.');
      return;
    }
    const vaults=this.rememberedUnlocks();
    if(remember)vaults[this.vaultId]=this.passphrase;else delete vaults[this.vaultId];
    if(!Object.keys(vaults).length){fs.rmSync(file,{force:true});return;}
    const temp=file+'.'+crypto.randomUUID()+'.tmp';
    try{
      fs.writeFileSync(temp,storage.encryptString(JSON.stringify({version:1,endpoint:this.endpoint,user:this.user,vaults})),{flag:'wx',mode:0o600});
      fs.renameSync(temp,file);
    }finally{fs.rmSync(temp,{force:true});}
  }
  clearRememberedUnlocks(){
    const file=this.unlockFile;
    if(file)try{fs.rmSync(file,{force:true});}catch{}
  }
  captureVaultState(){
    return Object.fromEntries(vaultStateFields.map(key=>[key,this[key]]));
  }
  applyVaultState(state){
    for(const key of vaultStateFields)this[key]=state[key];
  }
  async runManual(task){
    if(this.manualBusy)throw Error('Another synchronization action is already queued.');
    this.manualBusy=true;
    try{
      if(this.sweepDone)await this.sweepDone;
      if(this.autoBusy)throw Error('Synchronization is busy; try again shortly.');
      return await task();
    }finally{this.manualBusy=false;}
  }
  get baselineFile(){
    if(!this.store?.dir)return null;
    const id=crypto.createHash('sha256').update(this.keyScope).digest('hex');
    return path.join(this.store.dir,'sync-baseline-'+id+'.json');
  }
  saveBaseline(){
    const file=this.baselineFile;
    if(!file||!this.passphrase||this.baselineInvalid||(!this.baseline&&!this.autoPaused))return;
    const temp=file+'.'+crypto.randomUUID()+'.tmp';
    try{
      fs.writeFileSync(temp,JSON.stringify({blob:this.baseline?this.encrypt(this.baseline):null,
        paused:this.autoPaused===true}),{mode:0o600,flag:'wx'});
      fs.renameSync(temp,file);
    }catch{this.autoError='The encrypted sync baseline could not be saved.';}
    finally{try{fs.rmSync(temp,{force:true});}catch{}}
  }
  loadBaseline(){
    const file=this.baselineFile;
    if(!file||!fs.existsSync(file))return;
    if(fs.statSync(file).size>2100000)throw Error('Saved sync baseline is too large.');
    const cached=JSON.parse(fs.readFileSync(file,'utf8'));
    if(cached.blob){
      this.baseline=this.decrypt(cached.blob);
      if(!validProfile(this.baseline))throw Error('Saved sync baseline is invalid.');
    }else if(cached.paused!==true)throw Error('Saved sync baseline is missing.');
    this.autoPaused=cached.paused===true;
    this.autoEnabled=!this.autoPaused;
    this.autoState=this.autoEnabled?'idle':'off';
  }
  configureServer(value){
    const endpoint=serverOrigin(value);
    if(this.settingsFile){
      fs.mkdirSync(path.dirname(this.settingsFile),{recursive:true});
      const temp=this.settingsFile+'.'+process.pid+'.tmp';
      fs.writeFileSync(temp,JSON.stringify({url:endpoint}),{mode:0o600,flag:'wx'});
      try{fs.renameSync(temp,this.settingsFile);}
      finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
    }
    this.endpoint=endpoint;
  }
  consoleUrl(){return new URL('/console',serverOrigin(this.endpoint)).href;}
  saveSession(){
    if(!this.sessionFile||!secureStorageAvailable(this.store?.safeStorage)||
       !this.token||!this.user)return false;
    const secured=this.store.safeStorage.encryptString(JSON.stringify({
      version:1,token:this.token,user:this.user,endpoint:this.endpoint,
      expires:this.sessionExpires,
      vaultId:this.vaultId
    }));
    fs.mkdirSync(path.dirname(this.sessionFile),{recursive:true});
    const temp=this.sessionFile+'.'+process.pid+'.tmp';
    fs.writeFileSync(temp,secured,{mode:0o600,flag:'wx'});
    try{fs.renameSync(temp,this.sessionFile);}
    finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
    return true;
  }
  async restoreSession(){
    if(this.manualBusy||this.token||this.pairing||!this.sessionFile||
       !secureStorageAvailable(this.store?.safeStorage))return false;
    if(this.restoreBusy)return this.restoreBusy;
    const epoch=this.restoreEpoch;
    const task=(async()=>{
      let session;
      try{
        const raw=fs.readFileSync(this.sessionFile);
        session=JSON.parse(this.store.safeStorage.decryptString(raw));
      }catch(error){
        if(error?.code==='ENOENT')return false;
        this.clearSessionFile();return false;
      }
      // Upgrade remembered devices from older builds, which did not save the
      // server address separately. This executes only on explicit/auto restore.
      if(!this.endpoint && session?.endpoint){
        try{this.configureServer(session.endpoint);}catch{this.clearSessionFile();return false;}
      }
      if(session?.version!==1||typeof session.token!=='string'||
         !/^[A-Za-z0-9_-]{40,160}$/.test(session.token)||
         !/^[a-z][a-z0-9_.-]{2,47}$/.test(session.user||'')||
         session.endpoint!==this.endpoint||!Number.isSafeInteger(session.expires)||
         session.expires*1000<=Date.now()){
        this.clearSessionFile();return false;
      }
      if(epoch!==this.restoreEpoch||this.token||this.pairing)return false;
      this.token=session.token;this.user=session.user;
      this.sessionExpires=session.expires;
      this.restoringSession=true;
      try{
        let selected='personal',label='Personal';
        if(session.vaultId && session.vaultId!=='personal' &&
           /^[a-f0-9]{32}$/.test(session.vaultId)){
          const list=await this.listProfileVaults();
          const matched=list.find(v=>v.id===session.vaultId);
          if(matched){selected=matched.id;label=matched.name;}
        }
        const path=selected==='personal'?'/v1/snapshot':
          '/v1/profile-vaults/'+selected+'/snapshot';
        const remote=await this.request('GET',path);
        if(epoch!==this.restoreEpoch||this.pairing||!this.token)return false;
        // Switching local collections happens only after the server confirms
        // access to this user and the corresponding encrypted snapshot.
        try{this.store?.activateVault?.(selected);}
        catch(error){
          selected='personal';label='Personal';
          this.store?.activateVault?.('personal');
          this.autoError='Saved vault could not be opened; switched to Personal.';
        }
        this.vaultId=selected;this.vaultName=label;
        if(selected==='personal'&&path!=='/v1/snapshot'){
          const personal=await this.request('GET','/v1/snapshot');
          this.revision=personal.revision;this.remoteExists=!!personal.blob;
        }else{
          this.revision=remote.revision;this.remoteExists=!!remote.blob;
        }
        this.baseline=null;this.baselineInvalid=false;this.autoPaused=false;this.autoEnabled=false;this.passphrase='';
        this.restoringSession=false;
        try{
          if(selected!==session.vaultId)this.saveSession();
        }catch{}
        try{this.onRestored?.(this.status());}catch{}
        return true;
      }catch(error){
        this.token='';this.user='';this.sessionExpires=0;
        this.restoringSession=false;
        this.revision=null;this.remoteExists=false;
        if(/Unauthorized|Invalid token|HTTP 401|HTTP 403/i.test(String(error.message||error)))
          this.clearSessionFile();
        return false;
      }
    })();
    this.restoreBusy=task;
    try{return await task;}finally{if(this.restoreBusy===task)this.restoreBusy=null;}
  }
  async signOut(){
    let failed=false;
    try{if(this.token)await this.request('POST','/v1/auth/logout',{});}
    catch{failed=true;}
    this.logout();
    if(failed)throw Error('Local session cleared, but server token revocation could not be confirmed.');
    return this.status();
  }
  request(method,resource,payload) {
    const origin=serverOrigin(this.endpoint);
    const uri=new URL(resource,origin);
    if(uri.origin!==origin||uri.username||uri.password)
      throw Error('Sync requests must stay on the configured server');
    const secureOptions=this.certificates.options(origin);
    const token=this.token;
    const body=payload===undefined?null:JSON.stringify(payload);
    if(body && Buffer.byteLength(body)>1900000)throw Error('Sync payload is too large');
    return new Promise((resolve,reject)=>{
      const req=https.request(uri,{
          method,...secureOptions,timeout:resource==='/v1/vault/connect'?120000:12000,
        headers:{'Accept':'application/json',
          ...(body?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}:{}),
          ...(token?{'Authorization':'Bearer '+token}:{})}
      },res=>{
        const parts=[];let size=0;
        res.on('data',chunk=>{size+=chunk.length;if(size>2100000){req.destroy(Error('Large sync response'));return;}parts.push(chunk);});
        res.on('end',()=>{
          let output;
          try{output=JSON.parse(Buffer.concat(parts).toString('utf8'));}
          catch{return reject(Error('Invalid server response'));}
          if(res.statusCode>=400){
            if(res.statusCode===401&&token&&this.token===token&&resource!=='/v1/auth/logout')this.logout();
            return reject(Object.assign(Error(output.error||'Sync HTTP '+res.statusCode),{status:res.statusCode}));
          }
          resolve(output);
        });
      });
      req.on('timeout',()=>req.destroy(Error('Sync server timed out')));
      req.on('error',error=>{
        const message=tlsMessage(error);
        if(message===error.message){reject(error);return;}
        reject(Object.assign(Error(message),{code:error.code}));
      });
      if(body)req.write(body);
      req.end();
    });
  }
  async pairStart(input){
    if(this.token)throw Error('Sign out before pairing a different account');
    this.configureServer(input?.url||this.endpoint);
    const label=String(input.label||'ShiroTerm desktop').slice(0,70);
    const pending=await this.request('POST','/v1/device/start',{label});
    const portal=new URL(pending.portalUrl||'/console',this.endpoint);
    if(portal.origin!==this.endpoint||portal.username||portal.password)
      throw Error('The authorization page must belong to the configured server');
    this.pairing={id:pending.id,secret:pending.secret,code:pending.code,
      deadline:Date.now()+pending.expiresIn*1000};
    return {code:pending.code,expiresIn:pending.expiresIn,
      portalUrl:portal.href,server:this.endpoint};
  }
  cancelPairing(){
    this.pairing=null;
    // A request already in flight is allowed to finish, but cannot authorize
    // an intentionally cancelled pairing.
    return this.status();
  }
  async pairPoll(){
    if(this.token)return {status:'approved',...this.status()};
    const pairing=this.pairing;
    if(!pairing)return {status:'idle'};
    if(Date.now()>pairing.deadline){
      this.pairing=null;
      return {status:'expired'};
    }
    // React can have multiple consumers, and a status refresh may re-render
    // both. Only ONE request may consume the server's one-time pairing token.
    if(this.pairPollInFlight)return this.pairPollInFlight;
    const task=(async()=>{
      let result;
      try{
        result=await this.request('POST','/v1/device/poll',{
          id:pairing.id,secret:pairing.secret});
      }catch(error){
        if(this.pairing!==pairing)return {status:this.token?'approved':'idle'};
        if(/pairing request expired|pairing request consumed/i.test(String(error?.message||error))){
          this.pairing=null;return {status:'expired'};
        }
        throw error;
      }
      if(this.pairing!==pairing)return {status:this.token?'approved':'idle'};
      if(result.status==='pending')return {status:'pending'};
      if(result.status!=='approved'||typeof result.token!=='string'||!result.user)
        throw Error('Invalid device authorization response');
      this.token=result.token;this.user=result.user;this.pairing=null;
      this.sessionExpires=Number(result.expires)||0;
      try{this.saveSession();}catch{this.autoError='Unable to remember this device securely.';}
      this.baseline=null;this.passphrase='';
      try{
        const remote=await this.request('GET',this.snapshotPath);
        this.revision=remote.revision;this.remoteExists=!!remote.blob;
      }catch{
        // Device authorization succeeded even if fetching optional profile
        // metadata failed. The user can refresh Vaults after reconnecting.
        this.revision=null;this.remoteExists=false;
        this.autoError='Could not load profile metadata; reconnect to refresh.';
      }
      return {status:'approved',...this.status()};
    })();
    this.pairPollInFlight=task;
    try{return await task;}
    finally{if(this.pairPollInFlight===task)this.pairPollInFlight=null;}
  }
  async unlockProfiles(value,remember){
    this.requireLogin();
    this.checkKeyScope();
    const checkContext=this.captureContext();
    const passphrase=String(value||'');
    if(passphrase.length<12||passphrase.length>512)
      throw Error('Enter a separate profile encryption passphrase of at least 12 characters');
    const previous=this.captureVaultState();
    this.passphrase=passphrase;
    try{
      const remote=await this.request('GET',this.snapshotPath);
      checkContext();
      if(remote.blob){
        const data=this.decrypt(remote.blob);
        if(!['Sessions','Folders','Credentials','Macros'].every(k=>Array.isArray(data[k])))
          throw Error('Remote profile data is invalid');
      }
      this.baseline=null;this.baselineInvalid=false;this.autoPaused=false;this.autoEnabled=true;
      this.autoState='idle';this.autoError='';this.autoConflicts=[];
      this.retryAt=0;this.retryCount=0;
      try{this.loadBaseline();}
      catch{this.baselineInvalid=true;this.autoEnabled=false;this.autoPaused=true;this.autoState='error';
        this.autoError='The saved synchronization baseline cannot be verified. Review both copies before enabling automatic sync.';}
      this.revision=remote.revision;this.remoteExists=!!remote.blob;
      if(typeof remember==='boolean'){
        try{this.rememberUnlock(remember);}
        catch{this.autoError='The vault is unlocked for this session, but secure keyring storage failed.';}
      }
      return this.status();
    }catch(err){
      try{checkContext();this.applyVaultState(previous);}catch{}
      if(err.status===401)throw Error('The device session expired or was revoked. Pair this device again.');
      throw Error('Unable to unlock synchronized profiles: incorrect recovery passphrase or damaged backup');
    }
  }
  async login(input) {
    this.logout();
    this.configureServer(input?.url||this.endpoint);
    const username=String(input.username||'').trim().toLowerCase();
    const password=String(input.password||'');
    const passphrase=String(input.passphrase||'');
    if(!username||password.length<12||passphrase.length<12)
      throw Error('Enter the user, account password and a separate encryption passphrase (min. 12 characters)');
    const auth=await this.request('POST','/v1/auth/login',{username,password});
    this.token=auth.token;this.user=auth.user;this.passphrase=passphrase;
    this.sessionExpires=Number(auth.expires)||0;
    try{
      const remote=await this.request('GET',this.snapshotPath);
      this.revision=remote.revision;
      this.remoteExists=!!remote.blob;
    }catch(error){this.logout();throw error;}
    try{this.saveSession();}catch{this.autoError='Unable to remember device login securely.';}
    return this.status();
  }
  get snapshotPath(){return this.vaultId==='personal'?'/v1/snapshot':
    '/v1/profile-vaults/'+this.vaultId+'/snapshot';}
  get historyPath(){return this.vaultId==='personal'?'/v1/history':
    '/v1/profile-vaults/'+this.vaultId+'/history';}
  async listProfileVaults(){
    this.requireLogin();
    const data=await this.request('GET','/v1/profile-vaults');
    return data.vaults;
  }
  async createProfileVault(name){
    this.requireLogin();
    return this.request('POST','/v1/profile-vaults',{name});
  }
  async selectProfileVault(id){
    this.requireLogin();
    if(this.autoBusy||this.sweepBusy)throw Error('Wait for the current sync to finish');
    if(id!=='personal'&&!/^[a-f0-9]{32}$/.test(String(id)))
      throw Error('Invalid vault identifier');
    const checkContext=this.captureContext();
    const vaults=await this.listProfileVaults();
    checkContext();
    const next=vaults.find(v=>v.id===id);
    if(!next)throw Error('Vault not found or access denied');
    if(this.vaultId===id)return this.status();
    const path=id==='personal'?'/v1/snapshot':'/v1/profile-vaults/'+id+'/snapshot';
    const remote=await this.request('GET',path);
    checkContext();
    if(this.passphrase)this.vaultStates.set(this.vaultId,this.captureVaultState());
    this.store.activateVault(id);
    this.vaultId=id;this.vaultName=next.name;
    this.revision=remote.revision;this.remoteExists=!!remote.blob;
    this.passphrase='';this.baseline=null;this.autoEnabled=false;this.autoPaused=false;this.baselineInvalid=false;
    this.autoBusy=false;this.autoState='off';this.autoError='';
    this.autoConflicts=[];this.lastAutoSync=0;this.retryAt=0;this.retryCount=0;
    const saved=this.vaultStates.get(id);
    if(saved){this.applyVaultState(saved);this.vaultStates.delete(id);}
    else{
      const remembered=this.rememberedUnlocks()[id];
      if(remembered)try{await this.unlockProfiles(remembered);}catch{this.autoError='Unlock this vault again.';}
    }
    try{this.saveSession();}catch{this.autoError='Could not remember the selected vault.';}
    return this.status();
  }
  requireLogin() {if(!this.token)throw Error('Log in to Sync first');}
  requireEncryption(){this.requireLogin();if(!this.passphrase)
    throw Error('Unlock encrypted profiles with your separate recovery passphrase first');
    this.checkKeyScope();
  }
  async history(){
    this.requireLogin();
    const list=await this.request('GET',this.historyPath);
    return list.versions||[];
  }
  async restoreVersion(revision){
    this.requireEncryption();
    if(this.autoBusy)throw Error('Wait until automatic sync finishes.');
    if(!Number.isSafeInteger(revision)||revision<1)throw Error('Invalid snapshot revision');
    this.autoEnabled=false;this.autoPaused=true;this.autoState='off';
    const checkContext=this.captureContext();
    const previous=await this.request('GET',this.historyPath+'/'+revision);
    checkContext();
    const remote=await this.request('GET',this.snapshotPath);
    checkContext();
    if(!remote.blob)throw Error('Current server snapshot is missing');
    let data;
    try{data=this.decrypt(previous.blob);}
    catch{throw Error('Cannot decrypt this historical version');}
    if(!['Sessions','Folders','Credentials','Macros']
      .every(key=>Array.isArray(data[key])))
      throw Error('Historical snapshot has an invalid structure');
    const current=this.decrypt(remote.blob);
    if((current.PasswordSync===true&&data.PasswordSync!==true)||(current.WinBoxPasswordSync===true&&data.WinBoxPasswordSync!==true))
      throw Error('This historical version predates password synchronization. Choose a password-compatible revision to avoid removing saved credentials.');
    preserveSchema(data,current);
    const prepared=this.prepareLocal(data);
    await this.requireConnectionProtocol(data);
    checkContext();
    const saved=await this.request('PUT',this.snapshotPath,{
      expected_revision:remote.revision,blob:profileSchema(data)>1?this.encrypt(data):previous.blob});
    checkContext();
    this.applyLocal(data,prepared?this.prepareLocal(data):null);
    this.baseline=data;this.baselineInvalid=false;this.revision=saved.revision;this.remoteExists=true;
    this.autoConflicts=[];this.autoError='';
    this.saveBaseline();
    return {...this.status(),themePreferences:data.ThemePreferences||null};
  }
  vaultEnabled(){
    if(!this.token||!this.user||!this.endpoint||!this.store?.dir)return false;
    try{
      const saved=JSON.parse(fs.readFileSync(path.join(this.store.dir,'vaultwarden-integration.json'),'utf8'));
      return saved.enabled===true&&saved.user===this.user&&saved.endpoint===this.endpoint;
    }catch{return false;}
  }
  async setVaultEnabled(enabled){
    this.requireLogin();
    if(typeof enabled!=='boolean'||!this.store?.dir)throw Error('Invalid Vaultwarden integration preference.');
    if(this.vaultOperations||this.vaultPreferenceBusy)throw Error('A Vaultwarden operation is in progress. Try again shortly.');
    this.vaultPreferenceBusy=true;
    try{
    const scope={user:this.user,endpoint:this.endpoint,token:this.token,epoch:this.restoreEpoch};
    if(enabled){
      const features=await this.request('GET','/v1/capabilities');
      if(features.vaultManagement!==1)throw Error('Upgrade ShiroTerm Sync Server to enable Vaultwarden management.');
    }
    if(this.token!==scope.token||this.user!==scope.user||this.endpoint!==scope.endpoint||this.restoreEpoch!==scope.epoch||
       this.vaultOperations)throw Error('The active Sync account changed or a vault operation is running.');
    const file=path.join(this.store.dir,'vaultwarden-integration.json'),temp=file+'.'+crypto.randomUUID()+'.tmp';
    fs.mkdirSync(this.store.dir,{recursive:true});
    try{
      fs.writeFileSync(temp,JSON.stringify({enabled,user:scope.user,endpoint:scope.endpoint}),{mode:0o600,flag:'wx'});
      fs.renameSync(temp,file);
    }finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
    return this.vaultEnabled();
    }finally{this.vaultPreferenceBusy=false;}
  }
  async vaultRequest(method,resource,payload,guard){
    this.requireLogin();
    if(!this.vaultEnabled())throw Error('Enable Vaultwarden integration in Keychain first.');
    if(this.vaultPreferenceBusy)throw Error('Vaultwarden integration preference is changing.');
    const token=this.token,user=this.user,endpoint=this.endpoint,epoch=this.restoreEpoch;
    this.vaultOperations=(this.vaultOperations||0)+1;
    try{
      const sameAccount=()=>this.token===token&&this.user===user&&this.endpoint===endpoint&&this.restoreEpoch===epoch&&this.vaultEnabled();
        if(resource==='/v1/vault/password'||resource==='/v1/vault/connect'){
        const capabilities=await this.request('GET','/v1/capabilities');
        if(capabilities.vaultManagement!==1)throw Error('Upgrade ShiroTerm Sync Server to retrieve Vaultwarden passwords safely.');
          if(resource==='/v1/vault/connect'&&capabilities.vaultConnect!==1)
            throw Error('Upgrade ShiroTerm Sync Server to 0.3.5 or later to log in here, or use Server console.');
        if(!sameAccount())throw Error('The active Vaultwarden account changed. Reopen the vault.');
      }
      guard?.();
      const result=await this.request(method,resource,payload);
      if(!sameAccount())throw Error('The active Vaultwarden account changed. Reopen the vault.');
      return result;
    }finally{this.vaultOperations--;}
  }
  async vaultStatus(){
    if(!this.vaultEnabled())return {enabled:false,configured:false,connected:false,server:this.endpoint,
      account:'',lastSync:0,lastAttempt:0,lastError:'',expiresInSeconds:0,itemCount:0,syncIntervalSeconds:300};
    const status=await this.vaultRequest('GET','/v1/vault/status');
    const ready=this.loginVaultReady();
    const record=ready?this.store.config.VaultwardenLogin:null;
    const saved=record?.blob?this.readVaultLogin(record):null;
    return {...status,enabled:true,canSyncLogin:ready&&this.autoEnabled,
      loginVersion:record?.version||'',savedLogin:saved?{server:saved.server,email:saved.email}:null};
  }
  loginVaultReady(){
    return !!(this.vaultEnabled()&&this.passphrase&&!this.baselineInvalid&&this.vaultId==='personal'&&
      this.store.activeVaultId==='personal'&&this.store.config&&
      (!this.store.config.KeySyncScope||this.store.config.KeySyncScope===this.keyScope));
  }
  readVaultLogin(record){
    const data=this.decrypt(record.blob,'vaultwarden:'+this.keyScope+':'+record.version);
    if(typeof data.email!=='string'||!data.email||data.email.length>254||serverOrigin(data.server)!==data.server||
       typeof data.password!=='string'||!data.password||data.password.length>1024)
      throw Error('Invalid encrypted Vaultwarden login.');
    return data;
  }
  checkVaultLogin(version,write){
    if(!this.loginVaultReady()||write&&!this.autoEnabled)
      throw Error('Unlock Personal and enable synchronization before saving your Vaultwarden login.');
    if(version!==(this.store.config.VaultwardenLogin?.version||''))
      throw Error('Vaultwarden login changed. Refresh before continuing.');
  }
  saveVaultLogin(expected,login){
    this.checkVaultLogin(expected,true);
    const version=crypto.randomUUID();
    const blob=login?this.encrypt({PasswordSync:true,server:login.server,email:login.email,password:login.password},
      'vaultwarden:'+this.keyScope+':'+version):null;
    this.store.commitConfig({...this.store.config,KeySyncScope:this.keyScope,
      SyncedPasswords:this.store.config.SyncedPasswords||[],VaultwardenLogin:{version,blob}});
  }
  forgetVaultLogin(version){
    if(!version)throw Error('No saved Vaultwarden login.');
    this.saveVaultLogin(version,null);
  }
  async vaultSync(){return this.vaultRequest('POST','/v1/vault/sync',{});}
  async vaultConnect(input){
    const useSaved=input?.useSaved===true,save=input?.syncLogin===true;
    const expected=input?.loginVersion,phrase=this.passphrase;
    const guard=()=>{
      if(this.passphrase!==phrase)throw Error('Personal vault changed. Refresh before continuing.');
      this.checkVaultLogin(expected,save);
    };
    if(useSaved||save)guard();
    if(useSaved){
      const record=this.store.config.VaultwardenLogin;
      if(!record?.blob||save||input.password)throw Error('Select one Vaultwarden sign-in method.');
      const saved=this.readVaultLogin(record);
      if(saved.server!==input.server||saved.email!==input.email)
        throw Error('The saved login belongs to a different Vaultwarden address or email.');
      input={...input,password:saved.password};
    }
    if(!input||typeof input.email!=='string'||!input.email.trim()||input.email.length>254||
       typeof input.password!=='string'||!input.password||input.password.length>1024||
       (input.code!==undefined&&(typeof input.code!=='string'||!/^([0-9]{6,12})?$/.test(input.code))))
      throw Error('Enter your Vaultwarden email, master password and optional authenticator code.');
    const server=serverOrigin(input.server);
    const email=input.email.trim();
    const result=await this.vaultRequest('POST','/v1/vault/connect',
      {server,email,password:input.password,code:input.code||''},useSaved||save?guard:undefined);
    if(save){
      guard();
      if(!result.connected||result.server!==server||result.account!==email)
        throw Error('Could not verify the connected Vaultwarden account. Login was not saved.');
      this.saveVaultLogin(expected,{server,email,password:input.password});
    }
    return result;
  }
  async vaultItems(){return this.vaultRequest('GET','/v1/vault/items');}
  async vaultDisconnect(){return this.vaultRequest('POST','/v1/vault/disconnect',{});}
  async vaultPassword(itemId,expectedUsername){if(typeof expectedUsername!=='string'||!expectedUsername)throw Error('A linked Vaultwarden username is required.');const response=await this.vaultRequest('POST','/v1/vault/password',{itemId,expectedUsername});return response.password;}
  async vaultCreateItem(input){return this.vaultRequest('POST','/v1/vault/item/create',input);}
  async vaultUpdateItem(input){return this.vaultRequest('POST','/v1/vault/item/update',input);}
  async vaultDeleteItem(input){return this.vaultRequest('POST','/v1/vault/item/delete',input);}
  async requireConnectionProtocol(data){
    if(profileSchema(data)<3)return;
    let response;
    try{response=await this.request('GET','/v1/capabilities');}
    catch{throw Error('Upgrade ShiroTerm Sync Server to synchronize this vault format (including WinBox passwords).');}
    if(response.syncProtocol<profileSchema(data)||!Number.isInteger(response.syncProtocol))
      throw Error('Upgrade ShiroTerm Sync Server to synchronize this vault format (including WinBox passwords).');
  }
  envelopeContext(version){
    const prefix=version===5?'shiroterm-credential-profile-v5:':version===4?'shiroterm-password-profile-v4:':version===2?'shiroterm-key-profile-v2:':'shiroterm-connection-profile-v3:';
    return Buffer.from(prefix+JSON.stringify([this.user,this.vaultId]));
  }
  encrypt(data,purpose='') {
    if(!this.passphrase)throw Error('Profile encryption is locked');
    const version=profileSchema(data);
    let salt;
    do{salt=crypto.randomBytes(16);}
    while(version===1&&envelopeSchema(salt)>1);
    if(version>1)Buffer.from(envelopeMarkers[version],'hex').copy(salt);
    const iv=crypto.randomBytes(12);
    const key=crypto.scryptSync(this.passphrase,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
    const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
    try{
      if(version>1)cipher.setAAD(purpose?Buffer.from(purpose):this.envelopeContext(version));
      const body=Buffer.concat([cipher.update(JSON.stringify(data),'utf8'),cipher.final()]);
      return {salt:salt.toString('base64'),iv:iv.toString('base64'),
        tag:cipher.getAuthTag().toString('base64'),data:body.toString('base64')};
    }finally{key.fill(0);}
  }
  decrypt(blob,purpose='') {
    if(!this.passphrase)throw Error('Profile encryption is locked');
    const salt=Buffer.from(blob.salt,'base64'),iv=Buffer.from(blob.iv,'base64');
    const key=crypto.scryptSync(this.passphrase,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
    try{
      const decipher=crypto.createDecipheriv('aes-256-gcm',key,iv);
      const version=envelopeSchema(salt);
      if(purpose&&version!==5)throw Error('Invalid encrypted login format.');
      if(version>1)decipher.setAAD(purpose?Buffer.from(purpose):this.envelopeContext(version));
      decipher.setAuthTag(Buffer.from(blob.tag,'base64'));
      const plaintext=Buffer.concat([decipher.update(Buffer.from(blob.data,'base64')),decipher.final()]);
      try{
        const data=JSON.parse(plaintext.toString('utf8'));
        if(profileSchema(data)!==version||data.Sessions?.some(h=>h.WinBoxAuth!==undefined)&&version<4||
           [...(data.Sessions||[]),...(data.Credentials||[])].some(h=>h.PasswordAuth!==undefined)&&version!==5)throw Error('Vault schema mismatch');
        return data;
      }
      catch{throw Error('The decrypted profile snapshot is not valid JSON.');}
      finally{plaintext.fill(0);}
    }finally{key.fill(0);}
  }
  snapshot(themePreferences=null){
    const local=this.store.list();
    const keys=this.store.snapshotSshKeys?.()??[];
    const passwords=this.store.snapshotWinBoxSecrets?.()??null;
    const syncedPasswords=this.store.snapshotPasswords?.()??null;
    const ids=new Set(keys.map(key=>key.Id));
    const includesConnections=this.baseline?.ConnectionPresets!==undefined||local.ConnectionPresets!==undefined||
      local.Sessions.some(host=>['SERIAL','WINBOX'].includes(host.Protocol)||host.DeviceId||host.WebFig);
    return {Sessions:local.Sessions.map(({KeyFile,KeyId,HasStoredPassword,WinBoxPasswordVersion,PasswordVersion,LocalVaultId,SerialPort,SerialIdentity,WinBoxPath,...h})=>
      ({...h,...(ids.has(KeyId)?{KeyId}:{}),...(syncedPasswords?.has('host:'+h.Id)?{PasswordAuth:syncedPasswords.get('host:'+h.Id)}:{}),...(h.Protocol==='WINBOX'&&passwords?.has(h.Id)?{WinBoxAuth:passwords.get(h.Id)}:{})})),
      ...(passwords!==null||this.baseline?.WinBoxPasswordSync===true?{WinBoxPasswordSync:true}:{}),
      ...(syncedPasswords!==null||this.baseline?.PasswordSync===true?{PasswordSync:true}:{}),
      ...(this.store.config?.VaultwardenLogin?{VaultwardenLogin:this.store.config.VaultwardenLogin,PasswordSync:true}:{}),
      Folders:local.Folders,Credentials:local.Credentials.map(({HasStoredPassword,PasswordVersion,LocalVaultId,...c})=>({...c,...(syncedPasswords?.has('credential:'+c.Id)?{PasswordAuth:syncedPasswords.get('credential:'+c.Id)}:{})})),
      Macros:local.Macros,ThemePreferences:themePreferences,imported:true,
      ...(includesConnections?{ConnectionPresets:local.ConnectionPresets??[]}:{}),
      ...(keys.length||this.baseline?.SshKeys!==undefined?{SshKeys:keys}:{})};
  }
  prepareLocal(data){
    if(data.VaultwardenLogin!==undefined){
      if(this.vaultId!=='personal'||data.PasswordSync!==true||!data.VaultwardenLogin)
        throw Error('Vaultwarden sign-in is only available in Personal.');
      if(data.VaultwardenLogin.blob!==null)this.readVaultLogin(data.VaultwardenLogin);
    }
    return this.store.prepareSynced?.(data,profileSchema(data)>1?this.keyScope:undefined);
  }
  applyLocal(data,prepared){
    if(prepared)this.store.commitConfig(prepared);
    else this.store.replaceSynced(data);
  }
  async upload(allowReplace=false,themePreferences=null) {
    this.requireEncryption();
    if(this.autoBusy)throw Error('Wait until automatic sync finishes.');
    this.autoEnabled=false;this.autoState='off';
    const checkContext=this.captureContext();
    const remote=await this.request('GET',this.snapshotPath);
    checkContext();
    if(remote.revision!==this.revision)throw Error('Conflict: remote configuration changed. Download and review it first.');
    if(remote.blob&&!allowReplace)throw Error('Remote data exists. Confirm replacement before uploading.');
    const payload=this.snapshot(themePreferences);
    if(remote.blob){
      const existing=this.decrypt(remote.blob);
      if((existing.PasswordSync===true&&payload.PasswordSync!==true)||(existing.WinBoxPasswordSync===true&&payload.WinBoxPasswordSync!==true))throw Error('Synchronize the password-compatible vault before replacing it.');
      preserveSchema(payload,existing);
    }
    await this.requireConnectionProtocol(payload);
    checkContext();
    if(profileSchema(payload)>1)this.store.bindKeySyncScope?.(this.keyScope);
    const response=await this.request('PUT',this.snapshotPath,{
      expected_revision:this.revision,blob:this.encrypt(payload)});
    checkContext();
    this.revision=response.revision;this.remoteExists=true;
    this.baseline=payload;this.baselineInvalid=false;this.autoEnabled=!this.autoPaused;this.autoConflicts=[];this.autoError='';
    this.autoState=this.autoEnabled?'idle':'off';
    this.saveBaseline();
    return this.status();
  }
  async download() {
    this.requireEncryption();
    if(this.autoBusy)throw Error('Wait until automatic sync finishes.');
    this.autoEnabled=false;this.autoState='off';
    const checkContext=this.captureContext();
    const remote=await this.request('GET',this.snapshotPath);
    checkContext();
    if(!remote.blob)throw Error('No remote backup for this account');
    let data;
    try{data=this.decrypt(remote.blob);}
    catch{throw Error('Decryption failed: incorrect encryption passphrase or damaged snapshot');}
    if(!Array.isArray(data.Sessions)||!Array.isArray(data.Folders)||
      !Array.isArray(data.Credentials)||!Array.isArray(data.Macros))
      throw Error('Invalid synced profile data');
    this.applyLocal(data,this.prepareLocal(data));
    this.revision=remote.revision;this.remoteExists=true;
    this.baseline=data;this.baselineInvalid=false;this.autoEnabled=!this.autoPaused;this.autoConflicts=[];this.autoError='';
    this.autoState=this.autoEnabled?'idle':'off';
    this.saveBaseline();
    return {...this.status(),themePreferences:data.ThemePreferences||null};
  }
  setAuto(enabled){
    this.requireEncryption();
    if(enabled&&this.baselineInvalid)
      throw Error('Review the unverified local and remote copies before resuming synchronization.');
    if(this.autoBusy)throw Error('Synchronization is currently running.');
    this.autoEnabled=enabled===true;this.autoPaused=!this.autoEnabled;
    this.retryAt=0;this.retryCount=0;
    this.autoState=this.autoEnabled?'idle':'off';
    if(!this.autoEnabled){this.autoError='';this.autoConflicts=[];}
    this.saveBaseline();
    return this.status();
  }
  async autoTick(themePreferences=null){
    if(!this.autoEnabled||!this.token)return {...this.status(),changedLocal:false};
    if(this.autoBusy)return {...this.status(),changedLocal:false};
    if(!this.passphrase)return {...this.status(),changedLocal:false};
    const scope=this.keyScope,token=this.token;
    this.autoBusy=true;this.autoState='checking';
    try{
      this.checkKeyScope();
      const local=this.snapshot(themePreferences),before=this.baseline;
      const remote=await this.request('GET',this.snapshotPath);
      if(this.keyScope!==scope||this.token!==token)return this.status();
      if(!Number.isSafeInteger(remote.revision)||remote.revision<0)throw Error('Invalid remote revision.');
      if(!remote.blob&&(before||remote.revision!==0))throw Error('Server snapshot disappeared; automatic synchronization stopped.');
      if(before&&this.remoteExists&&Number.isSafeInteger(this.revision)&&remote.revision<this.revision)
        throw Error('Server snapshot revision went backwards; review before synchronizing.');
      let theirs;
      try{theirs=remote.blob?this.decrypt(remote.blob):emptyProfile();}
      catch{throw Error('Cannot decrypt remote snapshot. Check the encryption passphrase.');}
      if(!validProfile(theirs))throw Error('Invalid remote snapshot structure.');
      // Without a common ancestor, consider both copies additions; never infer deletions.
      // Keep the existing server theme on first contact instead of treating defaults as edits.
      const base=before||emptyProfile();
      const initialLocal=before||!remote.blob?local:{...local,ThemePreferences:theirs.ThemePreferences??null};
      // An edit during GET invalidates the snapshot, including any apparent conflict.
      const retryLocalEdit=()=>{
        this.autoState='retrying';this.autoError='';this.autoConflicts=[];
        this.retryAt=Date.now()+1000;
        return {...this.status(),changedLocal:false};
      };
      if(!equal(local,this.snapshot(themePreferences)))return retryLocalEdit();
      const {merged,conflicts}=mergeProfiles(base,initialLocal,theirs);
      if(conflicts.length){
        this.autoConflicts=conflicts;this.autoState='conflict';
        this.autoError='Concurrent edits need manual resolution; no data was overwritten.';
        this.lastConflictRevision=remote.revision;
        return {...this.status(),changedLocal:false};
      }
      const remoteNeedsWrite=!remote.blob||!equal(merged,theirs);
      const localNeedsApply=!equal(merged,local);
      // Validate before writing; prepare again at commit time to keep device-only settings.
      if(localNeedsApply)this.prepareLocal(merged);
      let revision=remote.revision;
      if(remoteNeedsWrite){
        await this.requireConnectionProtocol(merged);
        if(this.keyScope!==scope||this.token!==token)return this.status();
        if(!equal(local,this.snapshot(themePreferences)))return retryLocalEdit();
        this.store.bindKeySyncScope?.(scope);
        const saved=await this.request('PUT',this.snapshotPath,{
          expected_revision:remote.revision,blob:this.encrypt(merged)});
        revision=saved.revision;
      }
      if(this.keyScope!==scope||this.token!==token)return this.status();
      let changedLocal=false;
      if(localNeedsApply){
        const current=this.snapshot(themePreferences);
        if(!equal(local,current)){
          // Preserve edits made during the PUT. Rebase them on the acknowledged merge.
          const rebased=mergeProfiles(local,current,merged);
          if(rebased.conflicts.length){
            this.autoConflicts=rebased.conflicts;this.autoState='conflict';
            this.autoError='Profiles changed during synchronization. Review the conflict; local changes were retained.';
            this.lastConflictRevision=revision;
            return {...this.status(),changedLocal:false};
          }
          this.applyLocal(rebased.merged,this.prepareLocal(rebased.merged));
        }else this.applyLocal(merged,this.prepareLocal(merged));
        changedLocal=true;
      }
      this.store.bindKeySyncScope?.(scope);
      const established=!before;
      this.baseline=merged;this.revision=revision;this.remoteExists=true;
      this.autoConflicts=[];this.autoError='';this.autoState='idle';
      this.lastAutoSync=Date.now();
      if(established||remoteNeedsWrite||localNeedsApply)this.saveBaseline();
      this.retryAt=0;this.retryCount=0;
      return {...this.status(),changedLocal,
        themePreferences:changedLocal?(merged.ThemePreferences||null):null};
    }catch(error){
      if(this.keyScope!==scope||this.token!==token)return this.status();
      if(error.status===401||error.status===403){
        this.logout();
        this.autoError='Device access has expired or been revoked. Pair this device again.';
        return {...this.status(),changedLocal:false};
      }
      this.autoError=error instanceof Error?error.message:String(error);
      this.autoState=error.status===409?'retrying':'error';
      this.retryCount=Math.min(6,(this.retryCount||0)+1);
      this.retryAt=Date.now()+(error.status===409?1000:Math.min(60000,2000*2**this.retryCount));
      return {...this.status(),changedLocal:false};
    }finally{if(this.keyScope===scope&&this.token===token)this.autoBusy=false;}
  }
  shouldReconcile(remoteRevision,themePreferences){
    if(!this.autoEnabled||!this.passphrase||Date.now()<(this.retryAt||0))return false;
    if(!this.baseline||!this.lastAutoSync||!Number.isSafeInteger(remoteRevision)||remoteRevision!==this.revision)return true;
    try{return !equal(this.snapshot(themePreferences),this.baseline);}
    catch{return true;}
  }
  async autoSweep(themePreferences=null){
    if(this.manualBusy||this.sweepBusy||this.restoringSession||!this.token)
      return {...this.status(),changedLocal:false};
    this.sweepBusy=true;
    let complete;this.sweepDone=new Promise(resolve=>{complete=resolve;});
    const token=this.token,endpoint=this.endpoint,user=this.user,epoch=this.restoreEpoch;
    const sameAccount=()=>this.token===token&&this.endpoint===endpoint&&this.user===user&&this.restoreEpoch===epoch;
    let active={...this.status(),changedLocal:false};
    try{
      const remembered=this.rememberedUnlocks();
      if(!this.passphrase&&remembered[this.vaultId]&&Date.now()>=(this.retryAt||0)){
        try{await this.unlockProfiles(remembered[this.vaultId]);}
        catch{this.retryAt=Date.now()+60000;this.autoError='Remembered vault could not be unlocked; retrying.';}
      }
      if(!sameAccount())return this.status();
      if(Date.now()<(this.metadataRetryAt||0))return active;
      if(!this.passphrase&&!this.vaultStates.size&&!Object.keys(remembered).length)return active;
      // Fetch one small revision list instead of downloading/decrypting every snapshot.
      try{
        this.authorizedVaults=await this.listProfileVaults();
        this.vaultListAt=Date.now();this.metadataFailures=0;this.metadataRetryAt=0;
      }catch(error){
        if(!sameAccount())return this.status();
        if(error.status===401||error.status===403){this.logout();this.autoError='Device access has expired or been revoked. Pair this device again.';return this.status();}
        this.metadataFailures=Math.min(5,(this.metadataFailures||0)+1);
        this.metadataRetryAt=Date.now()+Math.min(60000,1000*2**this.metadataFailures);
        if(this.autoEnabled){this.autoState='error';this.autoError='Sync server unavailable; local changes retained.';}
        return {...this.status(),changedLocal:false};
      }
      if(!sameAccount())return this.status();
      const activeThemes=this.vaultId==='personal'?themePreferences:(this.baseline?.ThemePreferences??null);
      const activeRemote=this.authorizedVaults.find(v=>v.id===this.vaultId);
      if(activeRemote&&this.shouldReconcile(activeRemote.revision,activeThemes))
        active=await this.autoTick(activeThemes);
      else if(activeRemote&&this.autoEnabled&&this.autoState==='error'&&this.baseline&&Date.now()>=(this.retryAt||0)&&activeRemote.revision===this.revision){
        this.autoState='idle';this.autoError='';active={...this.status(),changedLocal:false};
      }
      if(this.vaultId!=='personal')active.themePreferences=null;
      if(!sameAccount())return this.status();
      if(!this.store?.forkVault||this.manualBusy)return active;
      if(!sameAccount())return this.status();
      const candidates=(this.authorizedVaults||[]).filter(v=>v.id!==this.vaultId&&
        (this.vaultStates.get(v.id)?.passphrase||remembered[v.id]));
      if(!candidates.length)return active;
      // One inactive vault per sweep, with an independent retry budget.
      const available=candidates.filter(v=>{
        const state=this.vaultStates.get(v.id);
        return !state||Date.now()>=(state.retryAt||0)&&(!state.passphrase||state.autoEnabled);
      });
      if(!available.length)return active;
      const changed=available.filter(v=>!this.vaultStates.get(v.id)?.lastAutoSync||v.revision!==this.vaultStates.get(v.id)?.revision);
      const pool=changed.length?changed:available;
      const v=pool[this.sweepCursor++%pool.length];
      const parked=this.vaultStates.get(v.id);
      if(parked&&(Date.now()<(parked.retryAt||0)||(parked.passphrase&&!parked.autoEnabled)))return active;
      let worker;
      try{worker=new SyncClient(this.store.forkVault(v.id));}
      catch{return active;}
      Object.assign(worker,{token,endpoint,user,vaultId:v.id,vaultName:v.name});
      worker.request=async(...args)=>{
        if(!sameAccount())throw Error('Sync account changed.');
        const result=await this.request(...args);
        if(!sameAccount())throw Error('Sync account changed.');
        return result;
      };
      // The parent owns session revocation and remembered unlocks.
      worker.logout=()=>{worker.token='';worker.passphrase='';return worker.status();};
      try{
        if(parked?.passphrase)worker.applyVaultState(parked);
        else await worker.unlockProfiles(remembered[v.id]);
        const themes=v.id==='personal'?themePreferences:(worker.baseline?.ThemePreferences??null);
        if(sameAccount()&&worker.shouldReconcile(v.revision,themes)){
          const result=await worker.autoTick(themes);
          // Global preferences live in Personal even if another vault is selected.
          if(v.id==='personal'&&result.changedLocal&&result.themePreferences){
            active.themePreferences=result.themePreferences;
            active.changedLocal=true;
          }
        }
      }catch{worker.autoState='error';worker.autoError='Vault could not be synchronized.';worker.retryAt=Date.now()+60000;}
      if(sameAccount())this.vaultStates.set(v.id,worker.captureVaultState());
      return {...this.status(),changedLocal:active.changedLocal,themePreferences:active.themePreferences};
    }finally{this.sweepBusy=false;this.sweepDone=null;complete();}
  }
  resolveKeepLocal(themePreferences=null){return this.resolveConflict('local',themePreferences);}
  resolveKeepRemote(themePreferences=null){return this.resolveConflict('remote',themePreferences);}
  async resolveConflict(preference,themePreferences=null){
    this.requireEncryption();
    if(this.autoState!=='conflict'||!this.autoConflicts.length)
      throw Error('There is no pending synchronization conflict to resolve.');
    if(this.autoBusy)throw Error('Synchronization already running');
    const checkContext=this.captureContext();
    const remote=await this.request('GET',this.snapshotPath);
    checkContext();
    if(remote.revision!==this.lastConflictRevision)
      throw Error('Server changed again. Check synchronization conflicts before overwriting.');
    if(!remote.blob)throw Error('Server snapshot missing');
    const theirs=this.decrypt(remote.blob);
    const local=this.snapshot(themePreferences);
    const {merged:payload}=mergeProfiles(this.baseline||emptyProfile(),local,theirs,preference);
    preserveSchema(payload,theirs);
    await this.requireConnectionProtocol(payload);
    checkContext();
    if(!equal(local,this.snapshot(themePreferences)))throw Error('Local profiles changed. Review conflicts again.');
    this.store.bindKeySyncScope?.(this.keyScope);
    const changed=!equal(payload,local);
    if(changed)this.prepareLocal(payload);
    const saved=equal(payload,theirs)?{revision:remote.revision}:
      await this.request('PUT',this.snapshotPath,{expected_revision:remote.revision,blob:this.encrypt(payload)});
    checkContext();
    if(changed){
      if(!equal(local,this.snapshot(themePreferences)))
        throw Error('Local profiles changed during sync. Reconciliation will retry.');
      this.applyLocal(payload,this.prepareLocal(payload));
    }
    this.baseline=payload;this.baselineInvalid=false;this.revision=saved.revision;this.remoteExists=true;
    this.autoConflicts=[];this.autoError='';this.autoState='idle';
    this.autoEnabled=true;this.autoPaused=false;
    this.lastAutoSync=Date.now();
    this.saveBaseline();
    return {...this.status(),changedLocal:changed,themePreferences:changed?(payload.ThemePreferences||null):null};
  }
}
module.exports={SyncClient};
