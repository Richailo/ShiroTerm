'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
for(const directory of ['electron','server','tools','tests']){
  for(const entry of fs.readdirSync(path.join(root,directory),{recursive:true})){
    if(/(^|[\\/])node_modules([\\/]|$)/.test(entry)||!entry.endsWith('.cjs'))continue;
    execFileSync(process.execPath,['--check',path.join(root,directory,entry)],{stdio:'inherit',windowsHide:true});
  }
}
execFileSync(process.execPath,[path.join(root,'node_modules','typescript','bin','tsc'),'--noEmit'],
  {cwd:root,stdio:'inherit',windowsHide:true});
