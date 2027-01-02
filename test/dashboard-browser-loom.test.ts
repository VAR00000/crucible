// The loom on Now (#1234): the threads on the counts and beside the timeline, and the owner's own arrangement of sections and columns.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {test} from 'node:test';
import type {Locator,Page} from 'playwright-core';
import type {DashboardView} from '../src/dashboard/dashboard-model.ts';
import {arrangement} from '../tools/dashboard/view.js';
import {timelineBundles,timelineThread} from '../tools/dashboard/loom.js';
import {base,fixture,nextDashboardPoll,now,open,resizeDashboard,shot,skip,states} from './dashboard-browser-fixture.ts';

const GRID='crucible-dashboard-grid';
const usual=['ticket','project','status','role','activity','updated','spend'];
const overflow=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
const saved=(page:Page)=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'{}'),GRID);
const headings=(page:Page,table:string)=>page.locator(table+' thead th').evaluateAll(nodes=>nodes.map(node=>(node as HTMLElement).dataset.column));
const sections=(page:Page)=>page.locator('.now-board > section').evaluateAll(nodes=>nodes.map(node=>node.id));
/** What the canvas shows, as a short text: the same picture gives the same text. */
const picture=(canvas:Locator)=>canvas.evaluate(node=>{
  const data=(node as HTMLCanvasElement).toDataURL();
  let sum=7;
  for(let index=0;index<data.length;index++)sum=Math.imul(sum,31)+data.charCodeAt(index)|0;
  return sum+' '+data.length;
});

/** The busy demo state with `count` events in the last day: decisions, a failure and deliveries. */
function eventful(count=6,note='Use the proposed ruling.'):DashboardView {
  const state=structuredClone(states.busy!), at=(minutes:number)=>new Date(now-minutes*60_000).toISOString();
  state.at=at(0);
  const kept=[...state.history].filter(goal=>['delivered','blocked'].includes(goal.result??'')).slice(0,Math.max(0,count-2));
  state.history=kept;
  const decisions=Math.max(0,count-kept.length);
  state.superagent={detectorHeartbeat:null,registrations:[],schedules:[],events:[],answers:[],log:Array.from({length:decisions},(_,index)=>
    ({id:100+index,time:at(26+index*70),superagent:'superagent',event:null,action:'answer',decision:index?'intake '+index:note,reason:'',result:'ok',authority:'owner'}))};
  return state;
}
/** Each event's middle against the middle of the brightest dot beside it, and what the gutter leaves free. */
const geometry=(page:Page)=>page.evaluate(()=>{
  const canvas=document.querySelector<HTMLCanvasElement>('.loom-timeline')!, frame=canvas.getBoundingClientRect(), scale=canvas.width/frame.width;
  const pen=canvas.getContext('2d')!, x=Math.round((frame.width-5)*.56*scale);
  return [...document.querySelectorAll('.now-since-item')].map(row=>{
    const box=row.getBoundingClientRect(), middle=(box.top+box.height/2-frame.top)*scale;
    // The core of a dot is opaque; the threads and the halo are not.
    const column=pen.getImageData(x,0,1,canvas.height).data, solid:number[]=[];
    for(let y=Math.max(0,Math.round(middle-14*scale));y<Math.min(canvas.height,middle+14*scale);y++)if(column[y*4+3]!>=250)solid.push(y);
    return {off:(solid[0]!+solid.at(-1)!)/2/scale-middle/scale,size:solid.length/scale,overlap:frame.right-box.left};
  });
});

test('the bundles beside the timeline meet every event whatever their number, and every thread stays in its gutter (#1234)',()=>{
  assert.deepEqual(timelineBundles(0),[]);assert.deepEqual(timelineBundles(1),[]);
  for(let count=2;count<=8;count++){
    const bundles=timelineBundles(count), ys=Array.from({length:count},(_,index)=>30+index*(index%2?41:47));
    for(let event=0;event<count;event++)assert.ok(bundles.some(({from,to})=>from===event||to===event),`${count} events: number ${event+1} is joined`);
    for(const bundle of bundles)for(let index=0;index<bundle.threads;index++)for(const time of [0,40,1_000.5,86_400]){
      const {start,curves}=timelineThread(bundle,index,ys,60,time), points=[start,...curves.map(curve=>curve.slice(4))];
      assert.deepEqual([points[0],points.at(-1)],[[60,ys[bundle.from]],[60,ys[bundle.to]]],'a thread starts and ends on a dot');
      for(const [x] of points)assert.ok(x!>=1&&x!<=60,'no thread runs under the rows or off the page');
    }
  }
});

