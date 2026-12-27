import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Page} from 'playwright-core';
import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import {usageState} from './usage-fixture.ts';
import {base,browser,fixture,held,nextDashboardPoll,now,offersInChat,open,openNeed,overflow,resizeDashboard,root,shot,shots,fixtureLink,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';

test('on the first loaded mobile portrait frame, navigation clears the header and the Now heading',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('running');
  const page = await browser!.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  try {
    // Model a pinned viewport whose status-bar inset changes as the first snapshot arrives.
    const css = readFileSync(join(root,'tools','dashboard','dashboard.css'),'utf8');
    await page.route('**/dashboard.css',route=>route.fulfill({
      contentType:'text/css',body:css+'\n.top { padding-top:var(--test-safe-area,48px); }'
    }));
    await page.addInitScript(()=>{
      const frame = () => {
        const root = document.documentElement;
        const header = document.querySelector('.top'), tabs = document.querySelector('.desk-rail');
        const card = document.querySelector('.desk-heading');
        if (!header || !tabs || !card || root.classList.contains('booting')) {
          requestAnimationFrame(frame);
          return;
        }
        root.style.setProperty('--test-safe-area','0px');
        const bar = tabs.getBoundingClientRect();
        root.dataset.firstLayout = JSON.stringify({headerBottom:header.getBoundingClientRect().bottom,
          tabsTop:bar.top,tabsBottom:bar.bottom,cardTop:card.getBoundingClientRect().top,cardBottom:card.getBoundingClientRect().bottom,height:innerHeight});
      };
      requestAnimationFrame(frame);
    });
    await signIn(page);
    const first = await page.waitForFunction(()=>document.documentElement.dataset.firstLayout,undefined,{timeout:6000});
    const layout = await first.jsonValue();
    assert.ok(layout);
    const {headerBottom,tabsTop,tabsBottom,cardTop,cardBottom,height} = JSON.parse(layout);
    assert.ok(cardTop>=headerBottom && cardBottom<=tabsTop && tabsBottom===height,
      `first loaded frame has overlapping bounds: ${layout}`);
  } finally {await page.close();}
});

test('a failed poll hides nothing and keeps the focus; a return to the tab loads quietly and brings the page back even when it fails',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{width:390,height:844,mobile:true});
  try {
    await tab(page,'Now');
    const boot = page.locator('#boot'), heading = page.locator('#desktop h1').first(), indicator = page.locator('#updated');
    const resume = () => page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    const nav = page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:/^Now/});
    await nav.focus();
    await page.route('**/api/dashboard',route=>route.abort('connectionreset'));
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent==='Connecting…');
    assert.equal(await boot.isVisible(),false,'a failed poll hides nothing');
    assert.equal(await heading.isVisible(),true);
    assert.equal(await nav.evaluate(node=>node===document.activeElement),true,'the focus stays');
    assert.equal(await page.locator('#as-of').isVisible(),true,'the time of what is shown stays');
    // The return to the tab hides the old content while it asks; when that fails, the content is back.
    await resume();
    await heading.waitFor();
    assert.equal(await boot.isVisible(),false);
    assert.equal(await indicator.innerText(),'Connecting…');
    await page.clock.runFor(60_000);
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent!.startsWith('Offline'));
    assert.equal(await heading.isVisible(),true,'nor does a long outage hide it');
    assert.equal(await page.evaluate(()=>document.elementFromPoint(20,innerHeight-10)?.closest('.desk-rail')!==null),true,'the navigation stays in reach');
    // Clear while it refreshes: the header and the navigation never go dark. elementFromPoint above skips a layer without taps.
    const clear = await page.evaluateHandle(()=>{
      const layer = document.getElementById('boot')!, seen = [getComputedStyle(layer).backgroundColor];
      new MutationObserver(()=>seen.push(getComputedStyle(layer).backgroundColor)).observe(document.documentElement,{attributes:true,attributeFilter:['class']});
      return seen;
    });
    assert.equal(await page.getByText('Reconnecting…',{exact:true}).count(),0);
    const release = await held(page);
    const pending = page.waitForRequest('**/api/dashboard');
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await pending;
    assert.equal(await boot.locator('#boot-status').innerText(),'Loading…');
    assert.equal(await page.locator('#opening').count(),0,'the opening belongs to a cold start');
    assert.equal(await boot.isVisible(),true,'a pending refresh keeps the animation up');
    use('running');
    release();
    await boot.waitFor({state:'hidden',timeout:6000});
    const seen = await clear.jsonValue();
    assert.ok(seen.length>1&&seen.every(colour=>colour==='rgba(0, 0, 0, 0)'),seen.join());
    assert.ok(await page.locator('[data-desk-row]').first().isVisible(),'the fresh snapshot is visible');
    assert.equal(await page.locator('#updated').innerText(),'Online');
  } finally {await page.close();}
});

test('the shared dark shell and the opening paint before data in both system themes',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const dark of [false,true]) {
    use('busy');
    const page = await browser!.newPage({viewport:{width:390,height:844},colorScheme:dark?'dark':'light'});
    try {
      const release = await held(page);
      await signIn(page);
      await page.locator('#opening').waitFor();
      assert.ok(await page.evaluate(()=>document.documentElement.classList.contains('booting')));
      assert.equal(await page.locator('header .brand img').isVisible(),true);
      assert.equal(await page.getByRole('navigation',{name:'Pages'}).getByRole('link',{name:'Superagent'}).isVisible(),true);
      assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).backgroundColor),'rgb(16, 17, 23)');
      assert.equal(await page.locator('meta[name=theme-color]').getAttribute('content'),'#101117');
      const covered = await page.evaluate(()=>[[20,20],[195,800],[380,400]].map(([x,y])=>document.elementFromPoint(x!,y!)?.id));
      assert.deepEqual(covered,['opening','opening','opening'],'the opening covers the page until its first data');
      const header = page.locator('.brand');
      const before = await header.boundingBox();
      release();
      await page.waitForFunction(()=>!document.documentElement.classList.contains('booting'));
      assert.notEqual(await page.evaluate(()=>document.elementFromPoint(20,20)?.id),'opening','a tap reaches the page while the opening fades');
      await page.locator('#opening').waitFor({state:'detached'});
      assert.equal(await page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button').count(),5);
      assert.deepEqual(await header.boundingBox(),before,'the brand does not shift');
    } finally {await page.close();}
  }
});

