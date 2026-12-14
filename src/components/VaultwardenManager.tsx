import {useEffect,useRef,useState} from 'react';
import {Cloud,ExternalLink,Globe,Info,KeyRound,Lock,Mail,Plus,RefreshCw,Save,Search,ShieldCheck,Smartphone,Trash2} from 'lucide-react';
import type {Credential,VaultServerItem,VaultServerStatus} from '../types';
import {confirmAction} from '../dialogs';

type Draft={item?:VaultServerItem;name:string;username:string;password:string};
const empty=():Draft=>({name:'',username:'',password:''});
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);
export default function VaultwardenManager({status,enabledPreference,loadError,items,credentials,refresh,onChange}:{
  status:VaultServerStatus|null;enabledPreference:boolean|null;loadError:string;items:VaultServerItem[];credentials:Credential[];
  refresh:()=>Promise<void>;onChange:()=>Promise<void>;
}){
  const [query,setQuery]=useState('');
  const [draft,setDraft]=useState<Draft|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [server,setServer]=useState('');
  const [email,setEmail]=useState('');
  const [masterPassword,setMasterPassword]=useState('');
  const [connecting,setConnecting]=useState(false);
  const [syncLogin,setSyncLogin]=useState(false);
  const saved=status?.savedLogin;
  const useSaved=!!saved&&!masterPassword&&server===saved.server&&email===saved.email;
  const [code,setCode]=useState('');
  const resetLogin=()=>{
    setMasterPassword('');setCode('');setSyncLogin(false);setError('');setMessage('');
  };
  const mounted=useRef(true);
  const feedback=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(error||message)feedback.current?.scrollIntoView({block:'nearest'});
  },[error,message]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const scope=status?.account||'';
  useEffect(()=>{
    setServer(saved?.server||status?.server||'');setEmail(saved?.email||'');
    resetLogin();
  },[enabledPreference,status?.connected,scope,status?.server,status?.loginVersion,saved?.email,saved?.server]);
  useEffect(()=>{setDraft(null);setQuery('');setError('');setMessage('');},[enabledPreference,status?.connected,scope]);
  const run=async(task:()=>Promise<void>)=>{
    if(busy)return;
    setBusy(true);setError('');setMessage('');
    try{await task();}
    catch(e){if(mounted.current)setError(errorText(e));}
    finally{if(mounted.current)setBusy(false);}
  };
  const enabled=enabledPreference===true;
  const connected=enabled&&status?.connected===true;
  const selected=draft?.item;
  const editable=!!draft&&(!selected||!selected.organization&&!selected.reprompt&&!!selected.revisionDate);
  const select=(item:VaultServerItem)=>{
    setDraft({item,name:item.name,username:item.username,password:''});setError('');setMessage('');
  };
  const toggle=()=>void run(async()=>{
    if(!enabled&&!await confirmAction('Enable Vaultwarden via ShiroTerm Sync Server? The server can decrypt the unlocked vault. This is separate from ShiroTerm end-to-end encrypted profile sync.','Enable Vaultwarden','Enable'))return;
    await window.shiro.vaultSetEnabled(!enabled);setDraft(null);await refresh();
  });
  const connect=()=>void run(async()=>{
    const save=!!status?.canSyncLogin&&syncLogin&&!useSaved;
    if(save&&saved&&!await confirmAction('Replace the saved Vaultwarden login in Personal on all synchronized devices?'))return;
    const input={server:server.trim(),email:email.trim(),password:masterPassword,code:code.trim(),
      syncLogin:save,useSaved,loginVersion:status?.loginVersion||''};
    setMasterPassword('');setCode('');
    setConnecting(true);
    try{
      await window.shiro.vaultConnect(input);
      await refresh();setMessage('Vaultwarden connected.');
    }finally{setConnecting(false);}
  });
  const save=()=>void run(async()=>{
    if(!draft||!editable||!draft.name.trim()||!draft.username.trim()||(!selected&&!draft.password))return;
    const input={name:draft.name.trim(),username:draft.username.trim(),...(draft.password?{password:draft.password}:{})};
    if(selected){
      if(!await confirmAction('Update this personal Vaultwarden login?'))return;
      await window.shiro.vaultUpdateItem({...input,itemId:selected.id,expectedRevision:selected.revisionDate});
    }else{
      await window.shiro.vaultCreateItem({...input,password:draft.password});
    }
    setDraft(null);await refresh();setMessage('Login saved in Vaultwarden.');
  });
  const remove=()=>void run(async()=>{
    if(!selected||!editable)return;
    const links=credentials.filter(c=>c.VaultItemId===selected.id).length;
    if(!await confirmAction('Move this login to Vaultwarden trash?'+(links?' '+links+' linked Keychain entries may stop authenticating.':''),'Move to trash','Move to trash'))return;
    await window.shiro.vaultDeleteItem({itemId:selected.id,expectedRevision:selected.revisionDate});
    setDraft(null);await refresh();setMessage('Login moved to trash.');
  });
  const link=()=>void run(async()=>{
    if(!selected||selected.reprompt||!selected.username||credentials.some(c=>c.VaultItemId===selected.id))return;
    if(!await confirmAction('Create a Keychain reference to this Vaultwarden login? Only the reference and username are stored in the ShiroTerm vault.'))return;
    if(!mounted.current||!await window.shiro.vaultEnabled())throw Error('Vaultwarden integration is disabled.');
    await window.shiro.saveCredential({Id:crypto.randomUUID(),Name:selected.name,User:selected.username,
      Notes:'',VaultItemId:selected.id,HasStoredPassword:false},null);
    await onChange();setMessage('Linked to Keychain. Select the credential in your SSH/SFTP host settings.');
  });
  const visible=items.filter(item=>(item.name+' '+item.username).toLocaleLowerCase().includes(query.toLocaleLowerCase().trim()));
  return <div className={'vaultwarden-view'+(connected?' is-connected':'')}>
    <div className="vaultwarden-settings keychain-fields">
      <header className="vaultwarden-heading">
        <div className="vaultwarden-identity">
          <span className="vaultwarden-mark"><ShieldCheck size={24}/></span>
          <div><h3>Vaultwarden</h3>
            <span className="vaultwarden-state">{enabledPreference===null?'Status unavailable':!enabled?'Disabled on this device':
              connected?'Connected as '+scope:status===null?'Server status unavailable':status.configured?'Vault locked':'Not configured on the Sync Server'}</span>
          </div>
        </div>
        <label className="vaultwarden-toggle">
          <input type="checkbox" aria-label="Enable Vaultwarden integration" checked={enabled} disabled={busy||enabledPreference===null} onChange={toggle}/>
          <span>{enabled?'Enabled':'Enable integration'}</span>
        </label>
        {enabled&&<div className="vaultwarden-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{if(connected)await window.shiro.vaultRefresh();await refresh();})}><RefreshCw size={15}/> Refresh</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{await window.shiro.syncOpenConsole();})}><ExternalLink size={15}/> Server console</button>
          {connected&&<button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{
            if(!await confirmAction('Lock Vaultwarden for this Sync account on all connected devices?'))return;
            await window.shiro.vaultDisconnect();setDraft(null);await refresh();
          })}><Lock size={15}/> Lock</button>}
        </div>}
      </header>
      {enabledPreference===null&&<button className="secondary-button" disabled={busy} onClick={()=>void run(refresh)}><RefreshCw size={15}/> Retry status</button>}
      {loadError&&<div className="inline-error" role="alert">{loadError}</div>}
      {(!enabled||connected)&&<p className="info-note">Your Sync Server receives the master password during login and can read the unlocked vault.</p>}
      {enabled&&<>
        {saved&&<div className="keychain-vault-status">
          <KeyRound size={17}/><span>Saved in Personal · {saved.email} · {saved.server}</span>
          <button type="button" className="secondary-button" disabled={busy||!status?.canSyncLogin} onClick={()=>void run(async()=>{
            if(!await confirmAction('Remove this login from Personal on synced devices? Encrypted history may retain earlier copies. This does not lock Vaultwarden.','Forget saved login','Forget'))return;
            await window.shiro.vaultForgetLogin(status!.loginVersion!);await refresh();
          })}><Trash2 size={15}/> Forget saved login</button>
        </div>}
        {!connected&&<form className="keychain-fields vaultwarden-login" onSubmit={event=>{event.preventDefault();connect();}}>
          <label>Vaultwarden server address<span className="vaultwarden-input"><Globe size={16}/><input type="url" required value={server} disabled={busy}
            maxLength={2048} placeholder="https://vault.example.com" autoComplete="url"
            onChange={event=>{setServer(event.target.value);resetLogin();}}/></span></label>
          <label>Vaultwarden email<span className="vaultwarden-input"><Mail size={16}/><input type="email" required value={email} disabled={busy}
            maxLength={254} autoComplete="username" placeholder="you@example.com" onChange={event=>{setEmail(event.target.value);resetLogin();}}/></span></label>
          <label>Master password<span className="vaultwarden-input"><KeyRound size={16}/><input type="password" required={!useSaved} value={masterPassword} disabled={busy}
            placeholder={useSaved?'Saved in Personal':'Enter master password'}
            maxLength={1024} autoComplete="off" onChange={event=>{setMasterPassword(event.target.value);setError('');}}/></span></label>
          <label><span>Authenticator code <span className="vaultwarden-optional">(optional)</span></span><span className="vaultwarden-input"><Smartphone size={16}/><input value={code} disabled={busy} maxLength={12} placeholder="One-time code"
            inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,12}"
            onChange={event=>{setCode(event.target.value.replace(/[\s-]/g,''));setError('');}}/></span></label>
          <div className="vaultwarden-sync">
          <Cloud size={21} aria-hidden="true"/>
          <div>
          {!useSaved&&<label className="check-row"><input type="checkbox" aria-describedby="vault-sync-help" checked={syncLogin&&!!status?.canSyncLogin}
            disabled={busy||!status?.canSyncLogin} onChange={event=>setSyncLogin(event.target.checked)}/>
            <span>Sync address, email and master password in Personal</span></label>}
          <p className="info-note" id="vault-sync-help">{useSaved?'Using the login saved in Personal. Enter a password to use it instead.':
            status?.canSyncLogin?'End-to-end encrypted across your devices. Your 2FA code is never saved.':
            'Unlock Personal, enable automatic sync and click Refresh to save your login.'}</p>
          </div>
          </div>
          <footer className="vaultwarden-footer">
          <p className="info-note"><Info size={16} aria-hidden="true"/>Your Sync Server receives the master password during login and can read the unlocked vault.</p>
          <button type="submit" className="primary-button" disabled={busy||!server.trim()||!email.trim()||(!masterPassword&&!useSaved)}>
            <Lock size={15}/>{connecting?'Connecting…':'Connect to Vaultwarden'}</button>
          </footer>
        </form>}
      </>}
      {error&&<div ref={feedback} role="alert" className="inline-error">{error}</div>}
      {message&&<div ref={feedback} role="status" className="save-success">{message}</div>}
    </div>
    {connected&&<div className="keychain-workspace">
      <aside className="keychain-list">
        <div className="keychain-list-title">Vaultwarden logins <span>{visible.length}</span></div>
        <label className="field"><span><Search size={14}/> Search logins</span><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Name or username"/></label>
        <button className="primary-button" disabled={busy} onClick={()=>setDraft(empty())}><Plus size={16}/> New login</button>
        {visible.map(item=><button className={'keychain-entry '+(selected?.id===item.id?'active':'')} key={item.id} disabled={busy} onClick={()=>select(item)}>
          <KeyRound size={16}/><span><strong>{item.name}</strong><small>{item.username||'No username'}{item.organization?' · Organization':''}{item.reprompt?' · Protected':''}</small></span>
        </button>)}
        {!visible.length&&<p className="keychain-empty">No matching logins.</p>}
      </aside>
      <div className="keychain-editor">
        {draft?<div className="keychain-fields">
          <h3>{selected?'Edit login':'New Vaultwarden login'}</h3>
          {!editable&&<p className="info-note">Read-only. Organization and master-password-protected items must be managed in Vaultwarden directly.</p>}
          <label>Name<input value={draft.name} disabled={!editable||busy} maxLength={128}
            onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
          <label>Username<input value={draft.username} disabled={!editable||busy} maxLength={128} autoComplete="username"
            onChange={e=>setDraft({...draft,username:e.target.value})}/></label>
          {editable&&<label>Password<input type="password" autoComplete="new-password" value={draft.password}
            disabled={busy} maxLength={4096} placeholder={selected?'Leave blank to keep existing password':'New password'}
            onChange={e=>setDraft({...draft,password:e.target.value})}/></label>}
          <div className="keychain-buttons">
            {selected&&editable&&<button className="secondary-button danger-action" disabled={busy} onClick={remove}><Trash2 size={15}/> Move to trash</button>}
            {editable&&<button className="primary-button" disabled={busy||!draft.name.trim()||!draft.username.trim()||(!selected&&!draft.password)} onClick={save}><Save size={15}/> Save</button>}
          </div>
          {selected&&!selected.reprompt&&<button className="secondary-button" disabled={busy||!selected.username||credentials.some(c=>c.VaultItemId===selected.id)} onClick={link}>
            <KeyRound size={15}/> {credentials.some(c=>c.VaultItemId===selected.id)?'Already linked to Keychain':'Link to Keychain'}
          </button>}
        </div>:<div className="keychain-empty-center"><KeyRound size={28}/><strong>Select a Vaultwarden login</strong></div>}
      </div>
    </div>}
  </div>;
}
