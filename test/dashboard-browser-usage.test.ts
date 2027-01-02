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
    assert.deepEqual(await page.locator('.ur-body h2').allInnerTexts(),['Total tokens','Est. cost','Delivered','Tokens / delivery','First-pass delivery','Consumption','Role split','Cached tokens','Projects','By activity',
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
    await page.locator('.ur-panel:not(.ur-cache) .ur-timeline').getByRole('button',{name:'Show 11 Jan'}).click();
    await page.locator('.ur-sub').getByText('11 Jan 2026').waitFor();
    assert.match(await page.locator('.ur-panel:not(.ur-cache) .ur-timeline').innerHTML(),/12:00/);
    const chosen=await card(page,'Total tokens');
    assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),{role:'verifier',activity:'Verification',period:'Custom',from:'2026-01-11',through:'2026-01-11'});
    await page.reload();
    await page.locator('.ur-cards').waitFor();
    assert.equal(await card(page,'Total tokens'),chosen);
    await page.getByRole('button',{name:'Reset',exact:true}).click();
    await page.getByLabel('Period',{exact:true}).selectOption('Last 7 days');
    assert.equal(await card(page,'Total tokens'),all);
    // Dragging over the chart takes the dates below it.
    const chart=(await page.locator('.ur-panel:not(.ur-cache) .ur-timeline').boundingBox())!;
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
    const versions=page.locator('.ur-panel').filter({has:page.getByRole('heading',{name:'Versions',exact:true})});
    assert.deepEqual(await versions.locator('td[data-label="Version"]').allInnerTexts(),['1.5.6','1.5.4','1.5.3','1.5.2'],'canaries count with the version they lead to');
    assert.match(await versions.locator('td[data-label="Like for like"]').first().innerText(),/^Too few to tell\s+from 1\.5\.4, \d against \d tickets$/);
    assert.match(await versions.locator('td[data-label="Like for like"]').nth(1).innerText(),/^No clear change\s+from 1\.5\.3, \d\d against \d\d tickets$/);
    assert.equal(await versions.locator('td[data-label="Like for like"]').last().innerText(),'Nothing earlier');
    assert.match(await versions.locator('td[data-label="Commands"]').first().innerText(),/\d/);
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
    assert.equal(table.text.split('\r\n')[0],'"Signal","Ticket","Project","Evidence","Tokens","Tokens incomplete"');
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

/** Today's runs as given: what each test needs and nothing else. */
const recorded=(rows:Record<string,unknown>[]):DashboardView=>{
  const iso=new Date(now).toISOString(),day=iso.slice(0,10);
  const run=(extra:Record<string,unknown>,index:number)=>({day,project:'gone',goal:'g',ticket:'a',invocation:'run-'+index,role:'developer',model:'one',provider:'claude',effort:'high',activity:'Implementation',round:0,
    startedAt:day+'T01:00:00.000Z',finishedAt:day+'T01:10:00.000Z',running:false,tokens:1000,usd:1,usageStatus:'complete',costStatus:'complete',...extra});
  return {...states.idle!,at:iso,usage:{rows:rows.map(run)}} as DashboardView;
};
const unmeasured={tokens:null,usd:null,usageStatus:'unknown',costStatus:'unknown'};

