'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const repo='Richailo/ShiroTerm';
const secret='SHIROTERM_RELEASE_SIGNING_KEY';
const variable='SHIROTERM_UPDATE_PUBLIC_KEY';
function gh(args,input){
  const result=spawnSync('gh',[...args,'--repo',repo],{input,encoding:'utf8',windowsHide:true});
  if(result.error||result.status!==0)throw Error('GitHub CLI command failed: gh '+args.slice(0,2).join(' ')+'. Check authentication and repository permissions.');
  return result.stdout.trim();
}
function main(){
  const secrets=JSON.parse(gh(['secret','list','--json','name']));
  const variables=JSON.parse(gh(['variable','list','--json','name']));
  const hasSecret=secrets.some(x=>x.name===secret),hasPublic=variables.some(x=>x.name===variable);
  if(hasSecret!==hasPublic)throw Error('Partial signing configuration exists. Recover the original key pair; refusing to rotate it.');
  if(!hasSecret){
    const dir=path.join(os.homedir(),'.shiroterm-release-signing');
    if(!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});
    const stat=fs.lstatSync(dir);
    if(!stat.isDirectory()||stat.isSymbolicLink()||(process.platform!=='win32'&&(stat.uid!==process.getuid()||(stat.mode&0o077))))throw Error('Signing directory is not private.');
    const filename=path.join(dir,'update-private.pem');
    if(!fs.existsSync(filename)){
      const {privateKey}=crypto.generateKeyPairSync('ed25519');
      fs.writeFileSync(filename,privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600,flag:'wx'});
    }
    const keyStat=fs.lstatSync(filename);
    if(!keyStat.isFile()||keyStat.isSymbolicLink()||(process.platform!=='win32'&&(keyStat.uid!==process.getuid()||(keyStat.mode&0o077))))throw Error('Signing key file is not private.');
    const privatePem=fs.readFileSync(filename);
    const key=crypto.createPrivateKey(privatePem);
    if(key.asymmetricKeyType!=='ed25519')throw Error('Existing backup key is not Ed25519.');
    const publicPem=crypto.createPublicKey(key).export({format:'pem',type:'spki'});
    gh(['secret','set',secret],privatePem);
    gh(['variable','set',variable],publicPem);
    console.log('Update trust configured. Protect and back up the private key in '+dir+'; never commit or share it.');
  }else console.log('Existing key configuration retained; the release jobs verify the key pair.');
  if(process.argv.includes('--publish')){
    gh(['workflow','run','build.yml','--ref','main','-f','ed25519_only=true']);
    gh(['workflow','run','server.yml','--ref','main','-f','ed25519_release=true']);
    console.log('Release workflows dispatched. Verify completion in GitHub Actions.');
  }
}
try{main();}catch(error){console.error(error.message);process.exitCode=1;}
