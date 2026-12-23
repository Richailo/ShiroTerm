'use strict';

// Only the algorithm and base64 public blob can reach the POSIX shell.
function installPublicKey(client,publicKey){
  if(!/^(?:ssh-(?:ed25519|rsa|mldsa44-ed25519|mldsa-(?:44|65|87))|ecdsa-sha2-nistp(?:256|384|521)) [A-Za-z0-9+/]+={0,2}$/.test(publicKey))
    throw Error('Invalid public key for authorized_keys.');
  const [algorithm,blob]=publicKey.split(' ');
  const command=[
    'set -eu',
    'umask 077',
    'cd "$HOME"',
    'test ! -L .ssh',
    'mkdir -p .ssh',
    'chmod 700 .ssh',
    'cd .ssh',
    'mkdir .shiroterm-key-install.lock',
    "trap 'rmdir .shiroterm-key-install.lock' EXIT",
    'test ! -L authorized_keys',
    'if test -e authorized_keys; then test -f authorized_keys; fi',
    ': >> authorized_keys',
    'chmod 600 authorized_keys',
    'command -v awk >/dev/null',
    `if awk -v t='${algorithm}' -v k='${blob}' '$1 !~ /^#/ { for(i=1;i<NF;i++) if($i==t && $(i+1)==k) found=1 } END { exit !found }' authorized_keys; then exit 0; fi`,
    `printf '\\n%s\\n' '${publicKey}' >> authorized_keys`
  ].join('\n');
  return new Promise((resolve,reject)=>{
    let stream;
    let timedOut=false;
    const timer=setTimeout(()=>{
      timedOut=true;
      stream?.close();
      reject(Error('The authorized_keys command timed out.'));
    },15000);
    client.exec(command,(error,channel)=>{
      if(error){clearTimeout(timer);reject(Error('The server refused the authorized_keys command.'));return;}
      stream=channel;
      if(timedOut){stream.close();return;}
      stream.resume();
      stream.stderr.resume();
      stream.once('error',()=>{
        clearTimeout(timer);
        reject(Error('The SSH session closed while updating authorized_keys.'));
      });
      stream.once('close',code=>{
        clearTimeout(timer);
        if(code===0)resolve(true);
        else reject(Error('The server could not update ~/.ssh/authorized_keys.'));
      });
    });
  });
}
module.exports={installPublicKey};
