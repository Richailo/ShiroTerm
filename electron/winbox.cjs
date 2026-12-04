'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const {domainToASCII}=require('node:url');
const {execFile,spawn}=require('node:child_process');
const {promisify}=require('node:util');
const {winBoxPath,workspace}=require('./connection-profiles.cjs');
const exec=promisify(execFile);
const DOWNLOAD='https://mikrotik.com/download/winbox';
const envKeys=['SystemRoot','WINDIR','PATH','PATHEXT','TEMP','TMP','TMPDIR','USERPROFILE','APPDATA','LOCALAPPDATA',
  'PROGRAMDATA','ProgramFiles','HOME','USER','LOGNAME','LANG','LC_ALL','DISPLAY','WAYLAND_DISPLAY','XAUTHORITY',
  'XDG_RUNTIME_DIR','XDG_DATA_HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME','DBUS_SESSION_BUS_ADDRESS'];

function applicationEnvironment(environment=process.env){
  return Object.fromEntries(envKeys.filter(key=>typeof environment[key]==='string').map(key=>[key,environment[key]]));
}
function address(raw,rawPort,defaultPort=8291){
  if(typeof raw!=='string'||raw.length>253||!raw.trim()||/[\s\x00-\x1f\x7f]/.test(raw))
    throw Error('Enter a valid IPv4, IPv6 or DNS address.');
  const candidate=raw.startsWith('[')&&raw.endsWith(']')?raw.slice(1,-1):raw;
  const [ip,zone,...extra]=candidate.split('%');
  let host;
  if(net.isIP(ip)===6&&extra.length===0&&(zone===undefined||/^[a-zA-Z0-9_.-]{1,32}$/.test(zone)))
    host='['+candidate+']';
  else if(net.isIP(raw)===4)host=raw;
  else{
    if(!/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9.])?$/.test(raw))
      throw Error('Enter a valid IPv4, IPv6 or DNS address.');
    host=domainToASCII(raw);
    if(!host||(!net.isIP(host)&&!host.replace(/\.$/,'').split('.').every(label=>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))))
      throw Error('Enter a valid DNS address.');
  }
  const port=rawPort??defaultPort;
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid connection port.');
  return host+(port===defaultPort?'':':'+port);
}
function webFigUrl(host){
  if(!['https','http'].includes(host?.WebFig))throw Error('WebFig is not configured for this device.');
  const endpoint=address(host.Host,host.WebFigPort,host.WebFig==='https'?443:80);
  if(endpoint.includes('%'))throw Error('The system browser cannot open an IPv6 zone identifier in a WebFig URL.');
  return new URL(host.WebFig+'://'+endpoint+'/').href;
}
function candidatePaths(platform,env=process.env,home=os.homedir()){
  if(platform==='win32'){
    const roots=[env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA,env.USERPROFILE&&path.win32.join(env.USERPROFILE,'Downloads'),env.USERPROFILE&&path.win32.join(env.USERPROFILE,'Desktop'),home].filter(Boolean);
    return roots.flatMap(root=>['','MikroTik','MikroTik\\WinBox','Programs\\WinBox','WinBox','WinBox_Windows','WinBox_Windows_arm64'].flatMap(dir=>
      ['WinBox.exe','WinBox64.exe'].map(file=>path.win32.join(root,dir,file))));
  }
  if(platform==='darwin')return ['/Applications/WinBox.app',path.posix.join(home,'Applications','WinBox.app')];
  if(platform==='linux')return ['/usr/local/bin/WinBox','/usr/local/bin/winbox','/usr/bin/winbox','/opt/WinBox/WinBox',
    '/opt/winbox/WinBox',path.posix.join(home,'.local','bin','WinBox'),path.posix.join(home,'.local','bin','winbox')];
  return [];
}
async function validateExecutable(input,platform=process.platform){
  let file=winBoxPath(input,platform);
  const format=platform==='win32'?path.win32:path.posix;
  if(!file)throw Error('Select the official MikroTik WinBox application.');
  if(platform==='darwin'&&/\/WinBox\.app\/?$/i.test(file))file=format.join(file,'Contents','MacOS','WinBox');
  if(!(platform==='win32'?/^winbox(?:64)?\.exe$/i:/^winbox(?:[-_.][a-z0-9.-]+\.appimage)?$/i).test(format.basename(file)))
    throw Error('Choose the official WinBox executable or the WinBox.app bundle.');
  const stat=await fs.stat(file).catch(()=>null);
  if(!stat?.isFile())throw Error('The selected WinBox executable does not exist.');
  if(platform!=='win32')await fs.access(file,fs.constants.X_OK).catch(()=>{
    throw Error('The selected WinBox file is not executable.');
  });
  const handle=await fs.open(file,'r');
  try{
    const header=Buffer.alloc(4);
    await handle.read(header,0,4,0);
    const valid=platform==='win32'?header.subarray(0,2).toString()==='MZ':
      platform==='linux'?header.toString('hex')==='7f454c46':
        ['feedface','feedfacf','cefaedfe','cffaedfe','cafebabe','bebafeca','cafebabf','bfbafeca'].includes(header.toString('hex'));
    if(!valid)throw Error('The chosen file is not a native WinBox application for this platform.');
  }finally{await handle.close();}
  return file;
}
async function windowsVersion(file,run){
  const command="(Get-Item -LiteralPath $env:SHIRO_WINBOX_PROBE).VersionInfo | Select-Object ProductName,FileDescription,ProductVersion,FileVersion | ConvertTo-Json -Compress";
  const executable=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const {stdout}=await run(executable,['-NoProfile','-NonInteractive','-Command',command],
    {env:{...applicationEnvironment(),SHIRO_WINBOX_PROBE:file},timeout:3500,maxBuffer:16384,windowsHide:true});
  const metadata=JSON.parse(stdout);
  if(!/winbox/i.test([metadata.ProductName,metadata.FileDescription].join(' ')))return '';
  return [metadata.ProductVersion,metadata.FileVersion].map(value=>typeof value==='string'?
    value.match(/\b\d+\.\d+(?:\.\d+){0,2}\b/)?.[0]:'').find(Boolean)||'';
}
async function capabilities(file,{platform=process.platform,run=exec}={}){
  let version='';
  if(platform==='win32'){
    try{version=await windowsVersion(file,run);}catch{}
    if(version.startsWith('3.'))return {version,arguments:true,workspace:true};
    if(!version.startsWith('4.'))return {version,arguments:false,workspace:false};
  }
  const probeOptions={env:applicationEnvironment(),timeout:3000,maxBuffer:65536,windowsHide:true,
    cwd:path.dirname(file),encoding:'utf8'};
  try{
    const result=await run(file,['--version'],probeOptions);
    const reported=(result.stdout+' '+result.stderr).match(/\bwinbox(?:\s+version)?\s+v?(\d+\.\d+(?:\.\d+){0,2})/i);
    if(reported)version=reported[1];
  }catch{}
  let help='';
  try{
    const result=await run(file,['--help'],probeOptions);
    help=result.stdout+'\n'+result.stderr;
  }catch(error){help=String(error.stdout||'')+'\n'+String(error.stderr||'');}
  const usage=help.split(/\r?\n/).find(line=>/^usage:/i.test(line.trim()))||'';
  const positional=/\bconnect-to\b.*\busername\b/i.test(usage);
  return {version,arguments:positional,workspace:positional&&/\bpassword\b.*\bworkspace\b/i.test(usage)};
}
async function windowsDiscovery(run=exec,environment=process.env){
  // Resolve only actual WinBox shortcuts and App Paths; never execute a shortcut or its arguments.
  const script=String.raw`
$ErrorActionPreference='SilentlyContinue'
$paths=@()
$roots=@(
  (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
  (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'),
  [Environment]::GetFolderPath('Desktop'),
  (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')
)
$ws=New-Object -ComObject WScript.Shell
foreach($root in $roots){
  if($root -and (Test-Path -LiteralPath $root)){
    foreach($link in (Get-ChildItem -LiteralPath $root -Filter '*winbox*.lnk' -File -Recurse | Select-Object -First 100)){
      $target=$ws.CreateShortcut($link.FullName).TargetPath
      if($target -match '(?i)\\winbox(?:64)?\.exe
  if(override||settings.WinBoxPath){
    const executable=await validateExecutable(override||settings.WinBoxPath,platform);
    return {executable,...await inspect(executable,{platform}),download:DOWNLOAD};
  }
  if(settings.WinBoxAuto){
    const extra=platform==='win32'?await discover():[];
    for(const candidate of [...new Set([...extra,...candidatePaths(platform)])]){
      const executable=await validateExecutable(candidate,platform).catch(()=>null);
      if(executable)return {executable,...await inspect(executable,{platform}),download:DOWNLOAD};
    }
  }
  return {executable:'',version:'',arguments:false,workspace:false,download:DOWNLOAD};
}
function launchArguments(profile,credential,settings,support){
  const target=address(profile.Host,profile.Port??settings.WinBoxPort);
  const username=String(profile.User||credential?.User||'').trim();
  if(username.length>128||/^[+-]|[\x00-\x1f\x7f]/.test(username))throw Error('Invalid WinBox username.');
  const selectedWorkspace=workspace(profile.WinBoxWorkspace||settings.WinBoxWorkspace);
  const args=support.arguments?[target,...(username||selectedWorkspace&&support.workspace?[username]:[])]:[];
  if(support.workspace&&selectedWorkspace)args.push('',selectedWorkspace);
  return {target,username,workspaceApplied:!!(support.arguments&&support.workspace&&selectedWorkspace),args};
}
async function launch(candidate,description={args:[],target:'',username:''},{run=spawn}={}){
  if(!candidate.executable)throw Error('MikroTik WinBox is not installed. Configure its path in Connections settings.');
  return new Promise((resolve,reject)=>{
    const child=run(candidate.executable,description.args,{cwd:path.dirname(candidate.executable),
      shell:false,detached:true,stdio:'ignore',env:applicationEnvironment()});
    child.once('error',()=>reject(Error('Could not launch the selected WinBox application.')));
    child.once('spawn',()=>{
      child.unref();
      resolve({launched:true,pid:child.pid,target:description.target,username:description.username,
        prefilled:description.args.length>0,workspaceApplied:!!description.workspaceApplied,version:candidate.version});
    });
  });
}
module.exports={DOWNLOAD,address,webFigUrl,candidatePaths,windowsDiscovery,validateExecutable,capabilities,detect,launchArguments,launch};
){$paths+=$target}
    }
  }
}
foreach($hive in @('HKCU:','HKLM:')){
  foreach($name in @('WinBox.exe','WinBox64.exe')){
    $key=Join-Path $hive ('Software\Microsoft\Windows\CurrentVersion\App Paths\'+$name)
    if(Test-Path -LiteralPath $key){$paths+=(Get-Item -LiteralPath $key).GetValue('')}
  }
}
foreach($name in @('WinBox.exe','WinBox64.exe')){
  $cmd=Get-Command $name -CommandType Application -ErrorAction SilentlyContinue
  if($cmd){$paths+=$cmd.Source}
}
ConvertTo-Json -InputObject @($paths | Where-Object {$_} | Select-Object -Unique) -Compress
`;
  try{
    const exe=path.win32.join(environment.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout}=await run(exe,['-NoProfile','-NonInteractive','-Command',script],
      {env:applicationEnvironment(environment),timeout:5000,maxBuffer:65536,windowsHide:true});
    const result=JSON.parse(stdout);
    return Array.isArray(result)?result.filter(p=>typeof p==='string'&&path.win32.isAbsolute(p)).slice(0,100):[];
  }catch{return [];}
}
async function detect(settings,{override='',platform=process.platform,inspect=capabilities,discover=windowsDiscovery}={}){
  if(override||settings.WinBoxPath){
    const executable=await validateExecutable(override||settings.WinBoxPath,platform);
    return {executable,...await inspect(executable,{platform}),download:DOWNLOAD};
  }
  if(settings.WinBoxAuto){
    for(const candidate of candidatePaths(platform)){
      const executable=await validateExecutable(candidate,platform).catch(()=>null);
      if(executable)return {executable,...await inspect(executable,{platform}),download:DOWNLOAD};
    }
  }
  return {executable:'',version:'',arguments:false,workspace:false,download:DOWNLOAD};
}
function launchArguments(profile,credential,settings,support){
  const target=address(profile.Host,profile.Port??settings.WinBoxPort);
  const username=String(profile.User||credential?.User||'').trim();
  if(username.length>128||/^[+-]|[\x00-\x1f\x7f]/.test(username))throw Error('Invalid WinBox username.');
  const selectedWorkspace=workspace(profile.WinBoxWorkspace||settings.WinBoxWorkspace);
  const args=support.arguments?[target,...(username||selectedWorkspace&&support.workspace?[username]:[])]:[];
  if(support.workspace&&selectedWorkspace)args.push('',selectedWorkspace);
  return {target,username,workspaceApplied:!!(support.arguments&&support.workspace&&selectedWorkspace),args};
}
async function launch(candidate,description={args:[],target:'',username:''},{run=spawn}={}){
  if(!candidate.executable)throw Error('MikroTik WinBox is not installed. Configure its path in Connections settings.');
  return new Promise((resolve,reject)=>{
    const child=run(candidate.executable,description.args,{cwd:path.dirname(candidate.executable),
      shell:false,detached:true,stdio:'ignore',env:applicationEnvironment()});
    child.once('error',()=>reject(Error('Could not launch the selected WinBox application.')));
    child.once('spawn',()=>{
      child.unref();
      resolve({launched:true,pid:child.pid,target:description.target,username:description.username,
        prefilled:description.args.length>0,workspaceApplied:!!description.workspaceApplied,version:candidate.version});
    });
  });
}
module.exports={DOWNLOAD,address,webFigUrl,candidatePaths,validateExecutable,capabilities,detect,launchArguments,launch};
