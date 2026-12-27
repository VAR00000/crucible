import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {test} from 'node:test';
import {base,fixture,nextDashboardPoll,now,open,overflow,skip,states,useWebKit} from './dashboard-browser-fixture.ts';

useWebKit();

test('Now fits an iPhone in WebKit and the shared dashboard pages satisfy CSP',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[];
  const snapshot=structuredClone(states['phone-run']!);
  snapshot.banners=['A worker warning','A tracker warning'];
  snapshot.bannerEvents=['worker-warning','tracker-warning'];
  const warningAt=new Date(2026,0,14,21,10).toISOString();
  snapshot.superagent={detectorHeartbeat:null,registrations:[],schedules:[],log:[],
    events:snapshot.bannerEvents.map(id=>({status:'pending',registrations:[],
      event:{id:id!,kind:'banner',time:warningAt,reason:'Fixture warning',project:null,goal:null,ticket:null}}))};
  snapshot.whatsNew={releaseId:'fixture-release',version:'1.4.0',since:'1.3.0',sections:[]};
  snapshot.running[0]!.outcomes[0]!.title='A long ticket title that needs to truncate on an iPhone without hiding its status or time';
  const updatedAt=new Date(now-600_000).toISOString();
  const issue={identity:'fixture-900',label:'#900',title:'Review the tracker backlog',url:'https://example.test/tickets/900',
    dependencies:[],inProgressElsewhere:true as const,updatedAt};
  const page=await open('phone-run',{width:430,height:932,deviceScaleFactor:3,mobile:true,errors,snapshot,trackerQueue:{issues:[issue]}});
  try{
    assert.deepEqual(errors,[]);
    assert.equal(await overflow(page),0);
    const sections=page.locator('[data-now-section]');
    assert.deepEqual(await sections.locator('h2').allTextContents(),
      ['Needs you','Work in progress','Up next','Delivered in the last 24 hours']);
    const cards=page.locator('.desk-metric');
    const queued=page.locator('#now-queued [data-desk-row]',{hasText:issue.title});
    await queued.waitFor();
    assert.equal(await queued.getByText('In progress elsewhere',{exact:true}).isVisible(),true);
    assert.equal(await queued.locator('time').getAttribute('datetime'),updatedAt);
    for(let i=0;i<4;i++){
      assert.equal(Number(await cards.nth(i).locator('strong').textContent()),await sections.nth(i).locator('[data-desk-row]').count());
    }
    await cards.nth(1).tap();
    assert.equal(await sections.nth(1).evaluate(node=>node.getBoundingClientRect().top>=document.querySelector('.top')!.getBoundingClientRect().bottom-1),true);
    await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
    const scrolled=await page.locator('.top').evaluate(node=>({scroll:scrollY,y:node.getBoundingClientRect().top,
      background:getComputedStyle(node).backgroundColor}));
    assert.ok(scrolled.scroll>0);
    assert.equal(scrolled.y,0);
    assert.match(scrolled.background,/^rgb\(/);
    const warnings=page.locator('#warnings');
    assert.equal(await warnings.locator('li:visible').count(),0);
    await page.getByRole('button',{name:'Notifications, 2 warnings',exact:true}).tap();
    assert.equal(await warnings.locator('li:visible').count(),2);
    assert.deepEqual(await warnings.locator('time').allInnerTexts(),['yesterday 21:10','yesterday 21:10']);
    // Hide is this browser's choice; the owner closes the warning itself with crucible notify handled (#976).
    await warnings.getByRole('button',{name:'Hide'}).first().tap();
    const remaining=warnings.locator('li');
    assert.equal(await remaining.count(),1);
    assert.match(await remaining.innerText(),/A tracker warning\s+yesterday 21:10/);
    for(const event of snapshot.superagent.events.slice(0,2))
      Object.assign(event,{status:'handled',handledBy:'owner',handledAt:new Date(now).toISOString()});
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    assert.equal(await remaining.count(),0);
    await page.getByRole('dialog',{name:'Notifications'}).getByRole('button',{name:'Close',exact:true}).tap();
    const row=sections.nth(1).locator('[data-desk-row]').first();
    const geometry=await sections.locator('[data-desk-row]').evaluateAll(nodes=>nodes.map(node=>{
      const title=node.querySelector<HTMLElement>('.desk-ticket strong')!;
      const button=node.querySelector('.desk-ticket')!.getBoundingClientRect();
      const cells=[...node.querySelectorAll('td')].filter(cell=>getComputedStyle(cell).display!=='none');
      const [ticket,status,time]=cells.map(cell=>cell.getBoundingClientRect());
      return {count:cells.length,target:button.height,wrap:getComputedStyle(title).whiteSpace,
        fits:title.scrollWidth<=title.clientWidth+1&&title.scrollHeight<=title.clientHeight+1,
        below:ticket!.bottom<=Math.min(status!.top,time!.top),separate:status!.right<=time!.left,
        aligned:Math.abs(status!.top+status!.height/2-time!.top-time!.height/2)<2};
    }));
    assert.ok(geometry.length>4);
    for(const item of geometry){
      assert.equal(item.count,3);
      assert.ok(item.target>=44);
      assert.equal(item.wrap,'normal');
      assert.ok(item.fits&&item.below&&item.separate&&item.aligned,JSON.stringify(item));
    }
    await row.locator('.desk-ticket').tap();
    await page.locator('#sheet:not([hidden])').waitFor();
    await page.locator('#sheet-close').tap();
    await queued.locator('.desk-ticket').tap();
    await page.locator('#sheet:not([hidden])').waitFor();
    assert.equal(await page.getByRole('link',{name:'Open #900 in tracker'}).getAttribute('href'),issue.url);
    await page.locator('#sheet-close').tap();
    for(const path of ['/','/projects','/superagent','/whats-new','/#history']){
      const response=await page.goto(base+path);
      if(response)assert.match(response.headers()['content-security-policy']??'',/style-src 'self';/);
      await page.waitForFunction(()=>!document.documentElement.classList.contains('booting'));
      const header=await page.locator('.top').evaluate(node=>{
        const style=getComputedStyle(node),inner=node.querySelector('.top-inner')!;
        return {background:style.backgroundColor,filter:style.getPropertyValue('backdrop-filter'),wrap:getComputedStyle(inner).flexWrap};
      });
      assert.match(header.background,/^rgb\(/);
      assert.deepEqual([header.filter,header.wrap],['none','nowrap']);
      assert.equal(await overflow(page),0);
    }
    await page.getByRole('button',{name:'Search and filter tickets'}).tap();
    await page.getByRole('searchbox',{name:'Search tickets'}).fill('Earlier report change 11');
    assert.equal(await page.locator('[data-desk-row]').count(),1);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('the project graph draws, zooms with two fingers and opens a ticket on an iPhone',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[];
  const page=await open('split-graph',{width:430,height:932,deviceScaleFactor:3,mobile:true,path:'/projects',errors});
  try{
    const graph=page.getByRole('region',{name:'Project graph',exact:true}),ticket=graph.locator('.map-ticket[data-node="#41"]');
    await ticket.waitFor();
    await page.waitForTimeout(700);
    const painted=await graph.locator('canvas').evaluate(node=>{
      const canvas=node as HTMLCanvasElement,data=canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data;
      return data.filter((value,index)=>index%4===3&&value>100).length;
    });
    assert.ok(painted>2_000,'threads and dots are painted: '+painted);
    assert.equal(await overflow(page),0);
    // Two fingers, as Safari reports them: its own page zoom must stay out of it.
    const width=()=>graph.locator('.map-request').first().evaluate(node=>node.getBoundingClientRect().width),before=await width();
    await graph.locator('.map-stage').evaluate(stage=>{
      const box=stage.getBoundingClientRect(),y=box.top+box.height/2;
      const finger=(type:string,pointerId:number,x:number)=>stage.dispatchEvent(new PointerEvent(type,{pointerId,pointerType:'touch',isPrimary:pointerId===1,button:type==='pointermove'?-1:0,clientX:x,clientY:y,bubbles:true}));
      finger('pointerdown',1,180);finger('pointerdown',2,250);
      for(let step=1;step<=6;step++){finger('pointermove',1,180-step*10);finger('pointermove',2,250+step*10);}
      finger('pointerup',1,120);finger('pointerup',2,310);
    });
    await page.waitForTimeout(700);
    assert.ok(await width()>before*1.2,'closer');
    assert.equal(await graph.locator('.map-stage').evaluate(node=>getComputedStyle(node).touchAction),'none');
    await graph.getByRole('button',{name:'Whole project'}).tap();
    await page.waitForTimeout(700);
    if(!await graph.locator('.map-stage').evaluate(node=>node.classList.contains('near'))){
      await graph.locator('.map-request').first().tap();
      await graph.locator('.map-stage.near').waitFor();
      await page.waitForTimeout(700);
    }
    await ticket.tap();
    const card=graph.getByRole('region',{name:/^#41/});
    assert.match(await card.innerText(),/Developer repairing \(repair 2\)/);
    await card.getByRole('button',{name:'Open full ticket'}).tap();
    await page.locator('#sheet:not([hidden])').waitFor();
    assert.match(await page.locator('#sheet-title').innerText(),/· #41$/);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('Project details opens a readable Project page on an iPhone',async t=>{
  if(skip())return t.skip(skip() as string);
  const repo='repository/'.repeat(15)+'reports';
  const usage={total:{tokens:30,usd:0,usageStatus:'partly unknown',costStatus:'unknown'},work:[{goal:'phone-earlier-10',ticket:'outcome'}]};
  const snapshot={...structuredClone(states['phone-run']!),projectDetails:{'fixture-toolkit':{
    setup:{repo,target:'main',tracker:{type:'none'},roles:[{role:'developer',backend:'codex',model:testModel.modelId,effort:testModel.reasoningEffort}],
      checks:[{name:'mutation',stage:'full',executable:'npm'}],parallelism:'auto',maxRepairRounds:5,
      triage:{narrowingRounds:2},budgets:{projectDay:{tokens:100},machineDay:{tokens:200}},caseListRequired:false},
    readiness:[{kind:'architecture',line:'Readable architecture invariants found in ARCHITECTURE.md.'}],
    spend:{7:usage,30:usage,today:usage,machineToday:{...usage,hasRecords:true},goals:[]},
  }}};
  const errors:string[]=[];
  const page=await open('phone-run',{width:430,height:932,deviceScaleFactor:3,mobile:true,path:'/projects',snapshot,errors});
  try{
    await page.getByRole('link',{name:'Project details'}).tap();
    await page.getByRole('heading',{name:'Setup',exact:true}).waitFor();
    await page.getByRole('heading',{name:'Readiness',exact:true}).waitFor();
    await page.getByRole('heading',{name:'Stats',exact:true}).waitFor();
    await page.getByText(repo,{exact:true}).waitFor();
    await page.getByText('npm',{exact:true}).waitFor();
    const window=page.getByRole('combobox',{name:'Stats window'});
    assert.equal(await window.inputValue(),'7');
    await window.selectOption('30');
    await page.getByRole('link',{name:/Project spend today.*30 tokens \(partly unknown\) of 100 tokens/}).tap();
    assert.equal(await page.getByRole('region',{name:'Tickets for Project spend today (UTC)'}).getByRole('link').count(),1);
    await page.getByRole('link',{name:/Machine spend today.*30 tokens \(partly unknown\) of 200 tokens/}).tap();
    assert.equal(await page.getByRole('region',{name:'Tickets for Machine spend today (UTC)'}).getByRole('link').count(),1);
    assert.equal(await overflow(page),0);
    await page.getByRole('link',{name:'Delivered 11',exact:true}).tap();
    await page.getByRole('region',{name:'Tickets for Delivered'}).getByRole('link',{name:/Earlier report change 11/}).tap();
    await page.locator('#sheet:not([hidden])').waitFor();
    assert.equal(await overflow(page),0);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});
