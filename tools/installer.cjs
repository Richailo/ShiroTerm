'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {version}=require('../package.json');

const root=path.resolve(__dirname,'..');
const release=process.env.SHIROTERM_PACKAGE_OUT||path.join(root,'release');
const label='ShiroTerm-'+version+'-'+process.platform+'-'+process.arch;
const packaged=path.join(release,'ShiroTerm-'+process.platform+'-'+process.arch);

function run(program,args){
  execFileSync(program,args,{stdio:'inherit',windowsHide:true});
}
function windowsInstaller(){
  const arch=process.arch==='arm64'?'arm64':'x64compatible';
  const locations=[process.env.SHIROTERM_ISCC,
    path.join(process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)','Inno Setup 6','ISCC.exe'),
    path.join(process.env.ProgramFiles||'C:\\Program Files','Inno Setup 6','ISCC.exe')];
  const compiler=locations.find(location=>location&&fs.existsSync(location));
  if(!compiler)throw Error('Inno Setup 6 is required to build the Windows installer.');
  const signing=[];
  if(process.env.SHIROTERM_WINDOWS_SIGNING_PUBLISHER){
    const powerShell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const helper=path.join(__dirname,'windows-signing.ps1');
    // Inno expands $q to a quote and $f to the quoted installer or uninstaller path.
    signing.push('/DUseAuthenticode=1',
      '/Sshiroterm=$q'+powerShell+'$q -NoProfile -NonInteractive -File $q'+helper+'$q -Mode SignFile -Path $f');
  }
  if(process.env.GITHUB_ACTIONS==='true'&&process.env.GITHUB_REF?.startsWith('refs/tags/v')&&!signing.length)
    throw Error('A Windows release installer requires Authenticode signing.');
  run(compiler,['/DAppVersion='+version,'/DPackageDir='+packaged,'/DAppArch='+arch,
    '/O'+release,'/F'+label+'-setup',...signing,path.join(__dirname,'shiroterm.iss')]);
}
function linuxInstaller(){
  const architecture={x64:'amd64',arm64:'arm64'}[process.arch];
  if(!architecture)throw Error('Unsupported Debian package architecture');
  const staging=path.join(release,label+'-deb');
  fs.mkdirSync(path.join(staging,'DEBIAN'),{recursive:true});
  fs.mkdirSync(path.join(staging,'opt'),{recursive:true});
  fs.cpSync(packaged,path.join(staging,'opt','shiroterm'),{recursive:true});
  const applications=path.join(staging,'usr','share','applications');
  const icons=path.join(staging,'usr','share','pixmaps');
  fs.mkdirSync(applications,{recursive:true});
  fs.mkdirSync(icons,{recursive:true});
  fs.copyFileSync(path.join(root,'assets','shiroterm.png'),path.join(icons,'shiroterm.png'));
  fs.writeFileSync(path.join(applications,'shiroterm.desktop'),
    '[Desktop Entry]\nName=ShiroTerm\nExec=/opt/shiroterm/ShiroTerm\nIcon=shiroterm\nType=Application\nCategories=Network;TerminalEmulator;\n');
  fs.writeFileSync(path.join(staging,'DEBIAN','control'),[
    'Package: shiroterm','Version: '+version.replace('-','~'),'Architecture: '+architecture,
    'Maintainer: ShiroTerm contributors',
    'Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libasound2 | libasound2t64, libgbm1',
    'Description: SSH, SFTP and Serial Console client with WinBox integration',''
  ].join('\n'));
  run('/usr/bin/dpkg-deb',['--root-owner-group','--build',staging,path.join(release,label+'.deb')]);
}
function macInstaller(){
  const bundle=path.join(packaged,'ShiroTerm.app');
  if(process.env.GITHUB_REF?.startsWith('refs/tags/v'))
    run('/usr/bin/codesign',['--verify','--deep','--strict',bundle]);
  run('/usr/bin/hdiutil',['create','-volname','ShiroTerm','-srcfolder',bundle,
    '-format','UDZO','-ov',path.join(release,label+'.dmg')]);
}
if(!fs.existsSync(packaged))throw Error('Build the native ShiroTerm package before its installer.');
const build={win32:windowsInstaller,linux:linuxInstaller,darwin:macInstaller}[process.platform];
if(!build)throw Error('Unsupported platform.');
build();
