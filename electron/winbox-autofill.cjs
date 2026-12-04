'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {applicationEnvironment}=require('./winbox.cjs');

async function secureAutoFill(candidate,opened,{startedAt,passwordForHost,verifyPublisher,run=spawn,platform=process.platform,
  helperPath=path.join(process.resourcesPath||'', 'shiroterm-winbox-autofill.exe'),onReason=()=>{},verifiedBeforeLaunch=false}={}){
  if(platform!=='win32'||!opened.launched||!opened.prefilled||!opened.username||!opened.target)return 'unsupported';
  // The caller verifies the signed executable before launch. Revalidate before transmitting a secret.
  if(!verifiedBeforeLaunch&&!await verifyPublisher(candidate.executable))return 'unverified';
  let helper=helperPath;
  if(!path.isAbsolute(helper)||!(await fs.stat(helper).catch(()=>null))?.isFile()){
    helper=path.join(__dirname,'..','native','bin',platform+'-'+process.arch,'shiroterm-winbox-autofill.exe');
    if(!(await fs.stat(helper).catch(()=>null))?.isFile())return 'unsupported';
  }
  const ticks=String(BigInt(startedAt)*10000n+621355968000000000n);
  return new Promise(resolve=>{
    let child,done=false,ready=false,sent=false,submitted=false,buffer='',timer;
    const reason=value=>{try{onReason(value);}catch{}};
    const finish=value=>{
      if(done)return;done=true;clearTimeout(timer);
      try{child?.stdin?.destroy();}catch{}
      if(value!=='submitted')try{child?.kill();}catch{}
      resolve(value);
    };
    try{
      child=run(helper,[String(opened.pid),ticks,opened.target,opened.username],{
        shell:false,windowsHide:true,stdio:['pipe','pipe','ignore'],
        env:{...applicationEnvironment(),SHIRO_WINBOX_VERIFIED_PATH:candidate.executable}
      });
    }catch{finish('unsupported');return;}
    timer=setTimeout(()=>{reason('timeout');finish('unsupported');},6500);
    child.once('error',()=>finish('unsupported'));
    child.stdin.on('error',()=>finish('unsupported'));
    child.stdout.on('data',chunk=>{
      buffer+=chunk.toString('utf8');
      if(buffer.length>256){finish('unsupported');return;}
      let index;
      while((index=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,index).trim();buffer=buffer.slice(index+1);
        if(line==='READY'&&!ready){
          ready=true;
          // Revalidate the vendor signature and the current vault/host before
          // ever reading the password. Never include a secret in errors.
          void (async()=>{
            if(!await verifyPublisher(candidate.executable)||done){finish('unverified');return;}
            const password=passwordForHost();
            if(typeof password!=='string'||!password||password.length>4096||done){reason('no-saved-password');finish('unsupported');return;}
            const bytes=Buffer.from(password,'utf8');
            const packet=Buffer.alloc(4+bytes.length);
            packet.writeUInt32LE(bytes.length);bytes.copy(packet,4);bytes.fill(0);
            sent=true;
            child.stdin.end(packet,()=>packet.fill(0));
          })().catch(()=>finish('unsupported'));
        }else if(line==='SUBMITTED'&&sent&&!submitted)submitted=true;
        else if(/^REFUSED (window-not-ready|masked-field-not-unique|remember-control-not-unique|connect-control-not-unique|identity-fields-not-unique|unsupported-control-pattern|remember-password-enabled|connection-identity-mismatch|multiple-login-forms|unexpected-password-field|process-identity|automation-error)$/.test(line)){
          reason(line.slice(8));finish('unsupported');return;
        }
        else{finish('unsupported');return;}
      }
    });
    child.once('close',code=>{if(!submitted&&!done)reason('helper-exit');finish(code===0&&submitted?'submitted':'unsupported');});
  });
}
module.exports={secureAutoFill};