test('a slow wave runs down every bundle, also a tall one on a phone, while its ends stay where they are; without a time it rests (#1234)',()=>{
  for(const row of [39,96]){
    const ys=Array.from({length:6},(_,index)=>20+index*row);
    for(const bundle of timelineBundles(6)){
      const most=(from:number,to:number,index=0)=>{
        const [a,b]=[from,to].map(time=>timelineThread(bundle,index,ys,60,time).curves.map(curve=>curve[4]!)) as [number[],number[]];
        return Math.max(...a.map((x,at)=>Math.abs(x-b[at]!)));
      };
      assert.ok(Math.max(...[1,2,3,4].map(step=>most(40,40+step)))>=4,'it moves within a few seconds, by more than a trace');
      assert.ok(most(40,40.042)<1.5,'and without a jump between two pictures');
      const [first,second]=[0,bundle.threads-1].map(index=>timelineThread(bundle,index,ys,60,44).curves.map((curve,at)=>curve[4]!-timelineThread(bundle,index,ys,60,40).curves[at]![4]!));
      assert.notDeepEqual(first,second,'each thread has its own share of the wave');
      assert.deepEqual(timelineThread(bundle,1,ys,60),timelineThread(bundle,1,ys,60));
    }
  }
});

test('a saved arrangement keeps what this version knows and gives new parts their usual place (#1234)',()=>{
  assert.deepEqual(arrangement(undefined,usual),usual);
  assert.deepEqual(arrangement('nonsense',usual),usual);
  assert.deepEqual(arrangement(['spend','ticket','gone','ticket'],['ticket','project','spend']),['spend','ticket','project']);
});

test('each count has its own moving threads, an empty one rests, and none is in the way (#1234)',async t=>{
  if(skip())return t.skip(skip() as string);
  for(const [width,height,mobile] of [[1440,900,false],[390,844,true],[844,390,true]] as const){
    const errors:string[]=[], page=await open('busy',{width,height,mobile,errors,deviceScaleFactor:2,snapshot:eventful()});
    try{
      const canvases=page.locator('.desk-metric .loom-count');
      assert.equal(await canvases.count(),4);
      const before=await Promise.all([0,1,2,3].map(index=>picture(canvases.nth(index))));
      assert.equal(new Set(before).size,4,'four different bundles');
      const rows=await page.locator('.now-board').boundingBox();
      await page.clock.runFor(1_500);
      const after=await Promise.all([0,1,2,3].map(index=>picture(canvases.nth(index))));
      for(const index of [0,1,2,3])assert.notEqual(after[index],before[index],'count '+index+' moves');
      assert.deepEqual(await page.locator('.now-board').boundingBox(),rows,'nothing on the page moves with it');
      assert.equal(await page.locator('canvas:not([aria-hidden=true])').count(),0,'screen readers skip the threads');
      assert.ok(await page.locator('.desk-metric').evaluateAll(cards=>cards.every(card=>{
        const canvas=card.querySelector('canvas')!, box=canvas.getBoundingClientRect(), number=card.querySelector('strong')!, range=document.createRange();
        range.selectNodeContents(number);
        const {right,top,bottom}=range.getBoundingClientRect(), scale=canvas.width/box.width, wide=Math.floor((right-box.left)*scale);
        if(wide<=0)return true;
        const ink=canvas.getContext('2d')!.getImageData(0,0,wide,canvas.height).data;
        return bottom>top&&ink.every((part,index)=>index%4!==3||part===0);
      })),'no thread crosses a number');
      assert.equal(await overflow(page),0);
      await shot(page,`loom-now-${width}`);
      assert.deepEqual(errors,[]);
    }finally{await page.close();}
  }
  const page=await open('idle');
  try{
    const canvas=page.locator('.desk-metric[data-empty] .loom-count').first(), before=await picture(canvas);
    await page.clock.runFor(1_500);
    assert.equal(await picture(canvas),before,'a count of nothing rests');
    await shot(page,'loom-empty');
  }finally{await page.close();}
});