test('Usage marks every partly measured figure and never gives an unknown use as a number',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1440,height:1000,errors,path:'/usage?period=Today',
    snapshot:recorded([unmeasured,{role:'verifier',tokens:999_999_900},{role:'triage',tokens:10},{role:'orchestrator',usageStatus:'partly unknown',costStatus:'partly unknown'}])});
  try{
    assert.match(await page.locator('.ur-ring svg').textContent()??'',/≥ 1B/,'not 1000M');
    const key=async(role:string)=>page.locator('.ur-key button').filter({hasText:role}).locator('strong').innerText();
    assert.deepEqual([await key('Developer'),await key('Triage')],['Unknown','<0.1%']);
    const label=(role:string)=>page.locator('.ur-ring svg').getByRole('button',{name:new RegExp('^'+role)}).getAttribute('aria-label');
    assert.match((await label('Orchestrator'))!,/≥ 1K/);
    assert.match((await label('Triage'))!,/<0\.1%/);
    assert.match(await page.locator('.ur-bars button').first().locator('b').innerText(),/^≥ /);
    await page.getByLabel('Measure').first().selectOption('minutes');
    await drawn(page);
    for(const bar of await page.locator('.ur-bars b').allInnerTexts())assert.match(bar,/^\d+m$/,'agent time, not tokens');
    await page.locator('.ur-export > summary').click();
    const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Projects table (CSV)'}).click()]);
    const [head,first]=readFileSync((await download.path())!,'utf8').split('\r\n').map(line=>line.slice(1,-1).split('","'));
    assert.equal(first![head!.indexOf('Tokens incomplete')],'yes');
    assert.equal(first![head!.indexOf('Est. cost incomplete')],'yes');
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('Usage says that nothing is measured yet when runs have start times',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1200,height:900,errors,path:'/usage?period=Today',snapshot:recorded([unmeasured])});
  try{
    const hours=page.locator('.ur-panel').filter({has:page.getByRole('heading',{name:'Activity by hour'})});
    assert.equal(await hours.locator('.ur-blank').innerText(),'Nothing measured in this period.');
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('a typed date applies on Enter or on leaving the field, and a picked one at once',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1440,height:1000,errors,path:'/usage?period=Custom&from=2025-12-01&through=2026-01-14'});
  try{
    const from=page.getByLabel('From',{exact:true}),through=page.getByLabel('Through',{exact:true});
    const dates=()=>{const query=new URL(page.url()).searchParams;return [query.get('from'),query.get('through')];};
    await from.focus();
    // The order of the parts follows the browser's language: month, day, year here.
    for(const key of '12052025'){await page.keyboard.press(key);await page.waitForTimeout(100);}
    assert.deepEqual([await from.inputValue(),dates()[0]],['2025-12-05','2025-12-01'],'typed, not yet applied');
    const field=(await from.elementHandle())!;
    await page.keyboard.press('Enter');
    await page.locator('.ur-sub').getByText(/^5 Dec 2025 to/).waitFor();
    assert.equal(await field.evaluate(node=>node===document.activeElement),true,'the same field, not drawn again');
    assert.deepEqual(dates(),['2025-12-05','2026-01-14']);
    await through.focus();
    for(const key of '01102026')await page.keyboard.press(key);
    await page.getByRole('button',{name:'Filters',exact:true}).focus();
    await page.locator('.ur-sub').getByText(/to 10 Jan/).waitFor();
    assert.deepEqual(dates(),['2025-12-05','2026-01-10']);
    // A choice from the calendar comes as a change without a key.
    await from.evaluate(node=>{(node as HTMLInputElement).value='2025-12-20';node.dispatchEvent(new Event('change',{bubbles:true}));});
    await page.locator('.ur-sub').getByText(/^20 Dec 2025 to/).waitFor();
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('a drag over the area chart takes the days its guide shows, and a single day is named once',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1440,height:1000,errors});
  try{
    const chart=page.locator('.ur-panel:not(.ur-cache) .ur-timeline');
    const names=await chart.locator('text[role=button]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')!));
    assert.equal(names.length,7);
    // Each date stands under its point of the area.
    const places=await chart.evaluate(node=>({labels:[...node.querySelectorAll('text[role=button]')].map(label=>Number(label.getAttribute('x'))),
      grid:node.querySelector('path')!.getAttribute('d')!.match(/M([\d.]+) [\d.]+H([\d.]+)/)!.slice(1).map(Number)}));
    const [left,right]=places.grid as [number,number];
    places.labels.forEach((x,index)=>assert.ok(Math.abs(x-(left+(right-left)*index/6))<.01,'date '+index+' at '+x));
    const box=(await chart.boundingBox())!,width=await chart.evaluate(node=>(node as SVGSVGElement).viewBox.baseVal.width);
    // Just right of the second point to just left of the fifth.
    const spot=(step:number)=>box.x+(left+(right-left)*step/6)*box.width/width;
    await page.mouse.move(spot(1.1),box.y+40);await page.mouse.down();
    await page.mouse.move(spot(3.9),box.y+60,{steps:4});await page.mouse.up();
    await page.getByLabel('From',{exact:true}).waitFor();
    const query=new URL(page.url()).searchParams;
    assert.deepEqual([query.get('from'),query.get('through')],['2026-01-10','2026-01-13']);
    await page.goto(page.url().replace(/\?.*/,'?period=Last+30+days'));
    await drawn(page);
    const all=await page.locator('.ur-timeline text[role=button]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')!));
    assert.ok(all.every(name=>!/^Show (.+) to \1$/.test(name)),all.join(', '));
    await page.goto(page.url().replace(/\?.*/,'?period=Custom&from=2026-01-12&through=2026-01-14'));
    await drawn(page);
    const few=await page.locator('.ur-panel:not(.ur-cache) .ur-timeline text[role=button]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')!));
    assert.deepEqual(few,['Show 12 Jan','Show 13 Jan','Show 14 Jan']);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('the keyboard reads the values of the Usage charts',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1440,height:1000,errors});
  try{
    const tip=page.locator('.usage-report ~ .ur-tip');
    const area=page.locator('.ur-panel:not(.ur-cache) .ur-timeline').getByRole('button',{name:/^Developer: 9 Jan .+, 15 Jan /});
    await page.locator('.ur-panel:not(.ur-cache) .ur-seg button').first().focus();
    await page.keyboard.press('Tab');
    for(let tabs=0;tabs<20&&!await area.evaluate(node=>node===document.activeElement);tabs++)await page.keyboard.press('Tab');
    assert.match(await tip.innerText(),/^Developer · .+\n15 Jan/);
    await page.keyboard.press('ArrowLeft');
    assert.match(await tip.innerText(),/^Developer · .+\n14 Jan\nTotal /);
    await page.locator('.ur-ring svg [role=button]').first().focus();
    await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab');
    assert.match(await tip.innerText(),/^Developer\n.+ · [\d.]+%$/);
    await page.getByRole('button',{name:'Filters',exact:true}).focus();
    assert.equal(await tip.isVisible(),false);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('the Usage tab of a ticket is read again each minute, also with nothing new to draw, and keeps the focus and the open run',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1440,height:1000,errors,path:'/usage?tab=Tickets&status=Running'});
  try{
    let failing=true,asked=0;
    await page.route('**/api/usage/ticket?*',async route=>{asked++;if(failing)await route.fulfill({status:503,json:{problem:'x'}});else await route.fallback();});
    await page.locator('td .ur-link').first().click();
    await page.getByText('It is read again in a minute.').waitFor();
    // No new snapshot draws the page again from here on.
    await page.route('**/api/dashboard*',route=>route.abort());
    failing=false;
    await page.clock.runFor(70_000);
    await page.locator('.ur-events summary').first().waitFor();
    await page.locator('.ur-events summary').first().click();
    await page.locator('.ur-events summary').first().focus();
    const before=asked,drawnAt=(await page.locator('.ur-events').elementHandle())!;
    await page.clock.runFor(70_000);
    await page.waitForFunction(old=>!old.isConnected,drawnAt);
    assert.equal(asked,before+1,'once a minute');
    assert.equal(await page.locator('.ur-events details').first().evaluate(node=>(node as HTMLDetailsElement).open),true);
    assert.equal(await page.locator('.ur-events summary').first().evaluate(node=>node===document.activeElement),true);
    await page.locator('#sheet-close, #detail-close').filter({visible:true}).first().click().catch(()=>page.keyboard.press('Escape'));
    await page.waitForTimeout(100);
    const closed=asked;
    await page.clock.runFor(130_000);
    assert.equal(asked,closed,'a closed ticket is not read');
    assert.deepEqual(errors.filter(error=>!/status of 503|Failed to load resource|ERR_FAILED/.test(error)),[]);
  }finally{await page.close();}
});

