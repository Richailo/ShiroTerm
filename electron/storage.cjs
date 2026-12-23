'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {secureStorageAvailable}=require('./secure-storage.cjs');
const sshKeys=require('./ssh-keys.cjs');
const {equal,sameTarget}=require('./sync-merge.cjs');
function assertUnchanged(current,expected,normalize=x=>x){
  if(expected===undefined)return;
  if(expected===null?!current:!!current&&equal(normalize(current),normalize(expected)))return;
  throw Error('This record changed on another device. Reopen it before saving or deleting. Your draft was not saved.');
}
// Rebase independent edits without discarding either device's work. Deletes and
// secret writes still use strict comparisons and separate password versions.
function mergeEdit(current,draft,expected,normalize=x=>x,identity=[]){
  if(expected===undefined)return draft;
  if(expected===null||!current){assertUnchanged(current,expected,normalize);return draft;}
  const live=normalize(current),base=normalize(expected),next=normalize(draft),merged={...live};
  if(live.Id!==base.Id||next.Id!==base.Id||
     identity.some(key=>!equal(live[key],base[key]))&&identity.some(key=>!equal(live[key],next[key])))
    throw Error('This record changed on another device. Reopen it to review the connection identity before saving.');
  for(const key of new Set([...Object.keys(base),...Object.keys(next)])){
    if(equal(next[key],base[key]))continue;
    if(!equal(live[key],base[key])&&!equal(live[key],next[key]))
      throw Error('This record changed on another device ('+key+'). Your draft is still open; reopen the record to review the latest changes.');
    if(next[key]===undefined)delete merged[key];else merged[key]=next[key];
  }
  return merged;
}
const detectionFields=['DetectedPlatform','DetectedRole','DetectedVersion','DetectedAt'];
function editableHost(raw){
  const host=normalizeHost(raw);
  for(const key of detectionFields)delete host[key];
  return host;
}
const {connectionFields,BUILTIN_PRESETS,normalizeConnectionSettings,normalizePreset}=require('./connection-profiles.cjs');

