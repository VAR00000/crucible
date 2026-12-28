// Drives the dashboard in a real browser (installed Edge or Chrome through playwright-core) against fixture mode:
// canned /api/dashboard states (the page is read-only, #976). HF_DASHBOARD_SHOTS=<directory> also saves screenshots.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {after,before} from 'node:test';
import {spawn,type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Browser,Locator,Page} from 'playwright-core';
import {dashboardFixturePort,fixtureStates} from './dashboard-fixtures.ts';
import {dashboardCredentials,ownerCookie,ownerLink,ownerOrigin} from '../src/platform/dashboard-auth.ts';
import {type DashboardView} from '../src/dashboard/dashboard-model.ts';
import type {ProjectTrackerQueue} from '../src/dashboard/dashboard-tracker.ts';

export const root = fileURLToPath(new URL('../',import.meta.url));
export const directory = mkdtempSync(join(tmpdir(),'hf-dashboard-browser-'));
export const fixture = join(directory,'state.json');
export const shots = process.env.HF_DASHBOARD_SHOTS;
// Fixture times and the page clock start from one fixed local noon, so a run that crosses midnight renders the same.
export const now = new Date(2026,0,15,12,0).getTime();
export const states = fixtureStates(now);
const instance=randomUUID();
export let browser:Browser|undefined, base = '';
let server:ChildProcess|undefined, key = '', cookieName = '', unavailable = '';
let serverClosed:Promise<unknown[]>|undefined;
let engine:'chromium'|'webkit'='chromium';
export function useWebKit() {engine='webkit';}

