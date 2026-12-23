'use strict';
const crypto=require('node:crypto');

// RFC 10042, draft-harrison-sshm-mlkem-04. Wire values are SSH strings,
// including K. Never apply the classic DH mpint conversion to these bytes.
const suites=new Map([
  ['mlkem768x25519-sha256',{level:768,pk:1184,ct:1088,hash:'sha256',hybrid:true}],
  ['mlkem1024-sha384',{level:1024,pk:1568,ct:1568,hash:'sha384'}],
  ['mlkem768-sha256',{level:768,pk:1184,ct:1088,hash:'sha256'}],
  ['mlkem512-sha256',{level:512,pk:800,ct:768,hash:'sha256'}]
]);
const names=[...suites.keys()];
const xPrefix=Buffer.from('302a300506032b656e032100','hex');
function raw(key,size){
  return key.export({format:'der',type:'spki'}).subarray(-size);
}
function remote(prefix,bytes){
  return crypto.createPublicKey({format:'der',type:'spki',key:Buffer.concat([prefix,bytes])});
}
function combine(secret,privateKey,peer){
  if(!privateKey)return secret;
  let shared;
  try{
    shared=crypto.diffieHellman({privateKey,publicKey:remote(xPrefix,peer)});
    if(shared.length!==32||shared.equals(Buffer.alloc(32)))throw Error('Invalid X25519 public key');
    return crypto.createHash('sha256').update(secret).update(shared).digest();
  }finally{shared?.fill(0);secret.fill(0);}
}
function initiate(suite){
  // Electron's crypto provider lacks ML-KEM-512. Use the independent
  // implementation for that client suite on every platform.
  const kem=suite.level===512?require('@noble/post-quantum/ml-kem.js').ml_kem512:null;
  const pair=kem?kem.keygen():crypto.generateKeyPairSync('ml-kem-'+suite.level);
  const pub=kem?Buffer.from(pair.publicKey):raw(pair.publicKey,suite.pk);
  const x=suite.hybrid?crypto.generateKeyPairSync('x25519'):null;
  return {
    message:x?Buffer.concat([pub,raw(x.publicKey,32)]):pub,
    complete(reply){
      try{
        if(reply.length!==suite.ct+(x?32:0))throw Error('Invalid ML-KEM reply length');
        const ct=reply.subarray(0,suite.ct);
        const secret=kem?Buffer.from(kem.decapsulate(ct,pair.secretKey)):
          crypto.decapsulate(pair.privateKey,ct);
        return combine(secret,x?.privateKey,reply.subarray(suite.ct));
      }finally{pair.secretKey?.fill(0);}
    }
  };
}
// Used by ssh2.Server in integration tests. Node/OpenSSL encapsulates
// independently of the Electron client.
function respond(suite,message){
  if(message.length!==suite.pk+(suite.hybrid?32:0))throw Error('Invalid ML-KEM init length');
  const prefix=Buffer.from({
    512:'30820332300b06096086480165030404010382032100',
    768:'308204b2300b0609608648016503040402038204a100',
    1024:'30820632300b06096086480165030404030382062100'
  }[suite.level],'hex');
  const {ciphertext,sharedKey}=crypto.encapsulate(remote(prefix,message.subarray(0,suite.pk)));
  const x=suite.hybrid?crypto.generateKeyPairSync('x25519'):null;
  return {message:x?Buffer.concat([ciphertext,raw(x.publicKey,32)]):ciphertext,
    secret:combine(sharedKey,x?.privateKey,message.subarray(suite.pk))};
}
function exchange(Base,negotiated,...args){
  const suite=suites.get(negotiated.kex);
  class KemExchange extends Base{
    type='kem';
    hashName=suite.hash;
    convertPublicKey(bytes){return bytes;}
    getPublicKey(){
      if(!this._public){
        this.request=initiate(suite);
        this._public=this.request.message;
      }
      return this._public;
    }
    computeSecret(peer){
      try{
        if(!this._protocol._server)return this.request.complete(peer);
        const response=respond(suite,peer);
        this._public=response.message;
        return response.secret;
      }catch(error){return error;}
      finally{this.request=null;}
    }
  }
  return new KemExchange(negotiated,...args);
}
module.exports={names,exchange,initiate,suites};
