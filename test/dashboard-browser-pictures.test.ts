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
import {demoState,withSuperagents} from './dashboard-demo-fixture.ts';
import {usageState} from './usage-fixture.ts';
import {browser,detail,now,open,root,skip,states,tab} from './dashboard-browser-fixture.ts';

const take=process.env.HF_README_PICTURES==='1',images=join(root,'docs','images'),wordsFile=join(images,'dashboard-words.json');
type Picture={state:string;mobile?:true;width?:number;height?:number;show(page:Page):Promise<unknown>};
/** The demo's projects with their maps. */
const mapped=()=>{const {view,knowledge,projectDetails}=demoState(now);return {...view,knowledge,projectDetails};};
/** The whole map of one of them. */
async function knowledge(page:Page):Promise<void>{
  await page.goto(new URL('/knowledge?project=expense-report',page.url()).href);
  await page.locator('#map button.area').first().waitFor();
  await page.getByRole('button',{name:'Fit',exact:true}).click();
  await page.waitForTimeout(700);
}
/** What one of them does not use yet. */
async function recommendations(page:Page):Promise<void>{
  await page.goto(new URL('/project?project=expense-report#recommendations=1',page.url()).href);
  await page.locator('.offer').first().waitFor();
  await page.locator('#boot').waitFor({state:'hidden'});
}
const pictures:Record<string,Picture>={
  'dashboard-now':{state:'busy',height:1_330,show:page=>tab(page,'Now')},
  'dashboard-needs-you':{state:'proposed-rule',show:page=>tab(page,'Needs you')},
  'dashboard-ticket':{state:'check-repair',show:page=>detail(page,'Budget column keeps integer cents','History')},
  'dashboard-projects':{state:'split-graph',show:async page=>{await tab(page,'Projects');await page.locator('.map-ticket').first().waitFor();}},
  'dashboard-usage':{state:'busy',height:1_250,show:async page=>{await page.goto(new URL('/usage',page.url()).href);await page.locator('.ur-cards').waitFor();await page.locator('#boot').waitFor({state:'hidden'});}},
  'dashboard-superagent':{state:'busy',show:async page=>{await page.goto(new URL('/superagent',page.url()).href);await page.locator('#superagent-panel-title').waitFor();await page.locator('#boot').waitFor({state:'hidden'});}},
  'dashboard-knowledge':{state:'busy',width:1_200,height:900,show:knowledge},
  'dashboard-knowledge-phone':{state:'busy',mobile:true,height:700,show:knowledge},
  'dashboard-recommendations':{state:'busy',show:recommendations},
  'dashboard-phone':{state:'busy',mobile:true,show:page=>tab(page,'Now')},
};

/** The dashboard's own words on the page: navigation, headings, columns, tabs, buttons, filters, field names and status words, not the demo data. */
const words=(page:Page)=>page.evaluate(()=>{
  const demo='.knowledge #map *,.knowledge aside *,.desk-project-nav button,.desk-project-tab,.map-title,.map-request,.map-ticket,.map-card h3,.map-related,.desk-request,.now-since-list,[role=cell],.desk-ticket,.superagent-item-title,#sheet-title,.desk-detail-heading h2';
  const shown=[...document.querySelectorAll<HTMLElement>('h1,h2,h3,button,header a,[role=columnheader],[role=tab],dt,summary,label,.desk-chip')]
    .filter(node=>node.offsetParent!==null&&(node.matches('.desk-chip')||!node.closest(demo)));
  const texts=[...shown.map(node=>node.innerText),...[...document.querySelectorAll('select')].filter(node=>node.offsetParent!==null)
    .flatMap(node=>[...node.options].map(option=>option.text))];
  return [...new Set(texts.map(text=>text.replace(/\s+/g,' ').replace(/^\d+ /,'').replace(/[ (~]+\d.*$/,'').trim()).filter(text=>/[A-Za-z]/.test(text)))];
});

const recorded:Record<string,string[]>=JSON.parse(readFileSync(wordsFile,'utf8'));
for(const [name,{state,mobile,width,height,show}] of Object.entries(pictures))test(`README picture ${name}.png shows today's dashboard`,async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open(state,{...(mobile?{width:390,height:height??844,mobile,deviceScaleFactor:2}:{width:width??1440,height:height??900}),dark:true,
    snapshot:name==='dashboard-usage'?usageState(states[state]!,now):show===knowledge||show===recommendations?mapped():withSuperagents(states[state]!,now)});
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
