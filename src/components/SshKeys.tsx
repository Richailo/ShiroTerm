import {useRef,useState,type FormEvent} from 'react';
import {Cloud,Copy,Download,KeyRound,Plus,Save,Trash2,Upload} from 'lucide-react';
import type {Host,Session,SshKey,SshKeyInput} from '../types';

const empty={Name:'',algorithm:'ed25519',synced:true,syncPassphrase:false,passphrase:''};
const algorithmName=(algorithm:string)=>algorithm==='ssh-ed25519'?'Ed25519':
  algorithm==='ssh-mldsa44-ed25519'?'ML-DSA-44 + Ed25519':
  algorithm.startsWith('ssh-mldsa-')?'ML-DSA-'+algorithm.slice(-2):
  algorithm==='ssh-rsa'?'RSA':algorithm.replace('ecdsa-sha2-nistp','ECDSA P-');
export default function SshKeys({keys,hosts,sessions,onChange}:{keys:SshKey[];hosts:Host[];
  sessions:Session[];onChange:()=>Promise<void>}){
  const [selected,setSelected]=useState('');
  const baseKey=useRef<SshKey|undefined>(undefined);
  const [mode,setMode]=useState<'generate'|'import'|'edit'|null>(null);
  const [input,setInput]=useState(empty);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [destination,setDestination]=useState('');
  const key=keys.find(row=>row.Id===selected);
  const update=(patch:Partial<SshKeyInput & {algorithm:string}>)=>setInput(old=>({...old,...patch}));
  const open=(next:'generate'|'import'|'edit',record?:SshKey)=>{
    baseKey.current=record?{...record}:undefined;
    setSelected(record?.Id||'');setMode(next);setDestination('');setError('');setMessage('');
    setInput(record?{...empty,Name:record.Name,synced:record.Synced,
      syncPassphrase:record.SyncPassphrase}:empty);
  };
  const run=async(action:()=>Promise<void>)=>{
    setBusy(true);setError('');setMessage('');
    try{await action();}
    catch(problem){setError(problem instanceof Error?problem.message:String(problem));}
    finally{setBusy(false);update({passphrase:''});}
  };
  const save=(event:FormEvent)=>{
    event.preventDefault();
    void run(async()=>{
      const saved=mode==='generate'?await window.shiro.generateSshKey(input):
        mode==='import'?await window.shiro.importSshKey(input):
        key?await window.shiro.editSshKey(key.Id,input,baseKey.current):null;
      if(!saved)return;
      await onChange();open('edit',saved);setMessage('SSH key saved.');
    });
  };
  const eligible=hosts.filter(host=>['SSH','SFTP'].includes(host.Protocol));
  const active=sessions.filter(session=>['SSH','SFTP'].includes(session.protocol)&&
    ['connected','sftp-ready','shell-ready'].includes(session.status)&&
    eligible.some(host=>host.Id===session.hostId));
  const assigned=eligible.filter(host=>host.KeyId===selected).map(host=>host.Id);
  const toggleHost=(id:string,checked:boolean)=>void run(async()=>{
    await window.shiro.assignSshKey(selected,checked?[...assigned,id]:assigned.filter(value=>value!==id),assigned);
    await onChange();
  });
  const editing=mode==='edit'&&key;
  return <>
    <div className="ssh-keys-actions">
      <button className="secondary-button" disabled={busy} onClick={()=>open('import')}><Upload size={15}/> Import key</button>
      <button className="primary-button" disabled={busy} onClick={()=>open('generate')}><Plus size={16}/> Generate key</button>
    </div>
    <div className="keychain-workspace">
      <aside className="keychain-list">
        <div className="keychain-list-title">SSH Keys <span>{keys.length}</span></div>
        {keys.map(row=><button key={row.Id} className={'keychain-entry '+(selected===row.Id?'active':'')}
          disabled={busy} onClick={()=>open('edit',row)}>
          <KeyRound size={16}/><span><strong>{row.Name}</strong>
          <small>{algorithmName(row.Algorithm)} · {row.Synced?'Synced':'This device'}</small></span>
          {row.Synced&&<Cloud size={15}/>}
        </button>)}
      </aside>
      <div className="keychain-editor">
        {mode&&(mode!=='edit'||editing)?<>
          <form className="keychain-fields" onSubmit={save} autoComplete="off">
            <h3>{editing?key.Name:mode==='generate'?'Generate an SSH key':'Import an SSH private key'}</h3>
            {editing&&<dl className="ssh-key-details">
              <dt>Algorithm</dt><dd>{algorithmName(key.Algorithm)}</dd>
              <dt>Created</dt><dd>{new Date(key.CreatedAt).toLocaleString()}</dd>
              <dt>Fingerprint</dt><dd><code>{key.Fingerprint}</code></dd>
            </dl>}
            <label>Name<input required maxLength={128} value={input.Name} onChange={e=>update({Name:e.target.value})}/></label>
            {mode==='generate'&&<label>Algorithm<select value={input.algorithm} onChange={e=>update({algorithm:e.target.value})}>
              <option value="ed25519">Ed25519</option><option value="rsa">RSA 3072</option><option value="ecdsa">ECDSA P-256</option>
              <option value="ssh-mldsa44-ed25519">ML-DSA-44 + Ed25519 (hybrid)</option>
              {[44,65,87].map(level=><option key={level} value={'ssh-mldsa-'+level}>ML-DSA-{level} (draft)</option>)}
            </select></label>}
            {mode==='generate'&&input.algorithm.startsWith('ssh-mldsa')&&<p className="info-note">
              Update all synced devices to ShiroTerm 0.5.0 or later. Test the new key on the server before retiring your current key.</p>}
            <label>Storage<select value={input.synced?'sync':'local'}
              onChange={e=>update({synced:e.target.value==='sync',syncPassphrase:false})}>
              <option value="local">This device</option><option value="sync">Sync in this vault</option>
            </select></label>
            <p className="info-note">Keys imported into the Keychain can sync end-to-end. A local file selected in a host profile stays on that device.</p>
            {input.synced&&(!editing||key.Protected)&&<label className="check-row">
              <input type="checkbox" checked={input.syncPassphrase} onChange={e=>update({syncPassphrase:e.target.checked})}/>
              Synchronize key passphrase
            </label>}
            {(!editing||(key.Protected&&input.syncPassphrase&&!key.SyncPassphrase))&&
              <label>Key passphrase
                <input type="password" autoComplete="new-password" value={input.passphrase} maxLength={4096}
                  required={input.syncPassphrase} onChange={e=>update({passphrase:e.target.value})}/>
              </label>}
            <div className="keychain-buttons ssh-key-buttons">
              {editing&&<button type="button" className="secondary-button danger-action" disabled={busy}
                onClick={()=>void run(async()=>{
                  if(await window.shiro.removeSshKey(key.Id,baseKey.current)){await onChange();setMode(null);setSelected('');}
                })}><Trash2 size={15}/> Delete</button>}
              <button className="primary-button" disabled={busy}><Save size={15}/>
                {mode==='import'?'Choose and import file':mode==='generate'?'Generate':'Save changes'}</button>
            </div>
          </form>
          {editing&&<div className="keychain-fields ssh-key-options">
            <div className="ssh-key-buttons">
              <button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{
                await window.shiro.copySshKey(key.Id);setMessage('Public key copied.');
              })}><Copy size={15}/> Copy public key</button>
              {[false,true].map(privateKey=><button key={String(privateKey)} className="secondary-button" disabled={busy}
                onClick={()=>void run(async()=>{
                  if(await window.shiro.exportSshKey(key.Id,privateKey))setMessage('SSH key exported.');
                })}><Download size={15}/> Export {privateKey?'private':'public'} key</button>)}
            </div>
            <details className="keychain-advanced"><summary>Assigned hosts ({assigned.length})</summary>
              <div className="keychain-advanced-content ssh-key-hosts">
                {eligible.map(host=><label key={host.Id} className="check-row">
                  <input type="checkbox" disabled={busy} checked={host.KeyId===key.Id}
                    onChange={e=>toggleHost(host.Id,e.target.checked)}/>{host.Name||host.Host}
                </label>)}
                {!eligible.length&&<p>No SSH or SFTP hosts available.</p>}
              </div>
            </details>
            <label>Install public key on an authenticated SSH session
              <select value={destination} onChange={e=>setDestination(e.target.value)}>
                <option value="">Select an active session</option>
                {active.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
            <button className="secondary-button" disabled={busy||!active.some(item=>item.id===destination)}
              onClick={()=>void run(async()=>{
                if(await window.shiro.installSshKey(key.Id,destination))setMessage('Public key installed.');
              })}><Upload size={15}/> Install in authorized_keys</button>
          </div>}
        </>:<div className="keychain-empty-center"><KeyRound size={28}/><strong>Select an SSH key</strong></div>}
        {error&&<div className="inline-error" role="alert">{error}</div>}
        {message&&<div className="save-success" role="status">{message}</div>}
      </div>
    </div>
  </>;
}
