import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Page} from 'playwright-core';
import {PILL} from '../tools/dashboard/view.js';
import {base,held,open,overflow,shot,skip,states} from './dashboard-browser-fixture.ts';

/** Every page of the dashboard. A new page belongs in this list. */
const pages = {Now:'/','Needs you':'/#needs',Projects:'/projects',Project:'/project?project=ledger-lab',Recommendations:'/project?project=ledger-lab#recommendations=1',History:'/#history',Drafts:'/#drafts',Usage:'/usage',
  Superagent:'/superagent','What\u2019s new':'/whats-new',Ticket:'',Goal:''};
/** Phones as wide and as high as they are upright. */
const phones = [[320,568],[390,844],[440,860]] as const;

/** What stands around the content of a page: the menu with its counts, the header, and where the content begins. It must not depend on the page. */
const shell = (page:Page) => page.evaluate(()=>{
  const place = (node:Element) => {const {left,top,width,height} = node.getBoundingClientRect();return [left,top,width,height].map(Math.round).join(' ');};
  const seen = (selector:string) => [...document.querySelectorAll<HTMLElement>(selector)].filter(node=>node.checkVisibility())
    .map(node=>(node.innerText.trim().replace(/\s+/g,' ').replace(/\d+:\d+$/,'')||node.getAttribute('aria-label')||node.id)+' '+place(node));
  const rail = document.querySelector('.desk-rail')!.getBoundingClientRect(), content = [...document.querySelectorAll('.desk-content,.desk-page,#sheet')].find(node=>node.checkVisibility())!.getBoundingClientRect();
  const size = getComputedStyle(document.documentElement).fontSize;
  return {width:innerWidth,menu:rail.height>rail.width?'left':'bottom',entries:seen('.desk-nav'),header:[...seen('.brand > a'),...seen('.top-nav > a'),...seen('.top-tools > *')],
    content:Math.round(content.left),size};
});

/**
 * What a reader trips over on any page (#1319): a status pill that is long, cut off or on several lines, a word said twice, a time to come that
 * has passed, a long list of lines that all begin the same (dates aside), and an empty screen below the content. Each kind of fault that a reader finds belongs here, so every page is checked for it.
 */
export const readerFaults = (page:Page) => page.evaluate(most=>{
  const seen = (selector:string) => [...document.querySelectorAll<HTMLElement>(selector)].filter(node=>node.checkVisibility()), faults:string[] = [];
  for (const node of seen('.desk-chip,.superagent-chip')) {
    const text = node.innerText.trim(), room = node.closest('.desk-cell-value')?.getBoundingClientRect().right??innerWidth;
    if (text.length>most||node.getBoundingClientRect().height>48||node.scrollWidth>node.clientWidth+1||node.getBoundingClientRect().right>room+1) faults.push('pill: '+text);
  }
  const text = document.body.innerText, now = new Date();
  // An element or a record written out as text, and money with more than two decimals (#1325).
  for (const [line] of text.matchAll(/[^\n]*(?:\[object \w+\]|\$\d+\.\d{3})[^\n]*/g)) faults.push('not meant for a reader: '+line);
  for (const [line] of text.matchAll(/\b(\w{4,}):? \1\b[^\n]*/gi)) faults.push('said twice: '+line);
  for (const [line,hours,minutes] of text.matchAll(/(?:resumes|next try) ~?(\d\d):(\d\d)/g)) {
    if ((Number(hours)*60+Number(minutes)-now.getHours()*60-now.getMinutes()+1440)%1440>720) faults.push('has passed: '+line);
  }
  for (const list of new Set(seen('button,a,li').map(node=>node.parentElement!))) {
    const starts = new Map<string,number>();
    for (const child of list.children) {const start = (child as HTMLElement).innerText?.trim().split(/\s+/).slice(0,2).join(' ');if (start) starts.set(start,(starts.get(start)??0)+1);}
    for (const [start,count] of starts) if (count>8&&!/\d/.test(start)) faults.push(count+' lines begin with: '+start);
  }
  // A count or a note beside a title keeps clear of it.
  for (const title of seen('h1,h2,h3')) {
    const beside = title.nextElementSibling, range = document.createRange();
    range.selectNodeContents(title);
    const a = range.getBoundingClientRect(), b = beside?.getBoundingClientRect();
    if (b?.width&&title.innerText.trim()&&b.left>=a.right-1&&b.top<a.bottom&&b.bottom>a.top&&b.left-a.right<8) faults.push('too close to its title: '+title.innerText+' | '+(beside as HTMLElement).innerText);
  }
  // Two sentences of one page that cannot both be true.
  if (/checks? passed\b/.test(text)&&/No check runs recorded/.test(text)) faults.push('checks passed, and none are recorded');
  // The page ends where its content does; the page behind an open ticket adds nothing.
  const end = Math.max(...[...document.querySelectorAll('#state,main')].map(node=>node.getBoundingClientRect().bottom))+scrollY;
  if (document.documentElement.scrollHeight>Math.max(innerHeight,end+120)) faults.push('empty below the page: '+Math.round(document.documentElement.scrollHeight-end)+' px');
  return faults;
},PILL);