test('every event has a dot at the middle of its row: none, one or many events, wrapped rows, a filter, an update and a turned phone (#1234)',async t=>{
  if(skip())return t.skip(skip() as string);
  const long='Keep the totals in cents and round only when the report is printed, because the ledger export compares them with the archived invoices line by line';
  const check=async(page:Page,where:string,count:number)=>{
    await page.waitForFunction(count=>document.querySelectorAll('.now-since-item').length===count,count);
    await page.clock.runFor(300);
    const dots=await geometry(page);
    assert.equal(dots.length,count,where);
    for(const {off,size,overlap} of dots){
      assert.ok(Math.abs(off)<=1.5,where+': the dot is at the middle of its row, not '+off+' px off');
      assert.ok(size>=10&&size<=26,where+': the dot is whole ('+size+' px)');
      assert.ok(overlap<=6,where+': the threads end where the row starts');
    }
    assert.equal(await overflow(page),0,where);
  };
  for(const [width,height] of [[1440,900],[390,844]] as const){
    const page=await open('busy',{width,height,mobile:width===390,snapshot:eventful(6,long)});
    try{
      const total=await page.locator('.now-since-item').count();
      assert.ok(total>=5,'the demo state has events');
      await check(page,'wrapped at '+width,total);
      await page.locator('.now-since').scrollIntoViewIfNeeded();
      await shot(page,'loom-timeline-long-'+width);
      const list=page.locator('.now-since');
      const all=await list.locator('.now-since-item').evaluateAll(nodes=>nodes.map(node=>(node as HTMLElement).innerText));
      await page.getByRole('combobox',{name:'Filter by status'}).selectOption('Decided for you');
      const decided=all.filter(text=>text.startsWith('Decided for you')).length;
      await check(page,'filtered at '+width,decided);
      assert.match(await list.locator('.now-since-when').innerText(),new RegExp(` · ${decided} matching events?\\.$`));
      await page.getByRole('searchbox',{name:'Search tickets'}).fill('round only when');
      await check(page,'one event at '+width,1);
      await page.getByRole('searchbox',{name:'Search tickets'}).fill('nothing has this');
      await list.getByText('No events match your filters.').waitFor();
      assert.equal(await list.locator('.loom-timeline').isVisible(),false);
      await page.getByRole('searchbox',{name:'Search tickets'}).fill('');
      await page.getByRole('combobox',{name:'Filter by status'}).selectOption('');
      await check(page,'unfiltered at '+width,total);
      assert.deepEqual(await list.locator('.now-since-item').evaluateAll(nodes=>nodes.map(node=>(node as HTMLElement).innerText)),all,'the order of events stays');
      await resizeDashboard(page,height,width);
      await check(page,'turned from '+width,total);
      writeFileSync(fixture,JSON.stringify(eventful(3)));
      await nextDashboardPoll(page);await nextDashboardPoll(page);
      const fewer=await page.locator('.now-since-item').count();
      assert.ok(fewer<total);
      await check(page,'updated at '+width,fewer);
    }finally{await page.close();}
  }
});

test('the threads stand still with reduced motion and rest while the page is hidden or a sheet covers it (#1234)',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('busy',{width:1440,snapshot:eventful()});
  try{
    const canvases=[page.locator('.loom-count').first(),page.locator('.loom-timeline')];
    const shown=()=>Promise.all(canvases.map(picture));
    const rests=async(why:string)=>{await page.clock.runFor(200);const before=await shown();await page.clock.runFor(1_200);assert.deepEqual(await shown(),before,why);};
    // Whether a picture is in view reaches the page in real time, not on the test's clock: the fake time can be over before it does
    // (#1401). So measure again until every picture has changed within one stretch.
    const moves=async(why:string)=>{
      for(const deadline=Date.now()+8_000;;){
        const before=await shown();await page.clock.runFor(1_200);const after=await shown();
        if(before.every((text,index)=>after[index]!==text))return;
        assert.ok(Date.now()<deadline,why);
      }
    };
    await moves('they move');
    await page.locator('.now-board .desk-ticket').first().click();
    await page.locator('#sheet:not([hidden])').waitFor();
    await rests('a sheet covers them');
    await page.keyboard.press('Escape');
    await page.locator('#sheet').waitFor({state:'hidden'});
    await moves('they move again');
    await page.emulateMedia({reducedMotion:'reduce'});
    await rests('reduced motion');
    assert.ok((await geometry(page)).every(({off,size})=>Math.abs(off)<=1.5&&size>=10),'the still picture is complete');
    await shot(page,'loom-reduced-motion');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await moves('motion is allowed again');
    // Coming back is a new look, which may leave the timeline empty; the counts stay.
    canvases.pop();
    await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});
    await rests('the page is hidden');
    await page.evaluate(()=>{delete (document as unknown as {hidden?:boolean}).hidden;document.dispatchEvent(new Event('visibilitychange'));});
    await moves('the page is back');
  }finally{await page.close();}
});

