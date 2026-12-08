import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {base,now,open,overflow,skip,states,useWebKit} from './dashboard-browser-fixture.ts';

useWebKit();

test('Now fits an iPhone in WebKit and the shared dashboard pages satisfy CSP',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[];
  const snapshot=structuredClone(states['phone-run']!);
  snapshot.banners=['A worker warning','A tracker warning'];
  snapshot.whatsNew={releaseId:'fixture-release',version:'1.4.0',since:'1.3.0',sections:[]};
  snapshot.running[0]!.outcomes[0]!.title='A long ticket title that needs to truncate on an iPhone without hiding its status or time';
  const updatedAt=new Date(now-600_000).toISOString();
  const issue={identity:'fixture-900',label:'#900',title:'Review the tracker backlog',url:'https://example.test/tickets/900',dependencies:[],updatedAt};
  const page=await open('phone-run',{width:430,height:932,deviceScaleFactor:3,mobile:true,errors,snapshot,trackerQueue:{issues:[issue]}});
  try{
    assert.deepEqual(errors,[]);
    assert.equal(await overflow(page),0);
    const sections=page.locator('[data-now-section]');
    assert.deepEqual(await sections.locator('h2').allTextContents(),
      ['Needs you','Running','Up next','Delivered in the last 24 hours']);
    const cards=page.locator('.desk-metric');
    const queued=page.locator('#now-queued [data-desk-row]',{hasText:issue.title});
    await queued.waitFor();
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
    const warnings=page.locator('#banners details');
    assert.equal(await warnings.locator('summary').innerText(),'2 warnings');
    assert.equal(await warnings.locator('p:visible').count(),0);
    await warnings.locator('summary').tap();
    assert.equal(await warnings.locator('p:visible').count(),2);
    const row=sections.nth(1).locator('[data-desk-row]').first();
    const geometry=await sections.locator('[data-desk-row]').evaluateAll(nodes=>nodes.map(node=>{
      const box=node.getBoundingClientRect();
      const cells=[...node.querySelectorAll('td')].filter(cell=>getComputedStyle(cell).display!=='none');
      const title=node.querySelector('.desk-ticket strong')!;
      return {height:box.height,centers:cells.map(cell=>{const rect=cell.getBoundingClientRect();return rect.top+rect.height/2;}),
        wrap:getComputedStyle(title).whiteSpace,ellipsis:getComputedStyle(title).textOverflow};
    }));
    assert.ok(geometry.length>4);
    for (const item of geometry){
      assert.ok(item.height>=44&&item.height<=48);
      assert.equal(item.centers.length,3);
      assert.ok(Math.max(...item.centers)-Math.min(...item.centers)<2);
      assert.deepEqual([item.wrap,item.ellipsis],['nowrap','ellipsis']);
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