test('titles are set in Lora and the rest in Inter, and with reduced motion the opening stands still',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('busy');
  const context = await browser!.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'}), page = await context.newPage();
  try {
    const release = await held(page);
    await signIn(page);
    await page.locator('#opening').waitFor();
    const drawn = () => page.locator('.opening-silk').evaluate(node=>(node as HTMLCanvasElement).toDataURL()), first = await drawn();
    assert.equal(await page.locator('#opening p').evaluate(node=>getComputedStyle(node).opacity),'1','the word is there at once');
    await page.waitForTimeout(200);
    assert.ok(await drawn()===first,'one picture');
    assert.equal(await page.evaluate(()=>document.getAnimations().filter(item=>(item.effect as KeyframeEffect).target?.closest('#opening')).length),0);
    release();
    await page.locator('#desktop h1').waitFor();
    assert.equal(await page.locator('#opening:visible').count(),0,'and it goes at once');
    // Astra's typography (#1267): titles in Lora, everything else in Inter, both from Crucible itself.
    const look = (part:string) => page.locator(part).evaluateAll(nodes=>[...new Set(nodes.map(node=>{const style = getComputedStyle(node);
      return [style.fontFamily.split(',')[0],style.fontWeight,style.fontSize,style.color,style.webkitTextStrokeWidth].join(' ');}))]);
    const title = (size:number) => [`Lora 400 ${size}px rgb(248, 243, 235) 0.34px`];
    assert.deepEqual([await look('#desktop h1'),await look('#desktop .now-board h2')],[title(30),title(20)]);
    await page.setViewportSize({width:651,height:844});
    assert.deepEqual([await look('#desktop h1'),await look('#desktop .now-board h2')],[title(34),title(22)]);
    await page.setViewportSize({width:1440,height:900});
    assert.deepEqual(await look('#desktop .desk-rail h2'),['Inter 580 10px rgb(192, 196, 206) 0px'],'the small label of the project list is no title');
    const weights = async(part:string) => [...new Set((await look(part)).map(style=>style.split(' ').slice(0,2).join(' ')))];
    assert.deepEqual([await weights('body'),await weights('.desk-metric strong'),await weights('.desk-nav, .desk-chip, .desk-table th, .desk-ticket strong')],
      [['Inter 470'],['Inter 690'],['Inter 580']]);
    assert.deepEqual(await page.evaluate(async()=>{await document.fonts.ready;return [...document.fonts].map(font=>font.family+' '+font.status);}),['Lora loaded','Inter loaded']);
  } finally {await context.close();}
});

test('a slow first load says Still connecting; a failed one says Offline and retries on Retry',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('running');
  const page = await browser!.newPage({viewport:{width:390,height:844}});
  try {
    await page.clock.install({time:now});
    const release = await held(page);
    await signIn(page);
    await page.locator('#opening').waitFor();
    await page.clock.fastForward(4500);
    await page.waitForFunction(()=>document.getElementById('boot-status')!.textContent==='Still connecting…');
    assert.equal(await page.locator('#opening').isVisible(),true,'the opening says nothing about it');
    await page.locator('#opening').click();
    await page.locator('#boot-status').waitFor();
    await shot(page,'shell-connecting');
    await page.unroute('**/api/dashboard');
    release();
    await page.close();
  } catch (error) {await page.close();throw error;}
  const failing = await browser!.newPage({viewport:{width:390,height:844}});
  try {
    await failing.clock.install({time:now});
    await failing.route('**/api/dashboard',route=>route.abort());
    await signIn(failing);
    // A tab the system reloads on return often starts before the network: it keeps connecting for 15 s first (#960).
    await failing.clock.runFor(5_000);
    assert.equal(await failing.evaluate(()=>document.documentElement.classList.contains('boot-failed')),false);
    await failing.clock.runFor(12_000);
    await failing.waitForFunction(()=>document.documentElement.classList.contains('boot-failed'));
    assert.equal(await failing.locator('#boot-status').innerText(),'Offline: the dashboard is not answering.');
    const retry = failing.getByRole('button',{name:'Retry'});
    assert.equal(await retry.isVisible(),true);
    await shot(failing,'shell-offline');
    await failing.keyboard.press('Tab');
    assert.equal(await failing.evaluate(()=>document.activeElement?.id),'boot-retry','the keyboard does not run behind the loading screen');
    await failing.unroute('**/api/dashboard');
    await retry.click();
    await failing.waitForFunction(()=>!document.documentElement.classList.contains('boot-failed')&&!document.documentElement.classList.contains('booting'));
    assert.ok(await failing.locator('[data-desk-row]').count()>0,'the content arrives after Retry');
  } finally {await failing.close();}
});

test('a browser signed out last time shows no skeleton on the way to the sign-in page',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('busy');
  const page = await browser!.newPage({viewport:{width:390,height:844}});
  try {
    await page.setExtraHTTPHeaders({'x-forwarded-for':'192.0.2.2'});
    await page.goto(base+'/');
    await page.locator('#signedout').waitFor();
    assert.equal(await page.locator('.skeleton-row:visible').count(),0);
    // The next open knows: only the loading mark until the answer, then the sign-in page.
    const release = await held(page);
    await page.reload();
    await page.locator('#boot').waitFor();
    assert.equal(await page.locator('.skeleton-row:visible').count(),0,'no skeleton that turns into the sign-in page');
    release();
    await page.locator('#signedout').waitFor();
    await page.locator('#boot').waitFor({state:'hidden'});
  } finally {await page.close();}
});

