import './require-harness.ts';
import assert from 'node:assert/strict';
import {createECDH,randomBytes} from 'node:crypto';
import {test} from 'node:test';
import {base,browser,overflow,signIn,skip} from './dashboard-browser-fixture.ts';

for(const width of [390,1440]){
  test(`owner notification settings work at ${width}px`,async t=>{
    if(skip())return t.skip(skip() as string);
    const page=await browser!.newPage({viewport:{width,height:900}});
    try{
      const key=createECDH('prime256v1');
      const endpoint='https://fcm.googleapis.com/fcm/send/fixture-'+width;
      await page.addInitScript(subscription=>{
        const push={endpoint:subscription.endpoint,toJSON:()=>subscription,unsubscribe:async()=>true};
        Object.defineProperty(Notification,'permission',{get:()=>'granted'});
        Object.defineProperty(ServiceWorkerRegistration.prototype,'pushManager',{get:()=>({subscribe:async()=>push,getSubscription:async()=>push})});
      },{endpoint,keys:{p256dh:key.generateKeys().toString('base64url'),auth:randomBytes(16).toString('base64url')}});
      const settings=page.getByRole('button',{name:'Notifications',exact:true});
      await page.goto(base);
      const dialog=page.getByRole('dialog',{name:'Notifications'});
      const devices=dialog.getByText('Send notifications to your devices',{exact:true});
      // Everyone who can read the dashboard reads its warnings; only an owner sets where pushes go (#1104).
      await settings.click({timeout:5000});
      assert.ok(await dialog.getByText('No warnings.',{exact:true}).isVisible());
      assert.equal(await devices.isVisible(),false,'a reader without a session gets no device settings');
      await signIn(page);
      await settings.click({timeout:5000});
      await devices.click();
      await dialog.getByRole('textbox',{name:'Device name'}).fill(`Fixture ${width}`);
      await dialog.getByRole('button',{name:'Enable on this device'}).click({timeout:5000});
      await dialog.getByRole('group',{name:`Fixture ${width}`}).waitFor();
      const device=dialog.getByRole('group',{name:`Fixture ${width}`});
      // Five kinds and the lock-screen switch (#955).
      assert.equal(await device.getByRole('checkbox').count(),6);
      assert.equal(await device.getByRole('checkbox',{name:'Hide goal names on the lock screen'}).isChecked(),false);
      assert.equal(await dialog.getByRole('checkbox',{name:'Superagent escalations'}).isChecked(),true);
      await Promise.all([page.waitForResponse(response=>response.url().endsWith('/api/notifications')&&response.request().method()==='POST'),
        dialog.getByRole('checkbox',{name:'Warnings'}).uncheck()]);
      // The rows are drawn anew after each change: the keyboard stays on the checkbox it was on.
      const idle=dialog.getByRole('checkbox',{name:'Idle'}),focused=(box:typeof idle)=>box.evaluate(node=>node===document.activeElement);
      await idle.focus();
      for(let press=0;press<2;press++){
        await Promise.all([page.waitForResponse(response=>response.url().endsWith('/api/notifications')&&response.request().method()==='POST'),page.keyboard.press('Space')]);
        await page.waitForFunction(()=>!document.querySelector('#notification-devices fieldset:disabled'));
        assert.equal(await focused(idle),true,'focus after change '+(press+1));
      }
      await dialog.getByRole('button',{name:'Close',exact:true}).click();
      await page.reload();
      await settings.click();
      await devices.click();
      const warnings=dialog.getByRole('checkbox',{name:'Warnings'});
      await warnings.waitFor();
      assert.equal(await warnings.isChecked(),false);
      const hide=dialog.getByRole('checkbox',{name:'Hide goal names on the lock screen'});
      await Promise.all([page.waitForResponse(response=>response.url().endsWith('/api/notifications')&&response.request().method()==='POST'),hide.check()]);
      assert.equal(await hide.isChecked(),true);
      assert.equal(await warnings.isChecked(),false,'the switch keeps the device\'s kinds');
      assert.equal(await overflow(page),0);
      await dialog.getByRole('button',{name:'Remove device'}).click();
      await dialog.getByRole('group',{name:`Fixture ${width}`}).waitFor({state:'detached'});
      assert.equal(await dialog.getByRole('button',{name:'Enable on this device'}).isVisible(),true);
      assert.ok(await page.evaluate(async()=>!!(await navigator.serviceWorker.getRegistration('/'))?.active));
    } finally {await page.close();}
  });
}
