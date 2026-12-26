// The README's pictures of the dashboard, taken from the demo states in test/dashboard-fixtures.ts, and the words each one shows.
// `HF_README_PICTURES=1 npm test -- test/dashboard-browser-pictures.test.ts` takes them again. Without it, the tests compare the page's own words
// with the ones recorded beside the pictures, so a dashboard change that makes a picture old fails here until it is taken again.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import type {Page} from 'playwright-core';
import type {DashboardView} from '../src/dashboard/dashboard-model.ts';
import {withSuperagentDashboard} from '../src/dashboard/dashboard-superagent.ts';
import {windowLog} from '../src/superagent/superagent-log-page.ts';
import type {SuperagentAction,SuperagentRegistration} from '../src/superagent/superagent-queue.ts';
import {superagentPermissions} from '../src/superagent/superagent-queue.ts';
import {superagentReach} from '../src/superagent/superagent-reach.ts';
import {usageState} from './usage-fixture.ts';
import {browser,detail,now,open,root,skip,states,tab} from './dashboard-browser-fixture.ts';

const take=process.env.HF_README_PICTURES==='1',images=join(root,'docs','images'),wordsFile=join(images,'dashboard-words.json');
const spent={tokens:0,input:0,output:0,cached:0,cacheCreation:0,unknown:0,unreported:0,inFlight:0,usd:0,unknownCost:0,unpriced:0,unpricedModels:[],
  usageStatus:'complete' as const,costStatus:'complete' as const};
const at=(minutes:number)=>new Date(now-minutes*60_000).toISOString();

/** A demo state with an overall superagent in a Claude Code chat, a woken Codex one for a single project and some spend per goal. */
function withSuperagents(state:DashboardView):DashboardView {
  const limits={pickupMs:600_000,handlingMs:3_600_000,leaseMs:120_000,listeningMs:120_000};
  const on=['status','reports','watch','answer','recheck','restart','note'] as const;
  const registrations=([
    {name:'superagent',method:'superagent',events:['needs-owner','banner','goal-ended','idle','scheduled','escalation'],paused:false,lastEvent:'k3f9',
      lastWake:null,lastWakeResult:null,chat:{session:'crucible',failure:null},
      superagent:{name:'superagent',tool:'claude',createdBy:'owner',createdAt:at(9_000),permissions:[...on],ownerProjects:['*'],listening:false,lastHeartbeat:at(2),...limits}},
    {name:'rust-bot',method:'superagent',project:'rust-workbench',events:['needs-owner','goal-ended'],paused:false,lastEvent:'h7c2',lastWake:at(190),lastWakeResult:'completed',
      superagent:{name:'rust-bot',tool:'codex',createdBy:'owner',createdAt:at(5_000),permissions:[...on],listening:false,lastHeartbeat:at(188),...limits,
        waking:{limits:{minIntervalMs:60_000,runsPerHour:6,runsPerDay:24,maxRunMs:900_000},session:'5b1e6c1e-6a52-4c0e-9f0b-2f6f5d1c7a10',pausedReason:null,cooldownUntil:null}}},
  ] as Omit<SuperagentRegistration,'reach'>[]).map(entry=>({...entry,reach:superagentReach(entry)}));
  const log:SuperagentAction[]=[
    {id:3,time:at(26),superagent:'superagent',event:'k3f9',action:'answer',decision:'Use the proposed ruling.',reason:'The project already keeps totals in cents.',result:'handled',authority:'owner'},
    {id:2,time:at(95),superagent:'superagent',event:null,action:'intake',decision:null,reason:'The owner asked for it in the chat.',result:'handled',authority:'owner'},
    {id:1,time:at(188),superagent:'rust-bot',event:'h7c2',action:'complete',decision:null,reason:'Checked the delivered change.',result:'handled'},
  ];
  const event=(id:string,kind:'needs-owner'|'goal-ended',project:string,minutes:number,reason:string)=>({id,time:at(minutes),kind,project,goal:null,ticket:null,reason});
  const snapshot=windowLog({detectorHeartbeat:at(0),reachCheckedAt:at(0),registrations,
    schedules:[{name:'daily-health',registration:'superagent',cron:'0 9 * * *',note:'Review Crucible health.',paused:false,nextRun:at(-1_260),lastRun:at(180)}],
    events:[
      {event:event('p5d1','needs-owner','fixture-toolkit',3,'The Orchestrator asks a planning question.'),status:'claimed' as const,claim:{name:'superagent',since:at(2),until:at(-2)},registrations:['superagent']},
      {event:event('k3f9','needs-owner','fixture-toolkit',31,'A ticket needs an owner decision.'),status:'handled' as const,registrations:['superagent']},
      {event:event('h7c2','goal-ended','rust-workbench',192,'A goal was delivered.'),status:'handled' as const,registrations:['superagent','rust-bot']},
    ],log,permissions:superagentPermissions});
  const view=withSuperagentDashboard(structuredClone(state),snapshot);
  view.running.forEach((goal,index)=>{goal.spend??={...spent,tokens:310_000*(index+1),input:310_000*(index+1),usd:0.62*(index+1)};});
  return {...view,at:at(0)};
}

