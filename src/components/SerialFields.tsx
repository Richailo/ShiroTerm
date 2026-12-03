import {useEffect,useState} from 'react';
import {RefreshCcw} from 'lucide-react';
import type {SerialOptions,SerialPort,SerialPreset} from '../types';

export const initialSerial:SerialOptions={BaudRate:9600,DataBits:8,StopBits:1,Parity:'none',
  Flow:'none',Dtr:false,Rts:false,LineEnding:'CR',CharacterDelay:0,LineDelay:0};
const label=(row:SerialPort)=>[row.path,row.name===row.path?'':row.name,row.manufacturer,
  row.vendorId&&row.productId?row.vendorId+':'+row.productId:''].filter(Boolean).join(' · ');
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error);

export function SerialFields({options,onChange}:{options:SerialOptions;onChange:(options:SerialOptions)=>void}){
  const set=<K extends keyof SerialOptions>(key:K,value:SerialOptions[K])=>onChange({...options,[key]:value});
  return <>
    <div className="field-pair">
      <label className="field">Baud rate<input type="number" min={1} max={4000000} step={1} value={options.BaudRate}
        onChange={event=>set('BaudRate',Number(event.target.value))}/></label>
      <label className="field">Data bits<select value={options.DataBits}
        onChange={event=>set('DataBits',Number(event.target.value))}>
        {[5,6,7,8].map(n=><option key={n}>{n}</option>)}
      </select></label>
    </div>
    <div className="field-pair">
      <label className="field">Stop bits<select value={options.StopBits}
        onChange={event=>set('StopBits',Number(event.target.value))}>
        {[1,1.5,2].map(n=><option key={n}>{n}</option>)}
      </select></label>
      <label className="field">Parity<select value={options.Parity}
        onChange={event=>set('Parity',event.target.value as SerialOptions['Parity'])}>
        <option value="none">None</option><option value="even">Even</option><option value="odd">Odd</option>
      </select></label>
    </div>
    <div className="field-pair">
      <label className="field">Flow control<select value={options.Flow}
        onChange={event=>set('Flow',event.target.value as SerialOptions['Flow'])}>
        <option value="none">None</option><option value="hardware">RTS/CTS</option><option value="software">XON/XOFF</option>
      </select></label>
      <label className="field">Line ending<select value={options.LineEnding}
        onChange={event=>set('LineEnding',event.target.value as SerialOptions['LineEnding'])}>
        <option>CR</option><option>LF</option><option>CRLF</option>
      </select></label>
    </div>
    <div className="field-pair">
      <label className="check-row"><input type="checkbox" checked={options.Dtr} onChange={e=>set('Dtr',e.target.checked)}/> DTR</label>
      <label className="check-row"><input type="checkbox" checked={options.Rts} disabled={options.Flow==='hardware'}
        onChange={e=>set('Rts',e.target.checked)}/> RTS</label>
    </div>
    <div className="field-pair">
      <label className="field">Paste delay per character (ms)<input type="number" value={options.CharacterDelay} min={0} max={250}
        onChange={e=>set('CharacterDelay',Number(e.target.value))}/></label>
      <label className="field">Paste delay per line (ms)<input type="number" value={options.LineDelay} min={0} max={5000}
        onChange={e=>set('LineDelay',Number(e.target.value))}/></label>
    </div>
  </>;
}

export function SerialHostFields({options,port,onChange,onPort}:{
  options:SerialOptions;port:string;onChange:(options:SerialOptions)=>void;onPort:(value:string)=>void
}){
  const [ports,setPorts]=useState<SerialPort[]>([]);
  const [presets,setPresets]=useState<SerialPreset[]>([]);
  const [presetId,setPresetId]=useState('');
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  const refresh=async()=>{
    setWorking(true);setError('');
    try{setPorts(await window.shiro.serialPorts());}
    catch(problem){setError(errorText(problem));}
    finally{setWorking(false);}
  };
  useEffect(()=>{
    void refresh();
    void window.shiro.serialPresets().then(setPresets).catch(problem=>setError(errorText(problem)));
  },[]);
  return <>
    <label className="field">Detected serial ports<select value={port} onChange={e=>onPort(e.target.value)}>
      <option value="">{ports.length?'Select a device':'No serial ports detected'}</option>
      {port&&!ports.some(row=>row.path===port)&&<option value={port}>{port}</option>}
      {ports.map(row=><option key={row.path} value={row.path}>{label(row)}</option>)}
    </select></label>
    <div className="serial-port-choice">
      <label className="field">Local serial port<input value={port} placeholder="COM3 or /dev/ttyUSB0"
        onChange={event=>onPort(event.target.value)}/></label>
      <button className="secondary-button" type="button" disabled={working} title="Refresh ports" aria-label="Refresh serial ports"
        onClick={()=>void refresh()}><RefreshCcw size={15}/></button>
    </div>
    {error&&<div className="inline-error" role="alert">{error}</div>}
    <label className="field">Device profile<select value={presetId} onChange={event=>{
      setPresetId(event.target.value);
      const preset=presets.find(row=>row.Id===event.target.value);
      if(preset)onChange({...preset.Serial});
    }}><option value="">Custom parameters</option>
      {presets.map(row=><option key={row.Id} value={row.Id}>{row.Name}</option>)}
    </select></label>
    {presets.find(row=>row.Id===presetId)?.Note&&<p className="info-note">{presets.find(row=>row.Id===presetId)?.Note}</p>}
    <SerialFields options={options} onChange={value=>{setPresetId('');onChange(value);}}/>
  </>;
}
