export interface Host {
  Id:string; Name:string; Host:string; User:string;
  Protocol:'SSH'|'SFTP'|'RDP'|'TELNET'|'SERIAL'|'WINBOX'; Port:number;
  FolderId:string; CredentialId:string; Tags:string; Notes:string; Favorite:boolean;
  KeyFile:string; KeyId?:string; JumpHost:string; AutoReconnect:boolean;
  HasStoredPassword?:boolean;
  SshKeepAliveSeconds:number;
  DetectedPlatform?:string;DetectedRole?:string;DetectedVersion?:string;
  DetectedAt?:string;PlatformOverride?:string;
  Serial?:SerialOptions;SerialPort?:string;SerialIdentity?:string;
  WinBoxPath?:string;WinBoxWorkspace?:string;DeviceId?:string;WinBoxPasswordVersion?:string;PasswordVersion?:string;LocalVaultId?:string;
  WebFig?:''|'https'|'http';WebFigPort?:number;
}
export interface SerialOptions {BaudRate:number;DataBits:number;StopBits:number;
  Parity:'none'|'even'|'odd';Flow:'none'|'software'|'hardware';Dtr:boolean;Rts:boolean;
  LineEnding:'CR'|'LF'|'CRLF';CharacterDelay:number;LineDelay:number}
export interface SerialPort {path:string;name:string;manufacturer:string;vendorId:string;productId:string;identity:string}
export interface SerialPreset {Id:string;Name:string;Note:string;Serial:SerialOptions}
export interface ConnectionSettings {Serial:SerialOptions;WinBoxAuto:boolean;WinBoxSecureAutoFill?:boolean;WinBoxPath:string;
  WinBoxPort:number;WinBoxWorkspace:string}
export interface WinBoxInfo {executable:string;version:string;arguments:boolean;workspace:boolean;download:string}
export type WinBoxLaunch={launched:false;download:string}|{launched:true;pid:number;target:string;username:string;
  prefilled:boolean;workspaceApplied:boolean;version:string;autoFill?:'submitted'|'unsupported'|'disabled'|'unverified';autoFillReason?:string}
export interface Folder {Id:string;Name:string;ParentId:string}
export interface Credential {Id:string;Name:string;User:string;Notes:string;VaultItemId?:string;HasStoredPassword?:boolean;PasswordVersion?:string;LocalVaultId?:string}
export interface Snippet {Id:string;Name:string;Command:string}
export interface KnownHost {id:string;hash:string;verifiedAt:string}
export interface SshKey {Id:string;Name:string;Algorithm:string;PublicKey:string;Fingerprint:string;
  CreatedAt:string;Protected:boolean;Synced:boolean;SyncPassphrase:boolean}
export interface SshKeyInput {Name:string;synced:boolean;syncPassphrase:boolean;passphrase:string}
export interface Profiles {Sessions:Host[];Folders:Folder[];Credentials:Credential[];Macros:Snippet[];
  SshKeys?:SshKey[];ConnectionPresets?:SerialPreset[];imported:boolean}
