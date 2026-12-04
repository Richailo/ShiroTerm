import {useState,type FormEvent} from 'react';
import {FolderOpen,KeyRound,LockKeyhole,Server,X} from 'lucide-react';
import type {Host,SshKey} from '../types';

export interface LoginValues {
  username:string;password:string;remember:boolean;syncPassword:boolean;
  keyFile:string;keyId:string;keyPassphrase:string;jumpPassphrase:string;
}
export default function LoginPrompt({host,username,reason,keys,gateway,hasSavedPassword,onSubmit,onCancel}:{
  host:Host;username:string;reason?:string;keys:SshKey[];gateway?:Host;hasSavedPassword:boolean;
  onSubmit:(values:LoginValues)=>Promise<void>;onCancel:()=>void;
}){
  const [user,setUser]=useState(username);
  const [password,setPassword]=useState('');
  const [keyFile,setKeyFile]=useState(host.KeyFile||'');
  const [keyId,setKeyId]=useState(host.KeyId||'');
  const [remember,setRemember]=useState(false);
  const [syncPassword,setSyncPassword]=useState(true);
  const [keyPassphrase,setKeyPassphrase]=useState('');
  const [jumpPassphrase,setJumpPassphrase]=useState('');
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  const submit=async(event:FormEvent)=>{
    event.preventDefault();
    if(!user.trim()){setError('Enter your SSH username.');return;}
    if(!password&&!keyId&&!keyFile&&!hasSavedPassword){
      setError('Enter an SSH password or choose an existing private key.');return;
    }
    setWorking(true);setError('');
    try{
      await onSubmit({username:user.trim(),password,remember,syncPassword,keyFile,keyId,
        keyPassphrase,jumpPassphrase});
      setPassword('');setKeyPassphrase('');setJumpPassphrase('');
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setWorking(false);}
  };
  return <div className="modal-overlay credential-overlay">
    <form className="trust-modal credential-modal" onSubmit={submit}
      aria-label="SSH authentication" autoComplete="off">
      <div className="credential-modal-heading">
        <span className="trust-icon"><LockKeyhole size={25}/></span>
        <button className="icon-button" type="button" disabled={working}
          onClick={onCancel} aria-label="Cancel authentication"><X size={18}/></button>
      </div>
      <h2>Connect to {host.Name||host.Host}</h2>
      <p className="credential-host"><Server size={14}/> {host.Host}:{host.Port}</p>
      {reason&&<div className="inline-error" role="alert">{reason}</div>}
      {error&&<div className="inline-error" role="alert">{error}</div>}
      <label className="field">Username
        <input autoFocus={!username} value={user} autoComplete="username"
          onChange={e=>setUser(e.target.value)} placeholder="root"/>
      </label>
      <label className="field">Password
        <input type="password" autoFocus={!!username} value={password}
          autoComplete="new-password" onChange={e=>setPassword(e.target.value)}
          placeholder={hasSavedPassword?'Leave blank to use saved password':'SSH account password'}/>
      </label>
      <label className="check-row"><input type="checkbox" checked={remember}
        disabled={!password} onChange={e=>setRemember(e.target.checked)}/>
        Save password securely for this host</label>
      {remember&&<label className="check-row"><input type="checkbox" checked={syncPassword||!!host.PasswordVersion}
        disabled={!!host.PasswordVersion} onChange={e=>setSyncPassword(e.target.checked)}/> Sync password in this vault (end-to-end encrypted)</label>}
      {(keys.length>0||keyId)&&<label className="field">SSH key from Keychain
        <select value={keyId} onChange={e=>setKeyId(e.target.value)}>
          <option value="">Use local file or password</option>
          {keyId&&!keys.some(key=>key.Id===keyId)&&<option value={keyId}>Key unavailable</option>}
          {keys.map(key=><option key={key.Id} value={key.Id}>{key.Name}</option>)}
        </select>
      </label>}
      {!keyId&&<div className="credential-key-picker">
        <div className="field"><span>SSH private key (alternative to a password)</span>
          <div className="credential-key-line">
            <input readOnly aria-label="Selected SSH private key" value={keyFile}
              placeholder="No private key selected" title={keyFile}/>
            <button type="button" className="secondary-button" disabled={working}
              onClick={async()=>{
                try{const next=await window.shiro.selectKey();if(next)setKeyFile(next);}
                catch(e){setError(e instanceof Error?e.message:String(e));}
              }}><FolderOpen size={15}/> Choose key</button>
          </div>
        </div>
      </div>}
      {(keyId||keyFile)&&<label className="field">Private key passphrase
        <input type="password" value={keyPassphrase} autoComplete="off"
          required={keys.some(key=>key.Id===keyId&&key.Protected&&!key.SyncPassphrase)}
          onChange={e=>setKeyPassphrase(e.target.value)}/>
      </label>}
      {(gateway?.KeyFile||gateway?.KeyId)&&<label className="field">Gateway key passphrase
        <input type="password" value={jumpPassphrase} autoComplete="off"
          required={keys.some(key=>key.Id===gateway.KeyId&&key.Protected&&!key.SyncPassphrase)}
          onChange={e=>setJumpPassphrase(e.target.value)}/>
      </label>}
      <div className="modal-actions">
        <button className="secondary-button" type="button" disabled={working} onClick={onCancel}>Cancel</button>
        <button className="primary-button" type="submit" disabled={working}>
          <KeyRound size={15}/> {working?'Connecting…':'Connect'}
        </button>
      </div>
    </form>
  </div>;
}
