'use strict';
const $=id=>document.getElementById(id);
let session={authenticated:false};
let latestServerRelease='';
let historyVersion=null,historyGeneration=0,vaultRefreshBusy=false,vaultListKey='';
const pendingCode=new URL(location.href).searchParams.get('code')||'';
if(location.search)history.replaceState(null,'','/console');
const dialogQueue=[];
let dialogActive=false;
function confirmAction(message,title='Confirm action',label='Continue'){
  return new Promise(resolve=>{
    dialogQueue.push({message,title,label,resolve});if(!dialogActive)showNextDialog();
  });
}
function showNextDialog(){
  const item=dialogQueue.shift();
  if(!item){dialogActive=false;return;}
  dialogActive=true;
  const panel=document.createElement('dialog');panel.className='app-confirm';
  panel.setAttribute('aria-labelledby','confirm-heading');
  panel.setAttribute('aria-describedby','confirm-message');
  const title=document.createElement('h2');title.id='confirm-heading';title.textContent=item.title;
  const message=document.createElement('p');message.id='confirm-message';message.textContent=item.message;
  const actions=document.createElement('div');actions.className='actions';
  const cancel=document.createElement('button');cancel.type='button';cancel.className='secondary';cancel.textContent='Cancel';
  const accept=document.createElement('button');accept.type='button';accept.className='confirm-danger';accept.textContent=item.label;
  const previous=document.activeElement;let finished=false;
  function finish(ok){
    if(finished)return;finished=true;
    if(panel.open)panel.close();panel.remove();
    if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();
    item.resolve(ok);queueMicrotask(showNextDialog);
  }
  cancel.addEventListener('click',()=>finish(false));accept.addEventListener('click',()=>finish(true));
  panel.addEventListener('cancel',e=>{e.preventDefault();finish(false);});
  panel.addEventListener('close',()=>finish(false));
  actions.append(cancel,accept);panel.append(title,message,actions);document.body.append(panel);
  try{panel.showModal();cancel.focus();}catch{finish(false);}
}
function notice(message,error=false){$('notice').textContent=message;$('notice').classList.toggle('error',error);$('notice').hidden=!message;}
async function api(route,body){
  const response=await fetch(route,{method:body===undefined?'GET':'POST',credentials:'same-origin',
    headers:body===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':session.csrf||''},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(120000)});
  const data=await response.json();
  if(!response.ok){
    if(response.status===401){session={authenticated:false};renderSession();}
    throw Error(data.error||'Request failed');
  }
  return data;
}
function vaultFeedback(message,error=false){
  const feedback=$('vault-feedback');
  feedback.textContent=message;feedback.classList.toggle('error',error);feedback.hidden=!message;
  if(message)feedback.scrollIntoView({block:'nearest'});
}
async function action(control,task,report=notice){
  control.disabled=true;report('');
  try{await task();}catch(error){
    const show=session.authenticated?report:notice;
    show(error.message||'The server could not complete this request.',true);
  }
  finally{control.disabled=false;}
}
function row(title,detail,label,task){
  const root=document.createElement('div');root.className='list-row';
  const content=document.createElement('div'),name=document.createElement('strong'),note=document.createElement('small');
  name.textContent=title;note.textContent=detail;content.append(name,note);root.append(content);
  if(label){const button=document.createElement('button');button.textContent=label;button.className='quiet danger';
    button.addEventListener('click',()=>void action(button,task));root.append(button);}
  return root;
}
function empty(target,message){const p=document.createElement('p');p.className='empty';p.textContent=message;target.append(p);}
function renderSession(){
  $('login-panel').hidden=session.authenticated;$('dashboard').hidden=!session.authenticated;
  $('logout').hidden=!session.authenticated;$('identity').textContent=session.user||'';
  $('admin-panel').hidden=!session.admin;
  $('updates-panel').hidden=!session.admin;
  if(!session.authenticated){
    vaultFeedback('');$('vault-form').reset();$('vault-form').hidden=true;
    $('lock-vault').hidden=true;$('vault-state').textContent='';
    for(const id of ['devices','users','vaults','history-vault','vault-history'])$(id).replaceChildren();
    $('history-current').textContent='';historyVersion=null;historyGeneration++;vaultListKey='';
    for(const input of document.querySelectorAll('input[type=password]'))input.value='';
  }
}
async function refreshDevices(){
  const data=await api('/console/api/devices');$('devices').replaceChildren();
  for(const device of data.devices)$('devices').append(row(device.label,
    'Authorized '+new Date(device.created*1000).toLocaleDateString()+' · expires '+new Date(device.expires*1000).toLocaleDateString(),
    'Revoke',async()=>{
      if(!await confirmAction('Revoke access for '+device.label+'?','Revoke device','Revoke'))return;
      await api('/console/api/device/revoke',{id:device.id});await refreshDevices();notice('Device access revoked.');
    }));
  if(!data.devices.length)empty($('devices'),'No desktops have been authorized yet.');
}
async function refreshVaultHistory(){
  const id=$('history-vault').value;
  const user=session.user,generation=++historyGeneration;
  if(!id){$('vault-history').replaceChildren();return;}
  const data=await api('/console/api/vault-history?vault='+encodeURIComponent(id));
  if(!session.authenticated||session.user!==user||generation!==historyGeneration||$('history-vault').value!==id)return;
  historyVersion={id,revision:data.revision};
  $('history-current').textContent=data.revision?'Current revision: '+data.revision:'No revisions yet';
  $('vault-history').replaceChildren();
  for(const item of data.versions){
    const current=item.revision===data.revision;
    const restored=item.kind==='restore'?' · restored from '+item.source_revision:'';
    $('vault-history').append(row('Version '+item.revision+(current?' · Current':''),
      new Date(item.updated*1000).toLocaleString()+' · '+item.actor+restored,
      current?'':'Restore',async()=>{
        if(!await confirmAction('Restore version '+item.revision+'? A new encrypted revision will be created and unlocked desktops will reconcile it automatically.','Restore version','Restore'))return;
        try{
          await api('/console/api/vault-restore',{vaultId:id,revision:item.revision,expected_revision:data.revision});
          notice('Version restored as a new revision.');
        }finally{await refreshVaults(true);}
      }));
  }
  if(!data.versions.length)empty($('vault-history'),'No saved versions yet.');
}
async function refreshVaults(force=false){
  if(vaultRefreshBusy)return;
  vaultRefreshBusy=true;
  const user=session.user;
  try{
    const data=await api('/v1/profile-vaults');
    if(!session.authenticated||session.user!==user)return;
    const key=JSON.stringify(data.vaults);
    const select=$('history-vault'),previous=select.value;
    if(key!==vaultListKey){
      vaultListKey=key;$('vaults').replaceChildren();select.replaceChildren();
      for(const vault of data.vaults){
        $('vaults').append(row(vault.name,vault.revision?'Version '+vault.revision+' · '+new Date(vault.updated*1000).toLocaleString():'No saved version yet'));
        const option=document.createElement('option');option.value=vault.id;option.textContent=vault.name;select.append(option);
      }
      if(data.vaults.some(v=>v.id===previous))select.value=previous;
    }
    const selected=data.vaults.find(v=>v.id===select.value);
    if(force||!historyVersion||historyVersion.id!==selected?.id||historyVersion.revision!==selected?.revision)
      await refreshVaultHistory();
  }finally{vaultRefreshBusy=false;}
}
$('history-vault').addEventListener('change',()=>{
  historyVersion=null;$('vault-history').replaceChildren();
  void refreshVaultHistory().catch(error=>notice(error.message,true));
});
setInterval(()=>{if(session.authenticated)void refreshVaults().catch(()=>{});},3000);
async function refreshVault(){
  const current=session;
  const data=await api('/console/api/vault/status');
  if(current!==session||!session.authenticated)return;
  const form=$('vault-form'),showForm=data.configured&&!data.connected;
  if(form.hidden&&showForm)form.elements.server.value=data.server||'';
  if(!form.hidden&&!showForm)form.reset();
  if(form.hidden===showForm||!data.configured)vaultFeedback('');
  $('vault-state').textContent=!data.configured?'Vaultwarden is optional and has not been enabled by this server’s administrator.':
    data.connected?'Connected as '+data.account+' · '+data.itemCount+' logins · locks in '+Math.ceil(data.expiresInSeconds/60)+' minutes':
      'Use an HTTPS address approved by your Sync Server administrator.';
  form.hidden=!showForm;$('lock-vault').hidden=!data.connected;
}
async function refreshUsers(){
  if(!session.admin)return;
  const data=await api('/console/api/users');$('users').replaceChildren();
  for(const user of data.users)$('users').append(row(user.username,
    (user.admin?'Administrator':'User')+(user.enabled?'':' · disabled'),
    user.username!==session.user?(user.enabled?'Disable':'Enable'):'',async()=>{
      if(user.enabled&&!await confirmAction('Disable '+user.username+' and revoke their connected devices?','Disable account','Disable'))return;
      await api('/console/api/user/'+(user.enabled?'disable':'enable'),{username:user.username});
      await refreshUsers();notice(user.enabled?'Account disabled.':'Account enabled.');
    }));
}
async function checkCode(){
  $('approve').disabled=true;
  const code=$('pair-code').value.trim().toUpperCase();
  const data=await api('/console/api/pairing?code='+encodeURIComponent(code));
  $('pair-description').textContent=data.approved?'This code has already been approved.':
    'Authorize “'+data.label+'”? Check that this code matches the one in your desktop app.';
  $('approve').disabled=data.approved;
}
async function loadDashboard(){
  await Promise.all([refreshDevices(),refreshVaults(),refreshVault(),refreshUsers(),refreshUpdates()]);
  if($('pair-code').value)await checkCode();
}
async function refreshUpdates(){
  if(!session.admin)return;
  const state=await api('/console/api/updates');
  latestServerRelease=state.latest||'';
  $('updates-summary').textContent='Installed '+state.current+
    (state.latest?' · Latest verified '+state.latest:'')+
    ' · Sync protocol '+state.syncProtocol+
    (state.nextProtocol?' · Update protocol '+state.nextProtocol:'')+
    (state.configured?' · '+(state.message||state.phase):' · Host updater is unavailable');
  $('updates-changelog').textContent=state.notes||'';
  $('updates-changelog').hidden=!state.notes;
  $('updates-check').hidden=!state.configured;
  $('updates-install').hidden=state.phase!=='available';
  $('updates-history').replaceChildren(...state.history.map(item=>row(
    item.version+' · '+item.result,new Date(item.time).toLocaleString()+' · '+item.user)));
}
$('updates-check').addEventListener('click',event=>void action(event.currentTarget,async()=>{
  await api('/console/api/updates/check',{});notice('Update check queued.');
}));
$('updates-install').addEventListener('click',event=>void action(event.currentTarget,async()=>{
  if(!await confirmAction('Install signed ShiroTerm Server '+latestServerRelease+
    '? Synchronization will pause while the service restarts.','Install update','Install'))return;
  await api('/console/api/updates/install',{version:latestServerRelease});notice('Server update queued.');
}));
setInterval(()=>{if(session.admin)void refreshUpdates().catch(()=>{});},5000);
$('login-form').addEventListener('submit',event=>{
  event.preventDefault();const form=event.currentTarget;
  void action(form.querySelector('button'),async()=>{
    const input=Object.fromEntries(new FormData(form));form.elements.password.value='';
    session=await api('/console/api/login',input);renderSession();await loadDashboard();
  });
});
$('logout').addEventListener('click',event=>void action(event.currentTarget,async()=>{
  await api('/console/api/logout',{});session={authenticated:false};renderSession();notice('Signed out.');
}));
$('pair-code').value=pendingCode;
$('pair-code').addEventListener('input',()=>{$('approve').disabled=true;});
$('pair-form').addEventListener('submit',event=>{event.preventDefault();void action(event.currentTarget.querySelector('button'),checkCode);});
$('approve').addEventListener('click',event=>void action(event.currentTarget,async()=>{
  await api('/console/api/device/approve',{code:$('pair-code').value.trim().toUpperCase()});
  $('pair-description').textContent='Approved. Your desktop will finish connecting automatically.';
  $('pair-code').value='';notice('Device approved. You can return to ShiroTerm.');
  setTimeout(()=>void refreshDevices().catch(()=>{}),4000);
}).finally(()=>{if(!$('pair-code').value)$('approve').disabled=true;}));
$('refresh-devices').addEventListener('click',event=>void action(event.currentTarget,refreshDevices));
$('vault-form').addEventListener('submit',event=>{
  event.preventDefault();const form=event.currentTarget;
  void action(form.querySelector('button'),async()=>{
    const input=Object.fromEntries(new FormData(form));
    form.elements.password.value='';form.elements.code.value='';
    await api('/console/api/vault/connect',input);form.reset();await refreshVault();vaultFeedback('Vaultwarden connected.');
  },vaultFeedback);
});
$('lock-vault').addEventListener('click',event=>void action(event.currentTarget,async()=>{
  await api('/console/api/vault/disconnect',{});await refreshVault();vaultFeedback('Vaultwarden locked for all your connected desktops.');
},vaultFeedback));
$('user-form').addEventListener('submit',event=>{
  event.preventDefault();const form=event.currentTarget;
  void action(form.querySelector('button'),async()=>{
    const input=Object.fromEntries(new FormData(form));input.admin=form.elements.admin.checked;
    form.reset();await api('/console/api/users',input);await refreshUsers();notice('Account created.');
  });
});
$('password-form').addEventListener('submit',event=>{
  event.preventDefault();const form=event.currentTarget;
  void action(form.querySelector('button'),async()=>{
    const input=Object.fromEntries(new FormData(form));form.reset();
    await api('/console/api/password',input);await refreshDevices();notice('Password changed. Other sessions and desktops have been signed out.');
  });
});
void (async()=>{
  session=await api('/console/api/session');renderSession();
  if(session.authenticated)await loadDashboard();
})().catch(error=>notice(error.message,true));
setInterval(()=>{if(session.authenticated)void refreshVault().catch(()=>{});},30000);