test('reopening the pinned app refreshes at once, without the opening',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running',{width:390,height:844});
  try {
    const row = page.locator('[data-desk-row]').first();
    assert.equal(await row.isVisible(),true);
    const release = await held(page);
    const pending = page.waitForRequest('**/api/dashboard');
    await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await pending;
    assert.equal(await page.locator('#boot-status').innerText(),'Loading…');
    assert.equal(await page.locator('#boot').isVisible(),true);
    assert.equal(await row.isVisible(),false);
    release();
    await page.locator('#boot').waitFor({state:'hidden',timeout:6000});
    assert.equal(await row.isVisible(),true,'an unchanged snapshot also clears the shell');
    assert.equal(await page.locator('#updated').innerText(),'Online');
  } finally {await page.close();}
});

test('the pinned web app starts on the Crucible launch image and its colours match the shell',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{width:390,height:844});
  try {
    const meta = await page.evaluate(()=>Object.fromEntries(['apple-mobile-web-app-capable','mobile-web-app-capable','apple-mobile-web-app-status-bar-style']
      .map(name=>[name,document.querySelector(`meta[name="${name}"]`)?.getAttribute('content')])));
    assert.deepEqual(meta,{'apple-mobile-web-app-capable':'yes','mobile-web-app-capable':'yes','apple-mobile-web-app-status-bar-style':'black-translucent'});
    assert.match(await page.locator('meta[name=viewport]').getAttribute('content') ?? '',/viewport-fit=cover/);
    const images = await page.locator('link[rel=apple-touch-startup-image]').evaluateAll(links=>links.map(link=>({href:link.getAttribute('href')!,media:link.getAttribute('media')!})));
    assert.ok(images.length>=8);
    assert.ok(images.some(item=>/device-width: 390px\) and \(device-height: 844px\) and \(-webkit-device-pixel-ratio: 3\)/.test(item.media)&&item.href.endsWith('-dark.png')),'an iPhone 14 in dark mode');
    // Fetched by the page itself: its owner origin is a *.localhost name only the browser resolves.
    const fetched = await page.evaluate(hrefs=>Promise.all(hrefs.map(href=>fetch(href).then(response=>[response.status,response.headers.get('content-type')]))),images.map(item=>item.href));
    assert.ok(fetched.every(([status,type])=>status===200&&type==='image/png'),JSON.stringify(fetched));
    // The crucible stays where it is when the page takes over from the launch image: its bright rim, against that of the opening.
    const cold = await browser!.newContext({viewport:{width:390,height:844},deviceScaleFactor:2,reducedMotion:'reduce'});
    try {
      const start = await cold.newPage(), release = await held(start);
      await signIn(start);
      await start.locator('#opening').waitFor();
      const rims = await start.evaluate(async()=>{
        const rim = (source:CanvasImageSource,width:number,height:number) => {
          const canvas = document.createElement('canvas');canvas.width = 390;canvas.height = 844;
          const pen = canvas.getContext('2d')!;pen.drawImage(source,0,0,width,height,0,0,390,844);
          const at = Math.round(844*.46), {data} = pen.getImageData(0,at,390,1), bright:number[] = [];
          for (let x = 0;x<390;x++) if (data[x*4]!>225&&data[x*4+1]!>190&&data[x*4+3]!>225) bright.push(x);
          return [bright[0],bright.at(-1)];
        };
        const image = new Image();image.src = '/splash/splash-1170x2532-dark.png';await image.decode();
        const silk = document.querySelector<HTMLCanvasElement>('.opening-silk')!;
        return [rim(image,image.width,image.height),rim(silk,silk.width,silk.height)];
      });
      release();
      assert.ok(rims[0]!.every((x,index)=>Math.abs(x!-rims[1]![index]!)<=1)&&rims[0]![1]!-rims[0]![0]!>30,JSON.stringify(rims));
    } finally {await cold.close();}
    const manifest = await page.evaluate(()=>fetch('/manifest.webmanifest').then(response=>response.json()));
    const theme = await page.locator('meta[name=theme-color]').getAttribute('content');
    assert.deepEqual([manifest.background_color,manifest.theme_color],[theme,theme]);
    // The first-paint stylesheets load from the dashboard origin under its CSP.
    const policy = await page.evaluate(()=>fetch('/').then(response=>response.headers.get('content-security-policy')!));
    assert.match(policy,/style-src 'self';/);
    assert.match(policy,/font-src 'self';/);
    assert.deepEqual(await page.locator('head link[rel=stylesheet]').evaluateAll(links=>
      links.map(link=>[(link as HTMLLinkElement).getAttribute('href'),!!(link as HTMLLinkElement).sheet])),
      [['/dashboard.css',true],['/desktop.css',true]]);
    if (shots) {
      const splash = await browser!.newPage({viewport:{width:390,height:844}});
      await splash.goto(base+'/splash/splash-1170x2532-dark.png');
      await shot(splash,'shell-splash-dark');
      await splash.close();
    }
  } finally {await page.close();}
});

