'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright-core');
const {fixture,ADMIN_PASSWORD}=require('./helpers.cjs');
(async()=>{
  const f=await fixture();let browser;
  try{
    browser=await chromium.launch({headless:true,
      ...(process.env.SHIROTERM_CHROMIUM?{executablePath:process.env.SHIROTERM_CHROMIUM}:
        process.platform==='win32'?{executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'}:{channel:'chrome'})});
    const pending=(await f.request('/v1/device/start',{body:{label:'Demo Windows desktop'}})).body;
    const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(f.base+'/console?code='+pending.code);
    await page.locator('#login-panel').waitFor();
    await page.locator('#login-form [name=username]').fill('admin');
    await page.locator('#login-form [name=password]').fill(ADMIN_PASSWORD);
    await page.locator('#login-form button').click();
    await page.locator('#dashboard').waitFor();
    await page.getByText('Authorize “Demo Windows desktop”?',{exact:false}).waitFor();
    await page.getByRole('button',{name:'Approve device',exact:true}).click();
    await page.getByText('Device approved. You can return to ShiroTerm.',{exact:true}).waitFor();
    const approved=await f.request('/v1/device/poll',{body:{id:pending.id,secret:pending.secret}});
    assert.equal(approved.body.status,'approved');
    await page.getByRole('button',{name:'Refresh devices'}).click();
    await page.locator('#devices').getByText('Demo Windows desktop',{exact:true}).waitFor();
    const {randomBytes}=require('node:crypto');
    const blob=()=>({salt:randomBytes(16).toString('base64'),iv:randomBytes(12).toString('base64'),
      tag:randomBytes(16).toString('base64'),data:randomBytes(48).toString('base64')});
    const first=blob(),second=blob(),headers={Authorization:'Bearer '+approved.body.token};
    assert.equal((await f.request('/v1/snapshot',{method:'PUT',headers,body:{expected_revision:0,blob:first}})).status,200);
    assert.equal((await f.request('/v1/snapshot',{method:'PUT',headers,body:{expected_revision:1,blob:second}})).status,200);
    await page.locator('#vault-history').getByText('Version 2 · Current',{exact:true}).waitFor();
    await page.locator('#vault-history').getByText('Version 1',{exact:true}).waitFor();
    await page.locator('#vault-history .list-row').filter({hasText:'Version 1'}).getByRole('button',{name:'Restore',exact:true}).click();
    await page.locator('dialog.app-confirm').getByRole('button',{name:'Restore',exact:true}).click();
    await page.locator('#vault-history').getByText('Version 3 · Current',{exact:true}).waitFor();
    await page.locator('#vault-history').getByText(/restored from 1/).waitFor();
    assert.deepEqual((await f.request('/v1/snapshot',{headers})).body.blob,first);
    assert.deepEqual((await f.request('/v1/history/2',{headers})).body.blob,second);

    await page.locator('#user-form [name=username]').fill('demo-user');
    await page.locator('#user-form [name=password]').fill('demo-account-password-fixture');
    await page.getByRole('button',{name:'Create account',exact:true}).click();
    await page.locator('#users').getByText('demo-user',{exact:true}).waitFor();
    let connected=false,submittedServer='';
    await page.route('**/console/api/vault/status',route=>route.fulfill({json:{
      configured:true,connected,server:'https://vault.example.test',account:'a'.repeat(60)+'@example.test',itemCount:3,expiresInSeconds:600
    }}));
    await page.route('**/console/api/vault/connect',route=>{
      const input=route.request().postDataJSON();
      submittedServer=input.server;
      connected=input.code==='123456';
      return connected?route.fulfill({json:{}}):route.fulfill({status:400,json:{error:'Invalid test code'}});
    });
    await page.route('**/console/api/vault/disconnect',route=>{
      connected=false;return route.fulfill({json:{}});
    });
    await page.reload();
    const form=page.locator('#vault-form');
    await form.waitFor();
    const address=form.locator('[name=server]');
    assert.equal(await address.inputValue(),'https://vault.example.test');
    for(const width of [1440,768,390,320]){
      await page.setViewportSize({width,height:700});
      await form.locator('..').screenshot({path:path.resolve(__dirname,'../../tests/screenshots/console-vault-'+width+'.png')});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Console overflows at '+width);
      assert.ok(await form.evaluate(el=>{
        const box=el.closest('.card').getBoundingClientRect();
        const controls=[...el.querySelectorAll('input,button')].map(node=>node.getBoundingClientRect());
        return controls.every((r,i)=>r.left>=box.left+12&&r.right<=box.right-12&&
          (!i||r.top-controls[i-1].bottom>=12));
      }),'Vaultwarden fields must have room at '+width);
    }
    const submit=async code=>{
      await form.locator('[name=email]').fill('fixture@example.test');
      await form.locator('[name=password]').fill('fixture-password');
      await form.locator('[name=code]').fill(code);
      await form.locator('button').click();
    };
    await address.fill('https://second.example.test');
    await page.evaluate(()=>refreshVault());
    assert.equal(await address.inputValue(),'https://second.example.test');
    await submit('000000');
    const feedback=page.locator('#vault-feedback');
    await feedback.filter({hasText:'Invalid test code'}).waitFor({timeout:3000});
    assert.equal(submittedServer,'https://second.example.test');
    assert.equal(await address.inputValue(),submittedServer);
    assert.ok(await feedback.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight&&el.getBoundingClientRect().top>=0));
    assert.equal(await form.locator('[name=email]').inputValue(),'fixture@example.test');
    assert.equal(await form.locator('[name=password]').inputValue(),'');
    assert.equal(await form.locator('[name=code]').inputValue(),'');
    await submit('123456');
    await page.locator('#lock-vault').waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Long Vaultwarden account must wrap');
    await page.locator('#lock-vault').click();
    await form.waitFor();
    assert.equal(await address.inputValue(),'https://vault.example.test');
    assert.equal(await form.locator('[name=email]').inputValue(),'');
    await page.setViewportSize({width:1440,height:1000});
    await page.screenshot({path:path.resolve(__dirname,'..','..','validation-server-console.png'),fullPage:true});
    await page.getByRole('button',{name:'Revoke',exact:true}).click();
    await page.locator('dialog.app-confirm').getByRole('button',{name:'Revoke',exact:true}).click();
    await page.getByText('No desktops have been authorized yet.',{exact:true}).waitFor();
    assert.equal((await f.request('/v1/snapshot',{headers:{Authorization:'Bearer '+approved.body.token}})).status,401);
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await page.locator('#login-panel').waitFor();
    assert.deepEqual(errors,[]);
    console.log('SERVER_PORTAL_LOGIN_PAIRING_USERS_AND_RESPONSIVE_LAYOUT_PASS');
  }finally{await browser?.close();await f.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
