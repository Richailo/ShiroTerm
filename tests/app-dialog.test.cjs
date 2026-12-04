'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createAppDialog}=require('../electron/app-dialog.cjs');
function fixture(){
  let handler;const sent=[];
  const dialog=createAppDialog({showOpenDialog:async()=>({canceled:true}),showSaveDialog:async()=>({canceled:true})},
    {handle(name,fn){assert.equal(name,'app-dialog:answer');handler=fn;}});
  const contents=new EventEmitter();
  Object.assign(contents,{mainFrame:{},isDestroyed:()=>false,send:(channel,request)=>sent.push({channel,...request})});
  const window={webContents:contents,isDestroyed:()=>false};
  const reply=(id,response,event={sender:contents,senderFrame:contents.mainFrame})=>handler(event,id,response);
  return {dialog,sent,window,contents,reply};
}
test('in-app confirmations accept a single valid response from the original main frame',async()=>{
  const f=fixture(),pending=f.dialog.showMessageBox(f.window,{message:'Test',buttons:['Cancel','Delete'],cancelId:0});
  assert.equal(f.sent[0].channel,'app-dialog:request');
  const id=f.sent[0].id;
  assert.equal(f.reply(id,1,{sender:{},senderFrame:{}}),false);
  assert.equal(f.reply(id,1,{sender:f.contents,senderFrame:{}}),false);
  assert.equal(f.reply(id,3),false);
  assert.equal(f.reply(id,1),true);
  assert.equal(f.reply(id,1),false);
  assert.deepEqual(await pending,{response:1});
});
test('window navigation and renderer termination fail closed',async()=>{
  const f=fixture();
  const a=f.dialog.showMessageBox(f.window,{message:'Trust?',buttons:['Trust','Cancel'],cancelId:1});
  f.contents.emit('did-start-navigation',{},'file:///other',false,true);
  assert.deepEqual(await a,{response:1});
  const b=f.dialog.showMessageBox(f.window,{message:'Delete?',buttons:['Cancel','Delete'],cancelId:0});
  f.contents.emit('render-process-gone');
  assert.deepEqual(await b,{response:0});
});
