'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const exec=promisify(execFile);
const {extractNative,nativeAdapter}=require('../lib/native-update.cjs');
const linux=process.platform==='linux';
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shiro-native-update-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const source=path.join(root,'source','app');
  await fs.mkdir(source,{recursive:true});
  for(const name of ['main.cjs','native-main.cjs'])await fs.writeFile(path.join(source,name),'// test fixture');
  await fs.writeFile(path.join(source,'package.json'),JSON.stringify({version:'0.3.2'}));
  await fs.mkdir(path.join(source,'lib','nested'),{recursive:true});
  await fs.writeFile(path.join(source,'lib','nested','module.cjs'),'module.exports=42;');
  const artifact=path.join(root,'release.tar.gz');
  await exec('/usr/bin/tar',['-czf',artifact,'-C',path.dirname(source),'app']);
  return {root,source,artifact};
}
test('native updater extracts regular signed-package layout and rejects links',{skip:!linux},async t=>{
  const f=await fixture(t);
  const previousUmask=process.umask(0o077);
  let dir;
  try{dir=await extractNative(f.artifact,path.join(f.root,'good'),1024*1024);}
  finally{process.umask(previousUmask);}
  for(const name of ['','lib','lib/nested'])assert.equal((await fs.stat(path.join(dir,name))).mode&0o777,0o755);
  assert.equal((await fs.stat(path.join(dir,'lib/nested/module.cjs'))).mode&0o777,0o644);
  assert.equal((await fs.stat(path.join(f.root,'good'))).mode&0o777,0o700);
  assert.equal(JSON.parse(await fs.readFile(path.join(dir,'package.json'))).version,'0.3.2');
  await fs.symlink('/etc/passwd',path.join(f.source,'unsafe'));
  const bad=path.join(f.root,'bad.tar.gz');
  await exec('/usr/bin/tar',['-czf',bad,'-C',path.dirname(f.source),'app']);
  await assert.rejects(extractNative(bad,path.join(f.root,'bad'),1024*1024));
  await assert.rejects(extractNative(f.artifact,path.join(f.root,'oversize'),1));
});
test('native adapter restores previous application and database on failed health check',
{skip:!linux||process.getuid?.()!==0},async t=>{
  const f=await fixture(t);
  const install=path.join(f.root,'apps','app'),data=path.join(f.root,'storage','data');
  const work=path.join(f.root,'work'),ca=path.join(f.root,'ca');
  for(const d of [install,data,work])await fs.mkdir(d,{recursive:true});
  await fs.writeFile(ca,'fixture CA');
  await fs.writeFile(path.join(install,'package.json'),'{"version":"0.3.1"}');
  const database=path.join(data,'shiroterm.sqlite');
  await exec('/usr/bin/python3',['-c',"import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('create table sample(value)'); c.execute('insert into sample values (1)'); c.commit(); c.close()",database]);
  const calls=[];
  const run=async(executable,args,options)=>{
    if(executable!=='/usr/bin/systemctl')return exec(executable,args,options);
    calls.push(args[0]);
    if(args[0]==='start'&&JSON.parse(await fs.readFile(path.join(install,'package.json'))).version==='0.3.2')
      await exec('/usr/bin/python3',['-c',"import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('insert into sample values (2)'); c.commit(); c.close()",database]);
    return {stdout:''};
  };
  const retryHealth=async(_read,version)=>{
    if(version==='0.3.2')throw Error('fixture health failure');
    assert.equal(JSON.parse(await fs.readFile(path.join(install,'package.json'))).version,'0.3.1');
  };
  const adapter=await nativeAdapter({installDir:install,dataDir:data,service:'fixture.service',healthUrl:'https://127.0.0.1:8443/healthz',healthCa:ca},{run,retryHealth});
  await assert.rejects(adapter.install(f.artifact,work,{version:'0.3.2',syncProtocol:4},{version:'0.3.1',syncProtocol:3},1024*1024),e=>e.rolledBack===true);
  assert.deepEqual(calls,['stop','start','stop','start']);
  const check=await exec('/usr/bin/python3',['-c',"import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); print(c.execute('select count(*) from sample').fetchone()[0]); c.close()",database]);
  assert.equal(check.stdout.trim(),'1');
  assert.ok((await fs.readdir(path.dirname(data))).some(x=>x.startsWith('.shiroterm-failed-')));
});