test('Usage shows the status words of the other pages',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],snapshot=usageState(states.busy!,now);
  const [superseded,report]=snapshot.history.filter(goal=>goal.outcomes[0]!.state==='delivered');
  Object.assign(superseded!.outcomes[0]!,{step:'Superseded'});
  Object.assign(report!.outcomes[0]!,{state:'stopped',step:'Report ready',deliveredAt:undefined});
  const page=await usage({width:1440,height:1000,errors,snapshot,path:'/usage?period=All+time'});
  try{
    await page.getByRole('button',{name:'Filters',exact:true}).click();
    const words=await page.locator('.ur-filters').getByLabel('Ticket status').locator('option').allInnerTexts();
    for(const word of ['Superseded','Report ready'])assert.ok(words.includes(word),words.join(', '));
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('printed Usage has dark chart words and keeps the colours of its legend and bars',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1440,height:1000,errors});
  try{
    await page.emulateMedia({media:'print'});
    const looks=await page.evaluate(()=>({words:[...new Set([...document.querySelectorAll('.usage-report svg text')].map(node=>getComputedStyle(node).fill))],
      dots:[...document.querySelectorAll('.ur-panel:not(.ur-cache) .ur-legend .ur-dot')].map(node=>getComputedStyle(node).backgroundColor),
      bar:getComputedStyle(document.querySelector('.ur-bars em')!).backgroundColor,exact:getComputedStyle(document.querySelector('.ur-dot')!).printColorAdjust}));
    assert.deepEqual(looks.words,['rgb(17, 17, 17)']);
    assert.ok(looks.dots.length>1);
    assert.equal(new Set(looks.dots).size,looks.dots.length,'each series has its own colour: '+looks.dots);
    assert.ok(!looks.dots.includes('rgba(0, 0, 0, 0)'));
    assert.notEqual(looks.bar,'rgba(0, 0, 0, 0)');
    assert.equal(looks.exact,'exact');
    await page.emulateMedia({media:'screen'});
    await page.goto(page.url().replace('/usage','/projects'));
    await page.locator('.map-stage canvas').first().waitFor({state:'attached'});
    await page.emulateMedia({media:'print'});
    const map=await page.evaluate(()=>({canvas:getComputedStyle(document.querySelector('.map-stage canvas')!).display,
      stage:getComputedStyle(document.querySelector('.map-stage')!).overflow,names:[...new Set([...document.querySelectorAll('.map-name')].map(node=>getComputedStyle(node).overflow))]}));
    assert.notEqual(map.canvas,'none');
    assert.equal(map.stage,'hidden');
    assert.deepEqual(map.names,['hidden']);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('the values a keyboard reads stay at the refresh, and the focus never moves to Reset on its own',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],page=await usage({width:1440,height:1000,errors,path:'/usage?role=developer'});
  try{
    let asked=0;
    page.on('request',request=>{asked+=Number(request.url().includes('/api/usage?'));});
    const mark=page.locator('.ur-panel:not(.ur-cache) .ur-timeline path[role=button]').first();
    await page.locator('.ur-panel:not(.ur-cache) .ur-seg button').first().focus();
    for(let tabs=0;tabs<20&&!await mark.evaluate(node=>node===document.activeElement);tabs++)await page.keyboard.press('Tab');
    await page.clock.setFixedTime(now+90_000);
    await page.keyboard.press('ArrowRight');
    for(let snapshot=0;snapshot<2;snapshot++)await page.waitForResponse(response=>response.url().includes('/api/dashboard'));
    assert.equal(asked,0,'not while a value is read');
    assert.equal(await page.locator('.usage-report ~ .ur-tip').isVisible(),true);
    await page.clock.setFixedTime(now+200_000);
    await page.waitForResponse(response=>response.url().includes('/api/usage?'));
    await drawn(page);
    await page.locator('.ur-panel:not(.ur-cache) .ur-seg button').first().focus();
    for(let tabs=0;tabs<20&&!await mark.evaluate(node=>node===document.activeElement);tabs++)await page.keyboard.press('Tab');
    // A redraw that cannot find the mark again leaves the focus off.
    await page.keyboard.press('Enter');
    await drawn(page);
    assert.equal(await page.evaluate(()=>document.activeElement?.textContent==='Reset'),false);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
});