export interface VaultServerStatus {enabled?:boolean;configured:boolean;connected:boolean;server:string;account:string;lastSync:number;lastAttempt:number;lastError:string;expiresInSeconds:number;itemCount:number;syncIntervalSeconds:number}
export interface DirectVaultStatus extends VaultServerStatus {enabled:boolean;supported:boolean;installed:boolean;cliVersion:string;sessionId:string}
export interface VaultServerItem {id:string;name:string;username:string;revisionDate:string;organization:boolean;reprompt?:boolean}
export interface VaultWriteResult {id:string;name:string;revisionDate:string}
export interface ProfileVault {id:string;name:string;kind:'personal'|'private';revision:number;updated:number;created:number}
export interface SyncVersion {revision:number;updated:number}
export interface SyncConflict {section:string;id:string;name:string}
export interface SyncStatus {canRememberUnlock?:boolean;vaultSyncStates?:Record<string,{autoEnabled:boolean;autoState:string;lastAutoSync:number;conflictCount:number}>;connected:boolean;remembered?:boolean;expiresAt?:number;reconnectAvailable?:boolean;vaultId:string;vaultName:string;encryptionReady:boolean;pairingCode:string;pairingExpiresIn:number;user:string;url:string;revision:number|null;remoteExists:boolean;vaultwarden:string;autoEnabled:boolean;autoReady:boolean;autoState:string;autoError:string;autoConflicts:SyncConflict[];lastAutoSync:number;changedLocal?:boolean;themePreferences?:import('./terminal-themes').TerminalThemePreferences|null}
export interface RemoteFile {name:string;directory:boolean;size:number;mtime:number}
export interface CommanderLocalListing {folder:string;entries:RemoteFile[]}
export interface CommanderProgress {sessionId:string;taskId:string;name:string;bytes:number;total:number;percent:number}
export interface SshEvent {
  type:'status'|'error'|'data'|'verify'|'platform';
  sessionId:string;data?:string;status?:string;message?:string;
  requestId?:string;fingerprint?:string;host?:string;port?:number;
  changed?:boolean;oldFingerprint?:string;
  attempt?:number;maxAttempts?:number;delayMs?:number;
  hostId?:string;platform?:string;role?:string;version?:string;confidence?:number;
}
export interface ActivityRecord {id:string;time:string;type:'status'|'error'|'verify';sessionId:string;host:string;status:string;message:string;changed:boolean}
export interface LocalForwardRule {id:string;sessionId:string;listenPort:number;targetHost:string;targetPort:number}
export interface Session {
  id:string;hostId:string;name:string;protocol:'SSH'|'SFTP'|'TELNET'|'SERIAL';status:string;
  error?:string;retryAttempt?:number;retryMax?:number;retryDelayMs?:number;
  recording?:boolean;
}
export interface ServerCertificate {subject:string;fingerprint:string;validTo:string}
export interface UpdatePreferences {checkOnStartup:boolean;background:boolean;autoDownload:boolean;
  installOnQuit:boolean;notifications:boolean;channel:'stable'|'beta'|'nightly';skipped:string}
export interface UpdateStatus {phase:string;error:string;current:string;latest:string;notes:string;
  size:number;progress:{transferred:number;total:number;bytesPerSecond:number}|null;
  supported:boolean;installType:string;target:string;preferences:UpdatePreferences}
