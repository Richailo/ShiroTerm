'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {createReadStream}=require('node:fs');
const {manifestName,signatureName,parseVersion,validateManifest,verifyManifest}=require('../server/lib/releases.cjs');

async function fileDigest(filename){
  const hash=crypto.createHash('sha256');
  for await(const chunk of createReadStream(filename))hash.update(chunk);
  return hash.digest('hex');
}
async function main(){
  const [product,directory,imageDigest]=process.argv.slice(2);
  if(!['desktop','server'].includes(product)||!directory)throw Error('Usage: sign-release.cjs desktop|server DIR [IMAGE_DIGEST]');
  const config=product==='desktop'?require('../package.json'):require('../server/package.json');
  const {version,channel}=parseVersion(config.version);
  if(process.env.RELEASE_TAG&&process.env.RELEASE_TAG!==(product==='server'?'server-v':'v')+version)
    throw Error('The tag does not match package.json.');
  const key=crypto.createPrivateKey(process.env.SHIROTERM_RELEASE_SIGNING_KEY);
  const trusted=crypto.createPublicKey(process.env.SHIROTERM_UPDATE_PUBLIC_KEY);
  if(key.asymmetricKeyType!=='ed25519'||!crypto.createPublicKey(key).equals(trusted))
    throw Error('The release signer does not match the pinned Ed25519 public key.');
  let candidates=[];
  if(product==='desktop'){
    const names=await fs.readdir(directory);
    for(const platform of ['win32','linux','darwin']){
      for(const architecture of ['x64','arm64']){
        const file='ShiroTerm-'+version+'-'+platform+'-'+architecture+(platform==='win32'?'.zip':'.tar.gz');
        if(names.includes(file))candidates.push({target:platform+'-'+architecture+'-portable',file});
        const installer='ShiroTerm-'+version+'-'+platform+'-'+architecture+
          (platform==='win32'?'-setup.exe':platform==='linux'?'.deb':'.dmg');
        if(names.includes(installer))candidates.push({target:platform+'-'+architecture+'-installer',file:installer});
      }
    }
  }else{
    if(!/^sha256:[0-9a-f]{64}$/.test(imageDigest||''))throw Error('A published, immutable image digest is required.');
    const file='shiroterm-server-image.json';
    await fs.writeFile(path.join(directory,file),JSON.stringify({image:'ghcr.io/richailo/shiroterm-server@'+imageDigest}));
    candidates=['amd64','arm64'].map(arch=>({target:'linux-'+arch+'-docker',file}));
    const native='ShiroTerm-Server-'+version+'-native.tar.gz';
    if((await fs.readdir(directory)).includes(native))candidates.push({target:'linux-native-node',file:native});
  }
  const packages=await Promise.all(candidates.map(async candidate=>{
    const filename=path.join(directory,candidate.file);
    const {size}=await fs.stat(filename);
    return {...candidate,size,expandedSize:product==='desktop'||candidate.target==='linux-native-node'?size*12:size,
      sha256:await fileDigest(filename)};
  }));
  const notesFile=product==='desktop'?'../RELEASE_NOTES.md':'../server/RELEASE_NOTES.md';
  const notes=await fs.readFile(path.join(__dirname,notesFile),'utf8');
  const manifest=validateManifest({schema:1,product,version,channel,notes,syncProtocol:4,packages},product);
  const bytes=Buffer.from(JSON.stringify(manifest));
  const signature=crypto.sign(null,bytes,key);
  verifyManifest(bytes,signature,trusted,product);
  await fs.writeFile(path.join(directory,manifestName),bytes);
  await fs.writeFile(path.join(directory,signatureName),signature);
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
