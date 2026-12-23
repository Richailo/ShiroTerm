import {confirmAction} from './dialogs';
import {lazy,Suspense,useCallback,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {
  Activity,ArrowLeftRight,Check,ChevronDown,ChevronRight,Cloud,CloudOff,
  FileCode2,Fingerprint,Folder,HardDrive,KeyRound,Menu,Minus,Monitor,Palette,
  PanelRightClose,Plus,RefreshCcw,Search,Server,Settings2,ShieldAlert,Copy,Pencil,MoreVertical,Heart,PlugZap,
  Square,Star,TerminalSquare,Trash2,Wifi,X,Braces,Usb,Router,Globe,CircleDot
} from 'lucide-react';
const Terminal=lazy(()=>import('./components/Terminal'));
const Sftp=lazy(()=>import('./components/Sftp'));
const Snippets=lazy(()=>import('./components/Snippets'));
const KnownHosts=lazy(()=>import('./components/KnownHosts'));
const Forwarding=lazy(()=>import('./components/Forwarding'));
const Keychain=lazy(()=>import('./components/KeychainSimple'));
const Sync=lazy(()=>import('./components/VaultsSimple'));
const ServerConnection=lazy(()=>import('./components/ServerConnection'));
const Logs=lazy(()=>import('./components/Logs'));
const LoginPrompt=lazy(()=>import('./components/LoginPrompt'));
const SessionTools=lazy(()=>import('./components/SessionTools'));
const Updates=lazy(()=>import('./components/Updates'));
const ConnectionSettings=lazy(()=>import('./components/ConnectionSettings'));
import PlatformIcon,{platformFor,platformName,PLATFORM_OPTIONS} from './components/PlatformIcon';
import type {LoginValues} from './components/LoginPrompt';
import {appPalette} from './app-palette';
import {TERMINAL_THEME_BY_ID,readThemePreferences,saveThemePreferences,
  type TerminalThemeId,type TerminalThemePreferences} from './terminal-themes';
import type {Folder as HostFolder,Host,Credential,Profiles,Session,SshEvent,
  ConnectionSettings as LocalConnectionSettings} from './types';
import {initialSerial,SerialHostFields} from './components/SerialFields';
import {terminalInputError} from './terminal-input';
import {moveSession,sessionIdsToClose,nextTabId,type CloseScope} from './tab-operations';

const emptyHost=():Host=>({
  Id:crypto.randomUUID(),Name:'',Host:'',User:'',Protocol:'SSH',Port:22,
  FolderId:'',CredentialId:'',Tags:'',Notes:'',Favorite:false,KeyFile:'',JumpHost:'',
  AutoReconnect:false,SshKeepAliveSeconds:30
});
const statusLabel:Record<string,string>={
  connecting:'Connecting…',
  'connecting-jump':'Connecting to gateway…',
  'jump-connected':'Establishing secure tunnel…',
  connected:'Connected',
  'shell-ready':'Connected',
  'sftp-ready':'SFTP ready',
  'reconnect-wait':'Waiting to reconnect',
  'reconnect-attempt':'Reconnecting…',
  'reconnect-exhausted':'Reconnect attempts exhausted',
  'reconnect-stopped':'Automatic reconnect stopped',
  'serial-wait':'Waiting for USB adapter',
  error:'Connection error',
  closed:'Disconnected'
};
const protocolName=(protocol:Host['Protocol'])=>protocol==='SERIAL'?'Serial':protocol==='WINBOX'?'WinBox':protocol;
const hostAddress=(host:Host)=>host.Protocol==='SERIAL'?host.SerialPort||'Select a local port':
  host.Host.includes(':')&&!host.Host.startsWith('[')?'['+host.Host+']:'+host.Port:host.Host+':'+host.Port;
const navigation=[
  {id:'hosts',label:'Hosts',icon:Server},
  {id:'keychain',label:'Keychain',icon:KeyRound},
  {id:'sync',label:'Sync Server',icon:Cloud},
  {id:'vaults',label:'Vaults',icon:HardDrive},
  {id:'forwarding',label:'Port Forwarding',icon:ArrowLeftRight},
  {id:'snippets',label:'Snippets',icon:FileCode2},
  {id:'known',label:'Known Hosts',icon:Fingerprint},
  {id:'logs',label:'Logs',icon:Activity}
];
function Section({title,children,defaultOpen=true}:{
  title:string;children:ReactNode;defaultOpen?:boolean
}){
  const [open,setOpen]=useState(defaultOpen);
  return <section className={'editor-card '+(open?'expanded':'')}>
    <button className="card-caption" type="button" onClick={()=>setOpen(x=>!x)}
      aria-expanded={open}><span>{title}</span><ChevronDown size={17}/></button>
    <div className="collapse-grid"><div className="collapse-body">{children}</div></div>
  </section>;
}
function Field({label,children}:{
  label:string;children:ReactNode
}){
  return <label className="field"><span>{label}</span>{children}</label>;
}
function HostInspector({host,folders,credentials,keys,hosts,onClose,onSaved,onConnect,onDeleted,refreshProfiles}:{
  host:Host;folders:HostFolder[];credentials:Credential[];keys:import('./types').SshKey[];hosts:Host[];
  onClose:()=>void;onSaved:(host:Host)=>void;refreshProfiles:()=>Promise<void>;
  onConnect:(host:Host,password?:string,keyPassphrase?:string,jumpPassphrase?:string)=>void;
  onDeleted:(id:string)=>void;
}){
  const [draft,setDraft]=useState(host);
  const [password,setPassword]=useState('');
  const [keyPassphrase,setKeyPassphrase]=useState('');
  const [jumpPassphrase,setJumpPassphrase]=useState('');
  const [remember,setRemember]=useState(false);
  const [syncPassword,setSyncPassword]=useState(true);
  const [secretNotice,setSecretNotice]=useState('');
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [newRecord,setNewRecord]=useState(!hosts.some(row=>row.Id===host.Id));
  const baseRecord=useRef<Host|null>(newRecord?null:{...host});
  const [defaults,setDefaults]=useState<LocalConnectionSettings|null>(null);
  useEffect(()=>{
    void window.shiro.connectionSettings?.().then(setDefaults).catch(()=>{});
  },[]);
  const set=(key:keyof Host,value:Host[keyof Host])=>
    setDraft(old=>({...old,[key]:value}));
  const save=async(connect=false)=>{
    if((draft.Protocol!=='SERIAL'||draft.WebFig)&&!draft.Host.trim()){
      setError('Enter an IP address or hostname.');return;
    }
    if(connect&&draft.Protocol==='SERIAL'&&!draft.SerialPort?.trim()){
      setError('Choose a local serial port first.');return;
    }
    if(connect && ['SSH','SFTP'].includes(draft.Protocol) &&
      !draft.User.trim() &&
      !credentials.find(c=>c.Id===draft.CredentialId)?.User.trim()){
      setError('Enter a username or choose a Keychain credential.');return;
    }
    setSaving(true);setError('');
    let savingPassword=false;
    try{
      const updated=await window.shiro.saveHost({...draft,Name:draft.Name.trim()||draft.Host.trim()},baseRecord.current);
      // Metadata is already committed even if the following secret write fails.
      const writingPassword=remember&&!!password;
      let passwordVersion=(writingPassword?draft:updated).WinBoxPasswordVersion||'';
      let sharedPasswordVersion=(writingPassword?draft:updated).PasswordVersion||'';
      baseRecord.current={...updated,PasswordVersion:sharedPasswordVersion,WinBoxPasswordVersion:passwordVersion};
      setDraft(baseRecord.current);
      setNewRecord(false);
      savingPassword=writingPassword;
      if(draft.Protocol==='WINBOX'&&remember&&password)
        passwordVersion=await window.shiro.saveWinBoxPassword(updated.Id,password,passwordVersion,updated);
      else if(['SSH','SFTP'].includes(draft.Protocol)&&remember&&password){
        if(syncPassword||sharedPasswordVersion)sharedPasswordVersion=await window.shiro.saveSyncedPassword('host',updated.Id,password,sharedPasswordVersion,updated);
        else await window.shiro.savePassword(updated.Id,password,updated);
      }
      savingPassword=false;
      const withSecret={...updated,PasswordVersion:sharedPasswordVersion,...(draft.Protocol==='WINBOX'?{WinBoxPasswordVersion:passwordVersion}:{}),
        HasStoredPassword:!!(updated.HasStoredPassword||
          (['SSH','SFTP','WINBOX'].includes(draft.Protocol)&&remember&&password))};
      const connectValues=[password,keyPassphrase,jumpPassphrase] as const;
      setPassword('');setKeyPassphrase('');setJumpPassphrase('');
      baseRecord.current=withSecret;
      setDraft(withSecret);
      onSaved(withSecret);
      if(connect)onConnect(withSecret,...connectValues);
    }catch(e){
      setError((savingPassword?'Profile saved. Password was not saved. ':'')+terminalInputError(e));
      // Reopening must use the committed record even after a partial save.
      // Keep the draft and its original secret version for a safe retry.
      await refreshProfiles().catch(()=>{});
    }finally{setSaving(false);}
  };
  const remove=async()=>{
    if(!await confirmAction('Delete this host from the vault?','Delete host','Delete'))return;
    try{await window.shiro.removeHost(draft.Id,baseRecord.current);onDeleted(draft.Id);}
    catch(e){setError(String(e));}
  };
  return <div className="inspector-content">
    <header className="inspector-header"><span>{newRecord?'New Host':'Host Details'}</span>
      <button className="icon-button" onClick={()=>{
        setPassword('');setKeyPassphrase('');setJumpPassphrase('');onClose();
      }} aria-label="Close inspector"><PanelRightClose size={18}/></button>
    </header>
    <div className="inspector-scroll">
      <Section title="Vault">
        <Field label="Group">
          <select value={draft.FolderId} onChange={e=>set('FolderId',e.target.value)}>
            <option value="">Personal</option>
            {folders.map(f=><option key={f.Id} value={f.Id}>{f.Name}</option>)}
          </select>
        </Field>
      </Section>
      <Section title="Address">
        <div className="field-pair address-fields">
          <Field label="Protocol"><select value={draft.Protocol}
            onChange={e=>{const p=e.target.value as Host['Protocol'];setDraft(old=>({
              ...old,Protocol:p,Port:p==='RDP'?3389:p==='TELNET'?23:p==='WINBOX'?(defaults?.WinBoxPort||8291):22,
              ...(p==='SERIAL'?{Serial:old.Serial||defaults?.Serial||initialSerial}:{})
            }));}}>
            <option>SSH</option><option>SFTP</option><option>RDP</option><option>TELNET</option>
            <option value="SERIAL">Serial</option><option value="WINBOX">WinBox</option>
          </select></Field>
          {draft.Protocol!=='SERIAL'&&<Field label="Port"><input type="number" min={1} max={65535} value={draft.Port}
            onChange={e=>set('Port',Number(e.target.value))}/></Field>}
        </div>
        {(draft.Protocol!=='SERIAL'||draft.WebFig)&&<Field label="Hostname or IP">
          <input value={draft.Host} onChange={e=>set('Host',e.target.value)} autoComplete="off" placeholder="192.168.1.1"/>
        </Field>}
        <Field label="Link to device"><select value={draft.DeviceId||''} onChange={e=>set('DeviceId',e.target.value)}>
          <option value="">Standalone device</option>
          {[...new Map(hosts.filter(row=>row.Id!==draft.Id).map(row=>[row.DeviceId||row.Id,row])).entries()]
            .filter(([id])=>id!==draft.Id).map(([id,row])=><option key={id} value={id}>{row.Name||row.Host}</option>)}
          {draft.DeviceId&&!hosts.some(row=>row.Id!==draft.Id&&(row.DeviceId||row.Id)===draft.DeviceId)&&
            <option value={draft.DeviceId}>Previously linked device</option>}
        </select></Field>
      </Section>
      <Section title="General">
        <Field label="Platform identity">
          <select aria-label="Platform icon override" value={draft.PlatformOverride||''}
            onChange={e=>set('PlatformOverride',e.target.value)}>
            <option value="">Automatic detection</option>
            {PLATFORM_OPTIONS.map(([key,label])=><option value={key} key={key}>{label}</option>)}
          </select>
        </Field>
        {draft.DetectedPlatform&&<p className="info-note">Detected: {platformName(draft.DetectedPlatform)}
          {draft.DetectedVersion?' · '+draft.DetectedVersion:''}</p>}
        <Field label="Display name"><input value={draft.Name} onChange={e=>set('Name',e.target.value)} placeholder="Device name"/></Field>
        <Field label="Tags"><input value={draft.Tags} onChange={e=>set('Tags',e.target.value)} placeholder="production, web"/></Field>
        <label className="check-row"><input type="checkbox" checked={draft.Favorite}
          onChange={e=>set('Favorite',e.target.checked)}/> Add to favorites</label>
      </Section>
      {draft.Protocol==='SERIAL'?<Section title="Serial Console">
        <SerialHostFields options={draft.Serial||defaults?.Serial||initialSerial} port={draft.SerialPort||''}
          onChange={value=>set('Serial',value)} onPort={value=>set('SerialPort',value)}/>
      </Section>:draft.Protocol==='WINBOX'?<Section title="MikroTik WinBox">
        <Field label="Username"><input autoComplete="username" value={draft.User} onChange={e=>set('User',e.target.value)}
          placeholder={credentials.find(c=>c.Id===draft.CredentialId)?.User||'admin'}/></Field>
        <Field label="Keychain entry"><select value={draft.CredentialId} onChange={e=>set('CredentialId',e.target.value)}>
          <option value="">Use the username above</option>
          {credentials.map(c=><option key={c.Id} value={c.Id}>{c.Name} ({c.User})</option>)}
        </select></Field>
        <Field label="Workspace"><input value={draft.WinBoxWorkspace||''} maxLength={128}
          placeholder={defaults?.WinBoxWorkspace||'Use WinBox default'} onChange={e=>set('WinBoxWorkspace',e.target.value)}/></Field>
        <Field label="WinBox executable">
          <div className="key-picker">
            <input readOnly value={draft.WinBoxPath||''} placeholder="Use application settings"/>
            <button type="button" className="icon-button" aria-label="Choose WinBox for this host" onClick={async()=>{
              try{const file=await window.shiro.chooseWinBox();if(file)set('WinBoxPath',file);}
              catch(problem){setError(terminalInputError(problem));}
            }}><Folder size={17}/></button>
            {draft.WinBoxPath&&<button type="button" className="icon-button" aria-label="Use default WinBox executable"
              onClick={()=>set('WinBoxPath','')}><X size={15}/></button>}
          </div>
        </Field>
        <Field label="Password"><input type="password" value={password} autoComplete="new-password"
          onChange={e=>setPassword(e.target.value)}
          placeholder={draft.HasStoredPassword?'Saved encrypted password':'Enter password to save'}/></Field>
        <label className="check-row"><input type="checkbox" checked={remember}
          onChange={e=>setRemember(e.target.checked)}/> Save encrypted password and sync with my other devices</label>
        {!newRecord&&(draft.HasStoredPassword||credentials.find(c=>c.Id===draft.CredentialId)?.HasStoredPassword)&&
          <div className="ssh-key-buttons">
            <button type="button" className="secondary-button" disabled={saving} onClick={async()=>{
              try{await window.shiro.copyWinBoxPassword(draft.Id);setSecretNotice('Password copied. Paste into WinBox; clipboard clears after 30 seconds if unchanged.');}
              catch(problem){setError(terminalInputError(problem));}
            }}><Copy size={14}/> Copy saved password</button>
            {draft.HasStoredPassword&&<button type="button" className="secondary-button" disabled={saving} onClick={async()=>{
              if(!await confirmAction('Remove the saved password for this host?','Forget password','Remove'))return;
              try{await window.shiro.forgetWinBoxPassword(draft.Id,draft.WinBoxPasswordVersion||'');setDraft(old=>({...old,HasStoredPassword:false,WinBoxPasswordVersion:''}));onSaved({...(baseRecord.current||host),HasStoredPassword:false,WinBoxPasswordVersion:''});setSecretNotice('Host password removed from the synchronized vault.');}
              catch(problem){setError(terminalInputError(problem));}
            }}>Forget password</button>}
          </div>}
        {secretNotice&&<p className="info-note" role="status">{secretNotice}</p>}
        <p className="info-note">Saved passwords are encrypted locally and synchronized end-to-end through your unlocked vault. Enable Secure AutoFill in Connections to attempt safe sign-in, or sign in manually. Clipboard history may retain copied values.</p>
      </Section>:draft.Protocol==='RDP'?<Section title="Remote Desktop">
        <p className="info-note">Windows Remote Desktop / Remmina</p>
      </Section>:draft.Protocol==='TELNET'?<Section title="Telnet · unencrypted">
        <p className="info-note">Telnet traffic, including passwords, is not encrypted.</p>
      </Section>:<Section title="Credentials">
        <Field label="Keychain entry"><select value={draft.CredentialId}
          onChange={e=>set('CredentialId',e.target.value)}>
          <option value="">None — use host-specific credentials</option>
          {credentials.map(c=><option key={c.Id} value={c.Id}>{c.Name} ({c.User})</option>)}
        </select></Field>
        <Field label="Username"><input value={draft.User} autoComplete="username"
          onChange={e=>set('User',e.target.value)}
          placeholder={credentials.find(c=>c.Id===draft.CredentialId)?.User||'root'}/></Field>
        <Field label="Password"><input type="password" value={password} autoComplete="off"
          onChange={e=>setPassword(e.target.value)} placeholder="Leave blank to use saved password"/></Field>
        <label className="check-row"><input type="checkbox" checked={remember}
          onChange={e=>setRemember(e.target.checked)}/> Save encrypted password</label>
        {remember&&<label className="check-row"><input type="checkbox" checked={syncPassword||!!draft.PasswordVersion}
          disabled={!!draft.PasswordVersion} onChange={e=>setSyncPassword(e.target.checked)}/> Sync password in this vault (end-to-end encrypted)</label>}
        {!draft.PasswordVersion&&draft.HasStoredPassword&&!newRecord&&<button type="button" className="secondary-button" disabled={saving} onClick={async()=>{
          if(!await confirmAction('Synchronize the existing local password in this encrypted vault?','Synchronize password','Synchronize'))return;
          try{const saved=baseRecord.current||host;
            const version=await window.shiro.promoteLocalPassword('host',saved.Id,saved);onSaved({...saved,PasswordVersion:version,HasStoredPassword:true});}
          catch(problem){setError(terminalInputError(problem));}
        }}>Sync existing saved password</button>}
        {!!draft.PasswordVersion&&draft.HasStoredPassword&&<button type="button" className="secondary-button" disabled={saving} onClick={async()=>{
          if(!await confirmAction('Remove this password from all synchronized devices?','Forget password','Remove'))return;
          try{const saved=baseRecord.current||host;
            const version=await window.shiro.saveSyncedPassword('host',draft.Id,'',draft.PasswordVersion||'',saved);onSaved({...saved,HasStoredPassword:false,PasswordVersion:version});}
          catch(problem){setError(terminalInputError(problem));}
        }}>Forget synchronized password</button>}
        <Field label="SSH key from Keychain">
          <select value={draft.KeyId||''} onChange={e=>set('KeyId',e.target.value)}>
            <option value="">Use local file or password</option>
            {draft.KeyId&&!keys.some(key=>key.Id===draft.KeyId)&&
              <option value={draft.KeyId}>Key unavailable in this vault</option>}
            {keys.map(key=><option key={key.Id} value={key.Id}>{key.Name}</option>)}
          </select>
        </Field>
        {!draft.KeyId&&<Field label="SSH private key">
          <div className="key-picker"><input readOnly value={draft.KeyFile}
            placeholder="No SSH key selected" title={draft.KeyFile}/>
            <button className="icon-button" title="Choose key" onClick={async()=>{
              const file=await window.shiro.selectKey();if(file)set('KeyFile',file);
            }}><Folder size={17}/></button>
            {draft.KeyFile&&<button className="icon-button" title="Remove local key file" onClick={()=>set('KeyFile','')}><X size={15}/></button>}
          </div>
        </Field>}
        {(draft.KeyId||draft.KeyFile)&&<Field label="Private key passphrase (session only)">
          <input type="password" autoComplete="off" value={keyPassphrase}
            onChange={e=>setKeyPassphrase(e.target.value)}
            placeholder="Leave blank for an unencrypted key"/>
        </Field>}
        {!draft.KeyId&&draft.KeyFile.startsWith('vault:')&&<p className="info-note">Legacy encrypted keys must be reimported.</p>}
      </Section>}
      <Section title="Advanced" defaultOpen={false}>
        {['SSH','SFTP'].includes(draft.Protocol)&&<>
        <label className="check-row"><input type="checkbox" checked={!!draft.RequireHybridKex}
          onChange={e=>set('RequireHybridKex',e.target.checked)}/>Require ML-KEM-768 + X25519</label>
        <label className="check-row"><input type="checkbox" checked={!!draft.RequirePqHostKey}
          onChange={e=>set('RequirePqHostKey',e.target.checked)}/>Require an ML-DSA host key</label>
        <p className="info-note">Post-quantum algorithms are preferred automatically. Required methods must be supported by this host. Configure a gateway separately.</p>
        <Field label="Jump host (SSH gateway)">
          <select value={draft.JumpHost}
            onChange={e=>set('JumpHost',e.target.value)}>
            <option value="">Direct connection</option>
            {hosts.filter(h=>h.Id!==draft.Id &&
              ['SSH','SFTP'].includes(h.Protocol) && !h.JumpHost)
              .map(h=><option key={h.Id} value={h.Id}>{h.Name||h.Host} — {h.Host}:{h.Port}</option>)}
            {draft.JumpHost && !hosts.some(h=>h.Id===draft.JumpHost &&
              h.Id!==draft.Id && ['SSH','SFTP'].includes(h.Protocol) && !h.JumpHost)
              && <option value={draft.JumpHost} disabled>Unavailable gateway — choose another</option>}
          </select>
        </Field>
        {draft.JumpHost&&hosts.some(h=>h.Id===draft.JumpHost&&!!(h.KeyFile||h.KeyId))&&
          <Field label="Gateway private key passphrase (session only)">
            <input type="password" autoComplete="off" value={jumpPassphrase}
              onChange={e=>setJumpPassphrase(e.target.value)}
              placeholder="Leave blank if the gateway key is unencrypted"/>
          </Field>}
        </>}
        <Field label="WebFig"><select value={draft.WebFig||''} onChange={e=>{
          const WebFig=e.target.value as Host['WebFig'];
          setDraft(old=>({...old,WebFig,WebFigPort:WebFig==='http'?80:443}));
        }}><option value="">Disabled</option><option value="https">HTTPS</option><option value="http">HTTP</option></select></Field>
        {draft.WebFig&&<Field label="WebFig port"><input type="number" min={1} max={65535} value={draft.WebFigPort||443}
          onChange={event=>set('WebFigPort',Number(event.target.value))}/></Field>}
        <Field label="Notes"><textarea value={draft.Notes} onChange={e=>set('Notes',e.target.value)} rows={4}/></Field>
        {['SSH','SFTP','SERIAL'].includes(draft.Protocol)&&<label className="check-row">
          <input type="checkbox" checked={draft.AutoReconnect}
          onChange={e=>set('AutoReconnect',e.target.checked)}/>
          {draft.Protocol==='SERIAL'?'Reconnect when the same USB adapter is detected':'Auto reconnect on unexpected disconnect'}</label>}
      </Section>
      {!newRecord&&<button className="delete-host" onClick={remove}><Trash2 size={15}/> Delete host</button>}
    </div>
    <footer className="inspector-footer">
      {error&&<div className="inline-error">{error}</div>}
      <div className="footer-actions">
        <button className="secondary-button" disabled={saving} onClick={()=>save(false)}>Save</button>
        <button className="primary-button" disabled={saving}
          onClick={()=>save(true)}><TerminalSquare size={16}/>
          {draft.Protocol==='RDP'?'Save & Open RDP':draft.Protocol==='WINBOX'?'Save & Open WinBox':'Save & Connect'}</button>
      </div>
    </footer>
  </div>;
}
export default function App(){
  const [updatesOpen,setUpdatesOpen]=useState(false);
  const [connectionsOpen,setConnectionsOpen]=useState(false);
  useEffect(()=>{void window.shiro.acknowledgeUpdate?.().catch(()=>{});},[]);
  const [profiles,setProfiles]=useState<Profiles>({Sessions:[],Folders:[],Credentials:[],Macros:[],imported:false});
  const [section,setSection]=useState('hosts');
  const [sidebarCollapsed,setSidebarCollapsed]=useState(false);
  const [windowMaximized,setWindowMaximized]=useState(false);
  const tabStripRef=useRef<HTMLDivElement>(null);
  const [filter,setFilter]=useState('');
  const [folder,setFolder]=useState('');
  const [selectedHost,setSelectedHost]=useState<Host|null>(null);
  const [inspectorOpen,setInspectorOpen]=useState(false);
  const [hostMenu,setHostMenu]=useState<{hostId:string;x:number;y:number}|null>(null);
  const [sessions,setSessions]=useState<Session[]>([]);
  const [activeTab,setActiveTab]=useState('hosts');
  const [tabMenu,setTabMenu]=useState<{id:string;x:number;y:number}|null>(null);
  const [draggingTab,setDraggingTab]=useState<string|null>(null);
  const [dropTarget,setDropTarget]=useState<string|null>(null);
  const tabPointerRef=useRef<{id:string;x:number;y:number;dragging:boolean;target:string|null}|null>(null);
  const suppressTabClickRef=useRef<string|null>(null);
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    let last='';
    const notify=(state:import('./types').UpdateStatus)=>{
      if(state.phase==='available'&&state.preferences.notifications&&state.latest&&state.latest!==last){
        last=state.latest;setNotice('ShiroTerm '+state.latest+' is available. Open Check for Updates to install it.');
      }
    };
    const unsubscribe=window.shiro.onUpdateStatus?.(notify);
    void window.shiro.updateStatus?.().then(notify).catch(()=>{});
    return()=>unsubscribe?.();
  },[]);
  const [winBoxHelp,setWinBoxHelp]=useState(false);
  const [verify,setVerify]=useState<SshEvent|null>(null);
  const [themePrefs,setThemePrefs]=useState<TerminalThemePreferences>(readThemePreferences);
  const [toolsPanel,setToolsPanel]=useState<'appearance'|'snippets'|null>(null);
  const closeThemePicker=useCallback(()=>setToolsPanel(null),[]);
  const toggleTools=(tab:'appearance'|'snippets')=>
    setToolsPanel(current=>current===tab?null:tab);
  const [authentication,setAuthentication]=useState<{
    host:Host;replaceId?:string;reason?:string
  }|null>(null);
  const [booting,setBooting]=useState(true);
  const promptedAuthRef=useRef<Set<string>>(new Set());
  useEffect(()=>{
    if(!hostMenu)return;
    const dismiss=(event:PointerEvent)=>{
      if(event.target instanceof Element&&
        event.target.closest('.host-context-menu,.host-menu-button'))return;
      setHostMenu(null);
    };
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setHostMenu(null);};
    const scroll=()=>setHostMenu(null);
    window.addEventListener('pointerdown',dismiss,true);
    window.addEventListener('keydown',escape,true);
    window.addEventListener('scroll',scroll,true);
    return ()=>{
      window.removeEventListener('pointerdown',dismiss,true);
      window.removeEventListener('keydown',escape,true);
      window.removeEventListener('scroll',scroll,true);
    };
  },[hostMenu]);
  useEffect(()=>{
    if(!tabMenu)return;
    const dismiss=(event:PointerEvent)=>{
      if(event.target instanceof Element&&event.target.closest('.tab-context-menu'))return;
      setTabMenu(null);
    };
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setTabMenu(null);};
    const scroll=()=>setTabMenu(null);
    window.addEventListener('pointerdown',dismiss,true);
    window.addEventListener('keydown',escape,true);
    window.addEventListener('scroll',scroll,true);
    return ()=>{
      window.removeEventListener('pointerdown',dismiss,true);
      window.removeEventListener('keydown',escape,true);
      window.removeEventListener('scroll',scroll,true);
    };
  },[tabMenu]);
  const subscribe=useCallback((fn:(event:SshEvent)=>void)=>window.shiro.onSshEvent(fn),[]);
  useEffect(()=>{
    let mounted=true;
    void window.shiro.windowState().then(state=>{
      if(mounted)setWindowMaximized(state.maximized);
    }).catch(()=>{});
    const unsubscribe=window.shiro.onWindowState(state=>setWindowMaximized(state.maximized));
    return ()=>{mounted=false;unsubscribe();};
  },[]);
  useEffect(()=>{
    const rail=tabStripRef.current;
    if(!rail)return;
    const reveal=()=>{
      const selected=rail.querySelector<HTMLElement>('.title-tab.active');
      if(!selected)return;
      const tab=selected.getBoundingClientRect();
      const view=rail.getBoundingClientRect();
      const pad=8;
      const delta=tab.right>view.right-pad?tab.right-view.right+pad:
        tab.left<view.left+pad?tab.left-view.left-pad:0;
      if(Math.abs(delta)>1)rail.scrollLeft+=delta;
    };
    const frame=requestAnimationFrame(()=>{
      rail.querySelector<HTMLElement>('.title-tab.active')?.scrollIntoView({
        block:'nearest',inline:'nearest',behavior:
          window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'
      });
    });
    // Recheck after the flex-basis animation: a widened tab can extend
    // past the viewport after the initial scrollIntoView calculation.
    const settle=window.setTimeout(reveal,355);
    return ()=>{cancelAnimationFrame(frame);window.clearTimeout(settle);};
  },[activeTab,sessions.length]);
  const refreshProfiles=useCallback(async()=>{
    const next=await window.shiro.profiles();
    setProfiles(next);
  },[]);
  useEffect(()=>{
    let active=true;
    const reload=()=>{
      if(!active)return;
      setSelectedHost(null);setInspectorOpen(false);
      setFolder('');
      void refreshProfiles().catch(error=>{if(active)setNotice(String(error));});
    };
    const unsubscribe=window.shiro.onSyncRestored(reload);
    void window.shiro.syncReady().then(state=>{
      if(active&&state.connected)reload();
    }).catch(()=>{});
    return()=>{active=false;unsubscribe();};
  },[refreshProfiles]);
  const syncWake=useRef<()=>void>(()=>{});
  useEffect(()=>{
    let active=true,running=false,lastConflict='';
    const tick=async()=>{
      if(running||!active)return;
      running=true;
      try{
        const state=await window.shiro.syncAutoTick(readThemePreferences());
        if(!active)return;
        const conflictKey=(state.autoConflicts||[])
          .map(c=>c.section+':'+c.id).join('|');
        if(conflictKey&&conflictKey!==lastConflict)
          setNotice('Profile sync conflict: review entries in Vaults before continuing.');
        lastConflict=conflictKey;
        if(state.changedLocal){
          await refreshProfiles();
          if(state.themePreferences){
            saveThemePreferences(state.themePreferences);
            setThemePrefs(state.themePreferences);
          }
        }
      }catch(error){if(active)setNotice('Auto-sync: '+String(error));}
      finally{running=false;}
    };
    void tick();
    syncWake.current=()=>void tick();
    const timer=window.setInterval(()=>void tick(),2000);
    const online=()=>void tick();
    window.addEventListener('online',online);
    return ()=>{active=false;syncWake.current=()=>{};window.clearInterval(timer);window.removeEventListener('online',online);};
  },[refreshProfiles]);
  useEffect(()=>{
    // Coalesce a burst of committed edits, without waiting for the next poll.
    const timer=window.setTimeout(()=>syncWake.current(),250);
    return()=>window.clearTimeout(timer);
  },[profiles,themePrefs]);
  useEffect(()=>{
    window.shiro.profiles().then(setProfiles).catch(err=>setNotice(String(err))).finally(()=>setBooting(false));
    return window.shiro.onSshEvent(e=>{
      if(e.type==='verify')setVerify(e);
      if(e.type==='handshake')setSessions(old=>old.map(s=>s.id!==e.sessionId?s:e.jump?
        {...s,jumpAlgorithms:e.kex+' / '+e.serverHostKey}:{...s,kex:e.kex,serverHostKey:e.serverHostKey}));
      if(e.type==='platform'&&e.hostId&&e.platform){
        setProfiles(old=>({...old,Sessions:old.Sessions.map(h=>h.Id===e.hostId?
          {...h,DetectedPlatform:e.platform,DetectedRole:e.role||'server',
            DetectedVersion:e.version||'',DetectedAt:new Date().toISOString()}:h)}));
      }
      if(e.type==='error'){
        setNotice(e.message||'SSH connection error');
        setSessions(old=>old.map(s=>s.id===e.sessionId?{...s,error:e.message}:s));
      }
      if(e.type==='status'&&e.status)
        setSessions(old=>old.map(s=>s.id===e.sessionId?{...s,status:e.status!,
          retryAttempt:e.attempt,retryMax:e.maxAttempts,retryDelayMs:e.delayMs}:s));
    });
  },[]);
  // A refused password or an unreadable private key should open credentials
  // again, without forcing the user to find the host's Advanced settings.
  useEffect(()=>{
    if(authentication||verify)return;
    const failure=sessions.find(s=>s.error&&
      /all configured authentication methods failed|authentication failed|no ssh authentication configured|private key|passphrase|ENOENT/i.test(s.error)&&
      !promptedAuthRef.current.has(s.id));
    if(!failure)return;
    const host=profiles.Sessions.find(h=>h.Id===failure.hostId);
    if(!host)return;
    promptedAuthRef.current.add(failure.id);
    setAuthentication({host,replaceId:failure.id,reason:failure.error});
    setNotice('');
  },[sessions,profiles,authentication,verify]);
  const filtered=useMemo(()=>profiles.Sessions.filter(h=>{
    if(folder && h.FolderId!==folder)return false;
    const term=filter.trim().toLocaleLowerCase();
    return !term || [h.Host,h.Name,h.User,h.Tags].some(x=>x.toLocaleLowerCase().includes(term));
  }),[profiles,filter,folder]);
  const beginNew=()=>{setSection('hosts');setActiveTab('hosts');setSelectedHost(emptyHost());setInspectorOpen(true);};
  const selectHost=(host:Host)=>{
    setHostMenu(null);
    setSelectedHost({...host});setInspectorOpen(true);
  };
  const highlightHost=(host:Host)=>{
    setHostMenu(null);
    setSelectedHost({...host});
    setInspectorOpen(false);
  };
  const showHostMenu=(host:Host,x:number,y:number)=>{
    setSelectedHost({...host});
    setInspectorOpen(false);
    setHostMenu({hostId:host.Id,
      x:Math.max(8,Math.min(x,window.innerWidth-222)),
      y:Math.max(8,Math.min(y,window.innerHeight-252))});
  };
  const editHostFromMenu=(host:Host)=>{setHostMenu(null);selectHost(host);};
  const toggleFavorite=async(host:Host)=>{
    setHostMenu(null);
    try{
      const result=await window.shiro.saveHost({...host,Favorite:!host.Favorite},host);
      setProfiles(old=>({...old,Sessions:old.Sessions.map(h=>h.Id===result.Id?result:h)}));
    }catch(error){setNotice(error instanceof Error?error.message:String(error));}
  };
  const deleteFromMenu=async(host:Host)=>{
    setHostMenu(null);
    if(!await confirmAction('Delete '+(host.Name||host.Host)+' from the vault?','Delete host','Delete'))return;
    try{await window.shiro.removeHost(host.Id,host);onDeleted(host.Id);}
    catch(error){setNotice(error instanceof Error?error.message:String(error));}
  };
  const needsPassword=(host:Host,linkedVault=false)=>{
    const shared=profiles.Credentials.find(c=>c.Id===host.CredentialId);
    return !host.KeyId&&!host.KeyFile&&!host.HasStoredPassword&&!shared?.HasStoredPassword&&!linkedVault;
  };
  const openAuthentication=(host:Host,replaceId?:string,reason?:string)=>{
    setAuthentication({host,replaceId,reason});
    setNotice('');
  };
  const connect=async(host:Host,password='',keyPassphrase='',jumpPassphrase='',
    replaceId?:string)=>{
    setWinBoxHelp(false);
    if(host.Protocol==='WINBOX'){
      setHostMenu(null);setInspectorOpen(false);setNotice('');
      try{
        const opened=await window.shiro.openWinBox(host.Id);
        if(!opened.launched){setWinBoxHelp(true);setNotice('MikroTik WinBox was not found. Set its path under Connections.');return;}
        setNotice(opened.autoFill==='submitted'?'WinBox sign-in submitted for '+opened.target+'.':opened.autoFill==='unsupported'||opened.autoFill==='unverified'?'Secure AutoFill: '+(({
          'window-not-ready':'login window not ready',
          'masked-field-not-unique':'masked password field not uniquely accessible',
          'remember-control-not-unique':'remember password checkbox not uniquely accessible',
          'connect-control-not-unique':'Connect button not uniquely accessible',
          'identity-fields-not-unique':'address or login field not uniquely accessible',
          'unsupported-control-pattern':'WinBox controls do not support secure automation',
          'remember-password-enabled':'WinBox remembers this password; uncheck remember password to use the ShiroTerm vault without changing saved WinBox profiles',
          'connection-identity-mismatch':'address or login does not match',
          'multiple-login-forms':'multiple login forms detected',
          'unexpected-password-field':'saved-list unlock or unidentified password field detected',
          'process-identity':'WinBox process identity changed',
          'automation-error':'Windows UI Automation failed',
          'no-saved-password':'no saved password for this host',
          'timeout':'login form verification timed out',
          'helper-exit':'automation helper ended without confirmation'
        } as Record<string,string>)[opened.autoFillReason||'']||'login form could not be verified')+'. Complete sign-in manually.':opened.prefilled?'WinBox opened for '+opened.target+'. Complete sign-in in WinBox.':
          'WinBox opened. Enter '+opened.target+(opened.username?' and username '+opened.username:'')+' in its login window.');
      }catch(problem){setWinBoxHelp(true);setNotice(terminalInputError(problem));}
      return;
    }
    if(host.Protocol==='RDP'){
      setHostMenu(null);setInspectorOpen(false);setNotice('');
      try{
        const opened=await window.shiro.openRdp(host.Id);
        setNotice((opened.client||'Windows Remote Desktop')+' client started for '+opened.address+
          '. The external client manages the connection and will request sign-in when needed.');
      }catch(e){setNotice(e instanceof Error?e.message:String(e));}
      return;
    }
    if(host.Protocol==='TELNET'||host.Protocol==='SERIAL'){
      setHostMenu(null);
      if(host.Protocol==='TELNET'&&!await confirmAction(
        'Telnet is unencrypted: commands and passwords can be read on the network. Connect anyway?'))return;
      if(host.Protocol==='SERIAL'&&!host.SerialPort){
        selectHost(host);setNotice('Choose a local serial port first.');return;
      }
      const id=crypto.randomUUID();
      const next:Session={id,hostId:host.Id,name:host.Name||host.Host,
        protocol:host.Protocol,status:'connecting'};
      if(replaceId){
        window.shiro.forgetTerminal(replaceId);
        setSessions(old=>old.map(s=>s.id===replaceId?next:s));
      }else setSessions(old=>[...old,next]);
      setActiveTab(id);setInspectorOpen(false);setNotice('');
      try{
        if(host.Protocol==='SERIAL')await window.shiro.connectSerial({id:host.Id,sessionId:id});
        else await window.shiro.connectTelnet({id:host.Id,sessionId:id});
      }
      catch(e){
        const message=terminalInputError(e);
        setSessions(old=>old.map(s=>s.id===id?{...s,status:'error',error:message}:s));
        setNotice(message);
      }
      return;
    }
    const needsKeyPassphrase=(id?:string)=>profiles.SshKeys?.some(key=>
      key.Id===id&&key.Protected&&!key.SyncPassphrase);
    const gateway=profiles.Sessions.find(item=>item.Id===host.JumpHost);
    const linkedVault=!!profiles.Credentials.find(c=>c.Id===host.CredentialId)?.VaultItemId&&
      await window.shiro.vaultEnabled().catch(()=>false);
    if((!password&&!keyPassphrase&&!jumpPassphrase&&
      (needsPassword(host,linkedVault)||!(host.User||profiles.Credentials.find(c=>c.Id===host.CredentialId)?.User)))||
      (!keyPassphrase&&needsKeyPassphrase(host.KeyId))||
      (!jumpPassphrase&&needsKeyPassphrase(gateway?.KeyId))){
      openAuthentication(host,replaceId);
      return;
    }
    const id=crypto.randomUUID();
    const next={id,hostId:host.Id,name:host.Name||host.Host,
      protocol:(host.Protocol==='SFTP'?'SFTP':'SSH') as Session['protocol'],
      status:'connecting'};
    if(replaceId){
      window.shiro.forgetTerminal(replaceId);
      setSessions(old=>old.map(s=>s.id===replaceId?next:s));
    }else setSessions(old=>[...old,next]);
    setActiveTab(host.Protocol==='SFTP'?'sftp:'+id:id);setInspectorOpen(false);setNotice('');
    try{
      await window.shiro.connect({id:host.Id,password,keyPassphrase,jumpPassphrase,sessionId:id});
    }catch(e){
      const message=e instanceof Error?e.message:String(e);
      setSessions(old=>old.map(s=>s.id===id?{...s,status:'error',error:message}:s));
      setNotice(message);
    }
  };
  const connectWithCredentials=async(values:LoginValues)=>{
    const entry=authentication;
    if(!entry)return;
    let host=entry.host;
    const originalPasswordVersion=host.PasswordVersion||'';
    if(values.username!==host.User||values.keyFile!==host.KeyFile||values.keyId!==(host.KeyId||'')){
      host={...await window.shiro.saveHost({
        ...host,User:values.username,KeyFile:values.keyFile,KeyId:values.keyId
      },host),PasswordVersion:originalPasswordVersion};
      const committed=host;
      setAuthentication(current=>current===entry?{...entry,host:committed}:current);
      setProfiles(old=>({...old,Sessions:old.Sessions.map(h=>h.Id===committed.Id?committed:h)}));
    }
    if(values.remember&&values.password){
      const version=values.syncPassword||originalPasswordVersion?await window.shiro.saveSyncedPassword('host',host.Id,values.password,originalPasswordVersion,host):'';
      if(!values.syncPassword&&!originalPasswordVersion)await window.shiro.savePassword(host.Id,values.password,host);
      host={...host,HasStoredPassword:true,PasswordVersion:version};
    }
    setProfiles(old=>({...old,Sessions:old.Sessions.map(h=>h.Id===host.Id?host:h)}));
    setAuthentication(null);
    // Once encrypted storage succeeds, let the native SSH layer read it back:
    // this enables safe reconnect without keeping an interactive secret.
    const transientPassword=values.remember&&values.password?'':values.password;
    await connect(host,transientPassword,values.keyPassphrase,
      values.jumpPassphrase,entry.replaceId);
  };
  const reconnect=async(previous:Session)=>{
    const host=profiles.Sessions.find(h=>h.Id===previous.hostId);
    if(!host){setNotice('Host profile was removed.');return;}
    await connect(host,'','','',previous.id);
  };
  const onSaved=(host:Host)=>{
    setProfiles(old=>({...old,Sessions:[...old.Sessions.filter(x=>x.Id!==host.Id),host]}));
    setSelectedHost(host);
    setInspectorOpen(false);
  };
  const onDeleted=(id:string)=>{
    setProfiles(old=>({...old,Sessions:old.Sessions.filter(h=>h.Id!==id)}));
    setInspectorOpen(false);setSelectedHost(null);
  };
  const closeTab=(id:string)=>{
    window.shiro.disconnect(id).catch(()=>{});
    window.shiro.forgetTerminal(id);
    setSessions(old=>old.filter(s=>s.id!==id));
    if(activeTab===id || activeTab==='sftp:'+id)setActiveTab('hosts');
    setTabMenu(null);
  };
  const showTabMenu=(id:string,x:number,y:number)=>{
    setTabMenu({id,x:Math.max(8,Math.min(x,window.innerWidth-222)),
      y:Math.max(8,Math.min(y,window.innerHeight-235))});
  };
  const closeTabGroup=async(id:string,scope:CloseScope)=>{
    const ids=sessionIdsToClose(sessions,id,scope);
    setTabMenu(null);
    if(!ids.length)return;
    if(ids.length>1&&!await confirmAction('Close '+ids.length+' open sessions? Their SSH/Telnet connections will be disconnected.'))return;
    if(ids.length===1){closeTab(ids[0]);return;}
    for(const itemId of ids){
      void window.shiro.disconnect(itemId).catch(()=>{});
      window.shiro.forgetTerminal(itemId);
    }
    setSessions(old=>old.filter(s=>!ids.includes(s.id)));
    if(ids.some(itemId=>activeTab===itemId||activeTab==='sftp:'+itemId)){
      const kept=sessions.find(s=>s.id===id);
      setActiveTab(kept?(kept.protocol==='SFTP'?'sftp:'+kept.id:kept.id):'hosts');
    }
  };
  useEffect(()=>{
    const hotkeys=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||!event.ctrlKey||event.metaKey||event.altKey)return;
      if(authentication||verify||document.querySelector(
        '.credential-modal,.modal-overlay,.sftp-dialog-backdrop,dialog[open]'))return;
      if(event.key==='Tab'){
        event.preventDefault();
        setTabMenu(null);
        setActiveTab(nextTabId(sessions,activeTab,event.shiftKey?-1:1));
        return;
      }
      const target=event.target instanceof Element?event.target:null;
      if(target?.closest('input,textarea,select,[contenteditable="true"],.xterm'))return;
      if(event.key.toLowerCase()==='w'&&!event.shiftKey){
        if(activeTab==='hosts')return;
        event.preventDefault();
        const id=activeTab.startsWith('sftp:')?activeTab.slice(5):activeTab;
        if(activeTab.startsWith('sftp:')&&sessions.some(s=>s.id===id&&s.protocol==='SSH')){
          setActiveTab(id);return;
        }
        closeTab(id);
      }else if(/^[1-9]$/.test(event.key)&&!event.shiftKey){
        const idx=Number(event.key)-1;
        const ids=['hosts',...sessions.map(s=>s.protocol==='SFTP'?'sftp:'+s.id:s.id)];
        if(idx<ids.length){event.preventDefault();setActiveTab(ids[idx]);}
      }
    };
    window.addEventListener('keydown',hotkeys,true);
    return ()=>window.removeEventListener('keydown',hotkeys,true);
  },[sessions,activeTab,authentication,verify]);
  const sftpFor=activeTab.startsWith('sftp:')?activeTab.slice(5):activeTab;
  const session= sessions.find(s=>s.id===sftpFor);
  const terminalThemeId=(
    session?(themePrefs.byHost[session.hostId]||themePrefs.defaultId):themePrefs.mainId
  ) as TerminalThemeId;
  const terminalTheme=TERMINAL_THEME_BY_ID[terminalThemeId];
  const chooseTheme=(id:TerminalThemeId)=>{
    setThemePrefs(old=>{
      const next=session?{...old,byHost:{...old.byHost,[session.hostId]:id}}:
        {...old,mainId:id};
      saveThemePreferences(next);
      return next;
    });
  };
  const makeThemeDefault=()=>{
    setThemePrefs(old=>{
      const next=session?{...old,defaultId:terminalThemeId}:
        {...old,mainId:terminalThemeId};
      saveThemePreferences(next);
      return next;
    });
  };
  useEffect(()=>{setToolsPanel(null);},[activeTab]);
  const sendSnippet=async(snippet:{Command:string},run:boolean)=>{
    if(!session||session.protocol!=='SSH'||session.status!=='shell-ready')
      throw new Error('A connected SSH terminal is required.');
    await window.shiro.write(session.id,snippet.Command+(run?'\n':''));
  };
  const openSftp=()=>{
    if(session&&session.protocol==='SSH'){setActiveTab('sftp:'+session.id);}
    else setNotice('SFTP requires an SSH connection. RDP and Telnet do not support SFTP.');
  };
  return <div className="app" data-app-theme={terminalThemeId} style={appPalette(terminalThemeId)}>
    <header className="titlebar">
      <div className="brand"><button className="icon-button sidebar-toggle"
        aria-label="Toggle sidebar" onClick={()=>setSidebarCollapsed(x=>!x)}>
        <Menu size={18}/></button>
        <span className="brand-mark"><TerminalSquare size={17}/></span>
        <strong>ShiroTerm</strong><span className="build-label">NEXT</span></div>
      <div ref={tabStripRef} className="title-tabs" role="tablist" aria-label="Open sessions"
        onWheel={e=>{
          const rail=e.currentTarget;
          if(rail.scrollWidth>rail.clientWidth&&Math.abs(e.deltaY)>Math.abs(e.deltaX))
            rail.scrollLeft+=e.deltaY;
        }}>
        <button className={'title-tab title-tab-home '+(activeTab==='hosts'?'active':'')}
          role="tab" aria-label="Vaults" aria-selected={activeTab==='hosts'}
          onClick={()=>setActiveTab('hosts')}><Server size={15}/><span className="tab-label">Vaults</span></button>
        {sessions.map(s=><button key={s.id} data-session-tab={s.id}
          className={'title-tab '+(activeTab===s.id||(s.protocol==='SFTP'&&activeTab==='sftp:'+s.id)?'active ':'')+
            (draggingTab===s.id?'dragging ':'')+(dropTarget===s.id?'drop-target':'')}
          role="tab" aria-label={s.name}
          title={s.name+' — drag to reorder; middle-click to close'}
          aria-selected={activeTab===s.id||(s.protocol==='SFTP'&&activeTab==='sftp:'+s.id)}
          onClick={()=>{
            if(suppressTabClickRef.current===s.id){suppressTabClickRef.current=null;return;}
            setTabMenu(null);setActiveTab(s.protocol==='SFTP'?'sftp:'+s.id:s.id);
          }}
          onMouseUp={e=>{
            if(e.button===1){e.preventDefault();e.stopPropagation();closeTab(s.id);}
          }}
          onAuxClick={e=>{
            if(e.button===1){e.preventDefault();e.stopPropagation();}
          }}
          onContextMenu={e=>{e.preventDefault();showTabMenu(s.id,e.clientX,e.clientY);}}
          onKeyDown={e=>{
            if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){
              e.preventDefault();
              const rect=e.currentTarget.getBoundingClientRect();
              showTabMenu(s.id,rect.left+20,rect.bottom+5);
            }
          }}
          onPointerDown={e=>{
            if(e.button!==0||e.target instanceof Element&&e.target.closest('.tab-x'))return;
            tabPointerRef.current={id:s.id,x:e.clientX,y:e.clientY,dragging:false,target:null};
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={e=>{
            const state=tabPointerRef.current;
            if(!state||state.id!==s.id)return;
            if(!state.dragging&&Math.hypot(e.clientX-state.x,e.clientY-state.y)<8)return;
            if(!state.dragging){state.dragging=true;setDraggingTab(s.id);}
            const under=document.elementFromPoint(e.clientX,e.clientY);
            const target=under?.closest<HTMLElement>('[data-session-tab]')?.dataset.sessionTab||null;
            if(target!==state.target){
              state.target=target;
              setDropTarget(target&&target!==s.id?target:null);
            }
          }}
          onPointerUp={e=>{
            const state=tabPointerRef.current;
            if(!state||state.id!==s.id)return;
            tabPointerRef.current=null;
            if(e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.releasePointerCapture(e.pointerId);
            if(state.dragging){
              suppressTabClickRef.current=s.id;
              window.setTimeout(()=>{
                if(suppressTabClickRef.current===s.id)suppressTabClickRef.current=null;
              },0);
              if(state.target&&state.target!==s.id)
                setSessions(old=>moveSession(old,s.id,state.target!));
              setDraggingTab(null);setDropTarget(null);
            }
          }}
          onPointerCancel={e=>{
            if(tabPointerRef.current?.id!==s.id)return;
            tabPointerRef.current=null;
            if(e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.releasePointerCapture(e.pointerId);
            setDraggingTab(null);setDropTarget(null);
          }}>
          {s.protocol==='SFTP'?<HardDrive size={14}/>:s.protocol==='SERIAL'?<Usb size={16}/>:s.protocol==='TELNET'?
            <TerminalSquare size={15}/>:<PlatformIcon size={16}
            platform={platformFor(profiles.Sessions.find(h=>h.Id===s.hostId)||
              {DetectedPlatform:'unknown'} as Host)}/>}<span className="tab-label">{s.name}</span>
          <span className="tab-x" role="button" tabIndex={0} aria-label={'Close '+s.name}
            onKeyDown={e=>{
              if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();closeTab(s.id);}
            }}
            onClick={e=>{e.stopPropagation();closeTab(s.id);}}><X size={13}/></span></button>)}
        {activeTab.startsWith('sftp:')&&session&&session.protocol==='SSH'&&
          <button className="title-tab active" role="tab" aria-selected={true}
            aria-label="SFTP" onClick={()=>setActiveTab(session.id)}>
          <HardDrive size={14}/><span className="tab-label">SFTP</span>
          <span className="tab-x" role="button" tabIndex={0} aria-label="Close SFTP"
            onKeyDown={e=>{
              if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();setActiveTab(session.id);}
            }}
            onClick={e=>{e.stopPropagation();setActiveTab(session.id);}}><X size={13}/></span></button>}
      </div>
      <div className="session-drawer-triggers" aria-label="Terminal sidebar controls">
        <button className={'session-drawer-trigger '+(toolsPanel==='snippets'?'active':'')}
          title="Snippets" aria-label="Open snippets sidebar"
          aria-controls="shiro-session-drawer" aria-expanded={toolsPanel==='snippets'}
          onClick={()=>toggleTools('snippets')}><Braces size={17}/></button>
        <button className={'session-drawer-trigger '+(toolsPanel==='appearance'?'active':'')}
          title="Themes" aria-label="Open themes sidebar"
          aria-controls="shiro-session-drawer" aria-expanded={toolsPanel==='appearance'}
          onClick={()=>toggleTools('appearance')}><Palette size={17}/></button>
      </div>
      <div className="window-controls">
        <button aria-label="Minimize" onClick={()=>window.shiro.windowAction('minimize')}><Minus size={15}/></button>
        <button aria-label={windowMaximized?'Restore window':'Maximize'}
          title={windowMaximized?'Restore window':'Maximize'}
          onClick={()=>window.shiro.windowAction('toggleMaximize')}>
          {windowMaximized?<Copy size={13}/>:<Square size={12}/>}
        </button>
        <button aria-label="Close" className="close-window" onClick={()=>window.shiro.windowAction('close')}><X size={17}/></button>
      </div>
    </header>
    <div className="application-body">
      <nav className={'sidebar '+(sidebarCollapsed?'is-collapsed':'')}>
        <div className="sidebar-group">PERSONAL <ChevronDown size={13}/></div>
        {navigation.map(item=>{
          const Icon=item.icon;
          return <button key={item.id} title={item.label} aria-label={item.label} className={'nav-link '+(section===item.id?'active':'')}
            onClick={()=>{setSection(item.id);setActiveTab('hosts');setInspectorOpen(false);}}>
            <Icon size={17}/><span>{item.label}</span></button>;
        })}
        <details className="application-menu">
          <summary className="sidebar-bottom" aria-label="Application menu">
            <span className="status-dot"/><span>Local workspace</span><Settings2 size={15}/>
          </summary>
          <div className="host-context-menu">
            <button onClick={event=>{
              event.currentTarget.closest('details')?.removeAttribute('open');setConnectionsOpen(true);
            }}><Settings2 size={15}/> Connection settings</button>
            <button onClick={event=>{
              event.currentTarget.closest('details')?.removeAttribute('open');setUpdatesOpen(true);
            }}><RefreshCcw size={15}/> Check for Updates</button>
          </div>
        </details>
      </nav>
      <div className="workspace">
        <><div className={'host-page '+(inspectorOpen&&section==='hosts'?'with-inspector':'')}
          style={{display:activeTab==='hosts'?'flex':'none'}}>
          {section==='hosts'?<>
            <div className="page-toolbar"><div className="search-field"><Search size={18}/>
              <input aria-label="Search hosts" placeholder="Find a host or ssh user@hostname…"
                value={filter} onChange={e=>setFilter(e.target.value)}/></div>
              <button className="primary-button new-host" onClick={beginNew}><Plus size={17}/> New host</button>
            </div>
            <div className="list-toolbar"><div className="section-caption"><Server size={16}/> Hosts
              <span className="count">{filtered.length}</span></div>
              <div className="layout-actions">
                <select className="folder-select" aria-label="Filter by group" value={folder} onChange={e=>setFolder(e.target.value)}>
                  <option value="">All groups</option>{profiles.Folders.map(f=><option key={f.Id} value={f.Id}>{f.Name}</option>)}
                </select>
                <button className="icon-button" title="New host" onClick={beginNew}><Plus size={18}/></button>
              </div>
            </div>
            <div className="hosts-scroll">
              {booting?<div className="empty-panel">Loading profiles…</div>
              :filtered.length===0?<div className="empty-panel">
                <Server size={35}/><h2>{profiles.Sessions.length?'No matching hosts':'Your hosts, organized'}</h2>
                <button className="primary-button" onClick={beginNew}><Plus size={16}/> Add host</button>
              </div>:<div className="host-grid">{filtered.map(host=><div
                key={host.Id} className={'host-card '+(selectedHost?.Id===host.Id?'selected':'')}
                role="button" tabIndex={0} aria-label={'Host '+(host.Name||host.Host)}
                onClick={()=>highlightHost(host)}
                onKeyDown={e=>{
                  if(e.target!==e.currentTarget)return;
                  if(e.key==='Enter'){e.preventDefault();void connect(host);}
                  if(e.key==='F2'){e.preventDefault();selectHost(host);}
                  if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){
                    e.preventDefault();const r=e.currentTarget.getBoundingClientRect();
                    showHostMenu(host,r.right-15,r.top+40);
                  }
                }}
                onContextMenu={e=>{e.preventDefault();showHostMenu(host,e.clientX,e.clientY);}}
                onDoubleClick={()=>{setHostMenu(null);void connect(host);}}>
                <div className="host-symbol">{host.Protocol==='SERIAL'?<Usb size={25}/>:
                  <PlatformIcon platform={platformFor(host)} size={25}/>}</div>
                <div className="host-meta"><strong>{host.Name||host.Host}</strong>
                  <span>{['SERIAL','WINBOX'].includes(host.Protocol)||platformFor(host)==='unknown'?protocolName(host.Protocol):
                    platformName(platformFor(host))} · {host.Protocol==='SERIAL'?hostAddress(host):host.User||host.Host}</span></div>
                {host.Favorite&&<Star size={15} fill="currentColor" className="favorite-icon"/>}
                <button className="card-edit" title="Edit host" aria-label={'Edit '+host.Name}
                  onDoubleClick={e=>e.stopPropagation()}
                  onClick={e=>{e.stopPropagation();selectHost(host);}}><Pencil size={15}/></button>
                <button className="host-menu-button" title="Host actions" aria-label={'Actions '+host.Name}
                  onDoubleClick={e=>e.stopPropagation()}
                  onClick={e=>{e.stopPropagation();const r=e.currentTarget.getBoundingClientRect();
                    showHostMenu(host,r.right,r.bottom+6);}}><MoreVertical size={17}/></button>
              </div>)}</div>}
            </div>
          </>:section==='sync'?<Suspense fallback={<div className="hint-row">Loading Sync Server…</div>}>
            <ServerConnection/>
          </Suspense>:section==='vaults'?<Suspense fallback={<div className="hint-row">Loading Vaults…</div>}>
            <Sync onDownload={async prefs=>{await refreshProfiles();if(prefs){saveThemePreferences(prefs);setThemePrefs(prefs);}}}/>
          </Suspense>:section==='keychain'?<Suspense fallback={<div className="hint-row">Loading keychain…</div>}>
            <Keychain items={profiles.Credentials||[]} keys={profiles.SshKeys||[]}
              hosts={profiles.Sessions} sessions={sessions} onChange={refreshProfiles}/>
          </Suspense>:section==='forwarding'?<Suspense fallback={<div className="hint-row">Loading forwarding…</div>}>
            <Forwarding sessions={sessions}/>
          </Suspense>:section==='snippets'?<Suspense fallback={<div className="hint-row">Loading snippets…</div>}>
            <Snippets items={profiles.Macros||[]}
              onChange={Macros=>setProfiles(old=>({...old,Macros}))}/>
          </Suspense>:section==='known'?<Suspense fallback={<div className="hint-row">Loading known hosts…</div>}>
            <KnownHosts/>
          </Suspense>:section==='logs'?<Suspense fallback={<div className="hint-row">Loading activity…</div>}>
            <Logs/>
          </Suspense>:<div className="placeholder-page"><div className="placeholder-icon"><Settings2 size={27}/></div>
            <h2>{navigation.find(n=>n.id===section)?.label}</h2>
            <button className="secondary-button" onClick={()=>setSection('hosts')}><Server size={16}/> Back to Hosts</button>
          </div>}
          <aside className={'host-inspector '+(inspectorOpen&&section==='hosts'?'open':'')}
            aria-hidden={!(inspectorOpen&&section==='hosts')}
            inert={!(inspectorOpen&&section==='hosts')}>
            {selectedHost&&section==='hosts'&&inspectorOpen&&<HostInspector
              key={selectedHost.Id} host={selectedHost} folders={profiles.Folders}
              credentials={profiles.Credentials||[]} keys={profiles.SshKeys||[]} hosts={profiles.Sessions}
              onClose={()=>setInspectorOpen(false)} onSaved={onSaved} refreshProfiles={refreshProfiles}
              onConnect={connect} onDeleted={onDeleted}/>}
          </aside>
        </div><div className="active-workspace" style={{display:activeTab==='hosts'?'none':'flex'}}>
          <div className="session-bar"><span className="connection-state">
            {['connected','shell-ready','sftp-ready'].includes(session?.status||'')?
              <Wifi size={15}/>:<CloudOff size={15}/>}
            {session?.name||'Terminal'}
            {session?.kex&&['connected','shell-ready','sftp-ready'].includes(session.status)&&
              <span className="protocol-warning" title={'Key exchange: '+session.kex+'\nHost key: '+session.serverHostKey+
                (session.jumpAlgorithms?'\nGateway: '+session.jumpAlgorithms:'')}>
                {session.kex.startsWith('mlkem')?'ML-KEM':'Classic KEX'}
                {session.serverHostKey?.startsWith('ssh-mldsa')?' + ML-DSA':''}
              </span>}
            {session?.protocol==='TELNET'&&<span className="protocol-warning"
              title="Telnet traffic is not encrypted">Unencrypted</span>}
            <em>
              {statusLabel[session?.status||'']||'Disconnected'}
              {session?.retryAttempt&&['reconnect-wait','reconnect-attempt'].includes(session.status)?
                ' ('+session.retryAttempt+'/'+(session.retryMax||5)+
                (session.status==='reconnect-wait'?' · '+Math.ceil((session.retryDelayMs||0)/1000)+'s':'')+')':''}
            </em></span>
            <div className="session-actions">
              {session&&session.error&&
                /authenticat|password|credential|private key|passphrase/i.test(session.error)&&
                <button className="secondary-button" onClick={()=>{
                  const h=profiles.Sessions.find(item=>item.Id===session.hostId);
                  if(h)openAuthentication(h,session.id,session.error);
                }}><KeyRound size={16}/> Credentials</button>}
              {session&&['closed','error','reconnect-exhausted','reconnect-stopped'].includes(session.status)&&
                <button className="secondary-button" onClick={()=>void reconnect(session)}>
                  <RefreshCcw size={16}/> Reconnect</button>}
              {session&&['reconnect-wait','reconnect-attempt'].includes(session.status)&&
                <button className="secondary-button" onClick={()=>void window.shiro.cancelReconnect(session.id)}>
                  <X size={16}/> Cancel retry</button>}
              {session?.protocol==='SSH'&&
                <button className="secondary-button" onClick={openSftp}><HardDrive size={16}/> SFTP</button>}
              {session?.protocol==='SERIAL'&&<>
                {session.status==='serial-wait'&&<button className="secondary-button" onClick={()=>void window.shiro.disconnect(session.id)}>
                  Cancel reconnect</button>}
                {session.status==='shell-ready'&&
                  <button className="secondary-button" title="Ctrl+Pause" onClick={()=>void window.shiro.serialBreak(session.id)
                    .catch(problem=>setNotice(terminalInputError(problem)))}>Send BREAK</button>}
                {(session.status==='shell-ready'||session.recording)&&<button className="secondary-button"
                  aria-pressed={!!session.recording} onClick={()=>void window.shiro.serialRecord(session.id,!session.recording)
                    .then(recording=>setSessions(old=>old.map(row=>row.id===session.id?{...row,recording}:row)))
                    .catch(problem=>setNotice(terminalInputError(problem)))}>
                  <CircleDot size={15}/> {session.recording?'Stop recording':'Record'}</button>}
              </>}
              <button className="icon-button" onClick={()=>setActiveTab('hosts')} aria-label="Back to hosts"><Server size={16}/></button>
            </div>
          </div>
          <div className={'terminal-stack '+(activeTab.startsWith('sftp:')?'is-hidden':'')}
            style={{background:terminalTheme.theme.background}}>
            {sessions.filter(s=>['SSH','TELNET','SERIAL'].includes(s.protocol)).map(s=><Suspense key={s.id} fallback={<div className="hint-row">Loading terminal…</div>}>
              <Terminal sessionId={s.id} active={activeTab===s.id} serial={s.protocol==='SERIAL'}
                themeId={themePrefs.byHost[s.hostId]||themePrefs.defaultId}
                onEvent={subscribe}/>
            </Suspense>)}
          </div>
          {activeTab.startsWith('sftp:')&&session&&<Suspense fallback={<div className="hint-row">Loading SFTP…</div>}>
            <Sftp key={session.id} sessionId={session.id}/>
          </Suspense>}
        </div></>
      </div>
      <Suspense fallback={null}>
        <SessionTools open={toolsPanel!==null} tab={toolsPanel||'appearance'}
          onTabChange={setToolsPanel} themeId={terminalThemeId}
          defaultId={session?themePrefs.defaultId:themePrefs.mainId}
          home={!session} snippets={profiles.Macros}
          onSelect={chooseTheme} onMakeDefault={makeThemeDefault}
          onSnippet={sendSnippet} onClose={closeThemePicker}/>
      </Suspense>
    </div>
    {tabMenu&&sessions.some(s=>s.id===tabMenu.id)&&(()=>{
      const tab=sessions.find(s=>s.id===tabMenu.id)!;
      const remainingRight=sessionIdsToClose(sessions,tab.id,'right').length;
      return <div className="host-context-menu tab-context-menu" role="menu"
        aria-label={'Actions for tab '+tab.name}
        style={{left:tabMenu.x,top:tabMenu.y}}
        onMouseDown={e=>e.preventDefault()}>
        <div className="host-context-title">{tab.name}
          <span>Ctrl+Tab · Switch tabs</span></div>
        <button role="menuitem" onClick={()=>{
          setTabMenu(null);setActiveTab(tab.protocol==='SFTP'?'sftp:'+tab.id:tab.id);
        }}><TerminalSquare size={16}/> Switch to tab</button>
        <button role="menuitem" onClick={()=>closeTabGroup(tab.id,'one')}>
          <X size={16}/> Close tab <span className="host-menu-shortcut">Ctrl+W</span></button>
        <div className="host-menu-separator"/>
        <button role="menuitem" disabled={sessions.length===1}
          onClick={()=>closeTabGroup(tab.id,'others')}>
          <Copy size={16}/> Close other tabs</button>
        <button role="menuitem" disabled={remainingRight===0}
          onClick={()=>closeTabGroup(tab.id,'right')}>
          <ChevronRight size={16}/> Close tabs to the right</button>
      </div>;
    })()}
    {hostMenu&&profiles.Sessions.some(h=>h.Id===hostMenu.hostId)&&(()=>{
      const host=profiles.Sessions.find(h=>h.Id===hostMenu.hostId)!;
      const device=host.DeviceId||host.Id;
      const related=[host,...profiles.Sessions.filter(row=>row.Id!==host.Id&&(row.DeviceId||row.Id)===device)];
      const winBox=related.find(row=>row.Protocol==='WINBOX');
      const ssh=related.find(row=>row.Protocol==='SSH');
      const serial=related.find(row=>row.Protocol==='SERIAL'&&row.SerialPort);
      const webFig=related.find(row=>row.WebFig&&row.Host);
      return <div className="host-context-menu" role="menu" aria-label={'Host actions for '+host.Name}
        style={{left:hostMenu.x,top:hostMenu.y}} onMouseDown={e=>e.preventDefault()}>
        <div className="host-context-title">{host.Name||host.Host}<span>{hostAddress(host)}</span></div>
        {!['SSH','SERIAL','WINBOX'].includes(host.Protocol)&&<button role="menuitem" onClick={()=>void connect(host)}>
          <PlugZap size={16}/> Connect <span className="host-menu-shortcut">Enter</span></button>}
        {ssh&&<button role="menuitem" onClick={()=>void connect(ssh)}><PlugZap size={16}/> Connect via SSH</button>}
        {serial&&<button role="menuitem" onClick={()=>void connect(serial)}><Usb size={16}/> Connect via Serial</button>}
        {winBox&&<button role="menuitem" onClick={()=>void connect(winBox)}><Router size={16}/> Open in WinBox</button>}
        {winBox&&(winBox.HasStoredPassword||profiles.Credentials.find(c=>c.Id===winBox.CredentialId)?.HasStoredPassword)&&
          <button role="menuitem" onClick={()=>{setHostMenu(null);void window.shiro.copyWinBoxPassword(winBox.Id)
            .then(()=>setNotice('WinBox password copied. Paste within 30 seconds; clipboard history may retain it.'))
            .catch(problem=>setNotice(terminalInputError(problem)));}}><Copy size={16}/> Copy WinBox password</button>}
        {webFig&&<button role="menuitem" onClick={()=>{
          setHostMenu(null);void window.shiro.openWebFig(webFig.Id).catch(problem=>setNotice(terminalInputError(problem)));
        }}><Globe size={16}/> Open WebFig</button>}
        <button role="menuitem" onClick={()=>editHostFromMenu(host)}>
          <Pencil size={16}/> Edit host <span className="host-menu-shortcut">F2</span></button>
        <button role="menuitem" onClick={()=>void toggleFavorite(host)}>
          <Star size={16}/> {host.Favorite?'Remove favorite':'Add to favorites'}</button>
        {host.Host&&<button role="menuitem" onClick={()=>{
          setHostMenu(null);void window.shiro.copyText(host.Host)
            .catch(e=>setNotice(String(e)));
        }}><Copy size={16}/> Copy address</button>}
        <div className="host-menu-separator"/>
        <button role="menuitem" className="host-menu-delete"
          onClick={()=>void deleteFromMenu(host)}><Trash2 size={16}/> Delete host</button>
      </div>;
    })()}
    {notice&&<div className="toast" role="status"><ShieldAlert size={17}/><span>{notice}</span>
      {winBoxHelp&&<button className="secondary-button" onClick={()=>void window.shiro.openWinBoxDownloads()
        .catch(problem=>setNotice(terminalInputError(problem)))}>Official download</button>}
      <button onClick={()=>{setNotice('');setWinBoxHelp(false);}} aria-label="Dismiss"><X size={15}/></button></div>}
    {updatesOpen&&<Suspense fallback={null}><Updates onClose={()=>setUpdatesOpen(false)}/></Suspense>}
    {connectionsOpen&&<Suspense fallback={null}><ConnectionSettings onClose={()=>setConnectionsOpen(false)}
      onChange={refreshProfiles}/></Suspense>}
    {authentication&&<Suspense fallback={null}>
      <LoginPrompt key={authentication.host.Id+':'+(authentication.replaceId||'new')}
        host={authentication.host} reason={authentication.reason}
        hasSavedPassword={!!authentication.host.HasStoredPassword||
          !!profiles.Credentials.find(c=>c.Id===authentication.host.CredentialId)?.HasStoredPassword}
        username={authentication.host.User||profiles.Credentials.find(c=>c.Id===authentication.host.CredentialId)?.User||''}
        keys={profiles.SshKeys||[]}
        gateway={profiles.Sessions.find(h=>h.Id===authentication.host.JumpHost)}
        onCancel={()=>setAuthentication(null)}
        onSubmit={connectWithCredentials}/>
    </Suspense>}
    {verify&&<div className="modal-overlay"><div className="trust-modal">
      <div className="trust-icon"><ShieldAlert size={28}/></div>
      <h2>{verify.changed?'SSH host key has changed':'Verify SSH host identity'}</h2>
      <p>{verify.changed?'Warning: the server key differs from the previously trusted key.':
        'Confirm the key fingerprint through a trusted channel before connecting.'}</p>
      <div className="fingerprint"><strong>{verify.host}:{verify.port}</strong><code>{verify.fingerprint}</code></div>
      <div className="modal-actions">
        <button className="secondary-button" onClick={()=>{window.shiro.trust(verify.requestId!,false);setVerify(null);}}>Reject</button>
        <button className="primary-button" onClick={()=>{window.shiro.trust(verify.requestId!,true);setVerify(null);}}><Check size={16}/> Trust this key</button>
      </div>
    </div></div>}
  </div>;
}
