'use strict';
const {contextBridge,ipcRenderer,webUtils}=require('electron');
const invoke=(name,...args)=>ipcRenderer.invoke(name,...args);
const history=new Map();
ipcRenderer.on('ssh:event',(_event,payload)=>{
  if(!payload || typeof payload.sessionId!=='string')return;
  if(payload.type==='data' && typeof payload.data==='string'){
    const text=(history.get(payload.sessionId)||'')+payload.data;
    history.set(payload.sessionId,text.length>262144?text.slice(-262144):text);
  }
});
contextBridge.exposeInMainWorld('shiro',{
  onAppDialog:listener=>{
    const fn=(_event,request)=>listener(request);
    ipcRenderer.on('app-dialog:request',fn);
    return ()=>ipcRenderer.removeListener('app-dialog:request',fn);
  },
  answerAppDialog:(id,response)=>invoke('app-dialog:answer',id,response),
  profiles:()=>invoke('profiles:list'),
  connectionSettings:()=>invoke('connections:settings'),
  saveConnectionSettings:value=>invoke('connections:save-settings',value),
  serialPresets:()=>invoke('serial:presets'),
  saveSerialPreset:(value,expected)=>invoke('serial:save-preset',value,expected),
  removeSerialPreset:(id,expected)=>invoke('serial:remove-preset',id,expected),
  serialPorts:()=>invoke('serial:ports'),
  connectSerial:args=>invoke('serial:connect',args),
  serialBreak:id=>invoke('serial:break',id),
  serialRecord:(id,value)=>invoke('serial:record',id,value),
  chooseWinBox:()=>invoke('winbox:pick'),
  detectWinBox:override=>invoke('winbox:detect',override),
  openWinBoxDownloads:()=>invoke('winbox:download'),
  testWinBox:override=>invoke('winbox:test',override),
  openWinBox:id=>invoke('winbox:launch',id),
  copyWinBoxPassword:id=>invoke('winbox:copy-password',id),
  saveWinBoxPassword:(id,password,version,host)=>invoke('winbox:save-password',id,password,version,host),
  forgetWinBoxPassword:(id,version)=>invoke('winbox:forget-password',id,version),
  openWebFig:id=>invoke('winbox:webfig',id),
  updateStatus:()=>invoke('updates:status'),
  checkUpdates:()=>invoke('updates:check'),
  updateSettings:input=>invoke('updates:configure',input),
  downloadUpdate:()=>invoke('updates:download'),
  installUpdate:()=>invoke('updates:install'),
  skipUpdate:()=>invoke('updates:skip'),
  acknowledgeUpdate:()=>invoke('updates:healthy'),
  onUpdateStatus:listener=>{
    const fn=(_event,status)=>listener(status);
    ipcRenderer.on('updates:status',fn);
    return ()=>ipcRenderer.removeListener('updates:status',fn);
  },
  generateSshKey:input=>invoke('sshkeys:generate',input),
  importSshKey:input=>invoke('sshkeys:import',input),
  editSshKey:(id,input,expected)=>invoke('sshkeys:edit',id,input,expected),
  removeSshKey:(id,expected)=>invoke('sshkeys:remove',id,expected),
  assignSshKey:(id,hosts,expected)=>invoke('sshkeys:assign',id,hosts,expected),
  copySshKey:id=>invoke('sshkeys:copy',id),
  exportSshKey:(id,privateKey)=>invoke('sshkeys:export',id,privateKey),
  installSshKey:(id,sessionId)=>invoke('sshkeys:install',id,sessionId),
  syncLogin:input=>invoke('sync:login',input),
  syncPairStart:input=>invoke('sync:pair-start',input),
  syncPairPoll:()=>invoke('sync:pair-poll'),
  syncPairCancel:()=>invoke('sync:pair-cancel'),
  syncOpenConsole:()=>invoke('sync:open-console'),
  syncUnlockProfiles:(passphrase,remember=false)=>invoke('sync:unlock',passphrase,remember),
  syncStatus:()=>invoke('sync:status'),
  syncCertificateInfo:input=>invoke('sync:certificate-info',input),
  syncCertificateImport:input=>invoke('sync:certificate-import',input),
  syncCertificateRemove:input=>invoke('sync:certificate-remove',input),
  syncReady:()=>invoke('sync:ready'),
  syncReconnect:()=>invoke('sync:reconnect'),
  onSyncRestored:listener=>{
    const fn=(_event,status)=>listener(status);
    ipcRenderer.on('sync:restored',fn);
    return ()=>ipcRenderer.removeListener('sync:restored',fn);
  },
  profileVaults:()=>invoke('vaults:list'),
  createProfileVault:name=>invoke('vaults:create',name),
  selectProfileVault:id=>invoke('vaults:select',id),
  syncLogout:()=>invoke('sync:logout'),
  syncUpload:(replace,themes)=>invoke('sync:upload',replace,themes),
  syncDownload:()=>invoke('sync:download'),
  syncAutoSet:enabled=>invoke('sync:auto-set',enabled),
  syncAutoTick:themes=>invoke('sync:auto-tick',themes),
  syncResolveRemote:themes=>invoke('sync:resolve-remote',themes),
  syncResolveLocal:themes=>invoke('sync:resolve-local',themes),
  syncHistory:()=>invoke('sync:history'),
  syncRestoreVersion:revision=>invoke('sync:restore',revision),
  vaultDirectStatus:()=>invoke('vault-direct:status'),
  vaultDirectSetEnabled:enabled=>invoke('vault-direct:set-enabled',enabled),
  vaultDirectInstall:()=>invoke('vault-direct:install'),
  vaultDirectLogin:input=>invoke('vault-direct:login',input),
  vaultDirectLock:()=>invoke('vault-direct:lock'),
  vaultDirectCertificateInfo:server=>invoke('vault-direct:certificate-info',server),
  vaultDirectCertificateImport:server=>invoke('vault-direct:certificate-import',server),
  vaultDirectCertificateRemove:server=>invoke('vault-direct:certificate-remove',server),
  vaultDirectItems:id=>invoke('vault-direct:action',id,'items'),
  vaultDirectRefresh:id=>invoke('vault-direct:action',id,'refresh'),
  vaultDirectCreate:(id,input)=>invoke('vault-direct:action',id,'create',input),
  vaultDirectUpdate:(id,input)=>invoke('vault-direct:action',id,'update',input),
  vaultDirectDelete:(id,input)=>invoke('vault-direct:action',id,'delete',input),
  vaultEnabled:()=>invoke('vault:enabled'),
  vaultSetEnabled:enabled=>invoke('vault:set-enabled',enabled),
  vaultDeleteItem:input=>invoke('vault:delete',input),
  vaultStatus:()=>invoke('vault:status'),
  vaultRefresh:()=>invoke('vault:refresh'),
  vaultItems:()=>invoke('vault:items'),
  vaultDisconnect:()=>invoke('vault:disconnect'),
  vaultCreateItem:input=>invoke('vault:item-create',input),
  vaultUpdateItem:input=>invoke('vault:item-update',input),
  saveHost:(host,expected)=>invoke('profiles:save',host,expected),
  saveCredential:(credential,expected)=>invoke('credentials:save',credential,expected),
  removeCredential:(id,expected)=>invoke('credentials:remove',id,expected),
  saveCredentialPassword:(id,password)=>invoke('credentials:password',id,password),
  saveSnippet:(snippet,expected)=>invoke('snippets:save',snippet,expected),
  removeSnippet:(id,expected)=>invoke('snippets:remove',id,expected),
  listActivity:()=>invoke('activity:list'),
  clearActivity:()=>invoke('activity:clear'),
  listKnownHosts:()=>invoke('known:list'),
  removeKnownHost:id=>invoke('known:remove',id),
  copyText:text=>invoke('clipboard:write',text),
  readClipboard:()=>invoke('clipboard:read'),
  removeHost:(id,expected)=>invoke('profiles:remove',id,expected),
  promoteLocalPassword:(kind,id,expected)=>invoke('password:promote',kind,id,expected),
  saveSyncedPassword:(kind,id,password,version,expected)=>invoke('password:sync-save',kind,id,password,version,expected),
  savePassword:(id,password)=>invoke('password:save',id,password),
  selectKey:()=>invoke('key:pick'),
  connect:args=>invoke('ssh:connect',args),
  openRdp:id=>invoke('rdp:launch',id),
  connectTelnet:args=>invoke('telnet:connect',args),
  write:(id,data,paste)=>invoke('ssh:write',id,data,paste),
  terminalHistory:id=>history.get(id)||'',
  forgetTerminal:id=>history.delete(id),
  resize:(id,cols,rows)=>invoke('ssh:resize',id,cols,rows),
  disconnect:id=>invoke('ssh:disconnect',id),
  cancelReconnect:id=>invoke('ssh:cancel-reconnect',id),
  trust:(id,approve)=>invoke('ssh:trust',id,approve),
  listForwards:()=>invoke('forward:list'),
  startForward:data=>invoke('forward:start',data),
  stopForward:id=>invoke('forward:stop',id),
  listFiles:(id,p)=>invoke('sftp:list',id,p),
  commanderHome:()=>invoke('commander:home'),
  commanderLocalList:folder=>invoke('commander:local-list',folder),
  commanderLocalAction:request=>invoke('commander:local-action',request),
  commanderOpen:request=>invoke('commander:open',request),
  commanderTransfer:request=>invoke('commander:transfer',request),
  commanderTransferBatch:request=>invoke('commander:batch',request),
  commanderExternalDrop:request=>invoke('commander:external-drop',request),
  commanderFilePath:file=>webUtils.getPathForFile(file),
  onCommanderProgress:listener=>{
    const fn=(_event,value)=>listener(value);
    ipcRenderer.on('commander:progress',fn);
    return ()=>ipcRenderer.removeListener('commander:progress',fn);
  },
  sftpAction:(id,request)=>invoke('sftp:action',id,request),
  transfer:(id,direction,p)=>invoke('sftp:transfer',id,direction,p),
  windowAction:action=>invoke('window:action',action),
  windowState:()=>invoke('window:state'),
  onWindowState:listener=>{
    const fn=(_event,payload)=>listener(payload);
    ipcRenderer.on('window:state-changed',fn);
    return ()=>ipcRenderer.removeListener('window:state-changed',fn);
  },
  onSshEvent:listener=>{
    const fn=(_event,payload)=>listener(payload);
    ipcRenderer.on('ssh:event',fn);
    return ()=>ipcRenderer.removeListener('ssh:event',fn);
  }
});
