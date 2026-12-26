import './require-harness.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import type {Page} from 'playwright-core';
import type {DashboardView} from '../src/dashboard/dashboard-model.ts';
import {now,open,skip,states} from './dashboard-browser-fixture.ts';
import {usageState} from './usage-fixture.ts';

const wide=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
/** The page has drawn the answer to the last choice. */
const drawn=(page:Page)=>page.locator('.usage-report[aria-busy=false]').waitFor();
const card=async(page:Page,name:string)=>{await drawn(page);return page.locator('.ur-card').filter({hasText:name}).locator('strong').innerText();};
const usage=async(options:{width:number;height:number;mobile?:boolean;errors:string[];path?:string;snapshot?:DashboardView})=>{
  const page=await open('busy',{snapshot:usageState(states.busy!,now),path:'/usage',...options});
  if(options.path!=='/')await page.locator('.ur-cards, .ur-blank, .ur-stats, .ur-panel').first().waitFor();
  await page.locator('#boot').waitFor({state:'hidden'});
  if(options.path!=='/')await drawn(page);
  return page;
};

test('Usage filters every view from a chart, a legend, a row or a date, and its address brings the same view back',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1440,height:1000,errors});
  try{
    const all=await card(page,'Total tokens');
    assert.match(all,/^≥ \d+(\.\d+)?M$/,'a running agent makes the total a floor');
    assert.deepEqual(await page.locator('.ur-body h2').allInnerTexts(),['Total tokens','Est. cost','Delivered','Tokens / delivery','First-pass delivery','Consumption','Role split','Projects','By activity',
      'Activity by hour','Optimization opportunities','Usage flow']);
    for(const chart of ['Tokens by role','Usage over time. Select a date to look closer, or drag across the chart.','Activity by hour of the day','Usage flow from project through role to activity'])
      assert.equal(await page.getByRole('group',{name:chart}).isVisible(),true,chart);
    await page.locator('.ur-key').getByRole('button',{name:/^Verifier/}).click();
    await page.locator('.ur-chips').getByText('Role: Verifier').waitFor();
    const verifier=await card(page,'Total tokens');
    assert.notEqual(verifier,all);
    assert.deepEqual(await page.locator('.ur-legend button').allInnerTexts(),['Verifier']);
    // A stream narrows further. The keyboard works like the pointer.
    const stream=page.getByRole('button',{name:/^Verifier → Verification/});
    await stream.focus();await page.keyboard.press('Enter');
    await page.locator('.ur-chips').getByText('Activity: Verification').waitFor();
    // One date: the chart then shows its hours.
    await page.locator('.ur-timeline').getByRole('button',{name:'Show Jan 11'}).click();
    await page.locator('.ur-sub').getByText('Jan 11, 2026').waitFor();
    assert.match(await page.locator('.ur-timeline').innerHTML(),/12:00/);
    const chosen=await card(page,'Total tokens');
    assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),{role:'verifier',activity:'Verification',period:'Custom',from:'2026-01-11',through:'2026-01-11'});
    await page.reload();
    await page.locator('.ur-cards').waitFor();
    assert.equal(await card(page,'Total tokens'),chosen);
    await page.getByRole('button',{name:'Reset',exact:true}).click();
    await page.getByLabel('Period',{exact:true}).selectOption('Last 7 days');
    assert.equal(await card(page,'Total tokens'),all);
    // Dragging over the chart takes the dates below it.
    const chart=(await page.locator('.ur-timeline').boundingBox())!;
    await page.mouse.move(chart.x+chart.width*.45,chart.y+40);await page.mouse.down();
    await page.mouse.move(chart.x+chart.width*.6,chart.y+60,{steps:4});await page.mouse.up();
    await page.getByLabel('From',{exact:true}).waitFor();
    assert.match(page.url(),/from=2026-01-1[12]&through=2026-01-1[23]/);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('Usage opens an address with unknown values with its defaults (#1253)',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1440,height:1000,errors,path:'/usage?tab=Nonsense&period=Never&metric=x&dimension=y&group=z&sort=a&rank=b'});
  try{
    assert.match(await card(page,'Total tokens'),/\d/);
    assert.equal(await page.locator('.ur-tabs [aria-current=page]').innerText(),'Overview');
    assert.equal(await page.getByLabel('Measure').first().inputValue(),'tokens');
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('Usage says what is unknown, compares like with like and exports what it shows',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1440,height:1000,errors,path:'/usage?period=All+time'});
  try{
    // The unpriced model stays visible, and no price reads as unknown, not as free.
    await page.getByRole('button',{name:'Agents',exact:true}).first().click();
    await page.getByLabel('Group by').selectOption('model');
    const unpriced=page.locator('tr').filter({has:page.getByRole('button',{name:'house-model'})}).first();
    assert.equal(await unpriced.locator('td[data-label="Est. cost"]').innerText(),'Unknown');
    assert.match(await unpriced.locator('td[data-label="Tokens"]').innerText(),/^[\d.]+[KM]$/);
    await page.locator('.ur-tabs').getByRole('button',{name:'Efficiency'}).click();
    await drawn(page);
    assert.equal(await page.locator('.ur-stats > div').count(),12);
    const enough=await page.locator('td[data-label="Evidence"]').allInnerTexts();
    assert.match(enough[0]!,/^\d\d measured$/);
    assert.match(enough.at(-1)!,/^Limited, \d measured$/);
    await page.getByRole('button',{name:'Compare pairs'}).click();
    await drawn(page);
    assert.ok((await page.locator('td[data-label="Developer → Verifier"]').allInnerTexts()).includes('house-model → claude-opus-5-6'));
    assert.ok(await page.getByRole('group',{name:/^Delivery time against tokens/}).locator('circle').count()>50);
    await page.locator('.ur-tabs').getByRole('button',{name:'Optimization'}).click();
    await drawn(page);
    const signals=await page.locator('.ur-signals').innerText();
    for(const signal of ['Above historical usage','Interrupted run','Recovery','Several repairs','Stopped without delivery'])assert.ok(signals.includes(signal),signal);
    const save=async(name:string)=>{
      await page.locator('.ur-export > summary').click();
      const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name}).click()]);
      return {name:download.suggestedFilename(),text:readFileSync((await download.path())!,'utf8')};
    };
    const table=await save('This table (CSV)');
    assert.equal(table.name,'crucible-usage-optimization-all.csv');
    assert.equal(table.text.split('\r\n')[0],'"Signal","Ticket","Project","Evidence","Tokens"');
    await page.locator('.ur-tabs').getByRole('button',{name:'Tickets'}).click();
    await drawn(page);
    const tickets=await save('This table (CSV)');
    assert.equal(tickets.text.split('\r\n').length-1>50,true,'the file has every row, not only the visible ones');
    const analysis=JSON.parse((await save('Full analysis (JSON)')).text);
    assert.equal(analysis.timezone,'UTC');
    assert.equal(analysis.records.length,(await save('All records (CSV)')).text.split('\r\n').length-1);
    assert.equal(analysis.records.reduce((sum:number,record:{tokens:number})=>sum+record.tokens,0),analysis.summary.tokens);
    assert.equal(analysis.records.some((record:object)=>'verdict' in record),false);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('a phone shows Usage compact upright and the whole desktop page on its side, and turning it or opening a ticket loses nothing',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:430,height:932,mobile:true,errors,path:'/'});
  try{
    assert.equal(await page.locator('.desk-rail .usage-nav').isVisible(),false,'the bottom bar keeps its five entries');
    await page.getByRole('navigation',{name:'Pages'}).getByRole('link',{name:'Usage'}).click();
    await page.locator('.ur-measures').waitFor();
    assert.equal(await page.locator('.ur-cards').count(),0,'one panel instead of the five cards');
    await page.locator('.ur-key').getByRole('button',{name:/^Developer/}).click();
    await page.locator('.ur-tabs').getByRole('button',{name:'Tickets'}).click();
    await drawn(page);
    await page.locator('td .ur-link').first().waitFor();
    assert.ok(await wide(page)<=0);
    assert.equal(await page.locator('.usage-report thead').isVisible(),false);
    for(const control of await page.locator('.usage-report .desk-heading :is(select,button,summary)').filter({visible:true}).all())assert.ok((await control.boundingBox())!.height>=44);
    const ticket=await page.locator('td .ur-link').first().innerText();
    await page.locator('td .ur-link').first().click();
    const tab=page.getByRole('tab',{name:'Usage'});
    assert.equal(await tab.getAttribute('aria-selected'),'true','a ticket opened from Usage starts there');
    await page.locator('.ur-events').waitFor();
    assert.ok(ticket.includes(await page.locator('#desk-detail h2').innerText()));
    await page.locator('.ur-events details').first().click();
    await page.setViewportSize({width:932,height:430});
    assert.equal(await page.locator('.ur-events details').first().evaluate(node=>(node as HTMLDetailsElement).open),true);
    // The tabs of the panel go round in both directions.
    await tab.press('ArrowRight');
    assert.equal(await page.getByRole('tab',{name:'Pipeline'}).getAttribute('aria-selected'),'true');
    await page.getByRole('tab',{name:'Pipeline'}).press('ArrowLeft');
    assert.equal(await tab.getAttribute('aria-selected'),'true');
    await page.getByRole('button',{name:'Close',exact:true}).click();
    assert.equal(await page.locator('.ur-chips').getByText('Role: Developer').isVisible(),true);
    assert.equal(await page.locator('.usage-report thead').isVisible(),true);
    assert.equal(await page.locator('.desk-rail').evaluate(node=>getComputedStyle(node).position),'sticky');
    assert.equal(await page.locator('.desk-rail .usage-nav').isVisible(),true);
    await page.locator('.ur-tabs').getByRole('button',{name:'Overview'}).click();
    await drawn(page);
    const [trend,ring]=await Promise.all(['Consumption','Role split'].map(async name=>(await page.locator('.ur-panel').filter({has:page.getByRole('heading',{name})}).boundingBox())!));
    assert.ok(ring!.x>trend!.x+trend!.width-1,'charts stand side by side');
    assert.ok(await wide(page)<=0);
    await page.setViewportSize({width:430,height:932});
    assert.equal(await page.locator('.ur-chips').getByText('Role: Developer').isVisible(),true);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('Usage works with no history, with old records and with an unreadable ledger',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],base=states.idle!;
  const day=new Date(now).toISOString().slice(0,10),old={day,project:'gone',goal:'g',ticket:'a',invocation:'one',role:'developer',model:'model <test>',provider:'claude',effort:'unknown',activity:'Implementation',round:0,
    running:false,tokens:null,usd:null,usageStatus:'unknown',costStatus:'unknown'};
  for(const [report,expected] of [[{rows:[]},/No recorded usage yet/],[{rows:[old]},/Nothing measured in this period/],[{},/Usage history is unavailable/]] as const){
    const page=await usage({width:1200,height:800,errors,path:'/usage?project=gone',snapshot:{...base,at:new Date(now).toISOString(),usage:report} as DashboardView});
    try{
      assert.match(await page.locator('.usage-report').innerText(),expected);
      if('rows' in report&&report.rows.length){
        assert.equal(await card(page,'Total tokens'),'Unknown');
        assert.equal(await card(page,'Tokens / delivery'),'N/A','no delivery, no ratio');
        await page.locator('.ur-tabs').getByRole('button',{name:'Agents'}).click();
        await page.locator('.ur-tools select[aria-label="Group by"]').selectOption('model');
        await page.locator('td').filter({hasText:'model <test>'}).first().waitFor();
        assert.equal(await page.locator('.usage-report test').count(),0);
      }
    }finally{await page.close();}
  }
  assert.deepEqual(errors.filter(error=>!/status of 503/.test(error)),[]);
});

