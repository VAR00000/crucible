import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Page} from 'playwright-core';
import {base,held,open,overflow,shot,skip,states} from './dashboard-browser-fixture.ts';

/** Every page of the dashboard. A new page belongs in this list. */
const pages = {Now:'/','Needs you':'/#needs',Projects:'/projects',Project:'/project?project=ledger-lab',History:'/#history',Drafts:'/#drafts',Usage:'/usage',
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

/** Opens every page upright, turns the phone, and compares each page with the others and with the desktop. */
export function everyPageOnEveryScreen(engine:string) {
  for (const [width,height] of phones) test(`every page has the same menu, counts, header and loading screen: the phone's upright, the desktop's on its side, at ${width}x${height} in ${engine}`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const errors:string[] = [], snapshot = structuredClone(states.busy!);
    snapshot.whatsNew = {releaseId:'fixture-release',version:'1.4.0',since:'1.3.0',sections:[]};
    const goal = snapshot.running.find(item=>item.outcomes.length>1)!, paths = {...pages,Ticket:'/#detail='+goal.id+'&ticket='+goal.outcomes[0]!.key,Goal:'/#detail='+goal.id};
    const desktop = await open('busy',{width:1024,height:Math.round(1024*width/height),snapshot,errors}), phone = await open('busy',{width,height,mobile:true,snapshot,errors});
    try {
      const screens:Record<string,Awaited<ReturnType<typeof shell>>[]> = {desktop:[],upright:[],side:[]}, names = Object.keys(paths);
      const look = async(page:Page,screen:string,name:string) => {
        await page.clock.runFor(700);
        assert.equal(await overflow(page),0,`${name} ${screen} scrolls sideways`);
        const seen = await shell(page);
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
      const counted = await phone.evaluate(()=>document.querySelector('.needs-nav .desk-count')?.textContent);
      assert.ok(Number(counted)>0,'the menu counts what needs you');
      assert.deepEqual(errors,[]);
    } finally {await desktop.close();await phone.close();}
  });
}
