'use strict';
const crypto=require('node:crypto');
const {utils}=require('ssh2');
const OPENSSH=Buffer.from('openssh-key-v1\0');
const word=value=>{const output=Buffer.alloc(4);output.writeUInt32BE(value);return output;};
const field=value=>{
  const data=Buffer.isBuffer(value)?value:Buffer.from(value);
  return Buffer.concat([word(data.length),data]);
};
function readFields(data){
  let offset=0;
  return ()=>{
    if(offset+4>data.length)throw Error('Truncated SSH key structure.');
    const length=data.readUInt32BE(offset);
    offset+=4;
    if(offset+length>data.length||length>32768)throw Error('Invalid SSH key structure.');
    const value=data.subarray(offset,offset+length);
    offset+=length;
    return value;
  };
}
function openSshKey(publicFields,privateFields){
  const plain=Buffer.concat([word(0),word(0),...privateFields.map(field),field('')]);
  const payload=Buffer.concat([plain,Buffer.from([1,2,3,4,5,6,7,8].slice(0,8-plain.length%8))]);
  const bytes=Buffer.concat([OPENSSH,field('none'),field('none'),field(''),word(1),
    field(Buffer.concat(publicFields.map(field))),field(payload)]);
  try{
    const lines=bytes.toString('base64').match(/.{1,70}/g).join('\n');
    const parsed=utils.parseKey('-----BEGIN OPENSSH PRIVATE KEY-----\n'+lines+
      '\n-----END OPENSSH PRIVATE KEY-----');
    if(parsed instanceof Error||!parsed.isPrivateKey())throw Error('Invalid SSH private key structure.');
    const challenge=crypto.randomBytes(32);
    const publicKey=utils.parseKey(parsed.getPublicSSH());
    const signature=parsed.sign(challenge);
    if(signature instanceof Error||publicKey instanceof Error||publicKey.verify(challenge,signature)!==true)
      throw Error('The SSH public and private keys do not match.');
    return parsed;
  }finally{plain.fill(0);payload.fill(0);bytes.fill(0);}
}
function argonParameters(read){
  const variant=read('Key-Derivation');
  const memory=Number(read('Argon2-Memory'));
  const passes=Number(read('Argon2-Passes'));
  const parallelism=Number(read('Argon2-Parallelism'));
  const salt=read('Argon2-Salt');
  if(!['Argon2d','Argon2i','Argon2id'].includes(variant)||
     !Number.isInteger(parallelism)||parallelism<1||parallelism>8||
     !Number.isInteger(memory)||memory<8*parallelism||memory>65536||
     !Number.isInteger(passes)||passes<1||passes>32||memory*passes>524288||
     !/^(?:[0-9a-f]{2}){8,64}$/i.test(salt))
    throw Error('The PPK uses unsupported Argon2 parameters.');
  return {variant:variant.toLowerCase(),memory,passes,parallelism,nonce:Buffer.from(salt,'hex')};
}
function ppkV2Key(password){
  const hash=(prefix)=>crypto.createHash('sha1').update(prefix).update(password).digest();
  const derived=Buffer.concat([hash(word(0)),hash(word(1))]);
  const mac=hash('putty-private-key-file-mac-key');
  const parameters=Buffer.concat([derived.subarray(0,32),Buffer.alloc(16),mac]);
  derived.fill(0);mac.fill(0);
  return parameters;
}
function parsePpk(data,passphrase){
  const lines=data.toString('utf8').trimEnd().split(/\r\n|\n|\r/);
  let index=0;
  const read=(name)=>{
    const expected=name+': ';
    const line=lines[index++];
    if(!line?.startsWith(expected))throw Error('Invalid PuTTY private key header.');
    return line.slice(expected.length);
  };
  const header=/^PuTTY-User-Key-File-([23]): (ssh-rsa|ssh-ed25519|ecdsa-sha2-nistp(?:256|384|521))$/.exec(lines[index++]);
  if(!header)throw Error('Unsupported PuTTY private key format or algorithm.');
  const [,version,algorithm]=header;
  const encryption=read('Encryption');
  if(!['none','aes256-cbc'].includes(encryption))throw Error('Unsupported PuTTY private key encryption.');
  const encrypted=encryption!=='none';
  if(encrypted&&!passphrase)throw Error('SSH key is encrypted: enter the correct key passphrase');
  const comment=read('Comment');
  const blob=label=>{
    const count=Number(read(label+'-Lines'));
    if(!Number.isInteger(count)||count<1||count>10000||index+count>=lines.length)
      throw Error('Invalid PuTTY private key line count.');
    const base64=lines.slice(index,index+=count).join('');
    const result=Buffer.from(base64,'base64');
    if(!result.length||result.toString('base64')!==base64)throw Error('Invalid PuTTY private key data.');
    return result;
  };
  const pub=blob('Public');
  const params=encrypted&&version==='3'?argonParameters(read):null;
  const secret=blob('Private');
  const mac=read('Private-MAC');
  if(index!==lines.length||!(version==='2'?/^[0-9a-f]{40}$/i:/^[0-9a-f]{64}$/i).test(mac)){
    secret.fill(0);throw Error('Invalid PuTTY private key MAC.');
  }
  let derived,plaintext;
  try{
    if(params&&typeof crypto.argon2Sync!=='function')throw Error('This runtime does not support encrypted PPK v3.');
    if(params){
      const {variant,...options}=params;
      derived=crypto.argon2Sync(variant,{...options,message:passphrase,tagLength:80});
    }else derived=version==='2'?ppkV2Key(encrypted?passphrase:''):Buffer.alloc(0);
    plaintext=secret;
    if(encrypted){
      const cipher=crypto.createDecipheriv('aes-256-cbc',derived.subarray(0,32),derived.subarray(32,48));
      cipher.setAutoPadding(false);
      plaintext=Buffer.concat([cipher.update(secret),cipher.final()]);
    }
    const hmac=crypto.createHmac(version==='2'?'sha1':'sha256',derived.subarray(48));
    for(const entry of [algorithm,encryption,comment,pub,plaintext]){
      const value=Buffer.isBuffer(entry)?entry:Buffer.from(entry);
      hmac.update(word(value.length));hmac.update(value);
    }
    if(!crypto.timingSafeEqual(hmac.digest(),Buffer.from(mac,'hex')))
      throw Error('PuTTY private key authentication failed: damaged file or incorrect passphrase.');
    const getPublic=readFields(pub),getPrivate=readFields(plaintext);
    if(getPublic().toString()!==algorithm)throw Error('PuTTY key algorithm does not match.');
    if(algorithm==='ssh-rsa'){
      const exponent=getPublic(),modulus=getPublic();
      const d=getPrivate(),p=getPrivate(),q=getPrivate(),iqmp=getPrivate();
      return openSshKey([algorithm,exponent,modulus],[algorithm,modulus,exponent,d,iqmp,p,q]);
    }
    if(algorithm==='ssh-ed25519'){
      const point=getPublic(),seed=getPrivate();
      if(point.length!==32||seed.length>33||(seed.length===33&&seed[0]!==0))
        throw Error('Invalid Ed25519 PuTTY private key.');
      const extended=Buffer.alloc(64);
      seed.subarray(Math.max(0,seed.length-32)).copy(extended,Math.max(0,32-seed.length));
      point.copy(extended,32);
      try{return openSshKey([algorithm,point],[algorithm,point,extended]);}
      finally{extended.fill(0);}
    }
    const curve=getPublic(),point=getPublic();
    return openSshKey([algorithm,curve,point],[algorithm,curve,point,getPrivate()]);
  }finally{derived?.fill(0);plaintext?.fill(0);secret.fill(0);}
}
function parsePkcs8(data,passphrase){
  let key;
  try{key=crypto.createPrivateKey({key:data,format:'pem',passphrase});}
  catch{throw Error('Unable to decrypt or read PEM private key. Check its passphrase and format.');}
  if(['rsa','ec'].includes(key.asymmetricKeyType)){
    const clear=key.export({type:key.asymmetricKeyType==='rsa'?'pkcs1':'sec1',format:'pem'});
    const parsed=utils.parseKey(clear);
    if(!(parsed instanceof Error))return parsed;
  }
  if(key.asymmetricKeyType==='ed25519'){
    const jwk=key.export({format:'jwk'});
    const point=Buffer.from(jwk.x,'base64url'),seed=Buffer.from(jwk.d,'base64url');
    const combined=Buffer.concat([seed,point]);
    try{return openSshKey(['ssh-ed25519',point],['ssh-ed25519',point,combined]);}
    finally{seed.fill(0);combined.fill(0);}
  }
  throw Error('Unsupported PEM private key algorithm.');
}
function alternateFormat(data){
  const leading=data.subarray(0,64).toString('ascii');
  if(leading.startsWith('PuTTY-User-Key-File-'))return parsePpk;
  if(/^-----BEGIN (?:ENCRYPTED )?PRIVATE KEY-----/.test(leading))return parsePkcs8;
  return null;
}
module.exports={alternateFormat};