before(async()=>{
  let playwright;
  try {playwright = await import('playwright-core');} catch {unavailable = 'playwright-core is not installed';return;}
  for (const channel of engine==='webkit'?[undefined]:[undefined,'msedge','chrome']) {
    try {browser = await playwright[engine].launch({channel});break;} catch (error) {
      if(engine==='webkit'){
        if(existsSync(playwright.webkit.executablePath()))throw error;
        unavailable='Playwright WebKit is not installed';
      }
    }
  }
  if (!browser) {unavailable ||= 'Playwright could not launch Chromium, Microsoft Edge or Google Chrome';return;}
  use('idle');
  server = spawn(process.execPath,['--no-warnings',join(root,'src','dashboard.ts'),'--fixture',fixture,'--port','0','--launch-id',instance],
    {cwd:root,stdio:['ignore','pipe','inherit'],env:{...process.env,LOCALAPPDATA:directory}});
  serverClosed = once(server,'close');
  const port = await Promise.race([dashboardFixturePort(server),serverClosed.then(([code])=>{throw Error('fixture server exited '+code);})]);
  base = ownerOrigin(fixture,port);
  cookieName = ownerCookie(fixture,port);
  key = readFileSync(join(dashboardCredentials(fixture,directory),'owner-key'),'utf8');
});
after(async()=>{
  try {await browser?.close();}
  finally {
    try {
      if(server?.pid&&server.exitCode===null&&server.signalCode===null)server.kill();
      await serverClosed;
    } finally {rmSync(directory,{recursive:true,force:true});}
  }
});
export function use(state:keyof typeof states) {writeFileSync(fixture,JSON.stringify(states[state]));}
export async function open(state:keyof typeof states,options:{width?:number;height?:number;dark?:boolean;path?:string;mobile?:boolean;
  errors?:string[];snapshot?:DashboardView;fixedTime?:boolean;deviceScaleFactor?:number;
  trackerQueue?:ProjectTrackerQueue|((project:string)=>Promise<ProjectTrackerQueue>)}={}):Promise<Page> {
  use(state);
  if (options.snapshot) writeFileSync(fixture,JSON.stringify(options.snapshot));
  const width = options.width??1016;
  const page = await browser!.newPage({viewport:{width,height:options.height??900},colorScheme:options.dark?'dark':'light',
    ...(engine==='webkit'?{serviceWorkers:'block' as const}:{}), // WebKit's service worker answers past page.route
    deviceScaleFactor:options.deviceScaleFactor,...(options.mobile?{isMobile:true,hasTouch:true}:{})});
  page.setDefaultTimeout(engine==='webkit'?20_000:8_000); // its first page is slow on a busy runner (#1316)
  const trackerQueue=options.trackerQueue;
  if(trackerQueue)await page.route('**/api/project-tracker?*',async route=>{
    const project=new URL(route.request().url()).searchParams.get('project')!;
    const queue=typeof trackerQueue==='function'?await trackerQueue(project):trackerQueue;
    await route.fulfill({json:queue});
  });
  if (options.errors) {
    page.on('pageerror',error=>options.errors!.push(error.message));
    page.on('console',message=>{if (message.type()==='error') options.errors!.push(message.text());});
    if(engine==='webkit'){
      await page.exposeFunction('recordCspViolation',(message:string)=>options.errors!.push(message));
      await page.addInitScript(()=>document.addEventListener('securitypolicyviolation',event=>{
        (window as unknown as {recordCspViolation(message:string):void})
          .recordCspViolation(event.effectiveDirective+' blocked '+event.blockedURI+' at '+event.lineNumber);
      }));
    }
  }
  // The loading screen goes at once instead of fading; its own tests watch it fade.
  await page.addInitScript(()=>{const sheet = new CSSStyleSheet();sheet.replaceSync('.boot { transition:none !important; }');document.adoptedStyleSheets = [sheet];});
  await page.clock.install({time:now});
  if (options.fixedTime) await page.clock.setFixedTime(now);
  try {await signIn(page);}
  catch(error) {
    if(options.errors?.length) throw Error(options.errors.join('\n'),{cause:error});
    throw error;
  }
  if (options.path) await page.goto(base+options.path);
  // The shell is there at once; the page is ready when the first snapshot replaced it.
  await page.locator('#boot').waitFor({state:'hidden'});
  await page.locator(':is(#desktop .desk-heading, #superagent-title, #whats-new-title, #sheet-title):visible').first().waitFor();
  return page;
}
export const fixtureLink=()=>ownerLink(base,key,instance);
export async function signIn(page:Page,link=fixtureLink()) {
  await page.goto(link);
  const cookies = await page.context().cookies(base);
  assert.ok(cookies.some(cookie=>cookie.name===cookieName&&cookie.value),'fixture sign-in did not set the owner cookie');
  assert.match(await page.evaluate(()=>localStorage.getItem('hf-owner-origin')??''),/^[A-Za-z0-9_-]{43}$/,'fixture sign-in did not store the origin proof');
}
export async function nextDashboardPoll(page:Page) {
  const previous = await page.locator('#updated').getAttribute('title');
  await page.clock.fastForward(2_000);
  await page.waitForFunction(previous=>{
    const updated = document.getElementById('updated')?.title;
    return !!updated&&updated!==previous;
  },previous);
}
export async function resizeDashboard(page:Page,width:number,height:number) {
  await page.setViewportSize({width,height});
  // Wait for the resize event and run the debounce timer.
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())));
  await page.clock.runFor(150);
}
export async function shot(page:Page,name:string) {
  if (!shots) return;
  mkdirSync(shots,{recursive:true});
  await page.screenshot({path:join(shots,name+'.png')});
}
export const skip = () => unavailable ? unavailable : false;
export async function tab(page:Page,name:'Now'|'Needs you'|'History'|'Drafts'|'Projects') {
  await page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:new RegExp('^'+name)}).click();
  await page.getByRole('heading',{name,level:1,exact:true}).waitFor();
}
/** Opens a request or ticket from the specified queue. */
export async function detail(page:Page,text:string|RegExp,where:'Now'|'Needs you'|'History'='Now') {
  await tab(page,where);
  const choice = where==='Needs you'
    ? page.locator('.desk-request-open',{hasText:text})
    : page.locator('.desk-ticket',{hasText:text});
  await choice.first().click();
  await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
  return page.locator('#sheet-body');
}
/** Opens a request on Needs you: its ticket's page lists the ways to answer it (#1234). */
export async function openNeed(page:Page,request:Locator=page.locator('.desk-request').first()) {
  await request.locator('.desk-request-open').click();
  await page.locator('#sheet:not([hidden])').waitFor();
  return page.locator('#sheet-body');
}
/**
 * The page is read-only (#976): a way out is listed by name with the superagent chat to answer in, or that none is connected (#977),
 * never offered as a button.
 * `scope` is the page of the ticket, or one request on it.
 */
export async function offersInChat(scope:Locator,label:string) {
  const answer = scope.locator('.answer-in-chat').first();
  await answer.waitFor({timeout:5000});
  const text = await answer.innerText();
  assert.ok(text.includes(label),`"${label}" is not listed in: ${text}`);
  assert.match(text,/Answer in your superagent chat(: |\.)|No superagent chat connected( for .+)?\. Connect one from your chat with crucible superagent connect/);
  assert.equal(await scope.getByRole('button',{name:label,exact:true}).count(),0,`"${label}" is a button`);
}
export const overflow = (page:Page) => page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);

/** Holds /api/dashboard until released, as a slow network would. */
export async function held(page:Page) {
  let release!:()=>void;
  const gate = new Promise<void>(resolve=>{release = resolve;});
  await page.route('**/api/dashboard',async route=>{await gate;await route.continue().catch(()=>{/* The page or the route went away. */});});
  return () => release();
}
