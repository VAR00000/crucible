import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import {base,browser,fixture,held,now,offersInChat,open,overflow,resizeDashboard,root,shot,shots,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';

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

test('a dropped dashboard connection shows the startup animation until a fresh snapshot renders',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{width:390,height:844,mobile:true});
  try {
    await tab(page,'Now');
    await page.route('**/api/dashboard',route=>route.abort('connectionreset'));
    const boot = page.locator('#boot');
    await boot.waitFor({timeout:6000});
    assert.equal(await boot.locator('#boot-status').innerText(),'Loading…');
    assert.equal(await boot.locator('.boot-art').isVisible(),true);
    assert.equal(await page.evaluate(()=>document.elementFromPoint(20,innerHeight-10)?.closest('.desk-rail')!==null),true,'the navigation stays in reach');
    // Clear while it refreshes and while it fades: the header and the navigation never go dark. elementFromPoint above skips a layer without taps.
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

test('the shared dark shell and loading mark paint before data in both system themes',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const dark of [false,true]) {
    use('busy');
    const page = await browser!.newPage({viewport:{width:390,height:844},colorScheme:dark?'dark':'light'});
    try {
      const release = await held(page);
      await signIn(page);
      await page.locator('#boot .boot-mark').waitFor();
      assert.ok(await page.evaluate(()=>document.documentElement.classList.contains('booting')));
      assert.equal(await page.locator('header .brand img').isVisible(),true);
      assert.equal(await page.getByRole('navigation',{name:'Pages'}).getByRole('link',{name:'Superagent'}).isVisible(),true);
      assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).backgroundColor),'rgb(16, 17, 23)');
      assert.equal(await page.locator('meta[name=theme-color]').getAttribute('content'),'#101117');
      const covered = await page.evaluate(()=>[[20,20],[195,800],[380,400]].map(([x,y])=>document.elementFromPoint(x!,y!)?.id));
      assert.deepEqual(covered,['boot','boot','boot'],'the loading screen covers the page until its first data');
      const header = page.locator('.brand');
      const before = await header.boundingBox();
      release();
      await page.waitForFunction(()=>!document.documentElement.classList.contains('booting'));
      assert.notEqual(await page.evaluate(()=>document.elementFromPoint(20,20)?.id),'boot','a tap reaches the page while the loading screen fades');
      await page.locator('#boot').waitFor({state:'hidden'});
      assert.equal(await page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button').count(),5);
      assert.deepEqual(await header.boundingBox(),before,'the brand does not shift');
    } finally {await page.close();}
  }
});

test('page and section titles are set in the served serif, and with reduced motion the loading screen stands still',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('busy');
  const context = await browser!.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'}), page = await context.newPage();
  try {
    const release = await held(page);
    await signIn(page);
    await page.locator('#boot .boot-art').waitFor();
    assert.equal(await page.evaluate(()=>document.getAnimations().filter(item=>(item.effect as KeyframeEffect).target?.closest('#boot')).length),0);
    release();
    await page.locator('#desktop h1').waitFor();
    assert.equal(await page.locator('#boot').isVisible(),false,'and it goes at once');
    const titles = await page.locator('#desktop :is(h1,.now-board h2)').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).fontFamily));
    assert.ok(titles.length>3 && titles.every(family=>family.startsWith('"Source Serif 4"')),titles.join('\n'));
    assert.doesNotMatch(await page.locator('#desktop .desk-rail h2').evaluate(node=>getComputedStyle(node).fontFamily),/Source Serif/,'the small label of the project list is no title');
    // The policy allows the file and the browser can read it; the letters beyond Latin-1 load only when a title has them.
    assert.deepEqual(await page.evaluate(async()=>{
      await document.fonts.ready;
      const state = () => [...document.fonts].map(font=>font.status), before = state();
      await document.fonts.load('460 35px "Source Serif 4"','ő');
      return [before,state()];
    }),[['unloaded','loaded'],['loaded','loaded']]);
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
    await page.locator('#boot .boot-mark').waitFor();
    await page.clock.fastForward(4500);
    await page.waitForFunction(()=>document.getElementById('boot-status')!.textContent==='Still connecting…');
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
    await page.locator('#boot .boot-mark').waitFor();
    assert.equal(await page.locator('.skeleton-row:visible').count(),0,'no skeleton that turns into the sign-in page');
    release();
    await page.locator('#signedout').waitFor();
    await page.locator('#boot').waitFor({state:'hidden'});
  } finally {await page.close();}
});

test('reopening the pinned app shows the startup animation and refreshes at once',async t=>{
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
    // The logo stays where it is when the page takes over from the launch image.
    const drawn = await page.evaluate(async()=>{
      const image = new Image();image.src = '/splash/splash-1170x2532-dark.png';await image.decode();
      const canvas = document.createElement('canvas');canvas.width = image.width;canvas.height = image.height;
      const pen = canvas.getContext('2d')!;pen.drawImage(image,0,0);
      const {data} = pen.getImageData(0,0,canvas.width,canvas.height), rows:number[] = [], columns:number[] = [];
      for (let at = 0;at<data.length;at += 4) if (Math.abs(data[at]!-data[0]!)>40) {rows.push(Math.floor(at/4/canvas.width));columns.push(at/4%canvas.width);}
      document.documentElement.classList.add('booting');
      const mark = document.querySelector('.boot-mark')!.getBoundingClientRect();
      document.documentElement.classList.remove('booting');
      const least = (values:number[]) => values.reduce((low,value)=>Math.min(low,value)), most = (values:number[]) => values.reduce((high,value)=>Math.max(high,value));
      return {image:{left:least(columns)/3,right:most(columns)/3,top:least(rows)/3,bottom:most(rows)/3},mark:{left:mark.left,right:mark.right,top:mark.top,bottom:mark.bottom}};
    });
    assert.ok(drawn.image.left>=drawn.mark.left-1&&drawn.image.right<=drawn.mark.right+1&&drawn.image.top>=drawn.mark.top-1&&drawn.image.bottom<=drawn.mark.bottom+1
      &&drawn.image.right-drawn.image.left>drawn.mark.right-drawn.mark.left-14,JSON.stringify(drawn));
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
    await page.locator('#sheet-body').getByRole('button',{name:'Open the whole request'}).click();
    await page.keyboard.press('Escape');
    await shot(page,'final-review-phone');
  } finally {await page.close();}
});

