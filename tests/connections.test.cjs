'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {once,EventEmitter}=require('node:events');
const {randomUUID}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {setTimeout:pause}=require('node:timers/promises');
const {buildSerial}=require('../tools/build-native.cjs');
const {normalizeHost,Store}=require('../electron/storage.cjs');
const {serialOptions,serialPath,BUILTIN_PRESETS}=require('../electron/connection-profiles.cjs');
const {SerialConnections,listPorts,parsePortList}=require('../electron/serial.cjs');
const winbox=require('../electron/winbox.cjs');
const {SyncClient}=require('../electron/sync.cjs');
const {Database}=require('../server/lib/database.cjs');

const execute=promisify(execFile);
const windows=process.platform==='win32';
const mac=process.platform==='darwin';
const ports=windows?['COM7','COM8','COM9']:mac?['/dev/cu.a','/dev/cu.b','/dev/cu.c']:
  ['/dev/ttyUSB0','/dev/ttyUSB1','/dev/ttyUSB2'];
const winPaths=windows?['C:\\Tools\\WinBox.exe','D:\\Apps\\WinBox64.exe']:['/opt/WinBox/WinBox','/home/user/WinBox'];

async function root(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shiro-connections-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}
test('serial settings validate device paths, custom rates and model-specific presets',()=>{
  assert.equal(serialOptions().BaudRate,9600);
  assert.equal(serialOptions({BaudRate:123456}).BaudRate,123456);
  for(const settings of [{BaudRate:0},{DataBits:9},{StopBits:1.75},{Flow:'raw'},{LineDelay:-1}])
    assert.throws(()=>serialOptions(settings),/Invalid serial|Invalid baud|Invalid line/i);
  assert.throws(()=>serialPath('COM3 && start','win32'),/valid local/);
  assert.throws(()=>serialPath('/dev/serial/by-id/../../sda','linux'),/valid local/);
  assert.equal(serialPath('com12','win32'),'COM12');
  assert.equal(BUILTIN_PRESETS.find(row=>row.Id==='mikrotik').Serial.BaudRate,115200);
  assert.equal(BUILTIN_PRESETS.find(row=>row.Id==='aruba-cx').Serial.BaudRate,115200);
  assert.equal(BUILTIN_PRESETS.find(row=>row.Id==='aruba').Serial.BaudRate,9600);
  assert.equal(normalizeHost({Host:'node.test',Protocol:'WINBOX'}).Port,8291);
  assert.equal(normalizeHost({Name:'COM Console',Protocol:'SERIAL'}).Host,'');
});
test('native inventory enumerates present ports and transmits hardware metadata',async()=>{
  const packet=['COM7','USB UART','Vendor','0403','6001','stable-adapter']
    .map(text=>Buffer.from(text).toString('base64')).join('\t');
  assert.deepEqual(parsePortList(packet+'\r\nmalformed','win32'),[
    {path:'COM7',name:'USB UART',manufacturer:'Vendor',vendorId:'0403',productId:'6001',identity:'stable-adapter'}
  ]);
  const helper=buildSerial();
  const found=await listPorts({helper});
  assert.ok(Array.isArray(found));
  assert.ok(found.every(device=>!!serialPath(device.path)));
  if(windows){
    const absent=['COM50001','COM50002','COM50003'].find(port=>!found.some(row=>row.path===port));
    assert.ok(absent);
    await assert.rejects(execute(helper,['open',absent,'9600','8','1','none','none','off','off'],{windowsHide:true}),
      error=>error.code===2&&/^E (?:denied|device)/m.test(error.stdout));
  }
});
test('native serial helper transmits over a POSIX virtual port and releases it after unplugging',
{skip:windows?'POSIX pseudo-terminals require Linux or macOS':false,timeout:20000},async()=>{
  await execute('python3',[path.join(__dirname,'serial-pty.py'),buildSerial()],{timeout:16000});
});
test('two consoles serialize input, preserve Unicode, send BREAK and reattach by adapter identity',async t=>{
  const directory=await root(t);
  const id=randomUUID(),other=randomUUID(), events=[];
  const configs=[
    normalizeHost({Id:'main',Name:'A',Protocol:'SERIAL',SerialPort:ports[0],AutoReconnect:true,
      Serial:{LineEnding:'CRLF',LineDelay:1}}),
    normalizeHost({Id:'other',Name:'B',Protocol:'SERIAL',SerialPort:ports[1]})
  ];
  const enumerate=(first)=>[first&&{path:first,identity:'adapter-a'},{path:ports[1],identity:'adapter-b'}].filter(Boolean);
  let attached=enumerate(ports[0]);
  const wireByPath=new Map();
  const win={isDestroyed:()=>false,webContents:{send(_channel,event){events.push(event);}}};
  const serial=new SerialConnections(win,{config:{Sessions:configs}},{record(event){assert.notEqual(event.type,'data');}},
    {findPorts:async()=>attached,retryMs:12,open(device){
      const wire=new EventEmitter();
      wire.ready=Promise.resolve();
      wire.sent=[];
      wire.command=async value=>{wire.sent.push(value);};
      wire.close=()=>{wire.closed=true;wire.emit('close','closed');};
      wireByPath.set(device,wire);return wire;
    }});
  t.after(()=>serial.closeAll());
  await Promise.all([serial.connect({id:'main',sessionId:id}),serial.connect({id:'other',sessionId:other})]);
  const main=wireByPath.get(ports[0]);
  const second=wireByPath.get(ports[1]);
  await Promise.all([serial.write(id,'ą\n🚆',true),serial.sendBreak(id),serial.write(other,'\x03\x1a')]);
  assert.deepEqual(main.sent,[
    'W'+Buffer.from('ą').toString('hex'),'W0d0a','W'+Buffer.from('🚆').toString('hex'),'B'
  ]);
  assert.deepEqual(second.sent,['W031a']);
  const log=path.join(directory,'record.log');
  await serial.recordTo(id,log);
  const recording=serial.sessions.get(id).log;
  const bytes=Buffer.from('Zażółć 🚆');
  main.emit('data',bytes.subarray(0,-2));main.emit('data',bytes.subarray(-2));
  assert.equal(events.filter(event=>event.sessionId===id&&event.type==='data').map(event=>event.data).join(''),'Zażółć 🚆');
  const closed=once(recording,'close');
  serial.stopRecording(id);
  await closed;
  assert.deepEqual(await fs.readFile(log),bytes);
  attached=enumerate(null);
  main.emit('close','Unplugged');
  await assert.rejects(serial.write(id,'not replayed'),/not connected/);
  assert.ok(events.some(event=>event.sessionId===id&&event.status==='serial-wait'));
  attached=enumerate(ports[2]);
  for(let i=0;i<30&&!wireByPath.has(ports[2]);i++)await pause(15);
  await serial.write(id,'new');
  assert.deepEqual(wireByPath.get(ports[2]).sent,['W6e6577']);
  serial.closeAll();
  assert.ok(second.closed&&wireByPath.get(ports[2]).closed);
  assert.equal(serial.sessions.size,0);
});
test('WinBox version determines CLI arguments and never passes Keychain credentials as secrets',async t=>{
  const directory=await root(t);
  const fake=path.join(directory,windows?'WinBox.exe':'WinBox');
  await assert.rejects(winbox.validateExecutable(fake),/does not exist/);
  await fs.writeFile(fake,'not a real executable',{mode:0o700});
  await assert.rejects(winbox.validateExecutable(fake),/not a native/);
  assert.equal((await winbox.detect({WinBoxAuto:false})).executable,'');
  const v3=await winbox.capabilities('C:\\WinBox.exe',{platform:'win32',run:async()=>({
    stdout:JSON.stringify({ProductName:'MikroTik WinBox',FileVersion:'3.43'})
  })});
  const v4=await winbox.capabilities('/opt/WinBox',{platform:'linux',run:async(_file,args)=>({
    stdout:args[0]==='--version'?'WinBox 4.3':'Usage: WinBox [options] connect-to username password workspace'
  })});
  assert.deepEqual(v3,{version:'3.43',arguments:true,workspace:true});
  assert.deepEqual(v4,{version:'4.3',arguments:true,workspace:true});
  const settings={WinBoxPort:8291,WinBoxWorkspace:'Group A'};
  const profile={Host:'fe80::a%2',Port:18291,User:'',Password:'host-secret'};
  const credential={User:'operator',Password:'credential-secret',VaultItemId:'fake-id'};
  const request=winbox.launchArguments(profile,credential,settings,v4);
  assert.deepEqual(request.args,['[fe80::a%2]:18291','operator','','Group A']);
  assert.deepEqual(winbox.launchArguments(profile,credential,settings,{arguments:false,workspace:false}).args,[]);
  assert.equal(winbox.address('box.internal',8291),'box.internal');
  assert.equal(winbox.address('192.0.2.3',10000),'192.0.2.3:10000');
  for(const host of ['--force-update','127.0.0.1&whoami','x@y.test','https://example.test','invalid..test'])
    assert.throws(()=>winbox.address(host,8291));
  assert.throws(()=>winbox.launchArguments({...profile,User:'--help'},null,settings,v4),/username/);
  assert.throws(()=>winbox.launchArguments({...profile,WinBoxWorkspace:'--force-update'},null,settings,v4),/workspace/);
  assert.equal(winbox.webFigUrl({Host:'2001:db8::8',WebFig:'https',WebFigPort:8443}),'https://[2001:db8::8]:8443/');
  const envOriginal=process.env.SHIRO_CONNECTION_TEST_SECRET;
  process.env.SHIRO_CONNECTION_TEST_SECRET='credential-secret';
  t.after(()=>{if(envOriginal===undefined)delete process.env.SHIRO_CONNECTION_TEST_SECRET;
    else process.env.SHIRO_CONNECTION_TEST_SECRET=envOriginal;});
  await winbox.launch({executable:fake,version:'4.3'},request,{run(executable,args,options){
    assert.equal(executable,fake);
    assert.deepEqual(args,request.args);
    assert.equal(options.shell,false);
    assert.equal(options.detached,true);
    assert.equal(options.env.SHIRO_CONNECTION_TEST_SECRET,undefined);
    assert.ok(!JSON.stringify({args,options}).includes('credential-secret'));
    const child=new EventEmitter();
    child.unref=()=>{};
    process.nextTick(()=>child.emit('spawn'));
    return child;
  }});
});
test('external launcher starts two independent native processes',async t=>{
  const directory=await root(t);
  const binary=path.join(directory,windows?'WinBox.exe':'WinBox');
  await fs.copyFile(buildSerial(),binary);
  assert.equal(await winbox.validateExecutable(binary),binary);
  const candidate={executable:binary,version:'fixture'};
  const spawned=await Promise.all([winbox.launch(candidate),winbox.launch(candidate)]);
  assert.notEqual(spawned[0].pid,spawned[1].pid);
  assert.ok(spawned.every(result=>result.launched&&!result.prefilled));
  if(windows)await pause(250);
});
test('connection vault sync keeps local port and executable choices, and blocks legacy overwrites',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'shiro-sync-connections-'));
  const db=new Database(path.join(directory,'sync'));
  t.after(async()=>{db.close();await fs.rm(directory,{recursive:true,force:true});});
  db.createUser('tester','fixture');
  // Do not import an operator's real legacy Windows profiles into this fixture.
  const previousLocalAppData=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=directory;
  let a,b;
  try{a=new Store(path.join(directory,'one'));b=new Store(path.join(directory,'two'));}
  finally{
    if(previousLocalAppData===undefined)delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA=previousLocalAppData;
  }
  const first=new SyncClient(a),second=new SyncClient(b);
  for(const client of [first,second]){
    Object.assign(client,{user:'tester',token:'test-token',endpoint:'https://test.invalid',
      passphrase:'fixture encryption passphrase',revision:0});
    client.request=async(method,uri,body)=>uri==='/v1/capabilities'?{syncProtocol:3}:
      method==='GET'?db.snapshot('tester','personal'):db.saveSnapshot('tester','personal',body);
  }
  const named=a.saveCredential({Name:'Router account',User:'operator'});
  const ssh=a.saveHost({Name:'Router',Host:'router.test',Protocol:'SSH',KeyFile:winPaths[0],Notes:'Existing data'});
  const serial=a.saveHost({Name:'Router serial',Protocol:'SERIAL',DeviceId:ssh.Id,SerialPort:ports[0],
    SerialIdentity:'local-identity',Serial:{BaudRate:123456}});
  const router=a.saveHost({Name:'Router WinBox',Host:'router.test',Protocol:'WINBOX',DeviceId:ssh.Id,
    Port:18291,WinBoxPath:winPaths[0],WinBoxWorkspace:'Lab',CredentialId:named.Id,WebFig:'https'});
  a.saveConnectionPreset({Id:randomUUID(),Name:'Custom',Serial:{BaudRate:123456}});
  await first.upload();
  const remote=db.snapshot('tester','personal');
  const decoded=first.decrypt(remote.blob);
  const wire=JSON.stringify(decoded);
  for(const secret of ['SerialPort','SerialIdentity','WinBoxPath','KeyFile','local-identity'])assert.ok(!wire.includes(secret));
  assert.equal(decoded.Sessions[2].CredentialId,named.Id);
  assert.equal(decoded.ConnectionPresets[0].Serial.BaudRate,123456);
  assert.throws(()=>db.saveSnapshot('tester','personal',{expected_revision:remote.revision,
    blob:first.encrypt({Sessions:[],SshKeys:[]})}),/Upgrade ShiroTerm/);
  b.saveHost({...serial,SerialPort:ports[1],SerialIdentity:'other-device'});
  b.saveHost({...router,WinBoxPath:winPaths[1]});
  await second.download();
  assert.equal(b.config.Sessions[0].Notes,'Existing data');
  assert.equal(b.config.Sessions[1].DeviceId,ssh.Id);
  assert.equal(b.config.Sessions[1].SerialPort,ports[1]);
  assert.equal(b.config.Sessions[1].SerialIdentity,'other-device');
  assert.equal(b.config.Sessions[2].WinBoxPath,winPaths[1]);
  assert.equal(b.config.Sessions[2].WinBoxWorkspace,'Lab');
  first.request=async(method,uri)=>uri==='/v1/capabilities'?{syncProtocol:2}:db.snapshot('tester','personal');
  await assert.rejects(first.upload(true),/Upgrade ShiroTerm Sync Server/);
});

 test('Windows WinBox discovery accepts shortcut paths and never executes them for version probing',async()=>{
  const expected='R:\\Windows\\Apps\\WinBox_Windows\\WinBox.exe';
  const discovered=await winbox.windowsDiscovery(async(_exe,args)=>{
    assert.equal(args[2],'-Command');assert.match(args[3],/CreateShortcut/);
    assert.match(args[3],/TargetPath/);
    return {stdout:JSON.stringify([expected,'relative.exe',null])};
  },{SystemRoot:'C:\\Windows'});
  assert.deepEqual(discovered,[expected]);
  const supported=await winbox.capabilities(expected,{platform:'win32',run:async(exe,args)=>{
    assert.match(exe,/powershell.exe$/i);assert.equal(args[2],'-Command');
    return {stdout:JSON.stringify({ProductName:'WinBox',ProductVersion:'4.5'})};
  }});
  assert.deepEqual(supported,{version:'4.5',arguments:true,workspace:true});
  assert.equal(await winbox.verifyWindowsPublisher(expected,async()=>({stdout:JSON.stringify({Status:'Valid',Publisher:'CN=Mikrotikls'})})),true);
  assert.equal(await winbox.verifyWindowsPublisher(expected,async()=>({stdout:JSON.stringify({Status:'NotSigned',Publisher:'CN=Mikrotikls'})})),false);
  assert.ok(winbox.candidatePaths('win32',{USERPROFILE:'C:\\Users\\Test'},'C:\\Users\\Test').includes('C:\\Users\\Test\\Downloads\\WinBox_Windows\\WinBox.exe'));
});

