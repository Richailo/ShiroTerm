'use strict';
// ssh2 1.17 has no registration API for key exchanges or signature types.
// Extend only the pinned sources, preserving its framing, host verification,
// rekey, key encryption and authentication paths. Fail on any source drift.
const fs=require('node:fs');
const crypto=require('node:crypto');
const path=require('node:path');
const root=path.dirname(require.resolve('ssh2/package.json'));
const pq="const pqKeys = require('../../../../electron/ssh-pq-keys.cjs');";
const kem="const pqKem = require('../../../../electron/ssh-pq-kex.cjs');";
function adapt(file,digest,edits){
  const filename=path.join(root,'lib',file);
  const input=fs.readFileSync(filename,'utf8');
  const hash=s=>crypto.createHash('sha256').update(s).digest('hex').toUpperCase();
  let original=input;
  if(hash(input)!==digest){
    for(const [before,after] of [...edits].reverse())original=original.replace(after,()=>before);
    if(hash(original)!==digest)throw Error('Unexpected ssh2 source: '+file);
  }
  let output=original;
  for(const [before,after] of edits){
    if(output.split(before).length!==2)throw Error('Unexpected ssh2 hook: '+before);
    output=output.replace(before,()=>after);
  }
  if(input!==output)fs.writeFileSync(filename,output);
}
adapt('protocol/constants.js','A3894FDD8E294109B55F06FBDA69E467741F15A250801B744B6B0487BBF32529',[
  ['const SUPPORTED_KEX = DEFAULT_KEX.concat([',kem+'\nconst SUPPORTED_KEX = DEFAULT_KEX.concat([\n  ...pqKem.names,'],
  ['const SUPPORTED_SERVER_HOST_KEY = DEFAULT_SERVER_HOST_KEY.concat([',
   pq+'\nconst SUPPORTED_SERVER_HOST_KEY = DEFAULT_SERVER_HOST_KEY.concat([\n  ...pqKeys.names,']
]);
adapt('protocol/kex.js','054BA4B81801596350F0E2E939746D2966297CFFD4303B342C25B2FD5D295755',[
  ['const createKeyExchange =',kem+'\nconst createKeyExchange ='],
  ['const kexType = negotiated.kex;',`const kexType = negotiated.kex;
    if (pqKem.names.includes(kexType))
      return pqKem.exchange(KeyExchange, negotiated, ...args);`]
]);
adapt('protocol/keyParser.js','BA4F40A5A9EDEF15FF49A38226E2BE2E66F75AA2673840DD18B807BB7943ECA9',[
  ['const SYM_HASH_ALGO =',pq+'\nconst SYM_HASH_ALGO ='],
  ['      switch (type) {\n        case \'ssh-rsa\': {',`      if (pqKeys.names.includes(type)) {
        const pub = readString(data, data._pos);
        const seed = readString(data, data._pos);
        const comment = readString(data, data._pos, true);
        if (!pub || !seed || comment === undefined) return new Error('Malformed ML-DSA key');
        try {
          const key = pqKeys.material(type, pub, seed);
          key[SYM_DECRYPTED] = decrypted;
          key.comment = comment;
          keys.push(key);
        } catch (error) { return error; }
        finally { seed.fill(0); }
        continue;
      }
      switch (type) {
        case 'ssh-rsa': {`],
  ['ssh-(?:rsa|dss|ed25519)', 'ssh-(?:rsa|dss|ed25519|mldsa44-ed25519|mldsa-(?:44|65|87))'],
  ['function isSupportedKeyType(type) {',`function isSupportedKeyType(type) {
  if (pqKeys.names.includes(type)) return true;`],
  ['function parseDER(data, baseType, comment, fullType) {',`function parseDER(data, baseType, comment, fullType) {
  if (pqKeys.names.includes(baseType)) {
    const pub = readString(data, data._pos || 0);
    if (!pub || data._pos !== data.length || fullType !== baseType)
      return new Error('Malformed ML-DSA public key');
    try {
      const key = pqKeys.material(baseType, pub);
      key[SYM_DECRYPTED] = false;
      key.comment = comment;
      return key;
    } catch (error) { return error; }
  }`]
]);
adapt('keygen.js','03D0BE43E78CA4F82D4C96D084A39C0242F9C56F343DA17A819F8BD0D873F06C',[
  ['const parsed = parseDERs(keyType, pub, priv);',
   'const parsed = typeof keyType === "object" ? keyType : parseDERs(keyType, pub, priv);'],
  ['module.exports = {',`module.exports = {
  encodeSshKey: (sshName, pub, priv, opts) => convertKeys({ sshName, pub, priv }, null, null, opts),`]
]);
