'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');

function buildSerial(platform=process.platform,arch=process.arch){
  if(platform!==process.platform||arch!==process.arch)
    throw Error('Build the serial helper on a runner matching the target platform and architecture.');
  const native=path.resolve(__dirname,'../native');
  const output=path.join(native,'bin',platform+'-'+arch);
  fs.mkdirSync(output,{recursive:true});
  const windows=platform==='win32';
  const target=path.join(output,windows?'shiroterm-serial.exe':'shiroterm-serial');
  const sources=windows?['serial-windows.cs']:platform==='darwin'?
    ['serial-posix.c','serial-macos.c']:['serial-posix.c'];
  const files=sources.map(file=>path.join(native,file));
  if(fs.existsSync(target)&&[__filename,...files].every(file=>fs.statSync(file).mtimeMs<=fs.statSync(target).mtimeMs))
    return target;
  const systemRoot=process.env.SystemRoot||'C:\\Windows';
  const compiler=windows?path.join(systemRoot,'Microsoft.NET','Framework','v4.0.30319','csc.exe'):'/usr/bin/cc';
  const argumentsForCompiler=windows?['/nologo','/warnaserror+','/optimize+','/target:exe',
    '/reference:System.Management.dll','/out:'+target,...files]:
    ['-std=c11','-Wall','-Wextra','-Werror','-O2',...files,'-o',target,
      ...(platform==='darwin'?['-framework','CoreFoundation','-framework','IOKit']:[])];
  execFileSync(compiler,argumentsForCompiler,{stdio:'inherit',windowsHide:true});
  return target;
}
if(require.main===module)console.log(buildSerial());
module.exports={buildSerial};