test('WinBox password actions use local encrypted storage and never return plaintext to the renderer',async()=>{
  const {registerConnectionActions}=require('../electron/connection-actions.cjs');
  const handlers=new Map(),fixturePassword='test-only-password';
  const host={Id:'winbox-host',Protocol:'WINBOX'};
  let value='',removed=false;
  registerConnectionActions({ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},dialog:{},shell:{},
    clipboard:{writeText:text=>{value=text;},readText:()=>value,clear:()=>{value='';}},
    store:{config:{Sessions:[host]},passwordForHost:h=>{assert.equal(h,host);return fixturePassword;},
      readPassword:()=>'',saveWinBoxPassword:(id,password,version)=>{assert.equal(id,host.Id);assert.equal(password,'');assert.equal(version,'');removed=true;}},
    getWindow:()=>null,getSerial:()=>null,externalStarted:()=>{}});
  const copy=handlers.get('winbox:copy-password'),forget=handlers.get('winbox:forget-password');
  assert.equal(await copy(null,host.Id),true);
  assert.equal(value,fixturePassword);
  assert.throws(()=>copy(null,'missing'),/not found/);
  assert.equal(await forget(null,host.Id,''),true);assert.ok(removed);
  assert.throws(()=>forget(null,'missing'),/not found/);
});
