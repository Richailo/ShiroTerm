import {confirmAction} from '../dialogs';
import {useEffect,useState} from 'react';
import {Cloud,ExternalLink,LogIn,LogOut,ShieldCheck,X} from 'lucide-react';
import type {SyncStatus,ServerCertificate} from '../types';
type Pairing={code:string;expiresIn:number;portalUrl:string;browserOpened:boolean};
const explain=(error:unknown)=>(error instanceof Error?error.message:String(error))
  .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,'');
export default function ServerConnection(){
  const [url,setUrl]=useState('');
  const [status,setStatus]=useState<SyncStatus|null>(null);
  const [pairing,setPairing]=useState<Pairing|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [certificate,setCertificate]=useState<ServerCertificate|null>(null);
  useEffect(()=>{
    let active=true;
    const timer=window.setTimeout(()=>{
      if(!url){setCertificate(null);return;}
      void window.shiro.syncCertificateInfo({url}).then(value=>{
        if(active)setCertificate(value);
      }).catch(()=>{if(active)setCertificate(null);});
    },150);
    return ()=>{active=false;window.clearTimeout(timer);};
  },[url]);
  useEffect(()=>{
    let alive=true;
    const refresh=()=>void window.shiro.syncStatus().then(s=>{
      if(alive){setStatus(s);if(s.url)setUrl(current=>current||s.url);if(s.connected)setPairing(null);}
    }).catch(e=>{if(alive)setError(explain(e));});
    refresh();
    const timer=window.setInterval(refresh,6000);
    return ()=>{alive=false;window.clearInterval(timer);};
  },[]);
  useEffect(()=>{
    if(status?.connected||!(pairing?.code||status?.pairingCode))return;
    let alive=true,working=false;
    const poll=async()=>{
      if(!alive||working)return;
      working=true;
      try{
        const result=await window.shiro.syncPairPoll();
        if(!alive)return;
        if(result.status==='pending')setError('');
        if(result.status==='approved'){
          setPairing(null);setError('');
          setStatus(await window.shiro.syncStatus());
          setMessage('Połączono tę instalację z ShiroTerm Server.');
        }else if(result.status==='idle'||result.status==='expired'){
          setPairing(null);
          setStatus(await window.shiro.syncStatus());
          setMessage(result.status==='expired'?
            'Kod parowania wygasł. Wybierz Zaloguj przez przeglądarkę, aby uzyskać nowy.':'');
        }
      }catch(e){
        if(alive){
          // Network problems must not erase the active pairing code.
          setError('Nie udało się sprawdzić parowania: '+explain(e));
        }
      }finally{working=false;}
    };
    void poll();
    const timer=window.setInterval(()=>void poll(),3000);
    return ()=>{alive=false;window.clearInterval(timer);};
  },[status?.connected,status?.pairingCode,pairing?.code]);
  const connect=async()=>{
    setBusy(true);setError('');setMessage('');
    try{
      const result=await window.shiro.syncPairStart({url});
      setPairing(result);
      setMessage(result.browserOpened?'Zaloguj się w przeglądarce i zatwierdź kod.':
        'Otwórz panel WWW i zatwierdź poniższy kod.');
    }catch(e){setError(explain(e));}
    finally{setBusy(false);}
  };
  const reconnect=async()=>{
    setBusy(true);setError('');setMessage('');
    try{
      const next=await window.shiro.syncReconnect();
      setStatus(next);
      if(next.connected)setMessage('Połączenie z zapamiętanym urządzeniem zostało przywrócone.');
      else setError('Nie można teraz połączyć się z serwerem. Zapamiętane logowanie zostało zachowane.');
    }catch(e){setError(explain(e));}
    finally{setBusy(false);}
  };
  const cancel=async()=>{
    setBusy(true);setError('');setMessage('');
    try{
      setStatus(await window.shiro.syncPairCancel());
      setPairing(null);setMessage('Parowanie anulowane. Możesz rozpocząć nowe.');
    }catch(e){setError(explain(e));}
    finally{setBusy(false);}
  };
  const logout=async()=>{
    if(!await confirmAction('Wylogować tę instalację ShiroTerm z serwera?'))return;
    setBusy(true);setError('');setMessage('');
    try{
      setStatus(await window.shiro.syncLogout());setPairing(null);
      setMessage('Wylogowano tę instalację.');
    }catch(e){
      setStatus(await window.shiro.syncStatus().catch(()=>null));
      setError(explain(e));
    }finally{setBusy(false);}
  };
  const importCertificate=async()=>{
    setBusy(true);setError('');setMessage('');
    try{
      const next=await window.shiro.syncCertificateImport({url});
      if(next){setCertificate(next);setMessage('Certyfikat zapisany.');}
    }catch(e){setError(explain(e));}
    finally{setBusy(false);}
  };
  const removeCertificate=async()=>{
    if(!await confirmAction('Usunąć zapisany certyfikat tego serwera?'))return;
    setBusy(true);setError('');setMessage('');
    try{await window.shiro.syncCertificateRemove({url});setCertificate(null);}
    catch(e){setError(explain(e));}
    finally{setBusy(false);}
  };
  return <div className="feature-screen server-connection-screen">
    <header className="feature-header"><div>
      <h2><Cloud size={22}/> Sync Server</h2>
    </div></header>
    <div className="feature-editor server-connection-card">
      <div className="snippet-form server-connection-form">
        <label className="server-address-field">Adres serwera
          <input aria-label="Server address" placeholder="https://sync.example.com" value={url}
            disabled={busy||!!status?.connected}
            onChange={e=>setUrl(e.target.value)}/>
        </label>
        <div className="server-certificate-controls">
          <button className="secondary-button" disabled={busy||!url.trim()||!!status?.connected||!!pairing||!!status?.pairingCode}
            onClick={()=>void importCertificate()}><ShieldCheck size={16}/> Certyfikat HTTPS</button>
          {certificate&&<>
            <span className="server-certificate-name" title={certificate.subject+'\nSHA-256: '+certificate.fingerprint}>
              {certificate.subject.replace(/^CN=/,'')}</span>
            <button className="icon-button" aria-label="Usuń certyfikat HTTPS"
              disabled={busy||!!status?.connected||!!pairing||!!status?.pairingCode}
              onClick={()=>void removeCertificate()}><X size={16}/></button>
          </>}
        </div>
        {status?.connected?<>
          <div className="credential-info server-connected-status"><ShieldCheck size={19}/>
            <span>Połączono jako <strong>{status.user}</strong>
              {status.remembered&&<small className="remembered-session">
                Sesja do {status.expiresAt?
                  new Date(status.expiresAt*1000).toLocaleDateString('pl-PL'):'następnego wylogowania'}
              </small>}
              {!status.remembered&&<small className="remembered-session">
                Logowanie nie zostało zapamiętane.
              </small>}
            </span>
          </div>
          <div className="snippet-actions server-connection-actions">
            <button className="secondary-button" onClick={()=>void window.shiro.syncOpenConsole()}>
              <ExternalLink size={16}/> Otwórz panel serwera</button>
            <button className="secondary-button" disabled={busy}
              onClick={()=>void logout()}><LogOut size={16}/> Wyloguj</button>
          </div>
        </>:<>
          {status?.reconnectAvailable&&<div className="credential-info server-remember-pending">
            <ShieldCheck size={18}/>
            <span>Oczekiwanie na połączenie.</span>
            <button className="secondary-button" disabled={busy} onClick={()=>void reconnect()}>
              Połącz ponownie
            </button>
          </div>}
          <div className="server-connection-actions">
            <button className="primary-button" disabled={busy||!url.trim()||!!pairing||!!status?.pairingCode}
              onClick={()=>void connect()}><LogIn size={16}/> Zaloguj przez przeglądarkę</button>
          </div>
          {(pairing?.code||status?.pairingCode)&&<div className="credential-info server-pairing-card">
            <strong>Kod autoryzacji urządzenia</strong>
            <div className="server-pairing-code">{pairing?.code||status?.pairingCode}</div>
            <div className="snippet-actions server-connection-actions">
              <button className="secondary-button" onClick={()=>void window.shiro.syncOpenConsole()}>
                <ExternalLink size={16}/> Otwórz panel WWW</button>
              <button className="secondary-button" disabled={busy} onClick={()=>void cancel()}>
                Anuluj parowanie</button>
            </div>
          </div>}
        </>}
        {error&&<div className="inline-error" role="alert">{error}</div>}
        {message&&<div className="save-success" role="status">{message}</div>}
      </div>
    </div>
  </div>;
}
