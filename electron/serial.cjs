'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFile,spawn}=require('node:child_process');
const {promisify}=require('node:util');
const {createInterface}=require('node:readline');
const {StringDecoder}=require('node:string_decoder');
const {EventEmitter}=require('node:events');
const {setTimeout:pause}=require('node:timers/promises');
const {serialOptions,serialPath}=require('./connection-profiles.cjs');
const exec=promisify(execFile);
const failure={
  denied:'The serial port is busy or access is denied. Close other terminal apps and check device permissions.',
  missing:'The serial port is unavailable. Reconnect its adapter and refresh the port list.',
  settings:'The serial driver rejected the selected parameters.',
  device:'The serial device did not respond. Check the port and its driver.',
  disconnected:'The serial adapter was disconnected.',
  timeout:'Serial write timed out. Check the cable and flow-control settings.'
};

function helperPath({packaged=false,resources=process.resourcesPath,platform=process.platform,arch=process.arch}={}){
  const file=platform==='win32'?'shiroterm-serial.exe':'shiroterm-serial';
  return packaged?path.join(resources,file):path.join(__dirname,'..','native','bin',platform+'-'+arch,file);
}
async function linuxPorts(){
  const names=(await fs.readdir('/dev')).filter(name=>/^tty(?:USB|ACM|S|AMA|THS|XRUSB|AP|GS)[0-9]+$|^rfcomm[0-9]+$/.test(name));
  const aliases=new Map();
  for(const name of await fs.readdir('/dev/serial/by-id').catch(()=>[])){
    const alias='/dev/serial/by-id/'+name;
    const target=await fs.realpath(alias).catch(()=>null);
    if(target)aliases.set(target,alias);
  }
  const read=(dir,file)=>fs.readFile(path.join(dir,file),'utf8').then(value=>value.trim().slice(0,200)).catch(()=>'');
  return Promise.all(names.map(async name=>{
    const dev='/dev/'+name;
    let node=await fs.realpath('/sys/class/tty/'+name+'/device').catch(()=>'');
    let label='',vendor='',vid='',pid='';
    for(let depth=0;node.startsWith('/sys/devices/')&&depth<10;depth++,node=path.dirname(node)){
      [vid,pid]=await Promise.all([read(node,'idVendor'),read(node,'idProduct')]);
      if(vid&&pid){[label,vendor]=await Promise.all([read(node,'product'),read(node,'manufacturer')]);break;}
    }
    return {path:dev,name:label||name,manufacturer:vendor,vendorId:vid,productId:pid,identity:aliases.get(dev)||''};
  }));
}
function parsePortList(stdout,platform){
  const encoding=platform==='win32'?'base64':'hex';
  return stdout.split(/\r?\n/).flatMap(line=>{
    const fields=line.split('\t');
    if(fields.length!==6)return [];
    try{
      const [device,name,manufacturer,vendorId,productId,identity]=fields.map(value=>
        Buffer.from(value,encoding).toString('utf8').replace(/[\x00-\x1f\x7f]/g,'').slice(0,512));
      const port=serialPath(device,platform);
      return port?[{path:port,name:name||port,manufacturer,vendorId,productId,identity}]:[];
    }catch{return [];}
  });
}
async function listPorts({helper=helperPath(),platform=process.platform,run=exec}={}){
  let ports;
  if(platform==='linux')ports=await linuxPorts();
  else{
    const result=await run(helper,['list'],{timeout:8000,windowsHide:true,maxBuffer:1024*1024})
      .catch(()=>{throw Error('Could not enumerate serial ports through the native helper.');});
    ports=parsePortList(result.stdout,platform);
  }
  return ports.sort((a,b)=>a.path.localeCompare(b.path,undefined,{numeric:true}));
}
function makeTransport(helper,device,settings,run=spawn){
  const child=run(helper,['open',device,String(settings.BaudRate),String(settings.DataBits),
    String(settings.StopBits),settings.Parity,settings.Flow,settings.Dtr?'on':'off',settings.Rts?'on':'off'],
  {windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']});
  const wire=new EventEmitter();
  let pending=null,complete,fail,reason='',closing=false;
  const ready=new Promise((resolve,reject)=>{complete=resolve;fail=reject;});
  const timeout=setTimeout(()=>{reason='Serial port initialization timed out.';child.kill();},9000);
  timeout.unref?.();
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  lines.on('line',line=>{
    if(line==='R'){clearTimeout(timeout);complete();return;}
    if(line==='A'){if(pending){clearTimeout(pending.timer);pending.resolve();pending=null;}return;}
    if(line[0]==='D'&&line.length<=8193&&/^(?:[0-9a-f]{2})+$/i.test(line.slice(1))){
      wire.emit('data',Buffer.from(line.slice(1),'hex'));return;
    }
    if(line.startsWith('E '))reason=failure[line.slice(2)]||failure.device;
  });
  child.stdin.on('error',()=>{});
  child.once('error',()=>{reason='The native serial helper could not start.';fail(Error(reason));});
  child.once('close',code=>{
    clearTimeout(timeout);
    lines.close();
    const error=Error(reason||(code===0&&closing?'Serial session is closed.':failure.disconnected));
    fail(error);
    if(pending){clearTimeout(pending.timer);pending.reject(error);}
    pending=null;
    wire.emit('close',error.message);
  });
  wire.ready=ready;
  wire.command=data=>{
    if(closing||pending||!child.stdin.writable)return Promise.reject(Error('Serial port is not ready.'));
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{reason=failure.timeout;child.kill();},9000);
      timer.unref?.();
      pending={resolve,reject,timer};
      child.stdin.write(data+'\n',error=>{
        if(error&&pending){clearTimeout(timer);pending=null;reject(Error('Could not write to the serial port.'));}
      });
    });
  };
  wire.close=()=>{
    closing=true;
    if(child.stdin.writable)child.stdin.end('Q\n');
    const timer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();},1500);
    timer.unref?.();
  };
  return wire;
}
function normalizeLines(input,ending){
  const newline=ending==='CR'?'\r':ending==='LF'?'\n':'\r\n';
  return input.replace(/\r\n|\r|\n/g,newline);
}

