import {useEffect,useRef,useState} from 'react';
import {ExternalLink,KeyRound,Lock,Plus,RefreshCw,Save,Search,ShieldCheck,Trash2} from 'lucide-react';
import type {Credential,VaultServerItem,VaultServerStatus} from '../types';
import {confirmAction} from '../dialogs';

type VaultActions={
  create:(input:{name:string;username:string;password:string})=>Promise<unknown>;
  update:(input:{itemId:string;name:string;username:string;password?:string;expectedRevision:string})=>Promise<unknown>;
  remove:(input:{itemId:string;expectedRevision:string})=>Promise<unknown>;
};
type Draft={item?:VaultServerItem;name:string;username:string;password:string};
const empty=():Draft=>({name:'',username:'',password:''});
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);
export default function VaultwardenManager({status,enabledPreference,loadError,items,credentials,refresh,onChange,directActions}:{
  status:VaultServerStatus|null;enabledPreference:boolean|null;loadError:string;items:VaultServerItem[];credentials:Credential[];
  refresh:()=>Promise<void>;onChange:()=>Promise<void>;directActions?:VaultActions;
}){
  const [query,setQuery]=useState('');
  const [draft,setDraft]=useState<Draft|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const scope=status?.account||'';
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
  const save=()=>void run(async()=>{
    if(!draft||!editable||!draft.name.trim()||!draft.username.trim()||(!selected&&!draft.password))return;
    const input={name:draft.name.trim(),username:draft.username.trim(),...(draft.password?{password:draft.password}:{})};
    if(selected){
      if(!await confirmAction('Update this personal Vaultwarden login?'))return;
      await (directActions?.update||window.shiro.vaultUpdateItem)({...input,itemId:selected.id,expectedRevision:selected.revisionDate});
    }else{
      await (directActions?.create||window.shiro.vaultCreateItem)({...input,password:draft.password});
    }
    setDraft(null);await refresh();setMessage('Login saved in Vaultwarden.');
  });
  const remove=()=>void run(async()=>{
    if(!selected||!editable)return;
    const links=credentials.filter(c=>c.VaultItemId===selected.id).length;
    if(!await confirmAction('Move this login to Vaultwarden trash?'+(links?' '+links+' linked Keychain entries may stop authenticating.':''),'Move to trash','Move to trash'))return;
    await (directActions?.remove||window.shiro.vaultDeleteItem)({itemId:selected.id,expectedRevision:selected.revisionDate});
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
  return <>
    <div className="keychain-fields">
      {!directActions&&<><label className="check-row"><input type="checkbox" checked={enabled} disabled={busy||enabledPreference===null}
        onChange={toggle}/> Enable Vaultwarden integration</label>
      {enabledPreference===null&&<button className="secondary-button" disabled={busy} onClick={()=>void run(refresh)}><RefreshCw size={15}/> Retry status</button>}
      {loadError&&<div className="inline-error" role="alert">{loadError}</div>}
      <p className="info-note">Off by default on each device and Sync account. Disabling here does not lock other devices. Unlock in the trusted Sync Server console. The server handles decrypted Vaultwarden credentials; this is not ShiroTerm E2EE storage.</p>
      {enabled&&<>
        <div className="keychain-vault-status">
          <ShieldCheck size={17}/><span>{connected?'Connected as '+scope:status===null?'Server status unavailable':status.configured?'Vault locked':'Vaultwarden is not configured on the server'}</span>
          <button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{if(connected)await window.shiro.vaultRefresh();await refresh();})}><RefreshCw size={15}/> Refresh</button>
          <button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{await window.shiro.syncOpenConsole();})}><ExternalLink size={15}/> Server console</button>
          {connected&&<button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{
            if(!await confirmAction('Lock Vaultwarden for this Sync account on all connected devices?'))return;
            await window.shiro.vaultDisconnect();setDraft(null);await refresh();
          })}><Lock size={15}/> Lock</button>}
        </div>
        {!connected&&<p className="info-note">Open Server console, unlock Vaultwarden there, then refresh. No master password is saved by this desktop.</p>}
      </>}</>}
      {error&&<div role="alert" className="inline-error">{error}</div>}
      {message&&<div role="status" className="save-success">{message}</div>}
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
          {!directActions&&selected&&!selected.reprompt&&<button className="secondary-button" disabled={busy||!selected.username||credentials.some(c=>c.VaultItemId===selected.id)} onClick={link}>
            <KeyRound size={15}/> {credentials.some(c=>c.VaultItemId===selected.id)?'Already linked to Keychain':'Link to Keychain'}
          </button>}
        </div>:<div className="keychain-empty-center"><KeyRound size={28}/><strong>Select a Vaultwarden login</strong></div>}
      </div>
    </div>}
  </>;
}
