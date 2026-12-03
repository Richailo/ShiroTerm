'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const run=promisify(execFile);

function isChild(parent,child){
  const relative=path.relative(parent,child);
  return relative!==''&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);
}
async function extractUpdate(archive,destination,expandedSize,{allowLinks=false}={}){
  const executable=process.platform==='win32'?
    path.join(process.env.SystemRoot||'C:\\Windows','System32','tar.exe'):'/usr/bin/tar';
  const options={windowsHide:true,timeout:180000,maxBuffer:8*1024*1024};
  const {stdout}=await run(executable,['-tf',archive],options);
  const names=stdout.trimEnd().split(/\r?\n/);
  const roots=new Set();
  for(const name of names){
    const parts=name.replace(/\/$/,'').split('/');
    if(parts.some(part=>!part||part==='.'||part==='..'||/[:\\\x00-\x1f\x7f]/.test(part))||
       (process.platform==='win32'&&parts.some(part=>/[ .]$/.test(part)||
         /^(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))))
      throw Error('The update archive contains an unsafe path.');
    roots.add(parts[0]);
  }
  if(roots.size!==1)throw Error('The update archive needs a single root directory.');
  await fs.mkdir(destination,{mode:0o700});
  const stagingDirectory=await fs.realpath(destination);
  await run(executable,['-xf',archive,'-C',stagingDirectory],options);
  const root=path.join(stagingDirectory,[...roots][0]);
  const resolved=await fs.realpath(root);
  if(path.relative(root,resolved)||!(await fs.lstat(root)).isDirectory())throw Error('Invalid update archive root.');
  let total=0;
  const folders=[root];
  while(folders.length){
    for(const entry of await fs.readdir(folders.pop(),{withFileTypes:true})){
      const location=path.join(entry.parentPath,entry.name);
      if(entry.isDirectory())folders.push(location);
      else if(entry.isSymbolicLink()){
        if(!allowLinks||!isChild(root,await fs.realpath(location)))
          throw Error('The update archive contains an unsafe symbolic link.');
      }else if(entry.isFile()){
        total+=(await fs.stat(location)).size;
        if(total>expandedSize)throw Error('The update archive exceeds its signed expanded size.');
      }else throw Error('The update archive contains an unsupported file type.');
    }
  }
  return root;
}
module.exports={extractUpdate,isChild};
