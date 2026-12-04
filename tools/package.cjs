'use strict';
const fs=require('node:fs');
const path=require('node:path');
const packager=require('@electron/packager');
const {buildSerial,buildWinBoxAutoFill}=require('./build-native.cjs');
const root=path.resolve(__dirname,'..');
const platform=process.argv[2]||process.platform;
const arch=process.argv[3]||process.arch;
if(!['win32','linux','darwin'].includes(platform)||!['x64','arm64'].includes(arch))
  throw Error('Supported packages: win32/linux/darwin, x64/arm64');
const allowed=new Set(['dist','electron','assets','node_modules','package.json','LICENSE','THIRD_PARTY_NOTICES.md','server']);
const support=new Set(['electron/update-public.pem','electron/update-install.sh',
  'electron/update-install.ps1','server','server/lib','server/lib/releases.cjs','server/lib/update-archive.cjs','server/lib/vaultwarden.cjs','server/lib/errors.cjs']);
packager({dir:root,name:'ShiroTerm',executableName:'ShiroTerm',platform,arch,
  extraResource:[buildSerial(platform,arch),buildWinBoxAutoFill(platform,arch)].filter(Boolean),
  out:process.env.SHIROTERM_PACKAGE_OUT||path.join(root,'release'),overwrite:true,asar:true,prune:true,
  ...(process.env.SHIROTERM_ELECTRON_ZIP_DIR?{electronZipDir:process.env.SHIROTERM_ELECTRON_ZIP_DIR}:{}),
  ...(process.env.SHIROTERM_PACKAGE_TMP?{tmpdir:process.env.SHIROTERM_PACKAGE_TMP}:{}),
  ...(platform!=='darwin'?{icon:path.join(root,'assets',platform==='win32'?'shiroterm.ico':'shiroterm.png')}:
    {appBundleId:'pl.shiroterm.desktop',...(process.env.SHIROTERM_MAC_SIGN_IDENTITY?
      {osxSign:{identity:process.env.SHIROTERM_MAC_SIGN_IDENTITY}}:{})}),
  appCopyright:'Copyright (c) 2026 Richailo',
  win32metadata:{CompanyName:'Richailo',FileDescription:'ShiroTerm SSH and SFTP client',ProductName:'ShiroTerm'},
  ignore:name=>{
    if(!name)return false;
    const relative=name.replace(/^[/\\]+/,'').replaceAll('\\','/');
    return !allowed.has(relative.split('/')[0])||
      (relative.startsWith('electron/')&&!relative.endsWith('.cjs')&&!support.has(relative))||
      (relative.startsWith('server/')&&!support.has(relative))||
      /^node_modules\/(\.bin|\.cache)(\/|$)/.test(relative);
  }
}).then(folders=>{
  for(const folder of folders){
    for(const file of ['README.md','THIRD_PARTY_NOTICES.md'])
      fs.copyFileSync(path.join(root,file),path.join(folder,file));
    fs.copyFileSync(path.join(root,'LICENSE'),path.join(folder,'LICENSE-ShiroTerm.txt'));
    if(platform==='linux'){
      fs.copyFileSync(path.join(root,'assets','shiroterm.png'),path.join(folder,'shiroterm.png'));
      fs.copyFileSync(path.join(root,'assets','shiroterm.desktop'),path.join(folder,'shiroterm.desktop'));
    }
    console.log(folder);
  }
}).catch(error=>{console.error(error);process.exitCode=1;});