test('nothing is drawn for threads that are out of view or after leaving Now, and an update keeps the focus on a decision (#1234)',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('busy',{width:1440,height:500,snapshot:eventful(8)});
  try{
    await page.evaluate(()=>{
      const clear=CanvasRenderingContext2D.prototype.clearRect, seen=window as unknown as {drawn:number};
      seen.drawn=0;
      CanvasRenderingContext2D.prototype.clearRect=function(...box){seen.drawn++;clear.apply(this,box);};
    });
    const drawn=async()=>{
      await page.waitForTimeout(200); // the browser's own news about what is in view does not follow the test clock
      await page.clock.runFor(500);
      const before=await page.evaluate(()=>(window as unknown as {drawn:number}).drawn);
      await page.clock.runFor(1_000);
      return await page.evaluate(()=>(window as unknown as {drawn:number}).drawn)-before;
    };
    assert.ok(await drawn()>20);
    await page.evaluate(()=>scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
    assert.equal(await drawn(),0,'out of view');
    const link=page.locator('.now-since-item a[href*=decision]').first();
    await link.focus();
    const next=eventful(8);
    next.at=new Date(now+60_000).toISOString();
    writeFileSync(fixture,JSON.stringify(next));
    await nextDashboardPoll(page);
    assert.match(await page.evaluate(()=>document.activeElement?.getAttribute('href')??''),/decision=/);
    await page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:'History'}).click();
    assert.equal(await drawn(),0,'on another page');
  }finally{await page.close();}
});