type Picture={state:string;mobile?:true;height?:number;show(page:Page):Promise<unknown>};
const pictures:Record<string,Picture>={
  'dashboard-now':{state:'busy',height:1_330,show:page=>tab(page,'Now')},
  'dashboard-needs-you':{state:'proposed-rule',show:page=>tab(page,'Needs you')},
  'dashboard-ticket':{state:'check-repair',show:page=>detail(page,'Budget column keeps integer cents','History')},
  'dashboard-projects':{state:'split-graph',show:async page=>{await tab(page,'Projects');await page.locator('.map-ticket').first().waitFor();}},
  'dashboard-usage':{state:'busy',height:1_250,show:async page=>{await page.goto(new URL('/usage',page.url()).href);await page.locator('.ur-cards').waitFor();await page.locator('#boot').waitFor({state:'hidden'});}},
  'dashboard-superagent':{state:'busy',show:async page=>{await page.goto(new URL('/superagent',page.url()).href);await page.locator('#superagent-panel-title').waitFor();await page.locator('#boot').waitFor({state:'hidden'});}},
  'dashboard-phone':{state:'busy',mobile:true,show:page=>tab(page,'Now')},
};

/** The dashboard's own words on the page: navigation, headings, columns, tabs, buttons, filters, field names and status words, not the demo data. */
const words=(page:Page)=>page.evaluate(()=>{
  const demo='.desk-project-nav button,.desk-project-tab,.map-title,.map-request,.map-ticket,.map-card h3,.map-related,.desk-case h3,.now-since-list,[role=cell],.desk-ticket,.graph-node,.superagent-item-title,#sheet-title,.desk-detail-heading h2';
  const shown=[...document.querySelectorAll<HTMLElement>('h1,h2,h3,button,header a,[role=columnheader],[role=tab],dt,summary,label,.desk-chip')]
    .filter(node=>node.offsetParent!==null&&(node.matches('.desk-chip')||!node.closest(demo)));
  const texts=[...shown.map(node=>node.innerText),...[...document.querySelectorAll('select')].filter(node=>node.offsetParent!==null)
    .flatMap(node=>[...node.options].map(option=>option.text))];
  return [...new Set(texts.map(text=>text.replace(/\s+/g,' ').replace(/^\d+ /,'').replace(/[ (~]+\d.*$/,'').trim()).filter(text=>/[A-Za-z]/.test(text)))];
});

const recorded:Record<string,string[]>=JSON.parse(readFileSync(wordsFile,'utf8'));
for(const [name,{state,mobile,height,show}] of Object.entries(pictures))test(`README picture ${name}.png shows today's dashboard`,async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open(state,{...(mobile?{width:390,height:844,mobile,deviceScaleFactor:2}:{width:1440,height:height??900}),dark:true,
    snapshot:name==='dashboard-usage'?usageState(states[state]!,now):withSuperagents(states[state]!)});
  try{
    await show(page);
    const seen=await words(page);
    if(take){
      await page.screenshot({path:join(images,name+'.png')});
      recorded[name]=seen;
      writeFileSync(wordsFile,JSON.stringify(recorded,null,1)+'\n');
    }else assert.deepEqual(seen,recorded[name],`The dashboard changed since docs/images/${name}.png was taken. `+
      'Take the pictures again with HF_README_PICTURES=1 npm test -- test/dashboard-browser-pictures.test.ts, look at them, and correct what docs/DASHBOARD.md and README.md say about them.');
  }finally{await page.close();}
});

test('README picture readme/hero.png is taken with the others',{skip:!take&&'only when the pictures are taken'},async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await browser!.newPage({viewport:{width:1600,height:1000}});
  try{
    await page.goto(pathToFileURL(join(images,'readme','hero.html')).href);
    await page.screenshot({path:join(images,'readme','hero.png')});
  }finally{await page.close();}
});
