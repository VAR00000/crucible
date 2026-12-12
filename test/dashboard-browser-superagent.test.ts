import './require-harness.ts';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {test} from 'node:test';
import {superagentDashboardSnapshot} from './superagent-dashboard-fixture.ts';
import {fixture,nextDashboardPoll,now,open,overflow,recorded,recordedAction,shot,skip,states} from './dashboard-browser-fixture.ts';

for(const width of [390,1440])test(`Superagent page and hold decision at ${width}px`,async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const identity=snapshot.superagent!.registrations[0]!.superagent!;
  identity.permissions.push('start');
  identity.startGrants=[{project:'approved-project',repo:'repo',target:'main',checksHash:'a'.repeat(64),permissionsHash:'b'.repeat(64)}];
  const page=await open('phone-hold-after-replan',{width,snapshot});
  try{
    await page.locator('#banners .banner-fold > summary').click();
    await page.getByText('Superagent event unhandled: A ticket needs an owner decision.',{exact:false}).first().waitFor({timeout:5000});
    await page.getByText('Superagent escalation for lookout', {exact:false}).first().waitFor({timeout:5000});
    const ticket=page.locator('#now-needs .desk-ticket').first();
    await ticket.click();
    await page.locator('#desk-detail').getByRole('link',{name:'Superagent decision'}).first().click();
    const section=page.getByRole('region',{name:'Superagent',exact:true});
    await section.getByRole('region',{name:'Superagent decision',exact:true})
      .getByText('Use JSON for the response.',{exact:true}).waitFor({timeout:5000});
    assert.equal(new URL(page.url()).pathname,'/superagent');
    const bareText=await section.evaluate(region=>Array.from(region.childNodes)
      .filter(node=>node.nodeType===Node.TEXT_NODE).map(node=>node.textContent?.trim()).filter(Boolean));
    assert.deepEqual(bareText,[]);
    await page.getByRole('navigation',{name:'Pages'}).getByRole('link',{name:'Superagent'}).waitFor({timeout:5000});
    await section.getByText('Listening',{exact:true}).waitFor();
    await section.getByText('Not listening',{exact:true}).waitFor();
    await section.getByText('Wakes automatically',{exact:true}).waitFor();
    if(width<1024){
      // The page keeps the same side margins as the other pages on a phone (#677).
      for(const box of [await page.locator('#superagent-title').boundingBox(),await page.locator('.superagent-detector').boundingBox(),
        await section.locator('.superagent-section').first().boundingBox()]){
        assert.ok(box!.x>=12,'left margin '+box!.x);
        assert.ok(box!.x+box!.width<=width-12,'right margin '+(width-box!.x-box!.width));
      }
    }
    await section.getByText('Daily check',{exact:true}).waitFor();
    await section.getByText('Claimed by lookout',{exact:false}).waitFor();
    await section.getByText('Start grants',{exact:true}).waitFor({timeout:5000});
    await section.getByText('approved-project',{exact:true}).waitFor({timeout:5000});
    assert.equal(await overflow(page),0);
    await shot(page,`superagent-${width}`);
    await section.getByRole('button',{name:'Resume lookout',exact:true}).click();
    await recordedAction('superagent-pause');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-pause',name:'lookout',paused:false});
    await section.getByRole('button',{name:'Release event-claim',exact:true}).click();
    await recordedAction('superagent-release');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-release',event:'event-claim'});
    const listener=section.getByRole('listitem').filter({has:page.getByRole('button',{name:'Resume lookout',exact:true})});
    await listener.getByText('11111111-1111-4111-8111-111111111111',{exact:true}).waitFor();
    await listener.getByText('Change wake limits',{exact:true}).click();
    await listener.getByRole('spinbutton',{name:'Runs per day'}).fill('4');
    await listener.getByRole('button',{name:'Save wake limits'}).click();
    await recordedAction('superagent-limits');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-limits',name:'lookout',limits:{minIntervalMs:60_000,runsPerHour:6,runsPerDay:4,maxRunMs:900_000}});
    await listener.getByRole('button',{name:'Reset standing session'}).click();
    await recordedAction('superagent-reset-session');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-reset-session',name:'lookout'});
    await listener.getByText('Change permissions',{exact:true}).click();
    assert.equal(await listener.getByRole('checkbox',{name:/^(start|configure)$/}).count(),0);
    await listener.getByRole('checkbox',{name:'cancel',exact:true}).check();
    await listener.getByRole('button',{name:'Save permissions',exact:true}).click();
    await recordedAction('superagent-permissions');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-permissions',name:'lookout',grant:['cancel'],revoke:[]});
    // Owner authority is a per-project choice; lookout watches one project, so only that project is offered (#828).
    assert.equal(await listener.getByRole('checkbox',{name:'owner',exact:true}).count(),0);
    const ownerChoices=listener.getByRole('group',{name:'Owner authority'}).getByRole('checkbox');
    assert.deepEqual(await ownerChoices.evaluateAll(inputs=>inputs.map(input=>(input as HTMLInputElement).value)),
      [snapshot.superagent!.registrations[0]!.project]);
    await ownerChoices.first().check();
    const sent=recorded().length;
    await listener.getByRole('button',{name:'Save permissions',exact:true}).click();
    for(let attempt=0;attempt<100&&recorded().length===sent;attempt++)await new Promise(resolve=>setTimeout(resolve,50));
    assert.deepEqual(recorded().at(-1)?.ownerProjects,[snapshot.superagent!.registrations[0]!.project]);
    await section.getByRole('button',{name:'Pause schedule Daily check',exact:true}).click();
    await recordedAction('superagent-schedule-pause');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-schedule-pause',name:'Daily check',paused:true});
    for (const row of snapshot.superagent!.events) row.status='handled';
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    assert.equal(await page.locator('#banners .superagent-warning').count(),0);
    assert.match(await section.locator('#superagent-event-event-escalation').innerText(),/Escalation[\s\S]*Handled/);
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await page.getByRole('button',{name:'Resume lookout',exact:true}).waitFor({state:'hidden',timeout:5000});
    await page.getByRole('heading',{name:'Superagent',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Resume lookout',exact:true}).count(),0);
    assert.equal(await page.getByText('Change wake limits',{exact:true}).count(),0);
    const unsigned=await page.evaluate(async()=>{
      const response=await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind:'superagent-remove',name:'lookout'})});
      return response.status;
    });
    assert.equal(unsigned,401);
  }finally{await page.close();}
});
