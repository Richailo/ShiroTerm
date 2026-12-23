'use strict';
const crypto=require('node:crypto');

// draft-ietf-sshm-composite-sigs-03 and draft-sfluhrer-ssh-mldsa-08.
// Use native KeyObjects for all signing and verification. SSH stores the
// unwrapped public key and fresh 32-byte seeds, in ML-DSA then Ed25519 order.
const hybrid='ssh-mldsa44-ed25519';
const names=[hybrid,'ssh-mldsa-87','ssh-mldsa-65','ssh-mldsa-44'];
const params={
  44:{pk:1312,sig:2420,oid:'11',header:'30820532',bits:'0382052100'},
  65:{pk:1952,sig:3309,oid:'12',header:'308207b2',bits:'038207a100'},
  87:{pk:2592,sig:4627,oid:'13',header:'30820a32',bits:'03820a2100'}
};
const label=Buffer.from('COMPSIG-MLDSA44-Ed25519-SHA512');
const prefix=Buffer.from('CompositeAlgorithmSignatures2025');
function field(value){
  const bytes=Buffer.isBuffer(value)?value:Buffer.from(value);
  const result=Buffer.alloc(4+bytes.length);
  result.writeUInt32BE(bytes.length);
  bytes.copy(result,4);
  return result;
}
function privateKey(prefix,seed){
  const key=Buffer.concat([Buffer.from(prefix,'hex'),seed]);
  try{return crypto.createPrivateKey({key,format:'der',type:'pkcs8'});}
  finally{key.fill(0);}
}
function publicKey(prefix,bytes){
  return crypto.createPublicKey({key:Buffer.concat([Buffer.from(prefix,'hex'),bytes]),
    format:'der',type:'spki'});
}
function publicBytes(key,size){
  return crypto.createPublicKey(key).export({format:'der',type:'spki'}).subarray(-size);
}
function representative(message){
  return Buffer.concat([prefix,label,Buffer.of(0),crypto.createHash('sha512').update(message).digest()]);
}
function material(type,pub,seed){
  if(!names.includes(type))throw Error('Unsupported SSH key');
  const dual=type===hybrid;
  const p=params[dual?44:type.slice(-2)];
  const algorithm='300b06096086480165030403'+p.oid;
  if(seed!==undefined&&seed.length!==(dual?64:32))throw Error('Invalid SSH seed length');
  if(pub!==undefined&&pub.length!==p.pk+(dual?32:0))throw Error('Invalid SSH public key length');
  const ml=seed?privateKey('3034020100'+algorithm+'04228020',seed.subarray(0,32)):
    publicKey(p.header+algorithm+p.bits,pub.subarray(0,p.pk));
  const ed=dual?(seed?privateKey('302e020100300506032b657004220420',seed.subarray(32)):
    publicKey('302a300506032b6570032100',pub.subarray(p.pk))):null;
  if(seed){
    const derived=Buffer.concat([publicBytes(ml,p.pk),...(ed?[publicBytes(ed,32)]:[])]);
    if(pub&&!derived.equals(pub))throw Error('SSH public and private keys do not match');
    pub=derived;
  }
  const blob=Buffer.concat([field(type),field(pub)]);
  const mlPublic=seed?crypto.createPublicKey(ml):ml;
  const edPublic=ed&&seed?crypto.createPublicKey(ed):ed;
  return {type,getPublicSSH:()=>blob,isPrivateKey:()=>ml.type==='private',
    // ssh2 uses a null check for the PEM accessor. Do not expose a component key.
    getPrivatePEM:()=>ml.type==='private'?true:null,
    sign(message){
      try{
        if(!this.isPrivateKey())throw Error('Missing private key');
        if(!dual)return crypto.sign(null,message,ml);
        const data=representative(message);
        return Buffer.concat([crypto.sign(null,data,{key:ml,context:label}),crypto.sign(null,data,ed)]);
      }catch(error){return error;}
    },
    verify(message,signature){
      try{
        if(signature.length!==p.sig+(dual?64:0))return false;
        if(!dual)return crypto.verify(null,message,mlPublic,signature);
        const data=representative(message);
        return crypto.verify(null,data,{key:mlPublic,context:label},signature.subarray(0,p.sig))&&
          crypto.verify(null,data,edPublic,signature.subarray(p.sig));
      }catch{return false;}
    }};
}
function generate(type,options){
  const seed=crypto.randomBytes(type===hybrid?64:32);
  let priv;
  try{
    const pub=material(type,undefined,seed).getPublicSSH();
    priv=Buffer.concat([pub,field(seed)]);
    return require('ssh2/lib/keygen').encodeSshKey(type,pub,priv,options);
  }finally{seed.fill(0);priv?.fill(0);}
}
module.exports={generate,names,material};
