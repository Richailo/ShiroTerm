import {useEffect,useRef,useState} from 'react';
import {FolderOpen,Plus,RefreshCcw,Save,Settings2,X} from 'lucide-react';
import type {ConnectionSettings as Settings,SerialPreset,WinBoxInfo} from '../types';
import {SerialFields} from './SerialFields';
const message=(error:unknown)=>error instanceof Error?error.message:String(error);
export default function ConnectionSettings({onClose,onChange}:{onClose:()=>void;onChange:()=>Promise<void>}){
  const [tab,setTab]=useState<'serial'|'winbox'>('serial');
  const [settings,setSettings]=useState<Settings|null>(null);
  const [presets,setPresets]=useState<SerialPreset[]>([]);
  const [preset,setPreset]=useState<SerialPreset|null>(null);
  const basePreset=useRef<SerialPreset|null>(null);
  const [info,setInfo]=useState<WinBoxInfo|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [status,setStatus]=useState('');
  const update=(patch:Partial<Settings>)=>setSettings(previous=>previous&&({...previous,...patch}));
  const run=async(action:()=>Promise<void>)=>{
    setBusy(true);setError('');setStatus('');
    try{await action();}
    catch(problem){setError(message(problem));}
    finally{setBusy(false);}
  };
  useEffect(()=>{
    void run(async()=>{
      const [local,rows]=await Promise.all([window.shiro.connectionSettings(),window.shiro.serialPresets()]);
      setSettings(local);setPresets(rows);
    });
  },[]);
  return <div className="modal-overlay">
    <section className="trust-modal connection-modal" role="dialog" aria-modal="true" aria-labelledby="connections-title">
      <div className="credential-modal-heading"><h2 id="connections-title"><Settings2 size={19}/> Connections</h2>
        <button className="icon-button" aria-label="Close settings" onClick={onClose}><X size={18}/></button>
      </div>
      <div className="settings-protocol-tabs">
        <button className="secondary-button" aria-pressed={tab==='serial'} onClick={()=>setTab('serial')}>Serial</button>
        <button className="secondary-button" aria-pressed={tab==='winbox'} onClick={()=>setTab('winbox')}>WinBox</button>
      </div>
      {settings&&(tab==='serial'?<>
        <h3>Default serial settings</h3>
        <SerialFields options={settings.Serial} onChange={Serial=>update({Serial})}/>
        <details className="keychain-advanced"><summary>Device Profiles</summary>
          <div className="keychain-advanced-content">
            <label className="field">Preset<select value={preset?.Id||''} onChange={e=>{
              basePreset.current=presets.find(row=>row.Id===e.target.value)||null;
              setPreset(basePreset.current);}}>
              <option value="">Select a preset</option>
              {preset&&!presets.some(row=>row.Id===preset.Id)&&<option value={preset.Id}>New preset</option>}
              {presets.map(row=><option key={row.Id} value={row.Id}>{row.Name}</option>)}
            </select></label>
            <button className="secondary-button" type="button" onClick={()=>{basePreset.current=null;setPreset({
              Id:crypto.randomUUID(),Name:'',Note:'',Serial:{...settings.Serial}
            });}}><Plus size={14}/> New preset</button>
            {preset&&<>
              <label className="field">Preset name<input value={preset.Name} maxLength={128}
                onChange={e=>setPreset({...preset,Name:e.target.value})}/></label>
              <label className="field">Model notes<input value={preset.Note} maxLength={400}
                onChange={e=>setPreset({...preset,Note:e.target.value})}/></label>
              <SerialFields options={preset.Serial} onChange={Serial=>setPreset({...preset,Serial})}/>
              <div className="ssh-key-buttons">
                <button className="primary-button" disabled={busy||!preset.Name.trim()} onClick={()=>void run(async()=>{
                  const saved=await window.shiro.saveSerialPreset(preset,basePreset.current);
                  basePreset.current=saved;setPreset(saved);setPresets(await window.shiro.serialPresets());await onChange();
                  setStatus('Preset saved in this vault.');
                })}><Save size={14}/> Save preset</button>
                <button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{
                  setPresets(await window.shiro.removeSerialPreset(preset.Id,basePreset.current));setPreset(null);await onChange();
                })}>Reset or remove</button>
              </div>
            </>}
          </div>
        </details>
      </>:<>
        <label className="check-row"><input type="checkbox" checked={settings.WinBoxAuto}
          onChange={e=>update({WinBoxAuto:e.target.checked})}/> Auto-detect WinBox</label>
        <label className="check-row"><input type="checkbox" checked={!!settings.WinBoxSecureAutoFill}
          onChange={e=>update({WinBoxSecureAutoFill:e.target.checked})}/> Secure AutoFill (Windows, experimental)</label>
        <p className="info-note">Use saved vault passwords only with a verified MikroTik process and recognized masked login form. No command-line password, clipboard or keyboard simulation. If the form cannot be verified, sign in manually.</p>
        <div className="serial-port-choice">
          <label className="field">WinBox executable path<input placeholder="Automatic detection or choose WinBox.exe" value={settings.WinBoxPath} onChange={e=>{
            update({WinBoxPath:e.target.value});setInfo(null);
          }}/></label>
          <button className="secondary-button" disabled={busy} aria-label="Choose WinBox executable"
            onClick={()=>void run(async()=>{const file=await window.shiro.chooseWinBox();if(file){update({WinBoxPath:file});setInfo(null);}})}>
            <FolderOpen size={16}/></button>
        </div>
        <label className="field">Default port<input type="number" min={1} max={65535}
          value={settings.WinBoxPort} onChange={e=>update({WinBoxPort:Number(e.target.value)})}/></label>
        <label className="field">Default workspace<input value={settings.WinBoxWorkspace} maxLength={128}
          onChange={e=>update({WinBoxWorkspace:e.target.value})}/></label>
        {info&&<div className="connection-detection">
          {info.executable?<><strong>Detected version {info.version||'unknown'}</strong>
            <span>{info.executable}</span><small>{info.arguments?'Address and user supported':'Open the login window to enter connection details'}
              {info.workspace?' · Workspace supported':''}</small></>:<span>WinBox was not found in shortcuts or common installation locations. Choose the extracted WinBox.exe manually.</span>}
        </div>}
        <div className="ssh-key-buttons">
          <button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{
            await window.shiro.saveConnectionSettings(settings);
            setInfo(await window.shiro.detectWinBox());
          })}><RefreshCcw size={14}/> Detect WinBox</button>
          <button className="secondary-button" disabled={busy} onClick={()=>void run(async()=>{
            await window.shiro.saveConnectionSettings(settings);
            await window.shiro.testWinBox();
            setStatus('WinBox launched.');
          })}>Test Application Launch</button>
          <button className="secondary-button" onClick={()=>void run(()=>window.shiro.openWinBoxDownloads())}>Official download</button>
        </div>
      </>)}
      {error&&<div className="inline-error" role="alert">{error}</div>}
      {status&&<div className="save-success" role="status">{status}</div>}
      {settings&&<div className="modal-actions"><button className="primary-button" disabled={busy}
        onClick={()=>void run(async()=>{
          setSettings(await window.shiro.saveConnectionSettings(settings));setStatus('Connection settings saved.');
        })}><Save size={15}/> Save settings</button></div>}
    </section>
  </div>;
}
