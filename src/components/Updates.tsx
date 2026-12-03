import {useEffect,useState} from 'react';
import {Download,RefreshCcw,X} from 'lucide-react';
import type {UpdatePreferences,UpdateStatus} from '../types';

const mib=(n:number)=>(n/1048576).toFixed(1)+' MiB';
const flags=[
  ['checkOnStartup','Check at startup'],
  ['background','Check in the background'],
  ['notifications','Notify when an update is available'],
  ['autoDownload','Download updates automatically'],
  ['installOnQuit','Install downloaded updates when closing']
] as const;
export default function Updates({onClose}:{onClose:()=>void}){
  const [state,setState]=useState<UpdateStatus|null>(null);
  const [error,setError]=useState('');
  useEffect(()=>{
    const unsubscribe=window.shiro.onUpdateStatus(setState);
    void window.shiro.checkUpdates().then(setState).catch(problem=>setError(String(problem)));
    return unsubscribe;
  },[]);
  const run=(action:()=>Promise<unknown>)=>{
    setError('');
    void action().catch(problem=>setError(problem instanceof Error?problem.message:String(problem)));
  };
  const change=(input:Partial<UpdatePreferences>)=>run(async()=>{setState(await window.shiro.updateSettings(input));});
  const busy=['checking','downloading','installing'].includes(state?.phase||'');
  return <div className="modal-overlay">
    <section className="trust-modal update-modal" role="dialog" aria-modal="true" aria-labelledby="updates-title">
      <div className="credential-modal-heading">
        <h2 id="updates-title">Check for Updates</h2>
        <button className="icon-button" aria-label="Close updates" onClick={onClose}><X size={18}/></button>
      </div>
      {state&&<>
        <dl className="ssh-key-details">
          <dt>Installed</dt><dd>{state.current}</dd>
          <dt>Latest available</dt><dd>{state.latest||'—'}</dd>
          {state.size>0&&<><dt>Download</dt><dd>{mib(state.size)}</dd></>}
        </dl>
        {state.notes&&<section><h3>Changelog</h3><pre className="update-notes">{state.notes}</pre></section>}
        {state.progress&&<div role="status" className="update-progress">
          <progress aria-label="Update download" value={state.progress.transferred} max={state.progress.total}/>
          <span>{mib(state.progress.transferred)} / {mib(state.progress.total)} · {mib(state.progress.bytesPerSecond)}/s</span>
        </div>}
        {state.phase==='checking'&&<p role="status">Checking signed releases…</p>}
        {state.phase==='current'&&<p role="status">No newer update to install on this channel.</p>}
        {state.phase==='ready'&&<p role="status">Verified and ready to install.</p>}
        {(error||state.error)&&<div className="inline-error" role="alert">{error||state.error}</div>}
        <details className="keychain-advanced">
          <summary>Update settings</summary>
          <div className="keychain-advanced-content">
            <label className="field">Release channel<select value={state.preferences.channel} disabled={busy}
              onChange={event=>change({channel:event.target.value as UpdatePreferences['channel']})}>
              <option value="stable">Stable</option><option value="beta">Beta</option><option value="nightly">Nightly</option>
            </select></label>
            {flags.map(([name,label])=><label key={name} className="check-row">
              <input type="checkbox" checked={state.preferences[name]} onChange={event=>change({[name]:event.target.checked})}/>
              {label}
            </label>)}
          </div>
        </details>
        <div className="modal-actions ssh-key-buttons">
          <button className="secondary-button" disabled={busy||state.phase==='ready'} onClick={()=>run(async()=>{
            setState(await window.shiro.checkUpdates());
          })}><RefreshCcw size={15}/> Check again</button>
          {['available','ready'].includes(state.phase)&&<>
            <button className="secondary-button" onClick={()=>run(async()=>{setState(await window.shiro.skipUpdate());})}>Skip this version</button>
            <button className="primary-button" onClick={()=>run(async()=>{
              if(state.phase==='ready'||(await window.shiro.downloadUpdate()).phase==='ready')
                await window.shiro.installUpdate();
            })}>
              <Download size={15}/> {state.phase==='ready'?'Install and restart':'Download & Update'}
            </button>
          </>}
        </div>
      </>}
      {!state&&error&&<div className="inline-error" role="alert">{error}</div>}
    </section>
  </div>;
}