test('between checks and merge a ticket says what happens: the final review of the whole goal, on its line and in its steps',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('final-review',{width:390,height:844});
  try {
    await tab(page,'Now');
    const row = page.locator('[data-desk-row="fr1"]');
    assert.match(await row.locator('.now-step-chip').innerText(),/^#76 Final review of the whole goal/i);
    assert.match(await row.locator('time').innerText(),/\d+ min/);
    assert.doesNotMatch(await row.innerText(),/src\/report\/activities\.py/);
    await row.locator('.desk-ticket').click();
    const card = page.locator('#desk-detail');
    await card.waitFor();
    const steps = await card.locator('.desk-step').evaluateAll(items=>items.map(item=>[item.querySelector('.desk-step-line strong')!.childNodes[0]!.textContent,item.getAttribute('data-marker')]));
    assert.deepEqual(steps,[['Developer','passed'],['Verifier','passed'],['Checks','passed'],['Waiting for sibling tickets','passed'],['Final review of the whole goal','running'],['Merged','unreached']]);
    assert.match(await card.locator('.desk-current').innerText(),/^Final review of the whole goal/,'never just "Checks passed"');
    assert.deepEqual(await card.locator('.check-results li').allInnerTexts(),[
      'fast (clean checkout) · passed in 1 min 12 s','full (integration, clean checkout) · passed in 2 min 42 s',
    ]);
    await page.locator('#sheet-body').getByRole('button',{name:'Open the whole goal'}).click();
    await page.keyboard.press('Escape');
    await shot(page,'final-review-phone');
  } finally {await page.close();}
});

test('a live ticket keeps the split request reachable from Now',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('multi',{width:390,height:844});
  try {
    await page.locator('#now-running .desk-ticket',{hasText:'Monthly budgets per category'}).click();
    await page.getByRole('button',{name:'Open the whole goal'}).click();
    assert.match(await page.locator('.desk-request-progress').innerText(),/1 of 3 delivered/);
  } finally {await page.close();}
});

test('the desktop running row summarizes speech and commands, with full text and recent activity in the detail',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running',{width:1440,height:900});
  try {
    const said = 'Said: The candidate keeps the report output stable and adds the --version option; I am now checking the README example against the real output before I submit, because the earlier review asked for it.';
    const changed = JSON.parse(JSON.stringify(states.running));
    const at = new Date(now-130_000).toISOString();
    changed.running[0].outcomes[0].tail = changed.running[0].tail = {role:'Developer',text:said,at};
    changed.running[0].outcomes[0].activity = [{role:'Developer',text:'Running npm test',at:new Date(now-400_000).toISOString()},
      {role:'Developer',text:'Editing src/report.js',at:new Date(now-300_000).toISOString()},{role:'Developer',text:said,at}];
    writeFileSync(fixture,JSON.stringify(changed));
    const tail = page.locator('#now-running [data-desk-row] .desk-activity-cell').first();
    await page.waitForFunction(()=>/shared an update/.test(document.querySelector('#now-running [data-desk-row] .desk-activity-cell')?.textContent??''),undefined,{timeout:6000});
    assert.equal(await tail.innerText(),'Developer shared an update');
    assert.doesNotMatch(await tail.innerText(),/candidate keeps/);
    const box = await tail.evaluate(node=>{const style = getComputedStyle(node);return {height:node.getBoundingClientRect().height,line:parseFloat(style.lineHeight),size:parseFloat(style.fontSize)};});
    assert.ok(box.size>=12 && box.height<box.line*2,'one line at reading size: '+JSON.stringify(box));
    assert.match(await page.locator('#now-running .desk-cell-updated time').first().innerText(),/5 min/);
    const before = await page.locator('#now-running .desk-ticket').first().boundingBox();
    // The line keeps its height when the event changes to a command.
    changed.running[0].outcomes[0].tail = changed.running[0].tail = {role:'Developer',text:'Running git diff --stat src/report.js',at:new Date(now).toISOString()};
    writeFileSync(fixture,JSON.stringify(changed));
    await page.waitForFunction(()=>/working on the ticket/.test(document.querySelector('#now-running [data-desk-row] .desk-activity-cell')?.textContent??''),undefined,{timeout:6000});
    assert.doesNotMatch(await tail.innerText(),/git diff/);
    assert.deepEqual(await page.locator('#now-running .desk-ticket').first().boundingBox(),before,'no layout shift');
    // The detail starts with the full latest activity and the recent ones.
    writeFileSync(fixture,JSON.stringify({...changed,running:[{...changed.running[0],tail:{role:'Developer',text:said,at},outcomes:[{...changed.running[0].outcomes[0],tail:{role:'Developer',text:said,at}}]}]}));
    await page.waitForFunction(()=>/shared an update/.test(document.querySelector('#now-running [data-desk-row] .desk-activity-cell')?.textContent??''),undefined,{timeout:6000});
    await page.locator('#now-running .desk-ticket').first().click();
    const recent = page.locator('#sheet-body .activity').first();
    await recent.waitFor();
    assert.ok((await recent.locator('.activity-latest').innerText()).includes('because the earlier review asked for it.'),'the whole text');
    assert.equal(await recent.locator('.activity-list li').count(),3);
    await shot(page,'live-line-phone');
  } finally {await page.close();}
});

test('an open ticket is a page beside the menu, and closing it goes back to the same place of the page it came from (#1234)',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1440]) {
    const page = await open('busy',{width,height:500,mobile:width===390});
    try {
      await tab(page,'Now');
      const row = page.locator('#now-running .desk-ticket').last();
      await row.scrollIntoViewIfNeeded();
      const before = await page.evaluate(()=>scrollY);
      assert.ok(before>0);
      await row.click();
      await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
      assert.equal(await page.evaluate(()=>scrollY),0,'the ticket starts at its top');
      assert.equal(await page.getByRole('dialog').count(),0);
      assert.equal(await page.locator('#sheet-close').innerText(),'‹ Now');
      for (const shown of ['.top','.desk-rail']) assert.equal(await page.locator(shown).isVisible(),true,shown);
      assert.equal(await page.locator('.desk-content h1').isVisible(),false);
      assert.equal(await overflow(page),0);
      await page.locator('#sheet-close').click();
      await page.locator('#sheet').waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>scrollY),before);
      assert.equal(await row.evaluate(node=>node===document.activeElement),true);
      // The menu leaves the ticket too, also for the page that is under it.
      await row.click();
      await page.locator('#sheet:not([hidden])').waitFor();
      await tab(page,'Now');
      await page.locator('#sheet').waitFor({state:'hidden'});
      // Esc belongs to the notifications while they are open, and then to the ticket.
      await row.click();
      await page.locator('#sheet:not([hidden])').waitFor();
      await page.locator('#bell').click();
      await page.getByRole('dialog',{name:'Notifications'}).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog',{name:'Notifications'}).waitFor({state:'hidden'});
      assert.equal(await page.locator('#sheet').isVisible(),true);
      // Another page starts at its own top, and the focus stays on the menu.
      await tab(page,'History');
      assert.equal(await page.locator('#sheet').isVisible(),false);
      assert.equal(await page.evaluate(()=>scrollY),0);
      assert.match(await page.evaluate(()=>(document.activeElement as HTMLElement).innerText),/^History/);
      // How long something waits goes on while the page is open.
      await tab(page,'Needs you');
      const age = page.locator('.desk-request time').last(), was = await age.innerText();
      await page.clock.runFor(120_000);
      await nextDashboardPoll(page);
      assert.notEqual(await age.innerText(),was);
    } finally {await page.close();}
  }
});

