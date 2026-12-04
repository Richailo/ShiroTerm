'use strict';
// On-demand download of a pinned official OSS Bitwarden CLI. No shell, no npm
// lifecycle scripts, and no credentials are used during download or extraction.
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFile,spawn}=require('node:child_process');
const {promisify}=require('node:util');
const {createReadStream,createWriteStream}=require('node:fs');
const {Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const run=promisify(execFile);
const VERSION='2026.11.1';
const builds={
  'win32-x64':['windows',42390107,'1d04494a8c87c3b33fa1e41f8efd5a0f1e71dbb588abe1fdaee29beed88f7976','bw.exe'],
  'linux-x64':['linux',49259623,'242d77fa741230cbc2f4972eecfc709c73e431cb46adfbd6dade1f367e5a5262','bw'],
  'linux-arm64':['linux-arm64',47789508,'02682ca2198ebe10072e33e27964bf33a964c53910657a568ebcf419c3800f3f','bw'],
  'darwin-x64':['macos',47662018,'4d56ee298ca49be6563afa49036ebb757173a54a5fb6fc706f331ed11302239b','bw'],
  'darwin-arm64':['macos-arm64',45385655,'a004279bf2a36dc8dc5fa45407a42dd2743778898907c49a06e29606098f1978','bw']
};
function build(platform=process.platform,arch=process.arch){
  const row=builds[platform+'-'+arch];
  if(!row)throw Error('Direct Vaultwarden is not available on this platform.');
  const [target,size,sha256,filename]=row;
  return {version:VERSION,size,sha256,filename,asset:'bw-oss-'+target+'-'+VERSION+'.zip'};
}
async function hash(file){
  const h=crypto.createHash('sha256');
  for await(const chunk of createReadStream(file))h.update(chunk);
  return h.digest('hex');
}
async function validArchive(file,info){
  try{const s=await fs.lstat(file);return s.isFile()&&s.size===info.size&&await hash(file)===info.sha256;}
  catch{return false;}
}
function approved(url,initial){
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&!url.hash&&
    (initial?url.hostname==='github.com'&&url.pathname.startsWith('/bitwarden/clients/releases/download/cli-v'+VERSION+'/'):
      ['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(url.hostname));
}
async function downloadArchive(directory,{info=build(),fetcher=fetch}={}){
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const file=path.join(directory,info.asset);
  if(await validArchive(file,info))return file;
  const temp=path.join(directory,'.'+crypto.randomUUID()+'.download');
  const signal=AbortSignal.timeout(180000);
  let uri=new URL('https://github.com/bitwarden/clients/releases/download/cli-v'+VERSION+'/'+info.asset);
  let response,handle;
  try{
    for(let i=0;i<5;i++){
      if(!approved(uri,i===0))throw Error('Unexpected CLI download destination.');
      response=await fetcher(uri,{redirect:'manual',signal,headers:{'Accept-Encoding':'identity'}});
      if(response.ok)break;
      const location=response.headers.get('location');
      await response.body?.cancel();
      if(![301,302,303,307,308].includes(response.status)||!location)throw Error('Bitwarden CLI download failed.');
      uri=new URL(location,uri);
    }
    if(!response?.ok||!response.body)throw Error('Bitwarden CLI download failed.');
    handle=await fs.open(temp,'wx',0o600);
    let bytes=0;const digest=crypto.createHash('sha256');
    for await(const chunk of response.body){
      bytes+=chunk.length;
      if(bytes>info.size)throw Error('Bitwarden CLI download exceeded its pinned size.');
      digest.update(chunk);
      await handle.writeFile(chunk);
    }
    if(bytes!==info.size||digest.digest('hex')!==info.sha256)throw Error('Bitwarden CLI archive integrity verification failed.');
    await handle.sync();await handle.close();handle=null;
    await fs.rename(temp,file);
    return file;
  }finally{if(handle)await handle.close().catch(()=>{});await fs.rm(temp,{force:true}).catch(()=>{});}
}
async function extractCli(archive,directory,{info=build(),execute=run,platform=process.platform,start=spawn}={}){
  if(!await validArchive(archive,info))throw Error('Install the verified Bitwarden CLI first.');
  const windows=platform==='win32';
  const program=windows?path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','tar.exe'):'/usr/bin/unzip';
  const options={windowsHide:true,timeout:60000,maxBuffer:16384};
  let names;
  try{names=(await execute(program,windows?['-tf',archive]:['-Z','-1',archive],options)).stdout.trim().split(/\r?\n/);}
  catch{throw Error('Cannot read the verified CLI archive. Install the system unzip utility on Linux.');}
  if(names.length!==1||names[0]!==info.filename)throw Error('Unexpected Bitwarden CLI archive contents.');
  await fs.mkdir(directory,{mode:0o700});
  const executable=path.join(directory,info.filename);
  // Stream only the one verified entry into a new regular file, never extract
  // archive paths or follow link entries. Limit the expanded size.
  const child=start(program,windows?['-xOf',archive,info.filename]:['-p',archive,info.filename],
    {shell:false,windowsHide:true,stdio:['ignore','pipe','ignore']});
  let bytes=0;
  const completed=new Promise((resolve,reject)=>{
    child.once('error',()=>reject(Error('Could not extract Bitwarden CLI.')));
    child.once('close',code=>code===0?resolve():reject(Error('Could not extract Bitwarden CLI.')));
  });
  const timer=setTimeout(()=>{try{child.kill();}catch{}},60000);
  try{
    await Promise.all([completed,pipeline(child.stdout,new Transform({transform(chunk,_encoding,callback){
      bytes+=chunk.length;
      callback(bytes>180*1024*1024?Error('Bitwarden CLI archive expanded beyond its limit.'):null,chunk);
    }}),createWriteStream(executable,{flags:'wx',mode:0o700}))]);
    const s=await fs.lstat(executable);
    if(!s.isFile()||s.size<1024||s.size!==bytes)throw Error('Invalid Bitwarden CLI binary.');
    if(!windows)await fs.chmod(executable,0o700);
    return executable;
  }catch(error){try{child.kill();}catch{}await fs.rm(executable,{force:true}).catch(()=>{});throw error;}
  finally{clearTimeout(timer);}
}
module.exports={VERSION,build,validArchive,downloadArchive,extractCli};
