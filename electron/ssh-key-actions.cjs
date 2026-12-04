'use strict';
const fs=require('node:fs/promises');
const {readPrivateKey}=require('./ssh-auth.cjs');
const keys=require('./ssh-keys.cjs');
const {equal}=require('./sync-merge.cjs');
function checkMetadata(row,expected){
  if(expected!==undefined&&!equal(keys.metadata(row),expected))throw Error('The SSH key changed on another device. Reopen the key before editing.');
}
const {installPublicKey}=require('./authorized-key.cjs');

function registerSshKeys({ipcMain,dialog,clipboard,getWindow,store,getConnections}){
  const vaultGuard=()=>{
    const vault=store.activeVaultId;
    return ()=>{
      if(store.activeVaultId!==vault)throw Error('The active vault changed. Retry in the correct vault.');
    };
  };
  const confirm=async(message,detail,action)=>{
    const result=await dialog.showMessageBox(getWindow(),{type:'warning',
      title:'ShiroTerm SSH Keys',message,detail,buttons:['Cancel',action],defaultId:0,cancelId:0});
    return result.response===1;
  };
  ipcMain.handle('sshkeys:generate',async(_event,input)=>{
    const checkVault=vaultGuard();
    const row=await keys.generateRecord(store.safeStorage,input);
    checkVault();
    return store.putSshKey(row);
  });
  ipcMain.handle('sshkeys:import',async(_event,input)=>{
    const checkVault=vaultGuard();
    const selection=await dialog.showOpenDialog(getWindow(),{title:'Import SSH private key',
      properties:['openFile'],filters:[{name:'SSH private keys',extensions:['*']}]});
    if(selection.canceled)return null;
    checkVault();
    const data=readPrivateKey(selection.filePaths[0]);
    try{return store.putSshKey(keys.createRecord(store.safeStorage,data,input));}
    finally{data.fill(0);}
  });
  ipcMain.handle('sshkeys:edit',(_event,id,input,expected)=>{
    const row=store.sshKey(id);checkMetadata(row,expected);
    return store.putSshKey(keys.editRecord(store.safeStorage,row,input));
  });
  ipcMain.handle('sshkeys:remove',async(_event,id,expected)=>{
    const checkVault=vaultGuard();
    const row=store.sshKey(id);
    checkMetadata(row,expected);
    if(!await confirm('Delete '+row.Name+'?','This also removes its host assignments.','Delete'))return false;
    checkVault();
    if(store.sshKey(id)!==row)throw Error('The key changed. Review it and try again.');
    store.removeSshKey(id);
    return true;
  });
  ipcMain.handle('sshkeys:assign',(_event,id,hosts,expected)=>{
    if(expected!==undefined&&!equal(store.config.Sessions.filter(h=>h.KeyId===id).map(h=>h.Id).sort(),[...expected].sort()))throw Error('Host assignments changed on another device. Review them again.');
    store.assignSshKey(id,hosts);return true;
  });
  ipcMain.handle('sshkeys:copy',(_event,id)=>{clipboard.writeText(store.sshKey(id).PublicKey);return true;});
  ipcMain.handle('sshkeys:export',async(_event,id,privateKey)=>{
    const checkVault=vaultGuard();
    const row=store.sshKey(id);
    const isPrivate=privateKey===true;
    if(isPrivate&&!await confirm('Export private key '+row.Name+'?',
      row.Protected?'The exported key retains its passphrase protection.':
        'The exported file is readable without a passphrase. Choose a directory accessible only to you.',
      'Export private key'))return false;
    const basename=row.Name.replace(/[^\p{L}\p{N}_.-]/gu,'_').replace(/^\.+/,'')||'ssh-key';
    const result=await dialog.showSaveDialog(getWindow(),{
      title:isPrivate?'Export SSH private key':'Export SSH public key',
      defaultPath:basename+(isPrivate?'':'.pub')
    });
    if(result.canceled||!result.filePath)return false;
    checkVault();
    if(store.sshKey(id)!==row)throw Error('The key changed. Review it and try again.');
    const data=isPrivate?Buffer.from(keys.open(store.safeStorage,row).privateKey,'base64'):
      Buffer.from(row.PublicKey+'\n');
    let file;
    try{
      file=await fs.open(result.filePath,'wx',0o600);
      await file.writeFile(data);
      await file.sync();
    }catch(error){
      if(error.code==='EEXIST')throw Error('Choose a new filename to avoid replacing an existing file.');
      if(file){await file.close();file=null;await fs.rm(result.filePath,{force:true}).catch(()=>{});}
      throw Error('Could not export the SSH key.');
    }finally{data.fill(0);await file?.close();}
    return true;
  });
  ipcMain.handle('sshkeys:install',async(_event,id,sessionId)=>{
    const checkVault=vaultGuard();
    const row=store.sshKey(id);
    const connection=getConnections();
    const record=connection.sessions.get(sessionId);
    if(!record?.ready||record.closing||record.vaultId!==store.activeVaultId)
      throw Error('Connect to the destination with SSH or SFTP in this vault first.');
    const address=record.profile.Host+':'+record.profile.Port;
    if(!await confirm('Install '+row.Name+' on '+address+'?',
      'The authenticated account '+record.username+' will receive '+row.Fingerprint+
      ' in ~/.ssh/authorized_keys. This permits future logins with the corresponding private key.',
      'Install public key'))return false;
    checkVault();
    if(connection.sessions.get(sessionId)!==record||!record.ready||record.closing||
       store.sshKey(id)!==row)throw Error('The key or active SSH session changed.');
    return installPublicKey(record.client,row.PublicKey);
  });
}
module.exports={registerSshKeys};