test('a column is dragged to a new place, keeps its values and its sort, and an update or a reload leaves it there (#1234)',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('busy',{width:1440,snapshot:eventful()});
  const drag=async(table:string,from:string,to:string,drop=true)=>{
    await page.locator(table).evaluate(node=>node.scrollIntoView({block:'center'}));
    const [a,b]=await Promise.all([from,to].map(key=>page.locator(`${table} thead th[data-column=${key}]`).boundingBox()));
    await page.mouse.move(a!.x+20,a!.y+a!.height/2);await page.mouse.down();
    await page.mouse.move(b!.x+b!.width/2,b!.y+b!.height/2,{steps:6});
    if(drop)await page.mouse.up();
  };
  try{
    // What the version before this one saved: a width and filters, no arrangement.
    await page.evaluate(key=>localStorage.setItem(key,JSON.stringify({search:'',project:'',status:'',sort:'ticket',descending:false,now:{search:'',project:'',status:''},widths:{project:171}})),GRID);
    await page.reload();
    const running='#now-running', cell=(key:string)=>page.locator(`${running} [data-desk-row] .desk-cell-${key}`);
    await cell('status').first().waitFor();
    assert.deepEqual(await headings(page,running),usual);
    const width=(key:string)=>page.locator(`${running} thead th[data-column=${key}]`).evaluate(node=>Math.round(node.getBoundingClientRect().width));
    assert.equal(await width('project'),171,'a width saved before the update holds');
    const values=await Promise.all(usual.map(key=>cell(key).allInnerTexts()));
    await drag(running,'role','project');
    const moved=['ticket','role','project','status','activity','updated','spend'];
    assert.deepEqual(await headings(page,running),moved);
    assert.deepEqual(await headings(page,'#now-queued'),moved.slice(0,-1),'every table follows');
    const upright=async()=>{
      for(const [index,key] of usual.entries())assert.deepEqual((await cell(key).allInnerTexts()).length,values[index]!.length);
      assert.deepEqual(await cell('role').allInnerTexts(),values[usual.indexOf('role')]);
      const [head,body]=await page.locator(running+' .desk-table').evaluate(table=>[table.querySelectorAll('thead th'),table.querySelectorAll('tbody tr:first-child td')]
        .map(list=>[...list].map(node=>[(node as HTMLElement).dataset.column,Math.round(node.getBoundingClientRect().left)])));
      assert.deepEqual(body,head,'cells stand under their headings');
    };
    await upright();
    assert.equal(await width('project'),171,'and takes its width along');
    // An update in the middle of a drag neither ends it nor moves anything.
    await drag(running,'spend','ticket',false);
    writeFileSync(fixture,JSON.stringify({...eventful(5),at:new Date(now+2_000).toISOString()}));
    await nextDashboardPoll(page);
    assert.deepEqual(await headings(page,running),moved);
    await page.keyboard.press('Escape');await page.mouse.up();
    assert.deepEqual(await headings(page,running),moved,'Escape leaves the column where it was');
    // Alt and an arrow key does the same from the heading's own control, which keeps the focus.
    await page.locator(`${running} [data-resize=spend]`).focus();
    await page.keyboard.press('Alt+ArrowLeft');
    assert.deepEqual((await headings(page,running)).slice(-2),['spend','updated']);
    assert.equal(await page.evaluate(()=>(document.activeElement as HTMLElement).dataset.resize),'spend');
    await page.keyboard.press('Alt+ArrowRight');
    // A drag of the edge still resizes, and a double click still resets.
    const edge=(await page.locator(`${running} [data-resize=status]`).boundingBox())!, was=await width('status');
    await page.mouse.move(edge.x+4,edge.y+8);await page.mouse.down();await page.mouse.move(edge.x-36,edge.y+8,{steps:4});await page.mouse.up();
    assert.ok(Math.abs(await width('status')-(was-40))<=1);
    assert.deepEqual(await headings(page,running),moved,'resizing moves no column');
    await page.locator(`${running} [data-resize=status]`).dblclick();
    assert.ok(Math.abs(await width('status')-was)<=1);
    await page.reload();await cell('status').first().waitFor();
    assert.deepEqual(await headings(page,running),moved);await upright();
    // History has the same arrangement, a drag there does not sort, and a click still does.
    await page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:'History'}).click();
    const history='.desk-queue';
    await page.locator(history+' [data-desk-row]').first().waitFor();
    assert.deepEqual(await headings(page,history),['ticket','project','status','updated'],'its own four columns, in the same order');
    const sorted=()=>page.locator(history+' th[aria-sort]').evaluateAll(nodes=>nodes.map(node=>[(node as HTMLElement).dataset.column,node.getAttribute('aria-sort')]));
    assert.deepEqual(await sorted(),[['ticket','ascending']],'the sort saved before the update holds');
    await drag(history,'updated','status');
    assert.deepEqual(await headings(page,history),['ticket','project','updated','status']);
    assert.deepEqual(await sorted(),[['ticket','ascending']],'a drag does not sort');
    await page.locator(history+' [data-column=updated] .desk-sort').click();
    assert.deepEqual(await sorted(),[['updated','descending']]);
    const times=await page.locator(history+' [data-desk-row] .desk-cell-updated time').evaluateAll(nodes=>nodes.map(node=>Date.parse((node as HTMLTimeElement).dateTime)));
    assert.deepEqual(times,[...times].sort((a,b)=>b-a),'the moved column sorts by its own values');
  }finally{await page.close();}
});

test('the Layout panel moves sections and columns, and Reset layout touches nothing else (#1234)',async t=>{
  if(skip())return t.skip(skip() as string);
  for(const width of [1440,390]){
    const page=await open('busy',{width,height:width===390?844:900,mobile:width===390,snapshot:eventful()});
    try{
      const usualSections=['now-needs','now-since','now-running','now-queued','now-delivered'];
      assert.deepEqual(await sections(page),usualSections);
      await page.getByRole('searchbox',{name:'Search tickets'}).fill('add');
      const layout=page.getByRole('button',{name:'Layout',exact:true}), panel=page.getByRole('dialog',{name:'Layout'});
      await layout.click();await panel.waitFor();
      assert.equal(await panel.getByRole('button',{name:'Move Needs you up'}).isDisabled(),true);
      await panel.getByRole('button',{name:'Move Work in progress up'}).click();
      await panel.getByRole('button',{name:'Move Work in progress up'}).click();
      assert.deepEqual(await sections(page),['now-running','now-needs','now-since','now-queued','now-delivered']);
      assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Move Work in progress down','the focus stays on the moved part');
      await shot(page,'loom-layout-'+width);
      const columnButton=panel.getByRole('button',{name:'Move Project down'});
      assert.equal(await columnButton.isVisible(),width===1440,'cards on a phone have no columns');
      if(width===1440)await columnButton.click();
      // The shortcuts of the page rest while the panel is open.
      const active=await page.evaluate(()=>document.activeElement?.getAttribute('aria-label'));
      await page.keyboard.press('j');
      assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),active);
      await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>(document.activeElement as HTMLElement).dataset.deskFocus),'layout');
      assert.deepEqual((await page.locator('.desk-metric').allInnerTexts()).map(text=>text.replace(/\s+\d+(\s+of \d+)?$/,'')),
        ['Needs you','Work in progress','Up next','Delivered in the last 24 hours'],'the counts keep their order');
      await page.reload();await page.locator('.now-board').waitFor();
      assert.equal((await sections(page))[0],'now-running');
      await layout.click();await panel.getByRole('button',{name:'Reset layout'}).click();
      assert.deepEqual(await sections(page),usualSections);
      const kept=await saved(page);
      assert.deepEqual(kept.order,usual);assert.deepEqual(kept.widths,{});assert.equal(kept.now.search,'add','filters stay');
      assert.equal(await overflow(page),0);
    }finally{await page.close();}
  }
});

