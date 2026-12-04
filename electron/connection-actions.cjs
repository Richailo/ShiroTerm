'use strict';
const {serialPath,winBoxPath}=require('./connection-profiles.cjs');
const winbox=require('./winbox.cjs');
const {secureAutoFill}=require('./winbox-autofill.cjs');

function registerConnectionActions({ipcMain,dialog,shell,clipboard,store,getWindow,getSerial,externalStarted}){
  ipcMain.handle('connections:settings',()=>store.connectionSettings());
  ipcMain.handle('connections:save-settings',(_event,settings)=>store.saveConnectionSettings(settings));
  ipcMain.handle('serial:presets',()=>store.connectionPresets());
  ipcMain.handle('serial:save-preset',(_event,preset,expected)=>store.saveConnectionPreset(preset,expected));
  ipcMain.handle('serial:remove-preset',(_event,id,expected)=>store.removeConnectionPreset(id,expected));
  ipcMain.handle('serial:ports',()=>getSerial().findPorts());
  ipcMain.handle('serial:connect',(_event,input)=>getSerial().connect(input));
  ipcMain.handle('serial:break',(_event,id)=>getSerial().sendBreak(id));
  ipcMain.handle('serial:record',async(_event,id,enable)=>{
    const serial=getSerial();
    if(enable!==true){serial.stopRecording(id);return false;}
    const session=serial.sessions.get(id);
    if(!session?.ready)throw Error('Open an active serial console to record it.');
    const confirmed=await dialog.showMessageBox(getWindow(),{type:'warning',title:'Record serial console',
      message:'Save incoming serial output to a local file?',
      detail:'The output may contain configuration, device identifiers or secrets echoed by the device.',
      buttons:['Cancel','Choose file'],defaultId:0,cancelId:0});
    if(confirmed.response!==1)return false;
    const result=await dialog.showSaveDialog(getWindow(),{title:'Record serial console',
      defaultPath:'shiroterm-serial.log',filters:[{name:'Terminal log',extensions:['log','txt']}]});
    if(result.canceled||!result.filePath)return false;
    if(serial.sessions.get(id)!==session)throw Error('The active serial session changed.');
    try{return await serial.recordTo(id,result.filePath);}
    catch(error){
      if(error.code==='EEXIST')throw Error('Choose a new log filename to preserve the existing file.');
      throw error;
    }
  });
  ipcMain.handle('winbox:pick',async()=>{
    const windows=process.platform==='win32';
    const result=await dialog.showOpenDialog(getWindow(),{title:'Select the official MikroTik WinBox application',
      properties:process.platform==='darwin'?['openFile','openDirectory']:['openFile'],
      ...(windows?{filters:[{name:'WinBox',extensions:['exe']}]}:{})});
    if(result.canceled)return '';
    const file=winBoxPath(result.filePaths[0]);
    await winbox.validateExecutable(file);
    return file;
  });
  ipcMain.handle('winbox:detect',(_event,override)=>winbox.detect(store.connectionSettings(),{
    override:typeof override==='string'?override:''
  }));
  ipcMain.handle('winbox:download',()=>shell.openExternal(winbox.DOWNLOAD));
  ipcMain.handle('winbox:test',async(_event,override)=>{
    const candidate=await winbox.detect(store.connectionSettings(),{override:typeof override==='string'?override:''});
    const result=await winbox.launch(candidate);
    externalStarted();
    return result;
  });
  ipcMain.handle('winbox:launch',async(_event,id)=>{
    const host=store.config.Sessions.find(row=>row.Id===id&&row.Protocol==='WINBOX');
    if(!host)throw Error('WinBox host was not found.');
    const vault=store.activeVaultId;
    const settings=store.connectionSettings();
    const candidate=await winbox.detect(settings,{override:host.WinBoxPath});
    if(!candidate.executable)return {launched:false,download:winbox.DOWNLOAD};
    if(store.activeVaultId!==vault||store.config.Sessions.find(row=>row.Id===id)!==host)throw Error('The WinBox profile changed. Retry from the current host.');
    const credential=store.config.Credentials.find(row=>row.Id===host.CredentialId);
    const auto=process.platform==='win32'&&settings.WinBoxSecureAutoFill===true;
    if(auto&&!await winbox.verifyWindowsPublisher(candidate.executable))
      throw Error('Secure AutoFill requires a verified MikroTik signature.');
    if(store.activeVaultId!==vault||store.config.Sessions.find(row=>row.Id===id)!==host||
       store.config.Credentials.find(row=>row.Id===host.CredentialId)!==credential)
      throw Error('The WinBox profile changed. Retry from the current host.');
    const description=winbox.launchArguments(host,credential,settings,candidate);
    const startedAt=Date.now();
    const result=await winbox.launch(candidate,description);
    externalStarted();
    if(auto){
      result.autoFill=await secureAutoFill(candidate,result,{startedAt,verifyPublisher:winbox.verifyWindowsPublisher,
        verifiedBeforeLaunch:true,onReason:reason=>{result.autoFillReason=reason;},
        passwordForHost:()=>{
          if(store.activeVaultId!==vault||store.config.Sessions.find(row=>row.Id===id)!==host||
             store.config.Credentials.find(row=>row.Id===host.CredentialId)!==credential)
            throw Error('The vault or connection identity changed.');
          return store.passwordForHost(host);
        }});
    }
    return result;
  });
  ipcMain.handle('winbox:copy-password',(_event,id)=>{
    const host=store.config.Sessions.find(row=>row.Id===id&&row.Protocol==='WINBOX');
    if(!host)throw Error('WinBox host was not found.');
    const password=store.passwordForHost(host);
    if(!password)throw Error('No saved password for this WinBox host.');
    clipboard.writeText(password);
    // Clear only our clipboard entry. Passwords never enter the renderer, argv or logs.
    const timer=setTimeout(()=>{try{if(clipboard.readText()===password)clipboard.clear();}catch{}},30000);
    timer.unref?.();
    return true;
  });
  ipcMain.handle('winbox:save-password',(_event,id,password,expectedVersion,expectedHost)=>store.saveWinBoxPassword(id,password,expectedVersion,expectedHost));
  ipcMain.handle('winbox:forget-password',(_event,id,expectedVersion)=>{
    if(!store.config.Sessions.some(row=>row.Id===id&&row.Protocol==='WINBOX'))throw Error('WinBox host was not found.');
    store.saveWinBoxPassword(id,'',expectedVersion);
    if(store.readPassword(id))store.savePassword(id,'');return true;
  });
  ipcMain.handle('winbox:webfig',(_event,id)=>{
    const host=store.config.Sessions.find(row=>row.Id===id);
    return shell.openExternal(winbox.webFigUrl(host));
  });
}
async function saveHostWithPort(store,serial,input,expected){
  if(input?.Protocol!=='SERIAL')return store.saveHost(input,expected);
  const SerialPort=serialPath(input.SerialPort);
  const vault=store.activeVaultId;
  const previous=store.config.Sessions.find(item=>item.Id===input.Id);
  const ports=SerialPort?await serial.findPorts().catch(()=>[]):[];
  if(store.activeVaultId!==vault||store.config.Sessions.find(item=>item.Id===input.Id)!==previous)
    throw Error('The host or active vault changed. Retry from the current host.');
  const found=ports.find(port=>port.path===SerialPort);
  const same=previous?.SerialPort===SerialPort?previous.SerialIdentity:'';
  return store.saveHost({...input,SerialPort,SerialIdentity:found?.identity||same||''},expected);
}
module.exports={registerConnectionActions,saveHostWithPort};