class SerialConnections {
  constructor(win,store,activity,{helper=helperPath(),findPorts,open,retryMs=1800}={}){
    Object.assign(this,{win,store,activity,retryMs});
    this.findPorts=findPorts||(()=>listPorts({helper}));
    this.open=open||((device,settings)=>makeTransport(helper,device,settings));
    this.sessions=new Map();
  }
  emit(record,type,event){
    const data={sessionId:record.id,...event};
    if(type==='status'||type==='error')this.activity?.record({type,...data},record.profile.Name);
    if(!this.win.isDestroyed())this.win.webContents.send('ssh:event',{type,...data});
  }
  async connect({id,sessionId}={}){
    const profile=this.store.config.Sessions.find(row=>row.Id===id&&row.Protocol==='SERIAL');
    if(!profile)throw Error('Serial profile was not found.');
    if(typeof sessionId!=='string'||!/^[a-f0-9-]{36}$/i.test(sessionId)||this.sessions.has(sessionId))
      throw Error('Invalid or duplicate serial session.');
    const savedPort=serialPath(profile.SerialPort);
    if(!savedPort)throw Error('Choose a local serial port in this host’s settings.');
    const options=serialOptions(profile.Serial);
    if(process.platform!=='win32'&&options.StopBits===1.5)
      throw Error('The local POSIX serial driver supports 1 or 2 stop bits.');
    const record={id:sessionId,profile,savedPort,options,ready:false,abort:new AbortController(),
      tail:Promise.resolve(),decoder:new StringDecoder('utf8'),transport:null,identity:''};
    this.sessions.set(sessionId,record);
    this.emit(record,'status',{status:'connecting'});
    try{
      const available=await this.findPorts().catch(()=>[]);
      const selected=available.find(port=>port.path===savedPort);
      const matched=profile.SerialIdentity?available.filter(port=>port.identity===profile.SerialIdentity):[];
      if(profile.SerialIdentity&&matched.length!==1)
        throw Error('The saved USB adapter could not be uniquely identified. Select its port again.');
      const port=matched[0]||selected;
      if(port?.identity&&available.filter(item=>item.identity===port.identity).length===1)record.identity=port.identity;
      if(this.sessions.get(sessionId)!==record)throw Error('Serial session was closed.');
      await this.start(record,port?.path||savedPort);
      return {sessionId};
    }catch(error){
      this.disconnect(sessionId);
      throw error;
    }
  }
  async start(record,device){
    if(device.startsWith('/dev/serial/by-id/')){
      device=serialPath(await fs.realpath(device));
      if(this.sessions.get(record.id)!==record)throw Error('Serial session was closed.');
    }
    if([...this.sessions.values()].some(other=>other!==record&&other.device===device&&other.transport))
      throw Error(failure.denied);
    const transport=this.open(device,record.options);
    record.abort=new AbortController();
    record.decoder=new StringDecoder('utf8');
    record.device=device;
    record.transport=transport;
    transport.on('data',bytes=>{
      if(this.sessions.get(record.id)!==record||record.transport!==transport)return;
      if(record.log){
        if(record.log.writableLength>1024*1024)this.stopRecording(record.id);
        else record.log.write(bytes);
      }
      const chunk=record.decoder.write(bytes);
      if(chunk)this.emit(record,'data',{data:chunk});
    });
    transport.once('close',message=>{
      if(this.sessions.get(record.id)!==record||record.transport!==transport)return;
      record.transport=null;record.abort.abort();
      const tail=record.decoder.end();
      if(tail)this.emit(record,'data',{data:tail});
      const wasReady=record.ready;
      record.ready=false;
      if(wasReady)this.emit(record,'error',{message});
      if(wasReady&&record.identity&&record.profile.AutoReconnect){
        this.emit(record,'status',{status:'serial-wait'});
        this.retry(record);
      }else if(wasReady)this.disconnect(record.id);
    });
    await transport.ready;
    if(this.sessions.get(record.id)!==record||record.transport!==transport)throw Error('Serial port closed during startup.');
    record.ready=true;
    this.emit(record,'status',{status:'shell-ready'});
  }
  retry(record){
    record.timer=setTimeout(async()=>{
      if(this.sessions.get(record.id)!==record)return;
      try{
        const ports=(await this.findPorts()).filter(port=>port.identity===record.identity);
        if(this.sessions.get(record.id)!==record)return;
        if(ports.length===1){await this.start(record,ports[0].path);return;}
      }catch{}
      if(this.sessions.get(record.id)===record)this.retry(record);
    },this.retryMs);
    record.timer.unref?.();
  }
  enqueue(id,task){
    const record=this.sessions.get(id);
    if(!record?.ready)return Promise.reject(Error('The serial console is not connected.'));
    const {transport,abort}=record;
    const done=record.tail.then(async()=>{
      if(abort.signal.aborted||record.transport!==transport)throw Error('The serial console is not connected.');
      return task(record,transport,abort.signal);
    });
    record.tail=done.catch(()=>{});
    return done;
  }
  write(id,input,paste=false){
    if(typeof input!=='string'||input.length>65536)throw Error('Invalid serial terminal input.');
    return this.enqueue(id,async(record,transport,signal)=>{
      const {LineEnding,CharacterDelay,LineDelay}=record.options;
      const text=normalizeLines(input,LineEnding);
      const send=bytes=>transport.command('W'+bytes.toString('hex'));
      if(paste&&(CharacterDelay||LineDelay)){
        for(const part of text.match(/[^\r\n]+|\r\n|[\r\n]/g)||[]){
          if(CharacterDelay){
            for(const char of part){
              await send(Buffer.from(char));
              await pause(CharacterDelay,undefined,{signal});
            }
          }else{
            const bytes=Buffer.from(part);
            for(let offset=0;offset<bytes.length;offset+=8192)await send(bytes.subarray(offset,offset+8192));
          }
          if(LineDelay&&/^[\r\n]/.test(part))await pause(LineDelay,undefined,{signal});
        }
      }else{
        const bytes=Buffer.from(text);
        for(let offset=0;offset<bytes.length;offset+=8192)await send(bytes.subarray(offset,offset+8192));
      }
    });
  }
  sendBreak(id){return this.enqueue(id,(_record,transport)=>transport.command('B'));}
  async recordTo(id,filename){
    const record=this.sessions.get(id);
    if(!record?.ready||record.log)throw Error('Open an active serial console to begin recording.');
    const file=await fs.open(filename,'wx',0o600);
    if(this.sessions.get(id)!==record||!record.ready||record.log){
      await file.close();throw Error('The serial session changed.');
    }
    const log=file.createWriteStream();
    record.log=log;
    log.on('error',()=>{
      if(record.log===log){record.log=null;this.emit(record,'error',{message:'Serial recording could not be written.'});}
    });
    return true;
  }
  stopRecording(id){
    const record=this.sessions.get(id);
    if(!record?.log)return false;
    const {log}=record;
    record.log=null;
    log.end();
    return true;
  }
  disconnect(id){
    const record=this.sessions.get(id);
    if(!record)return false;
    this.stopRecording(id);
    this.sessions.delete(id);
    clearTimeout(record.timer);
    record.abort.abort();
    record.transport?.close();
    this.emit(record,'status',{status:'closed'});
    return true;
  }
  closeAll(){for(const id of this.sessions.keys())this.disconnect(id);}
}

module.exports={SerialConnections,helperPath,listPorts,parsePortList,normalizeLines};