test('a sort saved by a column that History no longer has goes back to newest first (#1234)',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('busy',{width:1440,snapshot:eventful()});
  try{
    await page.evaluate(key=>localStorage.setItem(key,JSON.stringify({sort:'role',descending:false})),GRID);
    await page.reload();
    await page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:'History'}).click();
    await page.locator('.desk-queue [data-desk-row]').first().waitFor();
    assert.deepEqual(await page.locator('.desk-queue th[aria-sort]').evaluateAll(nodes=>nodes.map(node=>[(node as HTMLElement).dataset.column,node.getAttribute('aria-sort')])),
      [['updated','descending']]);
    const times=await page.locator('.desk-queue [data-desk-row] time').evaluateAll(nodes=>nodes.map(node=>(node as HTMLTimeElement).dateTime));
    assert.ok(times.length>1);
    assert.deepEqual(times,[...times].sort().reverse());
  }finally{await page.close();}
});

for (const width of [390,1440]) test(`the menu icons are easy to tell apart by colour, whichever page is open, at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width});
  try {
    for (const path of ['/','/#needs','/projects','/#history','/#drafts','/usage']) {
      await page.goto(base+path);
      await page.locator('#boot').waitFor({state:'hidden'});
      await page.locator('.desk-rail nav:first-child .desk-nav').first().waitFor();
      // On a phone Usage is in the header.
      const icons = await page.locator('.desk-rail nav:first-child .desk-nav, #usage-link').evaluateAll(entries=>entries.filter(node=>node.checkVisibility()).map(node=>({
        name:node.querySelector('span')!.textContent!,colour:getComputedStyle(node.querySelector('svg')!).color.match(/[\d.]+/g)!.slice(0,3).map(Number)})));
      assert.equal(icons.length,6);
      const close = icons.flatMap((a,index)=>icons.slice(index+1).map(b=>({pair:a.name+' / '+b.name,apart:colourDistance(a.colour,b.colour)}))).filter(item=>item.apart<.09);
      assert.deepEqual(close,[],path+' has icons of almost the same colour');
      // The open page alone stands in a rounded box: a plain one on a phone (its Usage is in the header), a lit one on a desktop.
      const boxed = await page.locator('.desk-rail nav:first-child .desk-nav').evaluateAll(entries=>entries.filter(node=>node.checkVisibility()).flatMap(node=>{
        const {borderRadius,boxShadow,backgroundColor,backgroundImage} = getComputedStyle(node), plain = backgroundImage==='none'&&boxShadow==='none';
        if (plain&&backgroundColor==='rgba(0, 0, 0, 0)') return [];
        return [node.getAttribute('aria-current')+(parseFloat(borderRadius)>=9?'':' square')+(plain?' plain':' lit')];
      }));
      assert.deepEqual(boxed,width===390&&path==='/usage'?[]:[width===390?'page plain':'page lit'],path+' boxes its own entry alone');
    }
  } finally {await page.close();}
});

/** How different two sRGB colours look: their distance in OKLab, where about 0.02 is just visible. */
function colourDistance(a:number[],b:number[]) {
  const lab = (colour:number[]) => {
    const [r,g,b_] = colour.map(value=>value/255<=.04045?value/255/12.92:((value/255+.055)/1.055)**2.4) as [number,number,number];
    const l = Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b_), m = Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b_), s = Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b_);
    return [.2104542553*l+.793617785*m-.0040720468*s,1.9779984951*l-2.428592205*m+.4505937099*s,.0259040371*l+.7827717662*m-.808675766*s];
  };
  const other = lab(b);
  return Math.hypot(...lab(a).map((value,index)=>value-other[index]!));
}