test('a failed Refresh keeps the figures, the filters stay open while one is chosen, and the figures follow by themselves',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1200,height:900,errors});
  try{
    const all=await card(page,'Total tokens');
    await page.getByRole('button',{name:'Filters',exact:true}).click();
    for(const [name,value] of [['Provider','claude'],['Activity','Verification']] as const){
      await page.locator('.ur-filters').getByLabel(name,{exact:true}).focus();
      await page.locator('.ur-filters').getByLabel(name,{exact:true}).selectOption(value);
      await page.locator('.ur-chips').getByText(name+': '+value).waitFor();
      assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),name,'the focus stays where the owner is');
    }
    await page.getByRole('button',{name:'Reset',exact:true}).click();
    assert.equal(await card(page,'Total tokens'),all);
    await page.getByRole('button',{name:'Filters',exact:true}).click();
    let asked=0;
    await page.route('**/api/usage?*',async route=>{asked++;await route.fulfill({status:503,json:{problem:'x'}});});
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await page.getByRole('alert').getByText('These are the figures from before').waitFor();
    assert.equal(await card(page,'Total tokens'),all);
    assert.equal(asked,1);
    await page.unroute('**/api/usage?*');
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await page.getByText('These are the figures from before').waitFor({state:'detached'});
    // A minute later the next snapshot brings new figures along, but not while a list is open.
    const period=page.getByLabel('Period',{exact:true});
    let followed=0;
    page.on('request',request=>{followed+=Number(request.url().includes('/api/usage?'));});
    await period.focus();
    await page.clock.setFixedTime(now+30_000);
    await period.dispatchEvent('pointerdown');
    await page.clock.setFixedTime(now+61_000);
    for(let snapshot=0;snapshot<2;snapshot++)await page.waitForResponse(response=>response.url().includes('/api/dashboard'));
    assert.equal(followed,0);
    const again=page.waitForRequest('**/api/usage?*');
    await page.clock.setFixedTime(now+91_000);
    await again;
    assert.deepEqual(errors.filter(error=>!/status of 503/.test(error)),[]);
  }finally{await page.close();}
});