test('a phone keeps the Usage title, Export, its menu and a change in one piece, and the day labels take a finger',async t=>{
  if(skip())return t.skip(skip() as string);
  for(const [width,height] of [[320,640],[390,844],[844,390],[720,450],[640,450]] as const){
    const errors:string[]=[],page=await usage({width,height,mobile:width<900&&width!==720,errors});
    try{
      const lines=(selector:string)=>page.locator(selector).evaluateAll(nodes=>nodes.map(node=>{
        const range=document.createRange();range.selectNodeContents(node);
        return new Set([...range.getClientRects()].filter(rect=>rect.width>1).map(rect=>Math.round((rect.top+rect.bottom)/8))).size;
      }));
      assert.deepEqual(await lines('.usage-report .desk-heading h1'),[1],width+' title');
      assert.deepEqual(await lines('.ur-export > summary span'),[1],width+' Export');
      // The cards of a phone on its side and of a zoomed window are narrow: a change such as -59.7% stays on one line.
      assert.deepEqual(await page.locator('.ur-card strong:visible').evaluateAll(nodes=>nodes.filter(node=>node.scrollWidth>node.clientWidth+1).map(node=>node.textContent)),[],width+' a figure leaves its card');
      const figures=await page.locator('.ur-card-foot small').allInnerTexts(),changes=(await lines('.ur-card-foot small')).filter((_,index)=>/^[+-]\d/.test(figures[index]!));
      if(await page.evaluate(()=>innerWidth>=1024))assert.ok(changes.length&&changes.every(count=>count===1),width+' changes '+changes+' of '+figures);
      await page.locator('.ur-export > summary').click();
      for(const item of await page.locator('.ur-export > div button').all()){
        const box=(await item.boundingBox())!;
        assert.ok(box.x>=0&&box.x+box.width<=await page.evaluate(()=>innerWidth),width+' menu at '+box.x+' to '+(box.x+box.width));
        assert.ok(await item.evaluate(node=>node.scrollWidth<=node.clientWidth+1),width+' menu words fit');
      }
      await page.locator('.ur-export > summary').click();
      for(const hit of await page.locator('.ur-panel .ur-timeline .ur-hit').all())assert.ok((await hit.boundingBox())!.height>=23.5,width+' label target '+(await hit.boundingBox())!.height);
      assert.ok(await wide(page)<=0,width+' wide');
      if(width===390){
        const hit=page.locator('.ur-consumption .ur-hit').first();
        await hit.scrollIntoViewIfNeeded();
        const box=(await hit.boundingBox())!;
        await page.touchscreen.tap(box.x+box.width/2,box.y+box.height-2);
        await page.getByLabel('From',{exact:true}).waitFor();
      }
      assert.deepEqual(errors,[]);
    }finally{await page.close();}
  }
});