export interface ShiroBridge {
  onAppDialog(listener:(request:{id:string;options:import('./dialogs').DialogOptions})=>void):()=>void;
  answerAppDialog(id:string,response:number):Promise<boolean>;
  profiles():Promise<Profiles>;
  connectionSettings():Promise<ConnectionSettings>;
  saveConnectionSettings(value:ConnectionSettings):Promise<ConnectionSettings>;
  serialPorts():Promise<SerialPort[]>;
  serialPresets():Promise<SerialPreset[]>;
  saveSerialPreset(value:SerialPreset,expected?:SerialPreset|null):Promise<SerialPreset>;
  removeSerialPreset(id:string,expected?:SerialPreset|null):Promise<SerialPreset[]>;
  connectSerial(args:{id:string;sessionId:string}):Promise<{sessionId:string}>;
  serialBreak(id:string):Promise<unknown>;
  serialRecord(id:string,enabled:boolean):Promise<boolean>;
  chooseWinBox():Promise<string>;
  detectWinBox(override?:string):Promise<WinBoxInfo>;
  openWinBoxDownloads():Promise<void>;
  testWinBox(override?:string):Promise<WinBoxLaunch>;
  openWinBox(id:string):Promise<WinBoxLaunch>;
  copyWinBoxPassword(id:string):Promise<boolean>;
  saveWinBoxPassword(id:string,password:string,version:string,host:Host):Promise<string>;
  forgetWinBoxPassword(id:string,version:string):Promise<boolean>;
  openWebFig(id:string):Promise<void>;
  updateStatus():Promise<UpdateStatus>;
  checkUpdates():Promise<UpdateStatus>;
  updateSettings(input:Partial<UpdatePreferences>):Promise<UpdateStatus>;
  downloadUpdate():Promise<UpdateStatus>;
  installUpdate():Promise<boolean>;
  skipUpdate():Promise<UpdateStatus>;
  acknowledgeUpdate():Promise<void>;
  onUpdateStatus(listener:(status:UpdateStatus)=>void):()=>void;
  generateSshKey(input:SshKeyInput & {algorithm:string}):Promise<SshKey>;
  importSshKey(input:SshKeyInput):Promise<SshKey|null>;
  editSshKey(id:string,input:SshKeyInput,expected?:SshKey):Promise<SshKey>;
  removeSshKey(id:string,expected?:SshKey):Promise<boolean>;
  assignSshKey(id:string,hosts:string[],expected?:string[]):Promise<boolean>;
  copySshKey(id:string):Promise<boolean>;
  exportSshKey(id:string,privateKey:boolean):Promise<boolean>;
  installSshKey(id:string,sessionId:string):Promise<boolean>;
  syncLogin(input:{url:string;username:string;password:string;passphrase:string}):Promise<SyncStatus>;
  syncPairStart(input:{url:string}):Promise<{code:string;expiresIn:number;portalUrl:string;server:string;browserOpened:boolean}>;
  syncPairPoll():Promise<{status:'idle'|'pending'|'approved'|'expired'} & Partial<SyncStatus>>;
  syncPairCancel():Promise<SyncStatus>;
  syncOpenConsole():Promise<void>;
  syncUnlockProfiles(passphrase:string,remember?:boolean):Promise<SyncStatus>;
  syncStatus():Promise<SyncStatus>;
  syncCertificateInfo(input:{url:string}):Promise<ServerCertificate|null>;
  syncCertificateImport(input:{url:string}):Promise<ServerCertificate|null>;
  syncCertificateRemove(input:{url:string}):Promise<boolean>;
  syncReady():Promise<SyncStatus>;
  syncReconnect():Promise<SyncStatus>;
  onSyncRestored(callback:(status:SyncStatus)=>void):()=>void;
  profileVaults():Promise<ProfileVault[]>;
  createProfileVault(name:string):Promise<ProfileVault>;
  selectProfileVault(id:string):Promise<SyncStatus>;
  syncLogout():Promise<SyncStatus>;
  syncUpload(replace:boolean,themePreferences?:import('./terminal-themes').TerminalThemePreferences):Promise<SyncStatus>;
  syncDownload():Promise<SyncStatus>;
  syncAutoSet(enabled:boolean):Promise<SyncStatus>;
  syncAutoTick(themes:import('./terminal-themes').TerminalThemePreferences):Promise<SyncStatus>;
  syncResolveRemote(themes:import('./terminal-themes').TerminalThemePreferences):Promise<SyncStatus>;
  syncResolveLocal(themes:import('./terminal-themes').TerminalThemePreferences):Promise<SyncStatus>;
  syncHistory():Promise<SyncVersion[]>;
  syncRestoreVersion(revision:number):Promise<SyncStatus>;
  vaultDirectStatus():Promise<DirectVaultStatus>;
  vaultDirectSetEnabled(value:boolean):Promise<boolean>;
  vaultDirectInstall():Promise<boolean>;
  vaultDirectLogin(input:{server:string;email:string;password:string;code?:string}):Promise<boolean>;
  vaultDirectLock():Promise<boolean>;
  vaultDirectCertificateInfo(server:string):Promise<{subject:string;fingerprint:string;validTo:string}|null>;
  vaultDirectCertificateImport(server:string):Promise<{subject:string;fingerprint:string;validTo:string}|null>;
  vaultDirectCertificateRemove(server:string):Promise<boolean>;
  vaultDirectItems(id:string):Promise<{items:VaultServerItem[]}>;
  vaultDirectRefresh(id:string):Promise<VaultServerStatus>;
  vaultDirectCreate(id:string,input:{name:string;username:string;password:string}):Promise<VaultWriteResult>;
  vaultDirectUpdate(id:string,input:{itemId:string;name:string;username:string;password?:string;expectedRevision:string}):Promise<VaultWriteResult>;
  vaultDirectDelete(id:string,input:{itemId:string;expectedRevision:string}):Promise<{deleted:boolean;id:string}>;
  vaultEnabled():Promise<boolean>;
  vaultSetEnabled(enabled:boolean):Promise<boolean>;
  vaultDeleteItem(input:{itemId:string;expectedRevision:string}):Promise<{deleted:boolean;id:string}>;
  vaultStatus():Promise<VaultServerStatus>;
  vaultRefresh():Promise<VaultServerStatus>;
  vaultItems():Promise<{items:VaultServerItem[]}>;
  vaultDisconnect():Promise<VaultServerStatus>;
  vaultCreateItem(input:{name:string;username:string;password:string}):Promise<VaultWriteResult>;
  vaultUpdateItem(input:{itemId:string;name:string;username:string;password?:string;expectedRevision:string}):Promise<VaultWriteResult>;
  saveHost(host:Host,expected?:Host|null):Promise<Host>;
  saveCredential(item:Credential,expected?:Credential|null):Promise<Credential>;
  removeCredential(id:string,expected?:Credential|null):Promise<boolean>;
  saveCredentialPassword(id:string,password:string):Promise<boolean>;
  saveSnippet(item:Snippet,expected?:Snippet|null):Promise<Snippet>;
  removeSnippet(id:string,expected?:Snippet|null):Promise<void>;
  listActivity():Promise<ActivityRecord[]>;
  clearActivity():Promise<boolean>;
  listKnownHosts():Promise<KnownHost[]>;
  removeKnownHost(id:string):Promise<void>;
  copyText(text:string):Promise<boolean>;
  readClipboard():Promise<string>;
  removeHost(id:string,expected?:Host|null):Promise<boolean>;
  promoteLocalPassword(kind:'host'|'credential',id:string,expected:Host|Credential):Promise<string>;
  saveSyncedPassword(kind:'host'|'credential',id:string,password:string,version:string,expected:Host|Credential):Promise<string>;
  savePassword(id:string,pw:string):Promise<boolean>;
  selectKey():Promise<string>;
  connect(args:{id:string;password?:string;keyPassphrase?:string;jumpPassphrase?:string;cols?:number;rows?:number;sessionId?:string}):Promise<{sessionId:string}>;
  openRdp(id:string):Promise<{address:string;external:true;client?:string;processId:number|null}>;
  connectTelnet(args:{id:string;sessionId:string}):Promise<{sessionId:string}>;
  write(id:string,data:string,paste?:boolean):Promise<void>;
  terminalHistory(id:string):string;
  forgetTerminal(id:string):void;
  resize(id:string,cols:number,rows:number):Promise<void>;
  disconnect(id:string):Promise<void>;
  cancelReconnect(id:string):Promise<boolean>;
  trust(id:string,approved:boolean):Promise<boolean>;
  listForwards():Promise<LocalForwardRule[]>;
  startForward(rule:{sessionId:string;listenPort:number;targetHost:string;targetPort:number}):Promise<LocalForwardRule>;
  stopForward(id:string):Promise<boolean>;
  listFiles(id:string,path:string):Promise<RemoteFile[]>;
  commanderHome():Promise<string>;
  commanderLocalList(folder:string):Promise<CommanderLocalListing>;
  commanderTransfer(request:{sessionId:string;direction:'upload'|'download';localFolder:string;remoteDir:string;name:string;overwrite?:boolean}):Promise<{ok:boolean;name:string;total:number}>;
  commanderOpen(request:{sessionId:string;side:'local'|'remote';localFolder:string;
    remoteDir:string;name:string}):Promise<{ok:boolean;opened:boolean;temporary?:boolean}>;
  commanderLocalAction(request:{operation:'mkdir'|'rename'|'delete';folder:string;
    name:string;newName?:string}):Promise<{operation:string;path:string;directory?:boolean}>;
  commanderExternalDrop(request:{sessionId:string;remoteDir:string;paths:string[];
    overwrite?:boolean}):Promise<{ok:boolean;files:number;folders:number;total:number}>;
  commanderFilePath(file:File):string;
  commanderTransferBatch(request:{sessionId:string;direction:'upload'|'download';
    localFolder:string;remoteDir:string;names:string[];overwrite?:boolean}):
    Promise<{ok:boolean;files:number;folders:number;total:number}>;
  onCommanderProgress(callback:(progress:CommanderProgress)=>void):()=>void;
  sftpAction(id:string,request:{operation:'mkdir'|'rename'|'delete';folder:string;
    name:string;newName?:string}):Promise<{operation:string;path:string;directory?:boolean}>;
  transfer(id:string,direction:'download'|'upload',path:string):Promise<{canceled:boolean}>;
  windowAction(action:'minimize'|'toggleMaximize'|'close'):Promise<void>;
  windowState():Promise<{maximized:boolean}>;
  onWindowState(callback:(state:{maximized:boolean})=>void):()=>void;
  onSshEvent(callback:(event:SshEvent)=>void):()=>void;
}
declare global {interface Window{shiro:ShiroBridge}}