test('a return to the tab gives back the focus and the caret that hiding the page dropped',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:1440,path:'/#history'});
  try {
    const search = page.getByRole('searchbox',{name:'Search tickets'});
    await search.fill('the');
    await search.evaluate(node=>(node as HTMLInputElement).setSelectionRange(1,2));
    for (const target of [search,page.locator('.desk-ticket').first()]) {
      await target.focus();
      const release = await held(page);
      const pending = page.waitForRequest('**/api/dashboard');
      await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
      await pending;
      // Hidden content takes no focus and is read by nobody.
      await page.waitForFunction(()=>document.activeElement===document.body);
      release();
      await page.locator('#boot').waitFor({state:'hidden'});
      assert.equal(await target.evaluate(node=>node===document.activeElement),true);
      await page.unrouteAll({behavior:'ignoreErrors'});
    }
    assert.deepEqual(await search.evaluate(node=>[(node as HTMLInputElement).selectionStart,(node as HTMLInputElement).selectionEnd]),[1,2]);
  } finally {await page.close();}
});

test('Back returns to the place the reader was at, after the menu and after a link that loads another page',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('busy');
  // Without the test clock, which hides from a page how it was navigated to.
  const page = await browser!.newPage({viewport:{width:390,height:500},isMobile:true,hasTouch:true});
  try {
    await signIn(page);
    for (const leave of [()=>page.locator('.desk-rail [data-desk-focus="projects"]').click(),()=>page.locator('#usage-link').click()]) {
      await page.locator('[data-desk-row]').first().waitFor();
      const place = await page.evaluate(()=>{scrollTo(0,document.documentElement.scrollHeight/3);return scrollY;});
      assert.ok(place>50,'the page is long enough to scroll: '+place);
      await leave();
      await page.waitForURL(url=>url.pathname!=='/');
      await page.locator('#boot').waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>scrollY),0,'another page starts at its top');
      await page.goBack();
      await page.locator('[data-desk-row]').first().waitFor();
      await page.waitForFunction(place=>Math.abs(scrollY-place)<2,place);
    }
    // Usage is read again on the way back, and a reload has no height at first either.
    writeFileSync(fixture,JSON.stringify(usageState(states.busy!,now)));
    await page.goto(base+'/usage');
    for (const away of [async()=>{await page.locator('.desk-rail [data-desk-focus="projects"]').click();await page.waitForURL(/projects/);await page.goBack();},()=>page.reload()]) {
      await page.locator('.ur-timeline').first().waitFor();
      const place = await page.evaluate(()=>{scrollTo(0,400);return scrollY;});
      assert.equal(place,400);
      await away();
      await page.waitForFunction(place=>Math.abs(scrollY-place)<2,place);
    }
  } finally {await page.close();}
});

test('signing in on the page itself does not go back to a ticket kept on another page',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{path:'/projects'});
  try {
    const body = await page.evaluate(async()=>(await fetch('/api/dashboard',{headers:{'X-HF-Owner-Origin':localStorage.getItem('hf-owner-origin')!}})).json());
    await page.route('**/api/dashboard',route=>route.fulfill({json:{...body,signedIn:'loopback',localSignIn:true}}));
    await page.route('**/api/local-signin',route=>route.fulfill({json:{ok:true,nonce:'n',proof:'p'}}));
    for (const [url,expected] of [['/#detail=q1','/projects'],['/projects#detail=q1','/projects#detail=q1']] as const) {
      await page.goto(base+'/projects');
      await page.getByRole('button',{name:'Sign in on this machine'}).waitFor();
      await page.evaluate(url=>localStorage.setItem('hf-return',JSON.stringify({url,at:Date.now(),...url.startsWith('/#')?{section:'history'}:{}})),url);
      await Promise.all([page.waitForEvent('load'),page.getByRole('button',{name:'Sign in on this machine'}).click()]);
      assert.equal(page.url(),base+expected);
      assert.equal(await page.evaluate(()=>localStorage.getItem('hf-return')),null);
    }
  } finally {await page.close();}
});

test('a turned phone brings the opener into view when its ticket is closed',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:844,mobile:true,path:'/#history'});
  try {
    const rows = page.locator('.desk-ticket');
    await rows.first().waitFor();
    const row = rows.nth(Math.floor(await rows.count()/2));
    await row.evaluate(node=>node.scrollIntoView({block:'end'}));
    await row.click();
    await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
    await resizeDashboard(page,844,390);
    await page.locator('#sheet-close').click();
    await page.locator('#sheet').waitFor({state:'hidden'});
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const [top,bottom,limit] = await row.evaluate(node=>{
      const box = node.getBoundingClientRect(), rail = document.querySelector('.desk-rail')!;
      return [box.top,box.bottom,getComputedStyle(rail).position==='fixed'&&rail.getBoundingClientRect().top>innerHeight/2?rail.getBoundingClientRect().top:innerHeight];
    });
    assert.ok(top!>=0&&bottom!<=limit!,[top,bottom,limit].join());
    assert.equal(await row.evaluate(node=>node===document.activeElement),true);
  } finally {await page.close();}
});