test('an upright phone has one consumption panel for tokens and cost, read by a drag, a legend or a table, and three delivery rows (#1234)',async t=>{
  if(skip())return t.skip(skip() as string);
  for(const width of [390,440])for(const period of ['7','30'])for(const measure of ['tokens','cost']){
    const errors:string[]=[],page=await usage({width,height:844,mobile:true,errors,path:'/usage?period=Last+'+period+'+days'});
    try{
      const measures=page.getByRole('group',{name:'Measure'}).getByRole('button'),name=measure==='tokens'?/^Total tokens/:/^Est\. cost/;
      assert.equal(await measures.count(),2);
      await page.getByRole('group',{name:'Measure'}).getByRole('button',{name}).tap();
      await drawn(page);
      assert.deepEqual(await measures.evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-pressed'))),measure==='tokens'?['true','false']:['false','true']);
      const total=await page.locator('.ur-measures [aria-pressed=true] strong').innerText();
      assert.match(total,measure==='tokens'?/^≥ [\d.]+M$/:/^≥ \$[\d.,]+$/,'the running agent makes it a floor');
      assert.ok(await wide(page)<=0,width+' px');
      for(const button of await measures.all())assert.ok((await button.boundingBox())!.height>=44);
      assert.deepEqual(await page.locator('.ur-lines h2').allInnerTexts(),['Delivered','Tokens / delivery','First-pass delivery']);
      // The panel's own total is the one the desktop shows for the same period.
      const read=page.locator('.ur-read'),amounts=page.locator('.ur-consumption .ur-legend b');
      const hint=await read.innerText(),sums=await amounts.allInnerTexts();
      // A finger that moves across reads step by step; the page does not move with it.
      const chart=page.locator('.ur-consumption .ur-timeline');
      await chart.scrollIntoViewIfNeeded();
      const box=(await chart.boundingBox())!,touch=await page.context().newCDPSession(page),y=box.y+box.height/2;
      const finger=(type:'touchStart'|'touchMove'|'touchEnd',x?:number)=>touch.send('Input.dispatchTouchEvent',{type,touchPoints:x===undefined?[]:[{x,y,id:1}]});
      await finger('touchStart',box.x+box.width*.4);
      const seen=new Set<string>();
      for(const part of [.45,.6,.75,.97]){
        const before=await read.innerText();
        await finger('touchMove',box.x+box.width*part);
        for(let wait=0;wait<40&&await read.innerText()===before;wait++)await page.waitForTimeout(50); // the browser hands a move on with its next frame
        seen.add(await read.innerText());
      }
      await finger('touchEnd');
      assert.ok(seen.size>=3,'the date and the values follow the finger: '+[...seen].join(' | '));
      assert.match(await read.innerText(),/^\w{3} \d+.* · /);
      assert.notEqual(await read.innerText(),hint);
      assert.notDeepEqual(await amounts.allInnerTexts(),sums);
      // The same values in words.
      await page.locator('.ur-values summary').tap();
      assert.ok(await page.locator('.ur-values tbody tr').count()>=7);
      assert.equal(await page.locator('.ur-values tbody tr').last().locator('td').count(),(await amounts.count())+1);
      assert.ok(await wide(page)<=0);
      if(measure==='tokens'){
        const [phone]=[await page.locator('.ur-lines strong').allInnerTexts()];
        await page.setViewportSize({width:844,height:width});
        await page.locator('.ur-cards').waitFor();
        assert.equal(await card(page,'Total tokens'),total);
        assert.deepEqual(await page.locator('.ur-card strong').allInnerTexts().then(all=>all.slice(2)),phone);
        await page.setViewportSize({width,height:844});
        await page.locator('.ur-measures').waitFor();
        await page.locator('.ur-key').getByRole('button',{name:/^Verifier/}).tap();
        await page.locator('.ur-chips').getByText('Role: Verifier').waitFor();
        await drawn(page);
        assert.notEqual(await page.locator('.ur-measures [aria-pressed=true] strong').innerText(),total,'a role narrows the panel');
      }
      assert.deepEqual(errors,[]);
    }finally{await page.close();}
  }
});