/** Opens every page upright, turns the phone, and compares each page with the others and with the desktop. */
export function everyPageOnEveryScreen(engine:string) {
  for (const [width,height] of phones) test(`every page has the same menu, counts, header and loading screen: the phone's upright, the desktop's on its side, at ${width}x${height} in ${engine}`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const errors:string[] = [], snapshot = structuredClone(states.busy!);
    snapshot.whatsNew = {releaseId:'fixture-release',version:'1.4.0',since:'1.3.0',sections:[]};
    const goal = snapshot.running.find(item=>item.outcomes.length>1)!;
    goal.outcomes.push({...structuredClone(goal.outcomes[2]!),key:'elsewhere',ticket:{...goal.outcomes[2]!.ticket!,label:'#23'},inProgressElsewhere:true});
    // A goal with several live tickets, one with a long stage: the most that a status can have to say.
    goal.outcomes[2] = {...goal.outcomes[1]!,key:goal.outcomes[2]!.key,title:goal.outcomes[2]!.title,ticket:goal.outcomes[2]!.ticket!,state:'waiting',phase:'external-wait',
      step:"Waiting for the owner's capture of the Registry dataset (run rates-tool capture on the owner's machine)"};
    // The longest statuses, on Now and in History.
    const [ended] = snapshot.history, one = (id:string,extra:object,step:string):typeof goal => ({...structuredClone(ended!),id,...extra,step,outcomes:[{...structuredClone(ended!.outcomes[0]!),...extra,step}]}) as typeof goal;
    snapshot.history.push(one('unverified',{},'Delivered (not verified)'),one('by-hand',{},'Delivered (landed by hand)'));
    snapshot.needsYou.push({...one('cancelled-start',{state:'question'},'Delivery cancelled before starting'),planningQuestion:{cause:{kind:'start-cancelled',step:'Delivery cancelled before starting'},text:'It was cancelled.'},needsYou:true,outcomes:[],reason:'It was cancelled.',
      need:{kind:'crucible-fault',attention:true,summary:'It was cancelled.',suggestions:[]},needs:[{kind:'crucible-fault',attention:true,summary:'It was cancelled.',suggestions:[]}]} as typeof goal);
    const paths = {...pages,Ticket:'/#detail='+goal.id+'&ticket='+goal.outcomes[0]!.key,Goal:'/#detail='+goal.id};
    const desktop = await open('busy',{width:1024,height:Math.round(1024*width/height),snapshot,errors}), phone = await open('busy',{width,height,mobile:true,snapshot,errors});
    try {
      const screens:Record<string,Awaited<ReturnType<typeof shell>>[]> = {desktop:[],upright:[],side:[]}, names = Object.keys(paths);
      const look = async(page:Page,screen:string,name:string) => {
        await page.clock.runFor(700);
        assert.equal(await overflow(page),0,`${name} ${screen} scrolls sideways`);
        const seen = await shell(page);
        assert.deepEqual(await readerFaults(page),[],`${name} ${screen}`);
        await shot(page,`screens-${engine}-${width}-${screen}-${name.replace(/\W/g,'').toLowerCase()}`);
        return seen;
      };
      for (const [name,path] of Object.entries(paths)) {
        for (const page of [desktop,phone]) {
          await page.goto('about:blank');
          const release = await held(page);
          await page.goto(base+path);
          // Before any data: the loading screen covers all of the page and says so.
          assert.deepEqual(await page.evaluate(()=>{const word = document.getElementById('boot-status')!, box = word.getBoundingClientRect(), middle = (box.left+box.right)/2/innerWidth;
            return [word.innerText,getComputedStyle(word).opacity,Math.abs(middle-.5)<.02,box.top>innerHeight*.4&&box.bottom<innerHeight*.75,
              [[.02,.02],[.5,.98],[.98,.5]].every(([x,y])=>document.elementFromPoint(innerWidth*x!,innerHeight*y!)?.closest('#boot'))];}),['Loading','1',true,true,true],name+' loads');
          release();
          await page.locator('#boot').waitFor({state:'hidden'});
          await page.unroute('**/api/dashboard');
          await page.locator(':is(#desktop .desk-heading, #superagent-title, #whats-new-title, #sheet-title, .ur-head):visible').first().waitFor();
        }
        screens.desktop!.push(await look(desktop,'desktop',name));
        const upright = await look(phone,'upright',name);
        screens.upright!.push(upright);
        await phone.setViewportSize({width:height,height:width});
        await phone.waitForFunction(()=>innerWidth===1024);
        screens.side!.push(await look(phone,'side',name));
        await phone.setViewportSize({width,height});
        await phone.waitForFunction(wide=>innerWidth===wide,width);
        assert.deepEqual(await look(phone,'upright',name),upright,name+' comes back as it was');
      }
      for (const [screen,seen] of Object.entries(screens)) for (const [index,one] of seen.entries()) assert.deepEqual(one,seen[0],`${names[index]} and ${names[0]} differ, ${screen}`);
      assert.deepEqual(screens.side,screens.desktop,'a phone on its side is the desktop');
      assert.deepEqual([screens.desktop![0]!.menu,screens.upright![0]!.menu],['left','bottom']);
      await phone.goto('about:blank');await phone.goto(base+'/');
      for (const word of ['Start cancelled','Worked elsewhere']) await phone.locator('.desk-chip',{hasText:word}).first().waitFor();
      const counted = await phone.evaluate(()=>document.querySelector('.needs-nav .desk-count')?.textContent);
      assert.ok(Number(counted)>0,'the menu counts what needs you');
      assert.deepEqual(errors,[]);
    } finally {await desktop.close();await phone.close();}
  });
}