test('a live ticket keeps the split request reachable from Now',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('multi',{width:390,height:844});
  try {
    await page.locator('#now-running .desk-ticket',{hasText:'Monthly budgets per category'}).click();
    await page.getByRole('button',{name:'Open the whole request'}).click();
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

test('the detail sheet pulls down to close: a short pull springs back, a long one closes, a pull on scrolled content does not move it',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('repair-cap',{width:390,height:844});
  try {
    await tab(page,'Needs you');
    const drag = async (fromY:number, toY:number, x=195) => {
      await page.mouse.move(x,fromY);await page.mouse.down();
      for (let step = 1; step<=8; step++) {await page.mouse.move(x,fromY+(toY-fromY)*step/8);await page.waitForTimeout(30);}
      await page.mouse.up();
    };
    await page.locator('.desk-case-title button').first().click();
    await page.locator('#sheet:not([hidden])').waitFor();
    const bar = (await page.locator('.sheet-bar').boundingBox())!, panel = (await page.locator('.sheet-panel').boundingBox())!;
    await drag(bar.y+8,bar.y+8+panel.height*.1);
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.sheet-panel')!).transform==='none');
    assert.equal(await page.locator('#sheet').isVisible(),true,'a short pull springs back');
    assert.deepEqual(await page.locator('.sheet-panel').boundingBox(),panel);
    // On content scrolled down, a downward drag is the content's, not a pull.
    await page.locator('#sheet-body').evaluate(node=>{node.scrollTop = 300;});
    const content = (await page.locator('#sheet-body').boundingBox())!;
    await drag(content.y+120,content.y+120+panel.height*.5);
    assert.equal(await page.locator('#sheet').isVisible(),true,'a drag on scrolled content does not close');
    assert.deepEqual(await page.locator('.sheet-panel').boundingBox(),panel,'nor move the sheet');
    // Scrolled to the top, the content pulls too; past a quarter of the sheet it closes.
    await page.locator('#sheet-body').evaluate(node=>{node.scrollTop = 0;});
    await drag(content.y+120,content.y+120+panel.height*.4);
    await page.locator('#sheet').waitFor({state:'hidden'});
    // The handle closes the sheet as well.
    await page.locator('.desk-case-title button').first().click();
    await page.locator('#sheet:not([hidden])').waitFor();
    await drag(bar.y+8,bar.y+8+panel.height*.4);
    await page.locator('#sheet').waitFor({state:'hidden'});
    // With reduced motion a short pull snaps back without a spring.
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('.desk-case-title button').first().click();
    await page.locator('#sheet:not([hidden])').waitFor();
    await page.mouse.move(195,bar.y+8);await page.mouse.down();await page.mouse.move(195,bar.y+38);await page.mouse.up();
    assert.equal(await page.locator('.sheet-panel').evaluate(node=>getComputedStyle(node).transform),'none','back at once');
    assert.equal(await page.locator('#sheet').isVisible(),true);
  } finally {await page.close();}
});

test('an archived project comes back to the project tabs with Show archived',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:844,path:'/projects?project=rust-workbench'});
  try {
    const tabs = page.getByRole('navigation',{name:'Projects'}), workbench = tabs.locator('.desk-project-tab',{hasText:'rust-workbench'});
    await tabs.locator('.desk-project-tab',{hasText:'fixture-toolkit'}).waitFor();
    assert.equal(await tabs.locator('.desk-project-tab').count(),2);
    assert.match(await tabs.locator('[aria-current=page]').innerText(),/rust-workbench\s+idle/);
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
    assert.match(await need.innerText(),/the Orchestrator asks: Which Feed pubDate forms count as dated\?/);
    assert.deepEqual(await need.locator('.action-amendment').allInnerTexts(),scenario.needsYou[0]!.need!.suggestions
      .filter(item=>item.action==='amend').map(item=>item.text));
    await shot(page,'needs-question');
    await offersInChat(need,'Keep the acceptance');
    await tab(page,'Now');
    await lead.locator('.desk-ticket').tap();
    await page.locator('#sheet:not([hidden])').waitFor();
    if (!(await decided.locator('details').evaluate(node=>(node as HTMLDetailsElement).open))) await decided.locator('summary').tap();
    assert.match(await decided.innerText(),/D-0123abcd · revoked/);
    await shot(page,'sheet-open');
    await resizeDashboard(page,844,390);
    assert.match(await page.locator('#sheet-title').innerText(),/#8$/);
    assert.equal(await overflow(page),0);
    const bar = (await page.locator('.sheet-bar').boundingBox())!, panel = (await page.locator('.sheet-panel').boundingBox())!;
    const x = bar.x+bar.width/2;
    await page.mouse.move(x,bar.y+8);await page.mouse.down();
    for (let step = 1; step<=8; step++) {await page.mouse.move(x,bar.y+8+panel.height*.4*step/8);await page.waitForTimeout(30);}
    await page.mouse.up();
    await page.locator('#sheet').waitFor({state:'hidden'});
    await shot(page,'sheet-pulled-closed');
  } finally {await page.close();}
});