test('a long project name does not widen Usage, and nonsense in its address reads as the default',async t=>{
  if(skip())return t.skip(skip() as string);
  const errors:string[]=[],snapshot=usageState(states.busy!,now);
  snapshot.projects=snapshot.projects.map(project=>({...project,name:'payments-and-invoicing-'.repeat(8)+project.id}));
  const page=await usage({width:1024,height:700,errors,snapshot,path:'/usage?period=All+time&compare=abc&down=abc&pairs=abc&bars=abc'});
  try{
    assert.ok(await wide(page)<=0,'the overview');
    for(const list of [page.locator('.ur-signals'),page.locator('.desk-heading select').first()])
      assert.ok(await list.evaluate(node=>node.getBoundingClientRect().right<=innerWidth));
    await page.locator('.ur-tabs').getByRole('button',{name:'Tickets'}).click();
    await drawn(page);
    assert.equal(await page.locator('[data-focus=order]').innerText(),'Highest first');
    await page.goto(page.url().replace(/\?.*/,'?period=Last+7+days&compare=abc'));
    await drawn(page);
    assert.equal(await page.locator('.ur-sub input').isChecked(),true);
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
    assert.ok((await page.locator('.ur-stats span').allInnerTexts()).some(name=>name.toLowerCase()==='est. cost without shared work'));
    assert.ok(ticket.includes(await page.locator('#desk-detail h2').innerText()));
    await page.locator('.ur-events details').first().click();
    await page.setViewportSize({width:932,height:430});
    assert.equal(await page.locator('.ur-events details').first().evaluate(node=>(node as HTMLDetailsElement).open),true);
    // The tabs of the panel go round in both directions.
    await tab.press('ArrowRight');
    assert.equal(await page.getByRole('tab',{name:'Pipeline'}).getAttribute('aria-selected'),'true');
    await page.getByRole('tab',{name:'Pipeline'}).press('ArrowLeft');
    assert.equal(await tab.getAttribute('aria-selected'),'true');
    await page.locator('#sheet-close').click();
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
      assert.deepEqual(await page.locator('.ur-lines h3').allInnerTexts(),['Delivered','Tokens / delivery','First-pass delivery']);
      // The panel's own total is the one the desktop shows for the same period.
      const read=page.locator('.ur-consumption .ur-read'),amounts=page.locator('.ur-consumption .ur-legend b');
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
      assert.match(await read.innerText(),/^\d+ \w{3}.* · /);
      assert.notEqual(await read.innerText(),hint);
      assert.notDeepEqual(await amounts.allInnerTexts(),sums);
      // The same values in words.
      await page.locator('.ur-consumption .ur-values summary').tap();
      assert.ok(await page.locator('.ur-consumption .ur-values tbody tr').count()>=7);
      assert.equal(await page.locator('.ur-consumption .ur-values tbody tr').last().locator('td').count(),(await amounts.count())+1);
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

test('Usage shows cached tokens over time with their share, on a phone and a desktop (#1234)',async t=>{
  if(skip())return t.skip(skip() as string);
  for(const width of [390,1440]){
    const errors:string[]=[],page=await usage({width,height:900,mobile:width<600,errors});
    try{
      const panel=page.getByRole('region',{name:'Cached tokens'}),read=panel.locator('.ur-read');
      await panel.locator('.ur-timeline').scrollIntoViewIfNeeded();
      assert.match(await read.innerText(),/^≈ [\d.]+% from the cache$/,'the running agent makes it an estimate');
      const whole=await read.innerText();
      assert.deepEqual(await panel.locator('.ur-legend > span > span').allInnerTexts(),['From the cache','Written to the cache','New input']);
      const box=(await panel.locator('.ur-timeline').boundingBox())!,spot={x:box.width*.55,y:box.height/2};
      if(width<600)await panel.locator('.ur-timeline').tap({position:spot});else await panel.locator('.ur-timeline').hover({position:spot});
      await page.waitForFunction(before=>document.querySelector('.ur-cache .ur-read')!.textContent!==before,whole);
      assert.match(await read.innerText(),/^\d+ \w{3} · /);
      await panel.getByText('The same as a table').click();
      assert.equal(await panel.locator('tbody tr').count(),7);
      assert.ok(await wide(page)<=0);
      if(process.env.SHOTS)await panel.screenshot({path:process.env.SHOTS+'/cache-'+width+'.png'});
      assert.deepEqual(errors,[]);
    }finally{await page.close();}
  }
});
