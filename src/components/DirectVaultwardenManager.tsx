import {useEffect,useRef,useState} from 'react';
import {Download,Lock,LogIn,RefreshCw,ShieldCheck} from 'lucide-react';
import type {DirectVaultStatus,VaultServerItem} from '../types';
import {confirmAction} from '../dialogs';
import VaultwardenManager from './VaultwardenManager';
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);
export default function DirectVaultwardenManager(){
  const [status,setStatus]=useState<DirectVaultStatus|null>(null);
  const [items,setItems]=useState<VaultServerItem[]>([]);
  const [server,setServer]=useState('');
  const [email,setEmail]=useState('');
  const [certificate,setCertificate]=useState<{subject:string;fingerprint:string;validTo:string}|null>(null);
  const [password,setPassword]=useState('');
  const [code,setCode]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const active=useRef(false),running=useRef(false),polling=useRef(false);
  const update=async(fetchItems=true)=>{
    const state=await window.shiro.vaultDirectStatus();
    const rows=state.connected&&fetchItems?(await window.shiro.vaultDirectItems(state.sessionId)).items:null;
    if(active.current){
      setStatus(state);
      if(rows)setItems(rows);else if(!state.connected)setItems([]);
      // Do not clear typed login fields during a status poll.
    }
    return state;
  };
  useEffect(()=>{
    active.current=true;
    void update().catch(e=>{if(active.current)setError(errorText(e));});
    const timer=window.setInterval(()=>{
      if(running.current||polling.current)return;
      polling.current=true;
      void update(false).catch(()=>{}).finally(()=>{polling.current=false;});
    },15000);
    return()=>{active.current=false;window.clearInterval(timer);};
  },[]);
  const run=async(task:()=>Promise<void>)=>{
    if(running.current)return;
    running.current=true;setBusy(true);setError('');setMessage('');
    try{await task();}
    catch(e){if(active.current)setError(errorText(e));}
    finally{running.current=false;if(active.current)setBusy(false);}
  };
  useEffect(()=>{
    let live=true;setCertificate(null);
    if(server.trim())void window.shiro.vaultDirectCertificateInfo(server.trim()).then(value=>{if(live)setCertificate(value);}).catch(()=>{});
    return()=>{live=false;};
  },[server]);
  const enabled=status?.enabled===true,connected=enabled&&status?.connected===true;
  const toggle=()=>void run(async()=>{
    if(!enabled&&!await confirmAction('Enable local Vaultwarden login using the official Bitwarden CLI? Only enter credentials for a server you trust.','Enable direct Vaultwarden','Enable'))return;
    if(enabled&&connected&&!await confirmAction('Lock the local Vaultwarden session and disable the integration?'))return;
    await window.shiro.vaultDirectSetEnabled(!enabled);setPassword('');setCode('');await update();
  });
  const signIn=()=>void run(async()=>{
    if(!server.trim()||!email.trim()||!password)return;
    const input={server:server.trim(),email:email.trim(),password,code:code.trim()};
    setPassword('');setCode('');
    await window.shiro.vaultDirectLogin(input);
    await update();setMessage('Vaultwarden unlocked locally.');
  });
  return <>
    <div className="keychain-fields">
      <label className="check-row"><input type="checkbox" checked={enabled} disabled={busy||!status||!status.supported}
        onChange={toggle}/> Enable direct Vaultwarden integration</label>
      <p className="info-note">Connect directly to your own HTTPS Vaultwarden server. Your master password and decryption session are not sent to ShiroTerm Sync Server. Local sessions expire after 60 minutes and are locked on app exit.</p>
      {!status&&<button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{await update();})}><RefreshCw size={15}/> Retry status</button>}
      {status&&!status.supported&&<p className="inline-error">This platform is not supported by the verified Bitwarden CLI installer.</p>}
      {enabled&&!status?.installed&&<div className="keychain-vault-status">
        <span>Install verified Bitwarden CLI {status?.cliVersion} (one-time download).</span>
        <button className="primary-button" disabled={busy} onClick={()=>void run(async()=>{
          await window.shiro.vaultDirectInstall();await update();setMessage('Verified Bitwarden CLI installed.');
        })}><Download size={15}/> Install CLI</button>
      </div>}
      {enabled&&status?.installed&&!connected&&<form className="keychain-fields" onSubmit={e=>{e.preventDefault();signIn();}}>
        <h3>Connect to Vaultwarden</h3>
        <label>Server address<input type="url" required disabled={busy} value={server} placeholder="https://vault.example.com" onChange={e=>setServer(e.target.value)}/></label>
        <div className="keychain-buttons">
          <button type="button" className="secondary-button" disabled={busy||!server.trim()} onClick={()=>void run(async()=>{
            const trusted=await window.shiro.vaultDirectCertificateImport(server.trim());if(trusted)setCertificate(trusted);
          })}>Trust custom CA / certificate</button>
          {certificate&&<button type="button" className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{
            await window.shiro.vaultDirectCertificateRemove(server.trim());setCertificate(null);
          })}>Remove certificate</button>}
        </div>
        {certificate&&<p className="info-note">Trusted certificate: {certificate.subject} · SHA-256 {certificate.fingerprint}</p>}
        <label>Email<input type="email" required disabled={busy} value={email} autoComplete="username" onChange={e=>setEmail(e.target.value)}/></label>
        <label>Master password<input type="password" required disabled={busy} value={password} autoComplete="off" onChange={e=>setPassword(e.target.value)}/></label>
        <label>Authenticator code (optional)<input inputMode="numeric" pattern="[0-9]{6}" maxLength={6} disabled={busy} value={code}
          autoComplete="one-time-code" onChange={e=>setCode(e.target.value)}/></label>
        <button className="primary-button" type="submit" disabled={busy||!server.trim()||!email.trim()||!password}><LogIn size={15}/> Sign in</button>
        <p className="info-note">Use a trusted HTTPS certificate or import your own CA. The master password is never persisted; TOTP is supported through the CLI. Other MFA methods may require the official Vaultwarden web app.</p>
      </form>}
      {connected&&<div className="keychain-vault-status">
        <ShieldCheck size={17}/><span>Connected to {status?.server} as {status?.account}</span>
        <button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{
          await window.shiro.vaultDirectRefresh(status!.sessionId);await update();
        })}><RefreshCw size={15}/> Refresh</button>
        <button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{
          await window.shiro.vaultDirectLock();await update();setMessage('Local session locked.');
        })}><Lock size={15}/> Lock / sign out</button>
      </div>}
      {busy&&<p role="status" className="info-note">Vaultwarden operation in progress…</p>}
      {error&&<div className="inline-error" role="alert">{error}</div>}
      {message&&<div className="save-success" role="status">{message}</div>}
      {connected&&<p className="info-note">Direct mode manages login entries only. Existing Sync Server credential links are separate and unchanged.</p>}
    </div>
    {connected&&status&&<VaultwardenManager key={status.sessionId} status={status} enabledPreference={true}
      items={items} loadError="" credentials={[]} refresh={async()=>{await update();}} onChange={async()=>{}}
      directActions={{
        create:input=>window.shiro.vaultDirectCreate(status.sessionId,input),
        update:input=>window.shiro.vaultDirectUpdate(status.sessionId,input),
        remove:input=>window.shiro.vaultDirectDelete(status.sessionId,input)
      }}/>}
  </>;
}
