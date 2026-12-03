'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {Readable,Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const repository='Richailo/ShiroTerm';
const channels=['stable','beta','nightly'];
const versionPattern=/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})(?:-((?:beta|nightly)(?:\.(?:0|[1-9]\d{0,13})){1,3}))?$/;
const sha256=/^[0-9a-f]{64}$/;
const assetName=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const manifestName='shiroterm-update.json';
const signatureName=manifestName+'.sig';
const MAX_METADATA=1024*1024;
const MAX_PACKAGE=2*1024*1024*1024;

function parseVersion(value){
  const found=typeof value==='string'&&value.match(versionPattern);
  if(!found)throw Error('Invalid release version.');
  const [,major,minor,patch,pre]=found;
  const [channel,...build]=pre?.split('.')??['stable'];
  return {version:value,channel,core:[+major,+minor,+patch],build:build.map(Number)};
}
function compareVersions(a,b){
  const left=parseVersion(a),right=parseVersion(b);
  for(let i=0;i<3;i++)if(left.core[i]!==right.core[i])return left.core[i]-right.core[i];
  if(left.channel!==right.channel)return ['nightly','beta','stable'].indexOf(left.channel)-
    ['nightly','beta','stable'].indexOf(right.channel);
  for(let i=0;i<Math.max(left.build.length,right.build.length);i++){
    const diff=(left.build[i]??-1)-(right.build[i]??-1);
    if(diff)return diff;
  }
  return 0;
}
function validateManifest(value,product){
  if(value?.schema!==1||value.product!==product||!['desktop','server'].includes(product)||
     parseVersion(value.version).channel!==value.channel||typeof value.notes!=='string'||
     value.notes.length>64000||!Array.isArray(value.packages)||!value.packages.length||
     value.packages.length>24||!Number.isSafeInteger(value.syncProtocol)||value.syncProtocol<1)
    throw Error('Invalid signed release metadata.');
  const targets=new Set();
  for(const entry of value.packages){
    if(!entry||typeof entry.target!=='string'||!/^[a-z0-9-]{3,48}$/.test(entry.target)||
       !assetName.test(entry.file)||!sha256.test(entry.sha256)||
       !Number.isSafeInteger(entry.size)||entry.size<1||entry.size>MAX_PACKAGE||
       !Number.isSafeInteger(entry.expandedSize)||entry.expandedSize<entry.size||
       entry.expandedSize>MAX_PACKAGE*4||targets.has(entry.target))
      throw Error('Invalid package in signed release metadata.');
    targets.add(entry.target);
  }
  return value;
}
function verifyManifest(bytes,signature,publicKey,product){
  if(bytes.length>MAX_METADATA||signature.length!==64)
    throw Error('Invalid update metadata or signature size.');
  const key=publicKey?.type==='public'?publicKey:crypto.createPublicKey(publicKey);
  if(key.asymmetricKeyType!=='ed25519'||!crypto.verify(null,bytes,key,signature))
    throw Error('The update metadata signature is not trusted.');
  return validateManifest(JSON.parse(bytes.toString('utf8')),product);
}
function packageUrl(tag,asset){
  if(!/^v|^server-v/.test(tag)||!assetName.test(tag)||!assetName.test(asset))
    throw Error('Invalid GitHub release asset.');
  return 'https://github.com/'+repository+'/releases/download/'+tag+'/'+asset;
}
function approvedHost(url,initial){
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.hash)return false;
  if(url.hostname==='api.github.com')
    return initial&&url.pathname==='/repos/'+repository+'/releases';
  return (url.hostname==='github.com'&&url.pathname.startsWith('/'+repository+'/releases/download/'))||
    (!initial&&['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(url.hostname));
}
async function request(url,fetcher,signal){
  for(let hops=0;hops<5;hops++){
    const uri=new URL(url);
    if(!approvedHost(uri,hops===0))throw Error('Unexpected update download host.');
    const response=await fetcher(uri,{redirect:'manual',signal,
      headers:{'User-Agent':'ShiroTerm-Update','Accept-Encoding':'identity'}});
    if(response.ok)return response;
    await response.body?.cancel();
    const location=response.headers.get('location');
    if(response.status<300||response.status>=400||!location)
      throw Error('GitHub update request failed (HTTP '+response.status+').');
    url=new URL(location,uri);
  }
  throw Error('Too many update download redirects.');
}
async function readSmall(response,max=MAX_METADATA){
  const chunks=[];
  let length=0;
  if(!response.body)throw Error('Empty update response.');
  for await(const chunk of response.body){
    length+=chunk.length;
    if(length>max)throw Error('Update response is too large.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks,length);
}
async function checkRelease({product,channel,current,target,publicKey,fetcher=fetch,includeCurrent=false}){
  if(!channels.includes(channel))throw Error('Unknown update channel.');
  if(!publicKey)throw Error('No trusted release-signing key is installed.');
  const signal=AbortSignal.timeout(30000);
  const listing=await request('https://api.github.com/repos/'+repository+'/releases?per_page=100',fetcher,signal);
  const releases=JSON.parse((await readSmall(listing,12*MAX_METADATA)).toString('utf8'));
  if(!Array.isArray(releases))throw Error('Invalid GitHub Releases response.');
  const prefix=product==='desktop'?'v':'server-v';
  const candidates=releases.flatMap(release=>{
    const tag=release?.tag_name;
    if(release?.draft||typeof tag!=='string'||!tag.startsWith(prefix)||
      !release.assets?.some?.(asset=>asset.name===manifestName))return [];
    try{
      const {version,channel:kind}=parseVersion(tag.slice(prefix.length));
      const comparison=compareVersions(version,current);
      return kind===channel&&(includeCurrent||comparison>0)?[{tag,version}]:[];
    }catch{return [];}
  }).sort((a,b)=>compareVersions(b.version,a.version));
  for(const {tag,version} of candidates){
    const [bytes,sig]=await Promise.all([
      request(packageUrl(tag,manifestName),fetcher,signal).then(response=>readSmall(response)),
      request(packageUrl(tag,signatureName),fetcher,signal).then(response=>readSmall(response,64))
    ]);
    const manifest=verifyManifest(bytes,sig,publicKey,product);
    if(manifest.version!==version||manifest.channel!==channel)throw Error('Signed release does not match the GitHub tag.');
    const artifact=manifest.packages.find(entry=>entry.target===target);
    if(artifact)return {tag,manifest,artifact};
  }
  return null;
}
async function downloadPackage(release,dir,{onProgress=()=>{},fetcher=fetch,signal}={}){
  const {tag,artifact}=release;
  const {file,size,expandedSize,sha256:expected}=artifact;
  const stat=await fs.statfs(dir,{bigint:true});
  if(stat.bavail*stat.bsize<BigInt(size+expandedSize+16*1024*1024))
    throw Error('There is not enough free disk space for the update.');
  const destination=path.join(dir,file);
  const requestSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(20*60*1000)]):
    AbortSignal.timeout(20*60*1000);
  const response=await request(packageUrl(tag,file),fetcher,requestSignal);
  if(!response.body)throw Error('Empty update package response.');
  const hash=crypto.createHash('sha256');
  let transferred=0;
  const started=Date.now();
  const meter=new Transform({transform(chunk,_encoding,callback){
    transferred+=chunk.length;
    if(transferred>size){callback(Error('Update package exceeds its signed size.'));return;}
    hash.update(chunk);
    onProgress({transferred,total:size,bytesPerSecond:Math.round(transferred*1000/Math.max(1,Date.now()-started))});
    callback(null,chunk);
  }});
  const handle=await fs.open(destination,'wx',0o600);
  try{
    await pipeline(Readable.fromWeb(response.body),meter,handle.createWriteStream(),{signal:requestSignal});
    if(transferred!==size||hash.digest('hex')!==expected)
      throw Error('Update package failed SHA-256 integrity verification.');
    const saved=await fs.open(destination,'r+');
    try{await saved.sync();}
    finally{await saved.close();}
    return destination;
  }catch(error){
    await handle.close();
    await fs.rm(destination,{force:true});
    throw error;
  }finally{await handle.close();}
}
module.exports={channels,manifestName,signatureName,parseVersion,compareVersions,
  validateManifest,verifyManifest,checkRelease,downloadPackage};