test('a browser that blocks site data still shows the dashboard',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('busy');
  const page = await browser!.newPage(), errors:string[] = [];
  page.on('pageerror',error=>errors.push(error.message));
  try {
    await page.addInitScript(()=>{for (const name of ['localStorage','sessionStorage'])
      Object.defineProperty(window,name,{get() {throw new DOMException('denied','SecurityError');}});});
    await page.goto(fixtureLink());
    await page.locator('#boot').waitFor({state:'hidden'});
    await page.locator('[data-desk-row]').first().waitFor();
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('a link opened while signed out keeps its ticket and project through the sign-in, and nothing else is followed',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:844});
  try {
    const project = states.busy!.projects[0]!.id, goal = states.busy!.running[0]!.id;
    let out = true;
    await page.route('**/api/dashboard',route=>out?route.fulfill({status:401,json:{signedOut:true}}):route.continue());
    for (const address of ['/#detail='+goal,'/?project='+project]) {
      out = true;
      await page.goto('about:blank');
      await page.goto(base+address);
      await page.getByRole('heading',{name:'You are signed out'}).waitFor();
      // Loading the signed-out page again, or an expired link, forgets nothing.
      await page.reload();
      await page.getByRole('heading',{name:'You are signed out'}).waitFor();
      await page.goto(base+'/?signin=expired');
      await page.getByRole('heading',{name:'You are signed out'}).waitFor();
      out = false;
      await signIn(page);
      await page.locator('#boot').waitFor({state:'hidden'});
      const url = new URL(page.url());
      assert.equal(url.pathname+url.search+url.hash,address);
      if (address.includes('#')) await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
    }
    for (const url of ['//example.com/usage','https://example.com/','/nonsense?project=a','javascript:alert(1)']) {
      await page.evaluate(url=>localStorage.setItem('hf-return',JSON.stringify({url,at:Date.now()})),url);
      await signIn(page);
      await page.locator('#boot').waitFor({state:'hidden'});
      assert.equal(page.url(),base+'/',url);
    }
  } finally {await page.close();}
});

test('an archived project comes back to the project tabs with Show archived',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:844,path:'/projects?project=rust-workbench'});
  try {
    const tabs = page.getByRole('navigation',{name:'Projects'}), workbench = tabs.locator('.desk-project-tab',{hasText:'rust-workbench'});
    await tabs.locator('.desk-project-tab',{hasText:'fixture-toolkit'}).waitFor();
    assert.equal(await tabs.locator('.desk-project-tab').count(),2);
    assert.equal(await tabs.locator('[aria-current=page]').innerText(),'rust-workbench');
    assert.match((await tabs.locator('[aria-current=page]').getAttribute('title'))!,/idle/i);
    // The owner archives it with crucible project archive (the page changes nothing, #976).
    const archived = structuredClone(states.busy!);
    archived.projects = archived.projects.map(project=>project.id==='rust-workbench'?{...project,archived:true}:project);
    writeFileSync(fixture,JSON.stringify(archived));
    await workbench.waitFor({state:'detached'});
    await tabs.getByRole('button',{name:'Show archived (1)'}).click();
    await workbench.waitFor();
    await page.reload();
    await tabs.getByRole('button',{name:'Hide archived (1)'}).waitFor();
  } finally {await page.close();}
});

test('at 390 px worker activity, update age and project summary fit',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('orchestrator',{width:390,height:844,mobile:true});
  try {
    await tab(page,'Now');
    const row = page.locator('[data-desk-row="t2"]');
    assert.ok(await row.locator('.now-step-chip').isVisible());
    assert.doesNotMatch(await row.innerText(),/pytest/);
    assert.ok(await row.locator('time').isVisible());
    await tab(page,'Projects');
    // The names of the projects, the graph's own counts and the graph follow each other without a gap or an overlap.
    const boxes = await Promise.all(['.desk-project-tabs','.map-bar','.map-space'].map(item=>page.locator(item).boundingBox()));
    assert.ok(boxes.every((box,index)=>!index||box!.y>=boxes[index-1]!.y+boxes[index-1]!.height-1),JSON.stringify(boxes));
    assert.ok(boxes[2]!.height>400,'the graph gets most of the phone');
    assert.equal(await overflow(page),0);
  } finally {await page.close();}
});

test('on a phone on its side the project tabs stand free beside the header buttons, and change the project',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:844,height:390,mobile:true,path:'/projects'});
  try {
    const tab = page.locator('.desk-project-tab',{hasText:'rust-workbench'});
    await tab.waitFor();
    for (const width of [568,640,844,932]) for (const [stopped,news] of [[false,false],[false,true],[true,true]]) {
      await page.setViewportSize({width,height:390});
      const {tabs,free} = await page.evaluate(([stopped,news])=>{
        document.querySelector('#updated')!.innerHTML = stopped ? '<button type="button"><span class="status-long">Work is stopped</span><span class="status-short">Stopped</span></button>' : '';
        document.querySelector<HTMLElement>('#whats-new-link')!.hidden = !news;
        const box = document.querySelector('.desk-project-tabs')!.getBoundingClientRect();
        const buttons = [...document.querySelectorAll('.top-nav > *,.top-tools > *')].filter(item=>item.checkVisibility()).map(item=>item.getBoundingClientRect().left);
        return {tabs:box.width,free:Math.min(...buttons)-box.right};
      },[stopped,news] as const);
      assert.ok(tabs>=60 && free>=0,JSON.stringify({width,stopped,news,tabs,free}));
    }
    await page.setViewportSize({width:844,height:390});
    await tab.click();
    await page.locator('.desk-project-tab[aria-current=page]',{hasText:'rust-workbench'}).waitFor();
  } finally {await page.close();}
});

