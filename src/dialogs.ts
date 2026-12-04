export interface DialogOptions {
  title?:string;message:string;detail?:string;buttons:string[];
  cancelId?:number;defaultId?:number;type?:string;
}
type Entry={options:DialogOptions;resolve:(response:number)=>void};
const queue:Entry[]=[];
let showing=false;

function next(){
  const item=queue.shift();
  if(!item){showing=false;return;}
  showing=true;
  const {options,resolve}=item;
  const cancel=options.cancelId??0;
  const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
  const panel=document.createElement('dialog');
  panel.className='shiro-dialog';
  panel.setAttribute('aria-labelledby','shiro-dialog-title');
  panel.setAttribute('aria-describedby','shiro-dialog-message');
  const title=document.createElement('h2');
  title.id='shiro-dialog-title';title.textContent=options.title||'Confirm action';
  const message=document.createElement('p');
  message.id='shiro-dialog-message';message.textContent=options.message;
  panel.append(title,message);
  if(options.detail){
    const detail=document.createElement('p');detail.className='shiro-dialog-detail';
    detail.textContent=options.detail;panel.append(detail);
  }
  const actions=document.createElement('div');actions.className='shiro-dialog-actions';
  let finished=false;
  const finish=(response:number)=>{
    if(finished)return;
    finished=true;
    if(panel.open)panel.close();
    panel.remove();
    if(previous?.isConnected)previous.focus();
    resolve(response);queueMicrotask(next);
  };
  options.buttons.forEach((label,index)=>{
    const button=document.createElement('button');button.type='button';button.textContent=label;
    button.className=index===cancel&&options.buttons.length>1?'secondary-button':
      options.type==='warning'?'shiro-dialog-danger':'primary-button';
    button.addEventListener('click',()=>finish(index));actions.append(button);
  });
  panel.append(actions);
  panel.addEventListener('cancel',event=>{event.preventDefault();finish(cancel);});
  panel.addEventListener('close',()=>finish(cancel));
  (document.querySelector('.app')||document.body).append(panel);
  try{
    panel.showModal();
    const focus=actions.children[cancel] as HTMLElement|undefined;
    focus?.focus();
  }catch{finish(cancel);}
}

export function showActionDialog(options:DialogOptions):Promise<number>{
  return new Promise(resolve=>{queue.push({options,resolve});if(!showing)next();});
}
export async function confirmAction(message:string,title='Confirm action',action='Continue'):Promise<boolean>{
  return await showActionDialog({title,message,buttons:['Cancel',action],cancelId:0,type:'warning'})===1;
}
export function connectNativeDialogs(){
  window.shiro?.onAppDialog?.(request=>{
    void showActionDialog(request.options).then(response=>window.shiro.answerAppDialog(request.id,response)).catch(()=>{});
  });
}
