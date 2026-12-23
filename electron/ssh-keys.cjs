'use strict';
const crypto=require('node:crypto');
const {promisify}=require('node:util');
const {utils}=require('ssh2');
const pq=require('./ssh-pq-keys.cjs');
const {parsePrivateKey}=require('./ssh-auth.cjs');
const {secureStorageAvailable}=require('./secure-storage.cjs');

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const algorithms=new Set([...pq.names,'ssh-ed25519','ssh-rsa','ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384','ecdsa-sha2-nistp521']);
const generate=promisify(utils.generateKeyPair);
const fingerprint=key=>'SHA256:'+crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/,'');
const validPassphrase=value=>typeof value==='string'&&value.length<=4096;
const name=value=>typeof value==='string'?value.trim().slice(0,128):'';

function requireSecureStorage(storage){
  if(!secureStorageAvailable(storage))
    throw Error('Unlock your operating system keyring to manage SSH private keys.');
}
function metadata({Sealed,...row}){
  return row;
}
function privateMaterial(data,passphrase=''){
  if(!validPassphrase(passphrase))throw Error('Invalid SSH key passphrase');
  const parsed=parsePrivateKey(data,passphrase);
  if(!algorithms.has(parsed.type))throw Error('Choose an ML-DSA, Ed25519, RSA or NIST ECDSA private key.');
  let protectedKey=false;
  if(passphrase){
    try{parsePrivateKey(data);}
    catch{protectedKey=true;}
  }
  const publicBytes=parsed.getPublicSSH();
  return {parsed,protectedKey,algorithm:parsed.type,
    publicKey:parsed.type+' '+publicBytes.toString('base64'),
    fingerprint:fingerprint(publicBytes)};
}
function seal(storage,value){
  requireSecureStorage(storage);
  return storage.encryptString(JSON.stringify(value)).toString('base64');
}
function open(storage,row){
  requireSecureStorage(storage);
  try{return JSON.parse(storage.decryptString(Buffer.from(row.Sealed,'base64')));}
  catch{throw Error('The system keyring could not unlock this SSH private key.');}
}
function createRecord(storage,data,input){
  const Name=name(input.Name);
  if(!Name)throw Error('Enter a name for the SSH key.');
  const password=input.passphrase||'';
  const info=privateMaterial(data,password);
  const syncPassphrase=input.syncPassphrase===true&&input.synced===true&&info.protectedKey;
  return {Id:crypto.randomUUID(),Name,Algorithm:info.algorithm,PublicKey:info.publicKey,
    Fingerprint:info.fingerprint,CreatedAt:new Date().toISOString(),Protected:info.protectedKey,
    Synced:input.synced===true,SyncPassphrase:syncPassphrase,
    Sealed:seal(storage,{privateKey:data.toString('base64'),
      passphrase:syncPassphrase?password:''})};
}
async function generateRecord(storage,input){
  requireSecureStorage(storage);
  const sizes={ed25519:0,rsa:3072,ecdsa:256};
  const isPq=pq.names.includes(input.algorithm);
  if(!isPq&&!Object.hasOwn(sizes,input.algorithm))throw Error('Choose a supported SSH key algorithm.');
  if(!validPassphrase(input.passphrase??''))throw Error('Invalid SSH key passphrase');
  const options=input.passphrase?{passphrase:input.passphrase,cipher:'aes256-ctr',rounds:32}:{};
  const key=isPq?pq.generate(input.algorithm,options):
    await generate(input.algorithm,{bits:sizes[input.algorithm],...options});
  const data=Buffer.from(key.private);
  try{return createRecord(storage,data,input);}
  finally{data.fill(0);}
}
function editRecord(storage,row,input){
  const Name=name(input.Name);
  if(!Name)throw Error('Enter a name for the SSH key.');
  const Synced=input.synced===true;
  const SyncPassphrase=input.syncPassphrase===true&&Synced&&row.Protected;
  if(!row.SyncPassphrase&&!SyncPassphrase)return {...row,Name,Synced};
  const secret=open(storage,row);
  const passphrase=SyncPassphrase?(input.passphrase||secret.passphrase):'';
  if(SyncPassphrase){
    const data=Buffer.from(secret.privateKey,'base64');
    try{privateMaterial(data,passphrase);}
    finally{data.fill(0);}
  }
  return {...row,Name,Synced,SyncPassphrase,Sealed:seal(storage,{...secret,passphrase})};
}
function snapshotRecord(storage,row){
  const {privateKey,passphrase}=open(storage,row);
  return {...metadata(row),PrivateKey:privateKey,...(row.SyncPassphrase?{Passphrase:passphrase}:{})};
}
function fromSnapshot(storage,row,previous){
  if(!row||!uuid.test(row.Id)||!algorithms.has(row.Algorithm)||row.Synced!==true||
     typeof row.PublicKey!=='string'||row.PublicKey.length>32768||
     typeof row.CreatedAt!=='string'||!Number.isFinite(Date.parse(row.CreatedAt))||
     typeof row.PrivateKey!=='string'||row.PrivateKey.length>700000||
     typeof row.Protected!=='boolean'||typeof row.SyncPassphrase!=='boolean'||
     !name(row.Name)||row.Name.length>128||
     (row.SyncPassphrase?(!row.Protected||!validPassphrase(row.Passphrase)||!row.Passphrase):
       row.Passphrase!==undefined))
    throw Error('Invalid SSH key in the synchronized vault.');
  const [algorithm,encoded,...rest]=row.PublicKey.split(' ');
  const publicBytes=Buffer.from(encoded||'','base64');
  const publicKey=utils.parseKey(row.PublicKey);
  if(rest.length||algorithm!==row.Algorithm||publicKey instanceof Error||
      !publicKey.getPublicSSH().equals(publicBytes)||fingerprint(publicBytes)!==row.Fingerprint)
    throw Error('Invalid SSH public key in the synchronized vault.');
  const {Id,Name,Algorithm,PublicKey,Fingerprint,CreatedAt,Protected,Synced,SyncPassphrase}=row;
  const secret={privateKey:row.PrivateKey,passphrase:row.Passphrase||''};
  let Sealed=previous?.Sealed;
  if(!previous||JSON.stringify(open(storage,previous))!==JSON.stringify(secret)||
     previous.Protected!==Protected||previous.PublicKey!==PublicKey){
    const data=Buffer.from(secret.privateKey,'base64');
    try{
      if(data.length<32||data.length>512*1024||data.toString('base64')!==secret.privateKey)
        throw Error('Invalid synchronized private key encoding.');
      if(!Protected||SyncPassphrase){
        const info=privateMaterial(data,secret.passphrase);
        if(info.publicKey!==PublicKey||info.protectedKey!==Protected)
          throw Error('The synchronized SSH key does not match its public key.');
      }
      Sealed=seal(storage,secret);
    }finally{data.fill(0);}
  }
  return {Id,Name,Algorithm,PublicKey,Fingerprint,CreatedAt,Protected,Synced,SyncPassphrase,Sealed};
}
function authentication(storage,row,provided){
  const secret=open(storage,row);
  const data=Buffer.from(secret.privateKey,'base64');
  try{
    const key=parsePrivateKey(data,provided||secret.passphrase||'');
    const publicKey=key.type+' '+key.getPublicSSH().toString('base64');
    if(publicKey!==row.PublicKey)throw Error('The SSH private key does not match its public key.');
    return {privateKey:key};
  }finally{data.fill(0);}
}
module.exports={uuid,metadata,createRecord,generateRecord,editRecord,open,snapshotRecord,fromSnapshot,authentication};
