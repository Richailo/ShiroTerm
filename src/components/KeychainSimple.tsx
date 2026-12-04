import {confirmAction} from '../dialogs';
import {useEffect,useRef,useState} from 'react';
import {Check,KeyRound,Plus,Save,ShieldCheck,Trash2,ExternalLink} from 'lucide-react';
import type {Credential,Host,Session,SshKey,VaultServerItem,VaultServerStatus} from '../types';
import SshKeys from './SshKeys';
const explain=(error:unknown)=>error instanceof Error?error.message:String(error);
export default function KeychainSimple({items,keys,hosts,sessions,onChange}:{
  items:Credential[];keys:SshKey[];hosts:Host[];sessions:Session[];onChange:()=>Promise<void>;
}){
  const [tab,setTab]=useState<'credentials'|'ssh'>('credentials');
  const [selected,setSelected]=useState<Credential|null>(null);
  const baseRecord=useRef<Credential|null>(null);
  const [editingExisting,setEditingExisting]=useState(false);
  const [password,setPassword]=useState('');
  const [syncPassword,setSyncPassword]=useState(true);
  const [clearPassword,setClearPassword]=useState(false);
  const [vaultPassword,setVaultPassword]=useState('');
  const [vaultStatus,setVaultStatus]=useState<VaultServerStatus|null>(null);
  const [vaultItems,setVaultItems]=useState<VaultServerItem[]>([]);
  const [busy,setBusy]=useState(false);
  const [vaultBusy,setVaultBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  useEffect(()=>{
    if(editingExisting&&selected&&!items.some(item=>item.Id===selected.Id)){
      setSelected(null);setEditingExisting(false);
      setPassword('');setVaultPassword('');
    }
  },[items,editingExisting,selected]);
  const refreshInFlight=useRef(false);
  const refreshVault=async(silent=false)=>{
    if(refreshInFlight.current)return;
    refreshInFlight.current=true;
    if(!silent)setVaultBusy(true);
    try{
      const status=await window.shiro.vaultStatus();
      setVaultStatus(status);
      setVaultItems(status.connected?(await window.shiro.vaultItems()).items:[]);
    }catch(error){if(!silent)setError(explain(error));}
    finally{refreshInFlight.current=false;if(!silent)setVaultBusy(false);}
  };
  useEffect(()=>{
    void refreshVault();
    const unlisten=window.shiro.onSyncRestored(()=>void refreshVault());
    void window.shiro.syncReady().then(state=>{
      if(state.connected)void refreshVault();
    }).catch(()=>{});
    const timer=window.setInterval(()=>void refreshVault(true),15000);
    return()=>{unlisten();window.clearInterval(timer);};
  },[]);
  const open=(credential:Credential)=>{
    setEditingExisting(true);
    baseRecord.current={...credential};setSelected({...credential});setPassword('');setClearPassword(false);
    setVaultPassword('');setError('');setMessage('');
  };
  const create=()=>{
    setEditingExisting(false);
    baseRecord.current=null;setSelected({Id:crypto.randomUUID(),Name:'',User:'',Notes:'',
      VaultItemId:'',HasStoredPassword:false});
    setPassword('');setVaultPassword('');setClearPassword(false);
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
    try{
      const value=await window.shiro.saveCredential({
        ...selected,Name:selected.Name.trim(),User:selected.User.trim()},baseRecord.current);
      let version=baseRecord.current?.PasswordVersion||'';
      if(password||clearPassword){
        if(version||syncPassword&&!clearPassword)version=await window.shiro.saveSyncedPassword('credential',value.Id,clearPassword?'':password,version,value);
        else await window.shiro.saveCredentialPassword(value.Id,clearPassword?'':password);
      }
      baseRecord.current={...value,PasswordVersion:version};
      await onChange();
      setSelected({...value,PasswordVersion:version,HasStoredPassword:clearPassword?false:
        !!password||value.HasStoredPassword});
      setPassword('');setClearPassword(false);setEditingExisting(true);
      setMessage('Poświadczenie zapisane.');
    }catch(error){setError(explain(error));}
    finally{setBusy(false);}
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
  const saveVaultwarden=async()=>{
    if(!selected||!vaultStatus?.connected||!vaultPassword)return;
    if(!selected.Name.trim()||!selected.User.trim()){
      setError('Uzupełnij nazwę i użytkownika przed zapisem do Vaultwarden.');return;
    }
    const linked=selected.VaultItemId?
      vaultItems.find(item=>item.id===selected.VaultItemId):null;
    if(selected.VaultItemId&&(!linked||linked.organization||!linked.revisionDate)){
      setError('Nie można zmienić tego wpisu. Odśwież Vaultwarden i wybierz osobisty login.');
      return;
    }
    if(!await confirmAction((linked?'Zaktualizować':'Utworzyć')+' login w Vaultwarden dla '+selected.Name+'?'))return;
    setVaultBusy(true);setError('');setMessage('');
    try{
      const body={name:selected.Name.trim(),username:selected.User.trim(),
        password:vaultPassword};
      const result=linked?await window.shiro.vaultUpdateItem({
        ...body,itemId:linked.id,expectedRevision:linked.revisionDate}):
        await window.shiro.vaultCreateItem(body);
      const saved=await window.shiro.saveCredential({...selected,VaultItemId:result.id},baseRecord.current);
      baseRecord.current=saved;await onChange();setSelected(saved);setVaultPassword('');
      setVaultItems((await window.shiro.vaultItems()).items);
      setMessage('Hasło zapisane w Vaultwarden na serwerze.');
    }catch(error){setError(explain(error));}
    finally{setVaultBusy(false);}
  };
  return <div className="feature-screen keychain-simple">
    <header className="feature-header">
      <div><h2><KeyRound size={20}/> Keychain</h2>
      </div>
      {tab==='credentials'&&<button className="primary-button" onClick={create}><Plus size={16}/> Dodaj</button>}
    </header>
    <div className="keychain-tabs" aria-label="Keychain sections">
      <button className="secondary-button" aria-pressed={tab==='credentials'} onClick={()=>setTab('credentials')}>Poświadczenia</button>
      <button className="secondary-button" aria-pressed={tab==='ssh'} onClick={()=>setTab('ssh')}>SSH Keys</button>
    </div>
    {tab==='ssh'?<SshKeys keys={keys} hosts={hosts} sessions={sessions} onChange={onChange}/>:<div className="keychain-workspace">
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
            <summary>Więcej opcji — Vaultwarden i notatki</summary>
            <div className="keychain-advanced-content">
              <div className="keychain-vault-status">
                <ShieldCheck size={17}/>
                <span>Vaultwarden: {vaultStatus?.connected?
                  'połączony jako '+vaultStatus.account:'nieodblokowany na serwerze'}</span>
                <button className="secondary-button" disabled={vaultBusy}
                  onClick={()=>void refreshVault()}>Odśwież</button>
                <button className="secondary-button" onClick={()=>void window.shiro.syncOpenConsole()}>
                  <ExternalLink size={15}/> Panel serwera</button>
              </div>
              <label>Powiązany wpis Vaultwarden
                <select value={selected.VaultItemId||''}
                  onChange={e=>update({VaultItemId:e.target.value})}>
                  <option value="">Brak powiązania</option>
                  {selected.VaultItemId&&!vaultItems.some(v=>v.id===selected.VaultItemId)&&
                    <option value={selected.VaultItemId}>Wcześniej powiązany wpis</option>}
                  {vaultItems.map(item=><option key={item.id} value={item.id}>
                    {item.name}{item.username?' · '+item.username:''}</option>)}
                </select>
              </label>
              {vaultStatus?.connected&&<div className="keychain-vault-write">
                <label>Hasło do zapisania w Vaultwarden
                  <input type="password" autoComplete="new-password"
                    value={vaultPassword} onChange={e=>setVaultPassword(e.target.value)}/></label>
                <button className="secondary-button"
                  disabled={!vaultPassword||vaultBusy||busy}
                  onClick={()=>void saveVaultwarden()}>
                  {selected.VaultItemId?'Zaktualizuj login':'Utwórz login w Vaultwarden'}
                </button>
              </div>}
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
