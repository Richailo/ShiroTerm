'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {compareVersions,checkRelease,downloadPackage,verifyManifest}=require('../server/lib/releases.cjs');
const {queueUpdate}=require('../server/lib/update-queue.cjs');
const {extractUpdate}=require('../server/lib/update-archive.cjs');

function fixture(){
  const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
  const bytes=Buffer.from('Example new packaged binary bytes.');
  const artifact={target:'win32-x64-portable',file:'ShiroTerm-0.3.1-win32-x64.zip',
    sha256:crypto.createHash('sha256').update(bytes).digest('hex'),size:bytes.length,expandedSize:1024};
  const manifest={schema:1,product:'desktop',version:'0.3.1',channel:'stable',
    syncProtocol:2,notes:'New version',packages:[artifact]};
  const encoded=Buffer.from(JSON.stringify(manifest));
  const signature=crypto.sign(null,encoded,privateKey);
  const feed=({wrongSignature=false,packageResponse}={})=>async input=>{
    const url=new URL(input);
    if(url.hostname==='api.github.com')return Response.json([{tag_name:'v0.3.1',
      assets:[{name:'shiroterm-update.json'}]}]);
    if(url.pathname.endsWith('.json.sig'))return new Response(wrongSignature?Buffer.alloc(64):signature);
    if(url.pathname.endsWith('.json'))return new Response(encoded);
    if(url.pathname.endsWith('.zip'))return packageResponse?.()??new Response(bytes);
    throw Error('Unexpected request.');
  };
  return {publicKey,manifest,bytes,artifact,encoded,signature,feed,
    release:{tag:'v0.3.1',manifest,artifact}};
}
async function workdir(t){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'shiro-updater-'));
  t.after(()=>fs.rm(directory,{force:true,recursive:true}));
  return directory;
}
test('pinned Ed25519 metadata selects a signed compatible GitHub release',async()=>{
  const f=fixture();
  const input={product:'desktop',channel:'stable',current:'0.3.0',target:f.artifact.target,publicKey:f.publicKey};
  assert.deepEqual(await checkRelease({...input,fetcher:f.feed()}),f.release);
  assert.equal(await checkRelease({...input,channel:'nightly',fetcher:f.feed()}),null);
  assert.equal(await checkRelease({...input,current:'0.3.2',fetcher:f.feed()}),null);
  await assert.rejects(checkRelease({...input,fetcher:f.feed({wrongSignature:true})}),/signature is not trusted/i);
  await assert.rejects(checkRelease({...input,publicKey:null,fetcher:f.feed()}),/trusted release-signing/i);
  assert.throws(()=>verifyManifest(Buffer.from(f.encoded.toString().replace('New version','Fake version')),
    f.signature,f.publicKey,'desktop'),/signature/i);
  assert.ok(compareVersions('0.4.0-beta.12','0.4.0-beta.2')>0);
  assert.ok(compareVersions('0.4.0','0.4.0-nightly.20261203')>0);
});
test('download reports progress and rejects corruption, truncation, network errors and insufficient storage',
{timeout:8000},async t=>{
  const f=fixture(),directory=await workdir(t);
  const progress=[];
  const file=await downloadPackage(f.release,directory,{fetcher:f.feed(),onProgress:value=>progress.push(value)});
  assert.deepEqual(await fs.readFile(file),f.bytes);
  assert.equal(progress.at(-1).transferred,f.bytes.length);
  await fs.unlink(file);
  for(const payload of [Buffer.alloc(f.bytes.length),f.bytes.subarray(0,5)]){
    await assert.rejects(downloadPackage(f.release,directory,{fetcher:f.feed({packageResponse:()=>new Response(payload)})}),/SHA-256/);
    assert.deepEqual(await fs.readdir(directory),[]);
  }
  const interrupted=()=>new Response(new ReadableStream({
    start(controller){controller.enqueue(f.bytes.subarray(0,5));controller.error(Error('connection interrupted'));}
  }));
  await assert.rejects(downloadPackage(f.release,directory,{fetcher:f.feed({packageResponse:interrupted})}),/interrupted/);
  assert.deepEqual(await fs.readdir(directory),[]);
  t.mock.method(fs,'statfs',async()=>({bavail:0n,bsize:4096n}));
  await assert.rejects(downloadPackage(f.release,directory,{fetcher:f.feed()}),/not enough free disk space/i);
});
test('GitHub release asset requests reject redirects to untrusted origins',async()=>{
  const f=fixture();
  await assert.rejects(checkRelease({product:'desktop',channel:'stable',current:'0.3.0',target:f.artifact.target,
    publicKey:f.publicKey,fetcher:async url=>url.hostname==='api.github.com'?f.feed()(url):
      Response.redirect('https://updates.example.test/payload') }),/unexpected update download host/i);
});
test('administrator queue accepts only one request for the checked release',async t=>{
  const directory=await workdir(t);
  const config={updateInbox:directory,updateStatus:path.join(directory,'status.json')};
  await fs.writeFile(config.updateStatus,JSON.stringify({phase:'available',latest:'0.2.0'}));
  await assert.rejects(queueUpdate(config,'install',{version:'0.3.0'},'operator','0.1.0'),/check for updates/i);
  await assert.rejects(queueUpdate(config,'install',{version:'../../other'},'operator','0.1.0'),/invalid/i);
  await queueUpdate(config,'install',{version:'0.2.0'},'operator','0.1.0');
  await assert.rejects(queueUpdate(config,'check',{},'operator','0.1.0'),/already queued/i);
  assert.equal(JSON.parse(await fs.readFile(path.join(directory,'request.json'),'utf8')).release,'0.2.0');
});
test('stages an archive in a dedicated directory and enforces the signed expanded size',async t=>{
  const directory=await workdir(t);
  const root=path.join(directory,'ShiroTerm-portable');
  await fs.mkdir(root);
  const binary=Buffer.alloc(4096,0x31);
  await fs.writeFile(path.join(root,'application.bin'),binary);
  const windows=process.platform==='win32';
  const archive=path.join(directory,windows?'new-package.zip':'new-package.tar');
  execFileSync('tar',[windows?'-acf':'-cf',archive,'-C',directory,'ShiroTerm-portable'],{windowsHide:true});
  const workspace=path.join(directory,'workspace');
  const alias=windows?path.toNamespacedPath(workspace):path.join(directory,'workspace-alias');
  await fs.mkdir(workspace);
  if(!windows)await fs.symlink(workspace,alias,'dir');
  const target=await extractUpdate(archive,path.join(alias,'stage'),binary.length);
  assert.equal(target,path.join(await fs.realpath(workspace),'stage','ShiroTerm-portable'));
  assert.deepEqual(await fs.readFile(path.join(target,'application.bin')),binary);
  await assert.rejects(extractUpdate(archive,path.join(directory,'small-stage'),1024),
    /exceeds its signed expanded size/);
});