test('a dashboard warning without a watcher event keeps its age and can be hidden in this browser',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot={...structuredClone(states.idle!),banners:['Fixture warning one','Fixture warning two']};
  const page=await open('idle',{snapshot});
  try{
    await page.locator('#bell').click();
    const first=page.locator('#warnings li').filter({hasText:'Fixture warning one'});
    const second=page.locator('#warnings li').filter({hasText:'Fixture warning two'});
    const detected=await second.locator('time').getAttribute('datetime');
    assert.ok(detected);
    await first.getByRole('button',{name:'Hide'}).click();
    await first.waitFor({state:'detached'});
    await page.clock.fastForward(60_000);
    await page.reload();
    await page.getByRole('button',{name:'Notifications, 1 warning',exact:true}).click();
    await second.waitFor();
    assert.equal(await first.count(),0);
    assert.equal(await second.locator('time').getAttribute('datetime'),detected);
    assert.equal(await second.getByRole('button',{name:'Hide'}).count(),1);
  }finally{await page.close();}
});

test('at phone width the Orchestrator\'s question lists its answers, a decision shows, and a team ticket shows its contributors',async t=>{
  if (skip()) return t.skip(skip() as string);
  const scenario = states.orchestrator!;
  const page = await open('orchestrator',{width:390,height:844,mobile:true});
  try {
    await tab(page,'Now');
    const lead = page.locator('[data-desk-row="t2"]');
    const decided = page.locator('#desk-detail .decided-line');
    const team = page.locator('[data-desk-row^="t2"]');
    const waitingTicket = page.locator('[data-desk-row="t1/capture"]');
    assert.equal(await team.count(),1,'one row represents the team ticket');
    assert.equal(await waitingTicket.isVisible(),true,'Now also shows the ticket waiting for the owner');
    assert.equal(await overflow(page),0);
    await shot(page,'now-decided-team');
    await lead.locator('.desk-ticket').click();
    const decisions = page.locator('.desk-context-section > summary',{hasText:/^Decisions$/});
    await decisions.click();
    assert.match(await decided.locator('summary').innerText(),/^Orchestrator decided: One total market-data reader per record · overrules F4/);
    await decided.locator('summary').click();
    assert.match(await decided.innerText(),/Now refused: booleans as amounts; timezone-free timestamps[\s\S]*Overrules earlier findings: F4/);
    assert.match(await decided.innerText(),/D-0123abcd · revoked/);
    assert.equal(await overflow(page),0);
    const changed = structuredClone(scenario);
    const contributorTail = changed.running.find(goal=>goal.id==='t2')!.outcomes[0]!.team!
      .find(member=>member.name==='developer-generated-tests')!.tail!;
    contributorTail.text = 'Running pytest '+'tests/test_reader_shapes.py '.repeat(15);
    contributorTail.at = new Date(now).toISOString();
    writeFileSync(fixture,JSON.stringify(changed));
    const contributors=page.locator('#desk-detail .desk-team-line');
    await contributors.filter({hasText:/developer-generated-tests.*Running pytest/}).waitFor();
    assert.equal(await contributors.count(),2);
    assert.equal(await decided.locator('details').evaluate(node=>(node as HTMLDetailsElement).open),true,'live activity keeps decision history open');
    await shot(page,'now-decision-detail');
    assert.equal(await decided.getByRole('button',{name:'Override'}).count(),0,'an override goes through the superagent chat');
    await page.keyboard.press('Escape');
    await tab(page,'Needs you');
    const need = page.locator('.desk-case').first();
    assert.match(await need.innerText(),/Which Feed pubDate forms count as dated\?/);
    await shot(page,'needs-question');
    const asked = await openNeed(page,need);
    assert.match(await asked.innerText(),/the Orchestrator asks: Which Feed pubDate forms count as dated\?/);
    assert.deepEqual(await asked.locator('.action-amendment').allInnerTexts(),scenario.needsYou[0]!.need!.suggestions
      .filter(item=>item.action==='amend').map(item=>item.text));
    await offersInChat(asked,'Keep the acceptance');
    await page.keyboard.press('Escape');
    await tab(page,'Now');
    await lead.locator('.desk-ticket').tap();
    await page.locator('#sheet:not([hidden])').waitFor();
    if (!(await decided.isVisible())) await decisions.tap();
    if (!(await decided.locator('details').evaluate(node=>(node as HTMLDetailsElement).open))) await decided.locator('summary').tap();
    assert.match(await decided.innerText(),/D-0123abcd · revoked/);
    await shot(page,'sheet-open');
    await resizeDashboard(page,844,390);
    assert.match(await page.locator('#sheet-title').innerText(),/#8$/);
    assert.equal(await overflow(page),0);
    await page.locator('#sheet-close').click();
    await page.locator('#sheet').waitFor({state:'hidden'});
  } finally {await page.close();}
});

/** A page that opens the dashboard for the first time, with its first snapshot held back until `release`. */
async function coldStart(options:{width?:number;height?:number;path?:string}={}) {
  use('busy');
  const page = await browser!.newPage({viewport:{width:options.width??1440,height:options.height??900}}), errors:string[] = [];
  page.setDefaultTimeout(8_000);
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{if (message.type()==='error') errors.push(message.text());});
  // Counts the pictures the page asks for, so that a loop left behind shows.
  await page.addInitScript(()=>{
    const ask = window.requestAnimationFrame.bind(window), seen = window as unknown as {asked:number};
    seen.asked = 0;
    window.requestAnimationFrame = callback=>{if (/opening\.js/.test(Error().stack??'')) seen.asked++;return ask(callback);};
  });
  const release = await held(page);
  await signIn(page);
  await page.locator('#opening').waitFor();
  return {page,release,errors};
}
const openingFrames = (page:Page) => page.evaluate(()=>(window as unknown as {asked:number}).asked);

