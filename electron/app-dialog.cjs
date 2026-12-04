'use strict';
const {randomUUID}=require('node:crypto');
// Keep file pickers native; all application confirmation/error messages use
// a modal rendered inside the authenticated desktop window.
function createAppDialog(nativeDialog,ipcMain){
  const pending=new Map();
  ipcMain.handle('app-dialog:answer',(event,id,response)=>{
    const entry=pending.get(id);
    if(!entry||event.sender!==entry.contents||event.senderFrame!==entry.contents.mainFrame||
       !Number.isInteger(response)||response<0||response>=entry.count)return false;
    entry.finish(response);return true;
  });
  return {
    showOpenDialog:(...args)=>nativeDialog.showOpenDialog(...args),
    showSaveDialog:(...args)=>nativeDialog.showSaveDialog(...args),
    showMessageBox(win,options){
      const buttons=options.buttons?.length?options.buttons:['OK'];
      const cancel=Number.isInteger(options.cancelId)?options.cancelId:buttons.length-1;
      const contents=win?.webContents;
      if(!contents||contents.isDestroyed()||win.isDestroyed())return Promise.resolve({response:cancel});
      return new Promise(resolve=>{
        const id=randomUUID();
        let timer;
        const finish=response=>{
          if(!pending.delete(id))return;
          clearTimeout(timer);
          contents.removeListener('destroyed',abort);
          contents.removeListener('render-process-gone',abort);
          contents.removeListener('did-start-navigation',navigation);
          resolve({response});
        };
        const abort=()=>finish(cancel);
        const navigation=(_event,_url,inPlace,mainFrame)=>{if(mainFrame&&!inPlace)abort();};
        pending.set(id,{contents,count:buttons.length,finish});
        contents.once('destroyed',abort);contents.once('render-process-gone',abort);
        contents.on('did-start-navigation',navigation);
        timer=setTimeout(abort,120000);timer.unref?.();
        try{contents.send('app-dialog:request',{id,options:{
          title:options.title||'ShiroTerm',message:String(options.message||''),
          detail:options.detail||'',type:options.type||'question',buttons,cancelId:cancel
        }});}catch{abort();}
      });
    }
  };
}
module.exports={createAppDialog};
