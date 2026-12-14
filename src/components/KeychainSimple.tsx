import {confirmAction} from '../dialogs';
import {useEffect,useRef,useState} from 'react';
import {Check,KeyRound,Plus,Save,ShieldCheck,Terminal,Trash2} from 'lucide-react';
import type {Credential,Host,Session,SshKey,VaultServerItem,VaultServerStatus} from '../types';
import SshKeys from './SshKeys';
import VaultwardenManager from './VaultwardenManager';
const explain=(error:unknown)=>error instanceof Error?error.message:String(error);
export default function KeychainSimple({items,keys,hosts,sessions,onChange}:{
  items:Credential[];keys:SshKey[];hosts:Host[];sessions:Session[];onChange:()=>Promise<void>;
}){
  const [tab,setTab]=useState<'credentials'|'ssh'|'vaultwarden'>('credentials');
  const [selected,setSelected]=useState<Credential|null>(null);
  const baseRecord=useRef<Credential|null>(null);
  const [editingExisting,setEditingExisting]=useState(false);
  const [password,setPassword]=useState('');
  const [syncPassword,setSyncPassword]=useState(true);
  const [clearPassword,setClearPassword]=useState(false);
  const [vaultStatus,setVaultStatus]=useState<VaultServerStatus|null>(null);
  const [vaultItems,setVaultItems]=useState<VaultServerItem[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  useEffect(()=>{
    if(editingExisting&&selected&&!items.some(item=>item.Id===selected.Id)){
      setSelected(null);setEditingExisting(false);
      setPassword('');
    }
  },[items,editingExisting,selected]);
  const [vaultEnabled,setVaultEnabled]=useState<boolean|null>(null);
  const [vaultLoadError,setVaultLoadError]=useState('');
  const refreshInFlight=useRef<Promise<void>|null>(null);
  const refreshVault=async()=>{
    const previous=refreshInFlight.current;
    const task=(async()=>{
      if(previous)await previous.catch(()=>{});
      let enabled:boolean|null=null;
      try{
        enabled=await window.shiro.vaultEnabled();setVaultEnabled(enabled);
        if(!enabled){setVaultStatus(null);setVaultItems([]);setVaultLoadError('');return;}
        const status=await window.shiro.vaultStatus();
        const rows=status.enabled&&status.connected?(await window.shiro.vaultItems()).items:[];
        setVaultStatus(status);setVaultItems(rows);setVaultEnabled(status.enabled===true);setVaultLoadError('');
      }catch(error){setVaultEnabled(enabled);setVaultStatus(null);setVaultItems([]);setVaultLoadError(explain(error));throw error;}
    })();
    refreshInFlight.current=task;
    try{await task;}finally{if(refreshInFlight.current===task)refreshInFlight.current=null;}
  };
  useEffect(()=>{
    void refreshVault().catch(()=>{});
    const unlisten=window.shiro.onSyncRestored(()=>void refreshVault().catch(()=>{}));
    void window.shiro.syncReady().then(state=>{
      if(state.connected)void refreshVault().catch(()=>{});
    }).catch(()=>{});
    return()=>unlisten();
  },[]);
  const open=(credential:Credential)=>{
    setEditingExisting(true);
    baseRecord.current={...credential};setSelected({...credential});setPassword('');setClearPassword(false);
    setError('');setMessage('');
  };
  const create=()=>{
    setEditingExisting(false);
    baseRecord.current=null;setSelected({Id:crypto.randomUUID(),Name:'',User:'',Notes:'',
      VaultItemId:'',HasStoredPassword:false});
    setPassword('');setClearPassword(false);
    setError('');setMessage('');
  };
  const update=(delta:Partial<Credential>)=>
    setSelected(old=>old?{...old,...delta}:old);
  const save=async()=>{
    if(!selected)return;
    if(!selected.Name.trim()||!selected.User.trim()){
      setError('Wpisz nazwę i użytkownika.');return;
    }
    setBusy(true);setError('');setMessage('');
    let savingPassword=false;
    try{
      const value=await window.shiro.saveCredential({
        ...selected,Name:selected.Name.trim(),User:selected.User.trim()},baseRecord.current);
      let version=(password||clearPassword?baseRecord.current:value)?.PasswordVersion||'';
      baseRecord.current={...value,PasswordVersion:version};
      setSelected({...value,PasswordVersion:version});
      if(password||clearPassword){
        savingPassword=true;
        if(version||syncPassword&&!clearPassword)version=await window.shiro.saveSyncedPassword('credential',value.Id,clearPassword?'':password,version,value);
        else await window.shiro.saveCredentialPassword(value.Id,clearPassword?'':password,value);
        savingPassword=false;
      }
      baseRecord.current={...value,PasswordVersion:version};
      await onChange();
      setSelected({...value,PasswordVersion:version,HasStoredPassword:clearPassword?false:
        !!password||value.HasStoredPassword});
      setPassword('');setClearPassword(false);setEditingExisting(true);
      setMessage('Poświadczenie zapisane.');
    }catch(error){
      if(savingPassword){
        setError('Dane wpisu zapisano. Nie udało się zmienić hasła. '+explain(error));
        try{await onChange();setEditingExisting(true);}catch{/* Keep the draft open. */}
      }else setError(explain(error));
    }finally{setBusy(false);}
  };
  const remove=async()=>{
    if(!selected||!await confirmAction('Usunąć to poświadczenie i odłączyć je od hostów?'))return;
    setBusy(true);setError('');setMessage('');
    try{
      await window.shiro.removeCredential(selected.Id,baseRecord.current);
      await onChange();
      setSelected(null);setEditingExisting(false);setPassword('');
      setMessage('Poświadczenie usunięte.');
    }catch(error){setError(explain(error));}
    finally{setBusy(false);}
  };
  return <div className="feature-screen keychain-simple">
    <header className="feature-header">
      <div><h2><KeyRound size={20}/> Keychain</h2>
      </div>
      {tab==='credentials'&&<button className="primary-button" onClick={create}><Plus size={16}/> Dodaj</button>}
    </header>
    <div className="keychain-tabs" aria-label="Keychain sections">
      <button className="secondary-button" aria-pressed={tab==='credentials'} onClick={()=>setTab('credentials')}><KeyRound size={15}/> Credentials</button>
      <button className="secondary-button" aria-pressed={tab==='ssh'} onClick={()=>setTab('ssh')}><Terminal size={15}/> SSH Keys</button>
      <button className="secondary-button" aria-pressed={tab==='vaultwarden'} onClick={()=>{setTab('vaultwarden');void refreshVault().catch(()=>{});}}><ShieldCheck size={15}/> Vaultwarden{vaultEnabled?'':' · Off'}</button>
    </div>
    {tab==='vaultwarden'?<VaultwardenManager status={vaultStatus} enabledPreference={vaultEnabled} loadError={vaultLoadError} items={vaultItems} credentials={items} refresh={()=>refreshVault()} onChange={onChange}/>:tab==='ssh'?<SshKeys keys={keys} hosts={hosts} sessions={sessions} onChange={onChange}/>:<div className="keychain-workspace">
      <aside className="keychain-list">
        <div className="keychain-list-title">Poświadczenia <span>{items.length}</span></div>
        {items.map(item=><button key={item.Id} className={'keychain-entry '+
          (selected?.Id===item.Id?'active':'')} onClick={()=>open(item)}>
          <KeyRound size={16}/>
          <span><strong>{item.Name||item.User}</strong><small>{item.User||'Bez użytkownika'}</small></span>
          {(item.HasStoredPassword||item.VaultItemId)&&<ShieldCheck size={15}/>}
        </button>)}
        {!items.length&&<p className="keychain-empty">Brak zapisanych poświadczeń.</p>}
      </aside>
      <div className="keychain-editor">
        {selected?<div className="keychain-fields">
          <h3>{selected.Name||'Nowe poświadczenie'}</h3>
          <div className="keychain-field-grid">
            <label>Nazwa<input value={selected.Name} maxLength={128}
              placeholder="Administrator" onChange={e=>update({Name:e.target.value})}/></label>
            <label>Użytkownik<input value={selected.User} maxLength={128}
              autoComplete="username" placeholder="root"
              onChange={e=>update({User:e.target.value})}/></label>
          </div>
          <label>Hasło (opcjonalnie)
            <input type="password" autoComplete="new-password" value={password}
              disabled={clearPassword}
              placeholder={selected.HasStoredPassword?'Zapisane — pozostaw puste, aby zachować':'Nowe hasło'}
              onChange={e=>setPassword(e.target.value)}/></label>
          <label className="check-row"><input type="checkbox" checked={syncPassword||!!selected.PasswordVersion}
            disabled={!!selected.PasswordVersion} onChange={e=>setSyncPassword(e.target.checked)}/> Synchronizuj hasło w sejfie (szyfrowanie E2EE)</label>
          {selected.HasStoredPassword&&!selected.PasswordVersion&&editingExisting&&<button className="secondary-button" disabled={busy} onClick={async()=>{
            if(!baseRecord.current||!await confirmAction('Zsynchronizować zapisane lokalnie hasło w tym szyfrowanym sejfie?'))return;
            setBusy(true);setError('');try{const version=await window.shiro.promoteLocalPassword('credential',selected.Id,baseRecord.current);
              const next={...baseRecord.current,PasswordVersion:version,HasStoredPassword:true};baseRecord.current=next;setSelected(next);await onChange();setMessage('Hasło będzie synchronizowane.');}
            catch(error){setError(explain(error));}finally{setBusy(false);}
          }}>Synchronizuj zapisane hasło</button>}
          {selected.HasStoredPassword&&<label className="check-row">
            <input type="checkbox" checked={clearPassword}
              onChange={e=>{setClearPassword(e.target.checked);setPassword('');}}/>
            Usuń zapisane hasło
          </label>}
          <div className="keychain-buttons">
            <button className="secondary-button danger-action" disabled={busy}
              onClick={()=>void remove()}><Trash2 size={16}/> Usuń</button>
            <button className="primary-button" disabled={busy}
              onClick={()=>void save()}><Save size={16}/> Zapisz</button>
          </div>
          <details className="keychain-advanced">
            <summary>Więcej opcji — notatki{vaultEnabled?' i Vaultwarden':''}</summary>
            <div className="keychain-advanced-content">
              {vaultEnabled&&<label>Powiązany wpis Vaultwarden
                <select value={selected.VaultItemId||''}
                  disabled={!vaultStatus?.connected}
                  onChange={e=>{
                    const item=vaultItems.find(v=>v.id===e.target.value);
                    if(item&&(item.reprompt||item.username!==selected.User))return;
                    update({VaultItemId:e.target.value});
                  }}>
                  <option value="">Brak powiązania</option>
                  {selected.VaultItemId&&!vaultItems.some(v=>v.id===selected.VaultItemId)&&
                    <option value={selected.VaultItemId}>Wcześniej powiązany wpis</option>}
                  {vaultItems.filter(item=>!item.reprompt&&item.username&&item.username===selected.User).map(item=><option key={item.id} value={item.id}>
                    {item.name} · {item.username}</option>)}
                </select>
              </label>}
              <label>Notatki<textarea value={selected.Notes} rows={3}
                onChange={e=>update({Notes:e.target.value})}/></label>
            </div>
          </details>
        </div>:<div className="keychain-empty-center">
          <KeyRound size={28}/>
          <strong>Wybierz poświadczenie</strong>
        </div>}
        {message&&<div className="save-success" role="status"><Check size={16}/>{message}</div>}
        {error&&<div className="inline-error" role="alert">{error}</div>}
      </div>
    </div>}
  </div>;
}