test('a slow cold start shows the opening alone: threads that move, the word, no other text; it survives a turned phone and leaves nothing behind (#1234)',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const [width,height] of [[1440,900],[390,844]] as const) {
    const {page,release,errors} = await coldStart({width,height});
    try {
      const drawn = () => page.locator('.opening-silk').evaluate(node=>(node as HTMLCanvasElement).toDataURL()), first = await drawn();
      await page.waitForTimeout(300);
      assert.ok(await drawn()!==first,'the threads move');
      assert.equal((await page.locator('#opening').innerText()).trim(),'Crucible');
      assert.equal(await page.locator('#opening').getAttribute('aria-hidden'),'true');
      assert.equal(await page.locator('#boot-status').textContent(),'Loading…','screen readers hear that it loads');
      await page.setViewportSize({width:height,height:width});
      await page.waitForFunction(([wide,high])=>{const node = document.querySelector<HTMLCanvasElement>('.opening-silk')!;return node.width===wide&&node.height===high;},[height,width] as const);
      assert.equal(await overflow(page),0);
      await page.setViewportSize({width,height});
      release();
      // The page answers taps as soon as it has its data, while the opening still fades over it.
      await page.waitForFunction(()=>!document.documentElement.classList.contains('booting'));
      assert.notEqual(await page.evaluate(()=>document.elementFromPoint(200,200)?.id),'opening');
      await page.locator('#opening').waitFor({state:'detached'});
      const after = await openingFrames(page);
      assert.ok(after>0);
      await page.waitForTimeout(200);
      assert.equal(await openingFrames(page),after,'no picture is drawn after it is gone');
      assert.ok(await page.locator('[data-desk-row]').count()>0);
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  }
});

test('a tap or Escape ends the opening before the data is there, and the page still arrives (#1234)',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const end of ['tap','Escape']) {
    const {page,release,errors} = await coldStart();
    try {
      if (end==='tap') await page.mouse.click(300,300); else await page.keyboard.press('Escape');
      await page.locator('#opening').waitFor({state:'detached'});
      assert.equal(await page.locator('#boot-status').isVisible(),true,'it says that it still loads');
      release();
      await page.locator('#boot').waitFor({state:'hidden'});
      assert.ok(await page.locator('[data-desk-row]').count()>0);
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  }
});

test('a browser that gives no canvas still signs in and shows every row (#1234)',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('busy');
  const page = await browser!.newPage({viewport:{width:1440,height:900}}), errors:string[] = [];
  page.on('pageerror',error=>errors.push(error.message));
  try {
    await page.addInitScript(()=>{HTMLCanvasElement.prototype.getContext = () => null;});
    await signIn(page);
    await page.locator('#boot').waitFor({state:'hidden'});
    assert.equal(await page.locator('#opening').count(),0);
    assert.ok(await page.locator('#now-delivered [data-desk-row], #now-running [data-desk-row]').count()>1);
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('the header keeps one row and the titles one size on every page of a phone (#1234)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:844,mobile:true});
  try {
    const seen:unknown[] = [];
    for (const path of ['/','/superagent','/whats-new']) {
      await page.goto(base+path);
      await page.locator('#boot').waitFor({state:'hidden'});
      const title = page.locator(':is(#desktop h1,#superagent-title,#whats-new-title):visible');
      await title.waitFor();
      seen.push([await page.locator('.top').evaluate(node=>node.getBoundingClientRect().height),await title.evaluate(node=>getComputedStyle(node).fontSize)]);
    }
    assert.deepEqual(seen,[[55,'30px'],[55,'30px'],[55,'30px']]);
  } finally {await page.close();}
});

test('the opening plays once in a browser tab: a reload, another page, a refresh and a return load without it (#1234)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const {page,release} = await coldStart();
  try {
    release();
    await page.locator('#opening').waitFor({state:'detached'});
    await page.unroute('**/api/dashboard');
    await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    assert.equal(await page.locator('#opening').count(),0);
    for (const path of ['/','/projects','/usage']) {
      await page.goto(base+path);
      assert.equal(await page.locator('#opening:visible').count(),0,path);
      await page.locator('#boot').waitFor({state:'hidden'});
      assert.equal(await openingFrames(page),0,path);
    }
  } finally {await page.close();}
});

test('a failed start replaces the opening by the offline page, and a link to a ticket opens that ticket behind it (#1234)',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('busy');
  const failing = await browser!.newPage({viewport:{width:390,height:844}});
  try {
    await failing.clock.install({time:now});
    await failing.route('**/api/dashboard',route=>route.abort());
    await signIn(failing);
    await failing.locator('#opening').waitFor();
    await failing.clock.runFor(18_000);
    await failing.getByRole('button',{name:'Retry'}).waitFor();
    assert.equal(await failing.locator('#opening').count(),0);
    await failing.unroute('**/api/dashboard');
    // The page tries again by itself too, and on a slow machine it can be there before a pointer reaches the button.
    await failing.locator('#boot-retry').evaluate(node=>(node as HTMLButtonElement).click());
    await failing.locator('#boot').waitFor({state:'hidden'});
    assert.equal(await failing.locator('#opening').count(),0,'and it does not start again');
  } finally {await failing.close();}
  const known = await open('busy');
  let link:string;
  try {
    await known.locator('[data-desk-row] .desk-ticket').first().click();
    await known.locator('#sheet:not([hidden])').waitFor();
    link = known.url();
  } finally {await known.close();}
  const context = await browser!.newContext({viewport:{width:1440,height:900}});
  try {
    const first = await context.newPage();
    await signIn(first);
    const page = await context.newPage();
    await page.goto(link);
    await page.locator('#sheet:not([hidden])').waitFor();
    await page.locator('#opening').waitFor({state:'detached'});
    assert.equal(page.url(),link);
  } finally {await context.close();}
});