const isValidPort = value => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 65535;
const text = (value, max = 2048) => String(value ?? '').slice(0, max);
function normalizeHost(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid host record');
  const protocol = text(raw.Protocol ?? raw.protocol ?? 'SSH', 16).toUpperCase();
  const Host = text(raw.Host ?? raw.host, 253).trim();
  if ((!Host&&protocol!=='SERIAL')||(Host&&!/^[\x21-\x7e]+$/.test(Host)))
    throw new Error('Host address is required');
  return {
    Id: text(raw.Id ?? raw.id ?? crypto.randomUUID(), 100) || crypto.randomUUID(),
    Name: text(raw.Name ?? raw.name ?? Host, 128).trim() || Host || 'Serial Console',
    Host, Protocol: ['SSH','SFTP','RDP','TELNET','SERIAL','WINBOX'].includes(protocol) ? protocol : 'SSH',
    Port: isValidPort(raw.Port ?? raw.port) ? Number(raw.Port ?? raw.port) :
      protocol==='RDP'?3389:protocol==='TELNET'?23:protocol==='WINBOX'?8291:22,
    User: text(raw.User ?? raw.user ?? '', 128),
    CredentialId: text(raw.CredentialId ?? raw.credentialId ?? '', 100),
    FolderId: text(raw.FolderId ?? raw.folderId ?? '', 100),
    Tags: text(raw.Tags ?? raw.tags ?? '', 320),
    Notes: text(raw.Notes ?? raw.notes ?? '', 4096),
    Favorite: !!(raw.Favorite ?? raw.favorite),
    KeyFile: text(raw.KeyFile ?? raw.keyFile ?? '', 1024),
    ...(sshKeys.uuid.test(raw.KeyId||'')?{KeyId:raw.KeyId}:{}),
    JumpHost: text(raw.JumpHost ?? raw.jumpHost ?? '', 253),
    AutoReconnect: !!(raw.AutoReconnect ?? raw.autoReconnect),
    ...(raw.RequireHybridKex===true?{RequireHybridKex:true}:{}),
    ...(raw.RequirePqHostKey===true?{RequirePqHostKey:true}:{}),
    DetectedPlatform:text(raw.DetectedPlatform||'',24),
    DetectedRole:text(raw.DetectedRole||'',24),
    DetectedVersion:text(raw.DetectedVersion||'',95),
    DetectedAt:text(raw.DetectedAt||'',40),
    PlatformOverride:text(raw.PlatformOverride||'',24),
    SshKeepAliveSeconds: Math.max(5,Math.min(300,Number(raw.SshKeepAliveSeconds)||30)),
    ...connectionFields(raw,protocol)
  };
}
function normalizeFolders(rows) {
  return (Array.isArray(rows) ? rows : []).slice(0,2000).map(f => ({
    Id: text(f.Id || f.id || crypto.randomUUID(), 100),
    Name: text(f.Name || f.name || 'Folder', 128),
    ParentId: text(f.ParentId || f.parentId || '', 100)
  }));
}
function normalizeCredential(raw) {
  if(!raw || typeof raw !== 'object')throw new Error('Invalid credential');
  return {
    Id:text(raw.Id ?? raw.id ?? crypto.randomUUID(),100)||crypto.randomUUID(),
    Name:text(raw.Name ?? raw.name ?? 'Credential',128).trim()||'Credential',
    User:text(raw.User ?? raw.user ?? '',128),
    Notes:text(raw.Notes ?? raw.notes ?? '',2048),
    VaultItemId:text(raw.VaultItemId ?? '',64)
  };
}
function importLegacyJson(data) {
  if (!data || typeof data !== 'object') throw new Error('Invalid legacy configuration');
  return {
    Sessions: (Array.isArray(data.Sessions) ? data.Sessions : [])
      .slice(0,10000).flatMap(h => { try{return [normalizeHost(h)];}catch{return [];} }),
    Folders: normalizeFolders(data.Folders),
    Credentials:(Array.isArray(data.Credentials)?data.Credentials:[])
      .slice(0,2000).flatMap(c=>{try{return [normalizeCredential(c)];}catch{return [];} }),
    Macros:(Array.isArray(data.Macros)?data.Macros:[]).slice(0,5000).map(m=>({
      Id:text(m.Id||crypto.randomUUID(),100),
      Name:text(m.Name||'Snippet',128),
      Command:text(m.Command||'',16384)
    })),
    imported: true
  };
}
function safeRead(file) {
  try { return JSON.parse(fs.readFileSync(file,'utf8')); }
  catch(e) { if(e.code==='ENOENT') return null; throw e; }
}
function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=file+'.'+crypto.randomUUID()+'.tmp';
  const fd=fs.openSync(temp,'wx',0o600);
  try {
    try { fs.writeFileSync(fd,JSON.stringify(data,null,2)); }
    finally { fs.closeSync(fd); }
    if(fs.existsSync(file)) fs.copyFileSync(file,file+'.backup');
    fs.renameSync(temp,file);
  } finally { if(fs.existsSync(temp))fs.unlinkSync(temp); }
}
class Store {
  constructor(dir,safeStorage) {
    this.dir=dir; this.safeStorage=safeStorage;
    this.configFile=path.join(dir,'profiles-v2.json');
    this.activeVaultId='personal';
    this.secretFile=path.join(dir,'secrets-v2.json');
    this.knownFile=path.join(dir,'known-hosts-v2.json');
    const legacy=process.env.LOCALAPPDATA?
      path.join(process.env.LOCALAPPDATA,'ShiroTerm','ProfileData','config.json'):null;
    let config=safeRead(this.configFile);
    if(!config) {
      const raw=legacy && fs.existsSync(legacy) ? safeRead(legacy) : null;
      config=raw ? importLegacyJson(raw) : {Sessions:[],Folders:[],imported:false};
      atomicWrite(this.configFile,config);
    }
    this.config=config;
    if(!Array.isArray(this.config.Macros))this.config.Macros=[];
    if(!Array.isArray(this.config.Credentials)) {
      const source=legacy && fs.existsSync(legacy)?safeRead(legacy):null;
      this.config.Credentials=source?importLegacyJson(source).Credentials:[];
      atomicWrite(this.configFile,this.config);
    }
    this.secrets=safeRead(this.secretFile)||{};
    this.known=safeRead(this.knownFile)||{};
  }
  activateVault(id) {
    if(id!=='personal' && (typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id)))
      throw Error('Invalid profile vault identifier');
    if(id===this.activeVaultId)return this.list();
    const destination=id==='personal'?path.join(this.dir,'profiles-v2.json'):
      path.join(this.dir,'profiles-vault-'+id+'.json');
    const next=safeRead(destination)||{Sessions:[],Folders:[],Credentials:[],Macros:[],imported:true};
    if(!Array.isArray(next.Sessions)||!Array.isArray(next.Folders)||
       !Array.isArray(next.Credentials)||!Array.isArray(next.Macros))
      throw Error('Vault profile file has invalid structure');
    // Every vault has a separate local file. Existing personal profiles stay untouched.
    if(!fs.existsSync(destination))atomicWrite(destination,next);
    const secretFile=id==='personal'?path.join(this.dir,'secrets-v2.json'):path.join(this.dir,'secrets-vault-'+id+'.json');
    const secrets=safeRead(secretFile)||{};
    this.secretFile=secretFile;this.secrets=secrets;
    this.configFile=destination;
    this.config=next;
    this.activeVaultId=id;
    return this.list();
  }
  forkVault(id) {
    if(id===this.activeVaultId)throw Error('Use the active store for the selected vault.');
    const fork=Object.create(Store.prototype);
    Object.assign(fork,this);
    fork.activateVault(id);
    return fork;
  }
  winBoxSecret(id){
    return (this.config.WinBoxSecrets||[]).find(row=>row.Id===id);
  }
  saveWinBoxPassword(id,password,expectedVersion,expectedHost){
    this.assertVault(expectedHost);
    const host=this.config.Sessions.find(row=>row.Id===id&&row.Protocol==='WINBOX');
    if(!host)throw Error('WinBox host was not found.');
    if(password)assertUnchanged(host,expectedHost,editableHost);
    if(typeof password!=='string'||password.length>4096)throw Error('Invalid WinBox password.');
    const previous=this.winBoxSecret(id);
    if(expectedVersion!==(previous?.Version||''))throw Error('The saved password changed on another device. Reopen this host.');
    if(!secureStorageAvailable(this.safeStorage))throw Error('Secure credential storage unavailable.');
    const rows=(this.config.WinBoxSecrets||[]).filter(row=>row.Id!==id);
    const Version=password?crypto.randomUUID():'';
    if(password)rows.push({Id:id,Version,Sealed:this.safeStorage.encryptString(password).toString('base64')});
    // Commit local sealed secrets and host data together, isolated per vault.
    this.commitConfig({...this.config,WinBoxSecrets:rows});
    return Version;
  }
  snapshotWinBoxSecrets(){
    if(this.config.WinBoxSecrets===undefined)return null;
    if(!this.config.WinBoxSecrets.length)return new Map();
    if(!secureStorageAvailable(this.safeStorage))throw Error('Secure credential storage unavailable.');
    return new Map(this.config.WinBoxSecrets.map(row=>[row.Id,{
      Version:row.Version,Password:this.safeStorage.decryptString(Buffer.from(row.Sealed,'base64'))
    }]));
  }
  assertVault(expected){
    if(expected?.LocalVaultId!==undefined&&expected.LocalVaultId!==this.activeVaultId)
      throw Error('The active vault changed. Reopen this record in the correct vault.');
  }
  passwordRecord(kind,id){
    return (this.config.SyncedPasswords||[]).find(row=>row.Id===kind+':'+id);
  }
  passwordBinding(kind,row,config=this.config){
    if(kind==='credential')return JSON.stringify(['credential',row.User,row.VaultItemId||'']);
    const credential=config.Credentials.find(c=>c.Id===row.CredentialId);
    return JSON.stringify(['host',row.Protocol,row.Host,row.Port,row.User||credential?.User||'',row.CredentialId||'']);
  }
  passwordTarget(kind,id,expected){
    this.assertVault(expected);
    if(!['host','credential'].includes(kind))throw Error('Invalid password record type.');
    const row=(kind==='host'?this.config.Sessions:this.config.Credentials).find(r=>r.Id===id);
    if(!row||kind==='host'&&!['SSH','SFTP'].includes(row.Protocol))throw Error('Password record not found.');
    if(expected===undefined||expected===null)throw Error('Reopen the current record before saving its password.');
    assertUnchanged(row,expected,kind==='host'?editableHost:normalizeCredential);
    return row;
  }
  saveLocalPassword(kind,id,password,expected){
    if(expected?.LocalVaultId!==this.activeVaultId)throw Error('Reopen the record in its current vault.');
    this.passwordTarget(kind,id,expected);
    if(kind==='host'&&id.startsWith('credential:'))throw Error('Invalid host id.');
    this.savePassword(kind==='credential'?'credential:'+id:id,password);
  }
  saveSyncedPassword(kind,id,password,expectedVersion,expected){
    const row=this.passwordTarget(kind,id,expected);
    if(typeof password!=='string'||password.length>4096)throw Error('Invalid password.');
    const previous=this.passwordRecord(kind,id);
    if(expectedVersion!==(previous?.Version||''))throw Error('The saved password changed on another device. Reopen this record.');
    if(!secureStorageAvailable(this.safeStorage))throw Error('Secure credential storage unavailable.');
    const Id=kind+':'+id,Version=crypto.randomUUID(),Binding=this.passwordBinding(kind,row);
    const record={Id,Version,Binding,Present:password!=='',Sealed:this.safeStorage.encryptString(password).toString('base64')};
    this.commitConfig({...this.config,SyncedPasswords:[...(this.config.SyncedPasswords||[]).filter(r=>r.Id!==Id),record]});
    return Version;
  }
  promoteLocalPassword(kind,id,expected){
    this.assertVault(expected);
    if(!['host','credential'].includes(kind)||this.passwordRecord(kind,id))throw Error('This password is already managed by sync.');
    const password=this.readPassword(kind==='credential'?'credential:'+id:id);
    if(!password)throw Error('No local password to synchronize.');
    return this.saveSyncedPassword(kind,id,password,'',expected);
  }
  snapshotPasswords(){
    if(this.config.SyncedPasswords===undefined)return null;
    if(this.config.SyncedPasswords.length&&!secureStorageAvailable(this.safeStorage))throw Error('Secure credential storage unavailable.');
    return new Map(this.config.SyncedPasswords.map(row=>[row.Id,{Version:row.Version,Binding:row.Binding,
      Password:this.safeStorage.decryptString(Buffer.from(row.Sealed,'base64'))}]));
  }
  syncedPassword(kind,row){
    const secret=this.passwordRecord(kind,row.Id);
    if(!secret)return undefined;
    if(!secret.Present)return '';
    if(secret.Binding!==this.passwordBinding(kind,row))throw Error('The synchronized password belongs to a different connection identity.');
    if(!secureStorageAvailable(this.safeStorage))throw Error('Secure credential storage unavailable.');
    return this.safeStorage.decryptString(Buffer.from(secret.Sealed,'base64'));
  }
  list() {
    const result=JSON.parse(JSON.stringify(this.config));
    result.SshKeys=(result.SshKeys||[]).map(sshKeys.metadata);
    delete result.KeySyncScope;
    delete result.WinBoxSecrets;
    delete result.SyncedPasswords;
    delete result.VaultwardenLogin;
    result.Credentials=result.Credentials.map(c=>{
      const record=this.passwordRecord('credential',c.Id);
      return {...c,LocalVaultId:this.activeVaultId,HasStoredPassword:record?record.Present:!!this.secrets['credential:'+c.Id],PasswordVersion:record?.Version||''};
    });
    result.Sessions=result.Sessions.map(h=>{
      const record=this.passwordRecord('host',h.Id);
      return {...h,LocalVaultId:this.activeVaultId,HasStoredPassword:record?record.Present:!!this.secrets[h.Id]||!!this.winBoxSecret(h.Id),
        PasswordVersion:record?.Version||'',
        ...(h.Protocol==='WINBOX'?{WinBoxPasswordVersion:this.winBoxSecret(h.Id)?.Version||''}:{})};
    });
    return result;
  }
  commitConfig(next) {
    atomicWrite(this.configFile,next);
    this.config=next;
  }
  bindKeySyncScope(scope) {
    if(this.config.KeySyncScope===scope)return;
    if(this.config.KeySyncScope)
      throw Error('This local SSH key vault is linked to a different Sync Server account.');
    this.commitConfig({...this.config,KeySyncScope:scope});
  }
  snapshotSshKeys() {
    return (this.config.SshKeys||[]).filter(row=>row.Synced)
      .map(row=>sshKeys.snapshotRecord(this.safeStorage,row));
  }
  prepareSynced(data,scope) {
    const synced=importLegacyJson({...data,Sessions:Array.isArray(data.Sessions)?
      data.Sessions.map(row=>row&&({...row,SerialPort:'',SerialIdentity:'',WinBoxPath:''})):[]});
    if(data.ConnectionPresets!==undefined){
      const rows=data.ConnectionPresets;
      if(!Array.isArray(rows)||rows.length>300||new Set(rows.map(row=>row?.Id)).size!==rows.length)
        throw Error('Invalid synchronized serial presets.');
      synced.ConnectionPresets=rows.map(normalizePreset);
    }else if(this.config.ConnectionPresets)synced.ConnectionPresets=this.config.ConnectionPresets;
    const oldKeys=new Map((this.config.SshKeys||[]).map(row=>[row.Id,row]));
    const localKeys=new Map([...oldKeys].filter(([,row])=>!row.Synced));
    const remoteKeys=new Map();
    if(data.SshKeys!==undefined){
      if(!Array.isArray(data.SshKeys)||data.SshKeys.length>1000)
        throw Error('Invalid SSH key collection in the synchronized vault.');
      for(const row of data.SshKeys){
        if(!row||remoteKeys.has(row.Id)||localKeys.has(row.Id))
          throw Error('An SSH key ID conflicts with a key on this device.');
        remoteKeys.set(row.Id,sshKeys.fromSnapshot(this.safeStorage,row,oldKeys.get(row.Id)));
      }
    }else{
      // Older snapshots never managed keys. A download must keep newly prepared keys.
      for(const [id,row] of oldKeys)if(row.Synced)remoteKeys.set(id,row);
    }
    const previousHosts=new Map(this.config.Sessions.map(host=>[host.Id,host]));
    synced.Sessions=synced.Sessions.map(host=>{
      const previous=previousHosts.get(host.Id);
      if(data.ConnectionPresets===undefined){
        if(['SERIAL','WINBOX'].includes(previous?.Protocol))return previous;
        if(previous?.DeviceId)host.DeviceId=previous.DeviceId;
        if(previous?.WebFig){host.WebFig=previous.WebFig;host.WebFigPort=previous.WebFigPort;}
      }
      if(host.KeyId&&data.SshKeys!==undefined&&!remoteKeys.has(host.KeyId))
        throw Error('A synchronized host points to an unavailable SSH key.');
      if(!remoteKeys.has(host.KeyId))delete host.KeyId;
      if(!host.KeyId&&(localKeys.has(previous?.KeyId)||
         (data.SshKeys===undefined&&remoteKeys.has(previous?.KeyId))))host.KeyId=previous.KeyId;
      if(host.Protocol==='SERIAL'){
        host.SerialPort=previous?.SerialPort||'';
        host.SerialIdentity=previous?.SerialIdentity||'';
      }
      if(host.Protocol==='WINBOX')host.WinBoxPath=previous?.WinBoxPath||'';
      return {...host,KeyFile:previous?.KeyFile||''};
    });
    if(data.ConnectionPresets===undefined){
      const ids=new Set(synced.Sessions.map(host=>host.Id));
      for(const host of this.config.Sessions){
        if(!ids.has(host.Id)&&(host.Protocol==='SERIAL'||host.Protocol==='WINBOX'))
          synced.Sessions.push(host);
      }
    }
    synced.SshKeys=[...localKeys.values(),...remoteKeys.values()];
    if(data.WinBoxPasswordSync===true){
      const incoming=[];
      for(const row of data.Sessions){
        if(row.WinBoxAuth===undefined)continue;
        const auth=row.WinBoxAuth;
        if(row.Protocol!=='WINBOX'||!synced.Sessions.some(h=>h.Id===row.Id&&h.Protocol==='WINBOX')||
           !auth||!sshKeys.uuid.test(auth.Version||'')||typeof auth.Password!=='string'||
           !auth.Password||auth.Password.length>4096)
          throw Error('Invalid synchronized WinBox credential.');
        const previous=this.winBoxSecret(row.Id);
        const oldHost=this.config.Sessions.find(h=>h.Id===row.Id);
        const newHost=synced.Sessions.find(h=>h.Id===row.Id);
        if(previous?.Version===auth.Version&&oldHost&&
           this.passwordBinding('host',oldHost)!==this.passwordBinding('host',newHost,synced))
          throw Error('A synchronized WinBox password cannot be reassigned to a different connection identity.');
        if(!secureStorageAvailable(this.safeStorage))throw Error('Secure credential storage unavailable.');
        incoming.push({Id:row.Id,Version:auth.Version,Sealed:this.safeStorage.encryptString(auth.Password).toString('base64')});
      }
      synced.WinBoxSecrets=incoming;
    }else if(this.config.WinBoxSecrets!==undefined){
      // A pre-password snapshot cannot clear or reassign a newer local secret.
      if(this.config.WinBoxSecrets.length)throw Error('Use a password-compatible snapshot to restore this vault.');
      synced.WinBoxSecrets=[];
    }
    if(data.PasswordSync===true){
      const incoming=[];
      for(const [kind,rows] of [['host',data.Sessions],['credential',data.Credentials]]){
        for(const row of rows){
          if(row.PasswordAuth===undefined)continue;
          const auth=row.PasswordAuth,normalized=(kind==='host'?synced.Sessions:synced.Credentials).find(r=>r.Id===row.Id);
          if(!normalized||kind==='host'&&auth?.Password&&!['SSH','SFTP'].includes(normalized.Protocol)||
             !auth||!sshKeys.uuid.test(auth.Version||'')||typeof auth.Password!=='string'||auth.Password.length>4096||
             typeof auth.Binding!=='string'||auth.Binding.length>2048||
             (auth.Password!==''&&auth.Binding!==this.passwordBinding(kind,normalized,synced)))
            throw Error('Invalid synchronized password or changed connection identity.');
          if(!secureStorageAvailable(this.safeStorage))throw Error('Secure credential storage unavailable.');
          incoming.push({Id:kind+':'+row.Id,Version:auth.Version,Binding:auth.Binding,Present:auth.Password!=='',
            Sealed:this.safeStorage.encryptString(auth.Password).toString('base64')});
        }
      }
      synced.SyncedPasswords=incoming;
    }else if(this.config.SyncedPasswords!==undefined){
      if(this.config.SyncedPasswords.length)throw Error('Use a password-compatible snapshot to restore this vault.');
      synced.SyncedPasswords=[];
    }
    const login=data.VaultwardenLogin??this.config.VaultwardenLogin;
    if(login!==undefined){
      if(this.activeVaultId!=='personal'||!sshKeys.uuid.test(login?.version||'')||
         (login.blob!==null&&(!login.blob||typeof login.blob.data!=='string'||login.blob.data.length>24000)))
        throw Error('Invalid Vaultwarden sign-in record.');
      synced.VaultwardenLogin=login;
    }
    if(scope||this.config.KeySyncScope)synced.KeySyncScope=scope||this.config.KeySyncScope;
    return synced;
  }
  replaceSynced(data,scope) {
    this.commitConfig(this.prepareSynced(data,scope));
    return this.list();
  }
  sshKey(id) {
    const row=(this.config.SshKeys||[]).find(item=>item.Id===id);
    if(!row)throw Error('The selected SSH private key is unavailable in this vault.');
    return row;
  }
  putSshKey(row) {
    const keys=this.config.SshKeys||[];
    if(!keys.some(key=>key.Id===row.Id)&&keys.length>=1000)
      throw Error('The vault contains the maximum number of SSH keys.');
    const next=keys.some(key=>key.Id===row.Id)?
      keys.map(key=>key.Id===row.Id?row:key):[...keys,row];
    this.commitConfig({...this.config,SshKeys:next});
    return sshKeys.metadata(row);
  }
  removeSshKey(id) {
    this.sshKey(id);
    const Sessions=this.config.Sessions.map(host=>{
      if(host.KeyId!==id)return host;
      const {KeyId,...rest}=host;
      return rest;
    });
    this.commitConfig({...this.config,Sessions,
      SshKeys:this.config.SshKeys.filter(row=>row.Id!==id)});
  }
  assignSshKey(id,hosts) {
    this.sshKey(id);
    if(!Array.isArray(hosts)||hosts.length>10000||!hosts.every(host=>typeof host==='string'))
      throw Error('Invalid host selection.');
    const ids=new Set(hosts);
    const Sessions=this.config.Sessions.map(host=>{
      if(!['SSH','SFTP'].includes(host.Protocol))return host;
      if(ids.has(host.Id))return {...host,KeyId:id};
      if(host.KeyId!==id)return host;
      const {KeyId,...rest}=host;
      return rest;
    });
    this.commitConfig({...this.config,Sessions});
  }
  sshKeyAuthentication(id,passphrase) {
    return sshKeys.authentication(this.safeStorage,this.sshKey(id),passphrase);
  }
  connectionSettings(){
    return normalizeConnectionSettings(safeRead(path.join(this.dir,'connection-settings.json'))||{});
  }
  saveConnectionSettings(value){
    const settings=normalizeConnectionSettings(value);
    atomicWrite(path.join(this.dir,'connection-settings.json'),settings);
    return settings;
  }
  connectionPresets(){
    const entries=new Map(BUILTIN_PRESETS.map(row=>[row.Id,row]));
    for(const row of this.config.ConnectionPresets||[])entries.set(row.Id,row);
    return [...entries.values()];
  }
  saveConnectionPreset(value,expected){
    const draft=normalizePreset(value);
    const preset=mergeEdit(this.connectionPresets().find(row=>row.Id===draft.Id),draft,expected,normalizePreset);
    const rows=(this.config.ConnectionPresets||[]).filter(row=>row.Id!==preset.Id);
    if(rows.length>=300)throw Error('The vault contains the maximum number of serial presets.');
    this.commitConfig({...this.config,ConnectionPresets:[...rows,preset]});
    return preset;
  }
  removeConnectionPreset(id,expected){
    assertUnchanged(this.connectionPresets().find(row=>row.Id===id),expected,normalizePreset);
    const rows=this.config.ConnectionPresets||[];
    if(rows.some(row=>row.Id===id))
      this.commitConfig({...this.config,ConnectionPresets:rows.filter(row=>row.Id!==id)});
    return this.connectionPresets();
  }
  saveCredential(raw,expected) {
    this.assertVault(expected);this.assertVault(raw);
    let item=normalizeCredential(raw);
    const index=this.config.Credentials.findIndex(c=>c.Id===item.Id);
    item=mergeEdit(this.config.Credentials[index],item,expected,normalizeCredential,['User','VaultItemId']);
    const previous=this.config.Credentials[index];
    if(previous&&this.passwordBinding('credential',previous)!==this.passwordBinding('credential',item)&&
       (this.passwordRecord('credential',item.Id)?.Present||
        this.config.Sessions.some(h=>h.CredentialId===item.Id&&(this.passwordRecord('host',h.Id)?.Present||this.winBoxSecret(h.Id)))))
      throw Error('Remove synchronized passwords before changing the credential identity.');
    const Credentials=[...this.config.Credentials];
    if(index>=0)Credentials[index]=item;else Credentials.push(item);
    this.commitConfig({...this.config,Credentials});
    return this.list().Credentials.find(c=>c.Id===item.Id);
  }
  removeCredential(id,expected) {
    this.assertVault(expected);
    assertUnchanged(this.config.Credentials.find(c=>c.Id===id),expected,normalizeCredential);
    if(typeof id!=='string'||!id||id.length>100)throw new Error('Invalid credential ID');
    if(expected?.PasswordVersion!==undefined&&expected.PasswordVersion!==(this.passwordRecord('credential',id)?.Version||''))
      throw Error('The saved password changed on another device. Reopen this record.');
    if(this.config.Sessions.some(h=>h.CredentialId===id&&(this.passwordRecord('host',h.Id)?.Present||this.winBoxSecret(h.Id))))
      throw Error('Remove synchronized host passwords before deleting the linked credential.');
    if(this.config.SyncedPasswords!==undefined)this.config.SyncedPasswords=this.config.SyncedPasswords.filter(r=>r.Id!=='credential:'+id);
    this.config.Credentials=this.config.Credentials.filter(c=>c.Id!==id);
    for(const host of this.config.Sessions) {
      if(host.CredentialId===id)host.CredentialId='';
    }
    atomicWrite(this.configFile,this.config);
    delete this.secrets['credential:'+id];
    atomicWrite(this.secretFile,this.secrets);
  }
  saveCredentialPassword(id,password) {
    if(!this.config.Credentials.some(c=>c.Id===id))throw new Error('Credential missing');
    this.savePassword('credential:'+id,password);
  }
  passwordForHost(host,provided='') {
    if(provided)return provided;
    const winBox=host.Protocol==='WINBOX'&&this.winBoxSecret(host.Id);
    if(winBox){
      if(!secureStorageAvailable(this.safeStorage))throw Error('Secure credential storage unavailable.');
      return this.safeStorage.decryptString(Buffer.from(winBox.Sealed,'base64'));
    }
    const synced=this.syncedPassword('host',host);
    const hostPass=synced===undefined?this.readPassword(host.Id):synced;
    if(hostPass)return hostPass;
    const credential=this.config.Credentials.find(c=>c.Id===host.CredentialId);
    if(credential){
      const shared=this.syncedPassword('credential',credential);
      return shared===undefined?this.readPassword('credential:'+credential.Id):shared;
    }
    return '';
  }
  saveHost(raw,expected) {
    this.assertVault(expected);this.assertVault(raw);
    let item=normalizeHost(raw);
    const i=this.config.Sessions.findIndex(x=>x.Id===item.Id);
    const current=this.config.Sessions[i];
    item=normalizeHost(mergeEdit(current,item,expected,editableHost,
      ['Protocol','Host','Port','User','CredentialId','JumpHost','KeyId','KeyFile','SerialPort','WinBoxPath']));
    // Detection is maintained by live connections, never by a stale editor.
    const keepDetection=current&&sameTarget(current,item);
    if(current)for(const key of detectionFields)item[key]=keepDetection?current[key]||'':'';
    const saved=this.passwordRecord('host',item.Id);
    if(saved?.Present&&saved.Binding!==this.passwordBinding('host',item))
      throw Error('Forget the synchronized password before changing its connection identity.');
    if(this.winBoxSecret(item.Id)){
      const old=this.config.Sessions[i];
      if(!old||['Protocol','Host','Port','User','CredentialId'].some(key=>old[key]!==item[key]))
        throw Error('Forget the synchronized WinBox password before changing its connection identity.');
    }
    if(item.KeyId&&!['SSH','SFTP'].includes(item.Protocol))delete item.KeyId;
    if(item.KeyId&&this.config.Sessions[i]?.KeyId!==item.KeyId)this.sshKey(item.KeyId);
    const Sessions=[...this.config.Sessions];
    if(i>=0)Sessions[i]=item;
    else Sessions.push(item);
    this.commitConfig({...this.config,Sessions});
    return this.list().Sessions.find(host=>host.Id===item.Id);
  }
  saveHostDetection(id,result,expected){
    const host=this.config.Sessions.find(h=>h.Id===id);
    if(!host||expected&&!sameTarget(host,expected))return null;
    const updated={...host,DetectedPlatform:text(result.platform,24),DetectedRole:text(result.role,24),
      DetectedVersion:text(result.version,95),DetectedAt:new Date().toISOString()};
    this.commitConfig({...this.config,Sessions:this.config.Sessions.map(row=>row===host?updated:row)});
    return updated;
  }
  removeHost(id,expected) {
    this.assertVault(expected);
    assertUnchanged(this.config.Sessions.find(h=>h.Id===id),expected,editableHost);
    if(expected!==undefined&&expected?.WinBoxPasswordVersion!==undefined&&expected.WinBoxPasswordVersion!==(this.winBoxSecret(id)?.Version||''))
      throw Error('The saved password changed on another device. Reopen this host.');
    if(expected?.PasswordVersion!==undefined&&expected.PasswordVersion!==(this.passwordRecord('host',id)?.Version||''))
      throw Error('The saved password changed on another device. Reopen this record.');
    const next={...this.config,Sessions:this.config.Sessions.filter(h=>h.Id!==id)};
    if(next.SyncedPasswords!==undefined)next.SyncedPasswords=next.SyncedPasswords.filter(row=>row.Id!=='host:'+id);
    if(next.WinBoxSecrets!==undefined)next.WinBoxSecrets=next.WinBoxSecrets.filter(row=>row.Id!==id);
    this.commitConfig(next);
    delete this.secrets[id]; atomicWrite(this.secretFile,this.secrets);
  }
  saveSnippet(raw,expected) {
    if(!raw||typeof raw!=='object')throw new Error('Invalid snippet');
    let item={
      Id:text(raw.Id||crypto.randomUUID(),100),
      Name:text(raw.Name||'Untitled snippet',128),
      Command:text(raw.Command||'',16384)
    };
    if(!item.Command.trim())throw new Error('Snippet command cannot be empty');
    const i=this.config.Macros.findIndex(x=>x.Id===item.Id);
    item=mergeEdit(this.config.Macros[i],item,expected);
    const Macros=[...this.config.Macros];
    if(i>=0)Macros[i]=item;
    else Macros.push(item);
    this.commitConfig({...this.config,Macros});
    return item;
  }
  removeSnippet(id,expected) {
    assertUnchanged(this.config.Macros.find(x=>x.Id===id),expected);
    this.commitConfig({...this.config,Macros:this.config.Macros.filter(x=>x.Id!==id)});
  }
  knownHosts() {
    return Object.entries(this.known).map(([id,record])=>({id,...record}));
  }
  removeKnownHost(id) {
    delete this.known[id];
    atomicWrite(this.knownFile,this.known);
  }
  savePassword(id,password) {
    const kind=id.startsWith('credential:')?'credential':'host',recordId=kind==='credential'?id.slice(11):id;
    if(this.passwordRecord(kind,recordId))throw Error('This password is synchronized. Update it using the synchronized password option.');
    if(typeof password!=='string' || password.length>4096)throw new Error('Invalid password');
    if(!secureStorageAvailable(this.safeStorage))throw new Error('Secure credential storage unavailable. Unlock your system keyring to save passwords.');
    const next={...this.secrets};
    if(password==='')delete next[id];
    else next[id]=this.safeStorage.encryptString(password).toString('base64');
    atomicWrite(this.secretFile,next);
    this.secrets=next;
  }
  readPassword(id) {
    const sealed=this.secrets[id];
    if(!sealed)return '';
    if(!secureStorageAvailable(this.safeStorage))throw new Error('Secure credential storage unavailable. Unlock your system keyring to read saved passwords.');
    return this.safeStorage.decryptString(Buffer.from(sealed,'base64'));
  }
  lookupFingerprint(host,port) {return this.known[host+':'+port]||null;}
  trustFingerprint(host,port,hash) {
    this.known[host+':'+port]={hash,verifiedAt:new Date().toISOString()};
    atomicWrite(this.knownFile,this.known);
  }
}
module.exports={Store, normalizeHost, importLegacyJson, normalizeFolders,normalizeCredential};
