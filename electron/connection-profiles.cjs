'use strict';
const path=require('node:path');
const DEFAULT_SERIAL=Object.freeze({
  BaudRate:9600,DataBits:8,StopBits:1,Parity:'none',Flow:'none',
  Dtr:false,Rts:false,LineEnding:'CR',CharacterDelay:0,LineDelay:0
});
const preset=(Id,Name,BaudRate,Note)=>({Id,Name,Note,Serial:{...DEFAULT_SERIAL,BaudRate}});
const BUILTIN_PRESETS=[
  preset('mikrotik','MikroTik RouterOS',115200,'RouterBOARD RS-232 and RouterBOOT defaults. RouterOS port settings can differ.'),
  preset('cisco','Cisco IOS',9600,'Example: Catalyst 1000 and 8400. Check the console rather than AUX port settings.'),
  preset('huawei','Huawei VRP',9600,'Huawei switch console defaults. Check model and current settings.'),
  preset('fortinet','Fortinet FortiGate',9600,'Many models use 9600. Some appliances have a different factory rate.'),
  preset('aruba','HP / Aruba AOS-S',9600,'Starting point for autosensing Aruba 2530 and compatible ProCurve consoles.'),
  preset('aruba-cx','Aruba AOS-CX',115200,'Example: CX 6300 and 6400. A configured console can use a different rate.'),
  preset('juniper','Juniper',9600,'Example: MX960. Verify the console settings for the specific routing engine.'),
  preset('linux','Generic Linux Console',9600,'Default kernel console parameters. Check console= and the serial getty configuration.')
];
const text=(value,max=128)=>typeof value==='string'?value.trim().slice(0,max):'';
const choice=(value,values,fallback,key)=>{
  if(value===undefined)return fallback;
  if(values.includes(value))return value;
  throw Error('Invalid serial '+key+'.');
};
function integer(value,fallback,min,max,label){
  if(value===undefined)return fallback;
  if(!Number.isInteger(value)||value<min||value>max)throw Error('Invalid '+label+'.');
  return value;
}
function serialOptions(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Invalid serial configuration.');
  return {
    BaudRate:integer(input.BaudRate,9600,1,4000000,'baud rate'),
    DataBits:choice(input.DataBits,[5,6,7,8],8,'data bits'),
    StopBits:choice(input.StopBits,[1,1.5,2],1,'stop bits'),
    Parity:choice(input.Parity,['none','even','odd'],'none','parity'),
    Flow:choice(input.Flow,['none','software','hardware'],'none','flow control'),
    Dtr:input.Dtr===true,Rts:input.Rts===true,
    LineEnding:choice(input.LineEnding,['CR','LF','CRLF'],'CR','line ending'),
    CharacterDelay:integer(input.CharacterDelay,0,0,250,'character delay'),
    LineDelay:integer(input.LineDelay,0,0,5000,'line delay')
  };
}
function serialPath(value,platform=process.platform){
  const candidate=text(value,512);
  if(!candidate)return '';
  const allowed=platform==='win32'?/^COM[1-9][0-9]{0,4}$/i:
    platform==='darwin'?/^\/dev\/cu\.[\w.-]{1,140}$/:
      /^\/dev\/(?:tty(?:S|USB|ACM|AMA|THS|XRUSB|AP|GS)[0-9]+|rfcomm[0-9]+|serial\/by-id\/[\w.+:-]{1,240})$/;
  if(!allowed.test(candidate)||/\/\.\.(?:\/|$)/.test(candidate))throw Error('Select a valid local serial port.');
  return platform==='win32'?candidate.toUpperCase():candidate;
}
function winBoxPath(value,platform=process.platform){
  const candidate=text(value,2048);
  if(!candidate)return '';
  const pathFormat=platform==='win32'?path.win32:path.posix;
  if(!pathFormat.isAbsolute(candidate)||/[\x00-\x1f\x7f]/.test(candidate)||
     (platform==='win32'&&!/^[a-z]:\\/i.test(pathFormat.normalize(candidate))))
    throw Error('Choose an absolute local WinBox path.');
  return pathFormat.normalize(candidate);
}
function workspace(value){
  const candidate=text(value,128);
  if(/^[+-]|[\x00-\x1f\x7f]/.test(candidate))throw Error('Invalid WinBox workspace.');
  return candidate;
}
function normalizeConnectionSettings(value={}){
  return {Serial:serialOptions(value.Serial),WinBoxAuto:value.WinBoxAuto!==false,
    WinBoxSecureAutoFill:value.WinBoxSecureAutoFill===true,
    WinBoxPath:winBoxPath(value.WinBoxPath),
    WinBoxPort:integer(value.WinBoxPort,8291,1,65535,'WinBox port'),
    WinBoxWorkspace:workspace(value.WinBoxWorkspace)};
}
function normalizePreset(input){
  const Id=text(input?.Id,100),Name=text(input?.Name);
  if(!/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(Id)||!Name)throw Error('Enter a valid serial preset name.');
  return {Id,Name,Note:text(input.Note,400),Serial:serialOptions(input.Serial)};
}
function connectionFields(raw,protocol){
  const DeviceId=text(raw.DeviceId,100);
  const webFig=raw.WebFig==='http'||raw.WebFig==='https'?raw.WebFig:'';
  return {
    ...(DeviceId?{DeviceId}:{}),
    ...(webFig?{WebFig:webFig,WebFigPort:integer(raw.WebFigPort,webFig==='http'?80:443,1,65535,'WebFig port')}:{}),
    ...(protocol==='SERIAL'?{
      Serial:serialOptions(raw.Serial),SerialPort:serialPath(raw.SerialPort),SerialIdentity:text(raw.SerialIdentity,512)
    }:{}),
    ...(protocol==='WINBOX'?{WinBoxPath:winBoxPath(raw.WinBoxPath),WinBoxWorkspace:workspace(raw.WinBoxWorkspace)}:{})
  };
}
module.exports={DEFAULT_SERIAL,BUILTIN_PRESETS,serialOptions,serialPath,winBoxPath,workspace,
  normalizeConnectionSettings,normalizePreset,connectionFields};
