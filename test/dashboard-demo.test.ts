// The static demo of the dashboard (scripts/dashboard-demo), served from a folder as GitHub Pages does. It is built from the dashboard's own
// files, so a change there that the demo's build does not know fails here and not on the public page.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {extname,join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {buildDemo} from '../scripts/dashboard-demo/build.ts';
import {demoState} from './dashboard-demo-fixture.ts';
import {browser,overflow,skip,tab} from './dashboard-browser-fixture.ts';
import {readerFaults} from './dashboard-screens-fixture.ts';

const types:Record<string,string>={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2','.ttf':'font/ttf','.webmanifest':'application/manifest+json'};
const DAY=86_400_000;

test('the command of the public site builds the demo outside the test harness',()=>{
  const directory=mkdtempSync(join(tmpdir(),'crucible-demo-command-')),{HERDR_FACTORY_TEST_HARNESS:_,...env}=process.env;
  try{
    const built=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/dashboard-demo/build.ts',import.meta.url)),join(directory,'demo')],{env,encoding:'utf8',windowsHide:true});
    assert.equal(built.status,0,built.stderr);
    assert.ok(existsSync(join(directory,'demo','index.html')));
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('the files that the demo names fit the language that Recommendations tells for each project',()=>{
  const {view,projectDetails}=demoState(Date.now());
  for(const [project,wrong] of [['expense-report',/[\w./-]+\.(?:[cm]?tsx?|py)\b/g],['rates-service',/[\w./-]+\.(?:[cm]?jsx?|py)\b/g]] as const){
    const goals=[...view.running,...view.needsYou,...view.drafts,...view.history].filter(goal=>goal.project===project);
    assert.ok(goals.length);
    assert.deepEqual(JSON.stringify([goals,projectDetails[project]]).match(wrong),null,project);
  }
});

test('the demo shows every page from static files below a folder, with nothing missing and times that are current',async t=>{
  if(skip())return t.skip(skip() as string);
  const directory=mkdtempSync(join(tmpdir(),'hf-dashboard-demo-')),missing:string[]=[],errors:string[]=[];
  const server=createServer((request,response)=>{
    const path=new URL(request.url!,'http://demo').pathname,file=join(directory,path.slice(1)+(path.endsWith('/')?'index.html':''));
    const found=[file,file+'.html'].find(name=>existsSync(name)&&statSync(name).isFile());
    if(!found){missing.push(path);response.writeHead(404).end();return;}
    response.writeHead(200,{'Content-Type':types[extname(found)]??'application/octet-stream'}).end(readFileSync(found));
  });
  try{
    // A demo that was built ten days ago still shows today's work.
    buildDemo(join(directory,'crucible'),Date.now()-10*DAY-7*60*60_000);
    assert.doesNotMatch(readFileSync(join(directory,'crucible','data.js'),'utf8'),/fixture-toolkit|ledger[-_]lab|zipline|portfolio|filing lag|security identity/i,'names from other fixtures');
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const address=server.address() as {port:number},base=`http://127.0.0.1:${address.port}/crucible/`;
    for(const mobile of [false,true]){
      const page=await browser!.newPage({viewport:mobile?{width:390,height:844}:{width:1440,height:900},...(mobile?{isMobile:true,hasTouch:true}:{})});
      page.setDefaultTimeout(8_000);
      page.on('pageerror',error=>errors.push(error.message));
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      await page.goto(base);
      await page.locator('#boot').waitFor({state:'hidden'});
      assert.match(await page.locator('#demo-note').innerText(),/^Demo with example data/);
      assert.match(await page.locator('.desk-content').innerText(),/\b\d+ min ago/);
      // A time in a sentence is moved too, and is still to come: the limit resets within a few hours.
      const resumes=await page.locator('.desk-content').getByText(/resumes ~\d\d:\d\d/).first().textContent(),[,hours,minutes]=/~(\d\d):(\d\d)/.exec(resumes!)!;
      const ahead=await page.evaluate(([hour,minute])=>{const now=new Date();return (hour!*60+minute!-now.getHours()*60-now.getMinutes()+1440)%1440;},[Number(hours),Number(minutes)]);
      assert.ok(ahead>0&&ahead<6*60,resumes+' is '+ahead+' minutes ahead');
      // Every backend is at work: the page names the live models, and a hand-made ticket has its own usage.
      const now=await page.locator('.desk-content').textContent();
      for(const worker of ['Developer · gpt-6.2-sol','Developer · claude-sonnet-5-6','Orchestrator · gpt-6.3-astra'])assert.ok(now!.includes(worker),worker+' is not at work');
      await page.locator('.desk-ticket',{hasText:'Add --version option'}).first().click();
      await page.locator('#sheet').getByRole('tab',{name:'Usage'}).click();
      await page.locator('#sheet').getByText('gpt-6.2-sol').first().waitFor();
      await page.locator('#sheet-close').click();
      // The filter for what needs the owner hides none of it: a draft with a question needs an answer too.
      const waiting=page.locator('[data-desk-focus="metric:Needs you"] strong'),all=await waiting.innerText();
      await page.getByLabel('Filter by status').selectOption('Needs you');
      assert.ok(Number(all)>3&&await page.locator('#now-needs',{hasText:'Draft'}).count()===1);
      assert.equal(await waiting.innerText(),all);
      await page.getByLabel('Filter by status').selectOption('');
      for(const name of ['Needs you','Projects','History','Drafts'] as const)await tab(page,name);
      assert.equal(await page.getByRole('searchbox',{name:'Search drafts'}).count(),1);
      await tab(page,'Now');
      assert.equal(page.url().split('#')[0],base);
      // A ticket's link names an example address, so it must not open.
      await tab(page,'History');
      await page.locator('.desk-ticket').first().click();
      await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
      await page.locator('#sheet a[target=_blank]').first().click();
      await page.locator('#toast.show',{hasText:'example data'}).waitFor();
      assert.equal(page.context().pages().length,1);

      // A property test is a check of its own on the ticket that added it, and on the project (#1173).
      await page.goto('about:blank');
      await page.goto(base+'#detail=h2&ticket=outcome');
      await page.locator('#sheet').getByText('Check results',{exact:true}).waitFor();
      assert.match((await page.locator('#sheet').textContent())!,/random amounts, property test \([^)]*\) · passed.*on the old version \([^)]*\) · failed, as it should/s);
      const kinds=await page.evaluate(async()=>((await (await fetch('/api/project?project=expense-report')).json()) as {rules:{health:{checks:{kind:string}[]}}}).rules.health.checks.map(check=>check.kind));
      for(const kind of ['property test','Lean proof'])assert.ok(kinds.includes(kind),kind);
      // Its made-up tickets are tickets of their own, not runs of one (#1319).
      await page.goto('about:blank');
      await page.goto(base+'#detail=usage-94&ticket=outcome');
      await page.locator('#sheet').getByRole('tab',{name:'Evidence'}).click();
      await page.locator('.desk-evidence-result').waitFor();
      assert.equal(await page.locator('.desk-earlier').count(),0);
      // Each generated ticket has its own steps, and each project its own rules.
      await page.locator('#desk-tab-pipeline').click();
      assert.match(await page.locator('#desk-ticket-panel').innerText(),/Ticket filed[\s\S]*#394/);
      const rules=await page.evaluate(async()=>Promise.all(['expense-report','rates-service'].map(async id=>JSON.stringify(((await (await fetch('/api/project?project='+id)).json()) as {rules:unknown}).rules))));
      for(const word of ['LEDGER','BILLING','#151','Refunds in the report'])assert.deepEqual(rules.map(text=>text.includes(word)),[true,false],word);
      // Every page, and every tab of every kind of ticket, reads well (#1319).
      const ids=await page.evaluate(async()=>{
        const {snapshot}=await (await fetch('/api/dashboard')).json() as {snapshot:Record<'needsYou'|'running'|'drafts'|'history',{id:string}[]>};
        return [...new Set([...snapshot.needsYou,...snapshot.running,...snapshot.drafts,...snapshot.history].map(goal=>goal.id))].filter(id=>!/^usage-\d*[1-9]$/.test(id));
      });
      assert.ok(ids.length>15,ids.join());
      for(const path of ['','#needs','projects','project?project=expense-report','project?project=rates-service','project?project=expense-report#recommendations=1','#history','#drafts','usage','superagent',...ids.map(id=>'#detail='+id)]){
        const detail=path.startsWith('#detail');
        if(detail)await page.evaluate(hash=>{location.hash=hash;},path);
        else{await page.goto('about:blank');await page.goto(base+path);await page.locator('#boot').waitFor({state:'hidden'});}
        if(detail)await page.waitForFunction(()=>document.querySelector('#sheet:not([hidden]) #desk-detail'));
        const tabs=detail?await page.locator('#sheet .desk-detail-tabs > button').all():[];
        assert.deepEqual(await readerFaults(page),[],`${path||'Now'}, ${mobile?'phone':'desktop'}`);
        if(path==='superagent'){
          await page.locator('main:visible details').evaluateAll(all=>all.forEach(node=>{(node as HTMLDetailsElement).open=true;}));
          assert.deepEqual(await readerFaults(page),[],'superagent, all open');
        }
        for(const button of tabs){
          await button.click();
          // What the tab shows begins on the screen, also below a question.
          const top=await page.locator('#desk-ticket-panel').evaluate(node=>{const tab=document.querySelector('.desk-detail-tabs')!.getBoundingClientRect();return node.getBoundingClientRect().top-tab.bottom;});
          if(!/Pipeline/.test(await button.innerText()))assert.ok(top<80,`${path} ${await button.innerText()} begins ${top} px below its tab`);
          assert.deepEqual(await readerFaults(page),[],`${path} ${await button.innerText()}, ${mobile?'phone':'desktop'}`);
        }
      }
      // Knowledge is a page of its own: its link leads there from both project pages and back, and each view shows something (#1391).
      for(const project of ['expense-report','rates-service']){
        await page.goto('about:blank');
        await page.goto(base+'project?project='+project);
        await page.getByRole('link',{name:'Knowledge',exact:true}).click();
        await page.locator('#map button.area').first().waitFor();
        assert.equal(await page.locator('#project').innerText(),project);
        for(const kind of ['Property test','Lean proof'])assert.equal(await page.locator('#map button small',{hasText:kind}).count(),1,kind);
        // With everything on the screen, an identity stands on one line and no name runs into another.
        await page.getByRole('button',{name:'Fit',exact:true}).click();
        await page.waitForTimeout(700);
        assert.deepEqual(await page.locator('#map button:not(.area) em').evaluateAll(all=>{
          const names=all.map(node=>{const range=document.createRange();range.selectNodeContents(node);return {name:node.textContent!,rects:[...range.getClientRects()]};});
          return names.flatMap((one,at)=>[...(/^[A-Z]+-\d+$/.test(one.name.replaceAll('\u2060',''))&&new Set(one.rects.map(rect=>Math.round(rect.top))).size>1?[one.name+' breaks']:[]),
            ...names.slice(at+1).filter(two=>one.rects.some(a=>two.rects.some(b=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>4))).map(two=>one.name+' runs into '+two.name)]);
        }),[],project);
        // And every name stays inside the box of its area, whose heading is whole, on the whole map of every view.
        const outside=()=>page.locator('#map button:not(.area)').evaluateAll(all=>{
          const boxes=[...document.querySelectorAll('#map svg rect.region')].map(node=>node.getBoundingClientRect());
          const cut=[...document.querySelectorAll<HTMLElement>('#map .area,#map .area em')].filter(node=>node.scrollWidth>node.clientWidth+1&&getComputedStyle(node).display!=='inline').map(node=>node.textContent+' is cut off');
          return [...cut,...all.flatMap(node=>{
            const ring=node.getBoundingClientRect(),x=ring.left+ring.width/2,y=ring.top+ring.height/2;
            const box=boxes.find(one=>x>one.left&&x<one.right&&y>one.top&&y<one.bottom),name=node.querySelector('em')!;
            const range=document.createRange();range.selectNodeContents(name);
            const text=range.getBoundingClientRect();
            return !box?[name.textContent+' has no box']:text.left<box.left||text.right>box.right||text.bottom>box.bottom?[name.textContent+' leaves its box']:[];
          })];
        });
        assert.deepEqual(await outside(),[],project);
        for(const view of ['Decisions','Assurance','Health','Structure']){
          await page.getByRole('button',{name:view,exact:true}).click();
          await page.getByRole('button',{name:'Fit',exact:true}).click();
          await page.waitForTimeout(700);
          assert.deepEqual(await outside(),[],`${project} ${view}`);
        }
        for(const view of ['Decisions','Assurance','Impact','Health','Structure']){
          await page.getByRole('button',{name:view,exact:true}).click();
          assert.ok(await page.locator('#map button:not(.area)').count()>0,`${project} ${view}`);
          if(process.env.HF_DASHBOARD_SHOTS)await page.screenshot({path:join(process.env.HF_DASHBOARD_SHOTS,`demo-${project}-${view}-${mobile?'phone':'desktop'}.png`)});
        }
        if(mobile){
          // On its side the phone still holds the whole map, below the views and the search.
          await page.setViewportSize({width:734,height:343});
          await page.reload();
          await page.locator('#map button.area').first().waitFor();
          assert.ok(await page.evaluate(()=>{
            const stage=document.querySelector('#scroll')!.getBoundingClientRect();
            return stage.bottom<=innerHeight&&[...document.querySelectorAll('#map button:not(.area) b')].every(node=>{const box=node.getBoundingClientRect();return box.top>=stage.top&&box.bottom<=stage.bottom&&box.left>=stage.left&&box.right<=stage.right;});
          }),project+' on its side');
          for(const view of ['Structure','Assurance']){
            await page.getByRole('button',{name:view,exact:true}).click();
            await page.waitForTimeout(700);
            assert.deepEqual(await outside(),[],`${project} ${view} on its side`);
          }
          // Lines of most names are over 9 px high there. They were 8 while the areas stood as on an upright phone.
          await page.getByRole('button',{name:'Structure',exact:true}).click();
          await page.waitForTimeout(700);
          const heights=await page.locator('#map button:not(.area) em').evaluateAll(all=>all.map(node=>node.getBoundingClientRect().height/Math.round(node.clientHeight/17)).sort((a,b)=>a-b));
          assert.ok(heights[Math.floor(heights.length/2)]!>9,project+' can be read on its side: '+heights.map(Math.round).join(' '));
          await page.setViewportSize({width:390,height:844});
        }
        await page.locator('#demo-note').waitFor();
        await page.getByRole('link',{name:'Projects',exact:true}).click();
        await page.locator('#boot').waitFor({state:'hidden'});
      }
      // A suggested route stands once on its question, and a spent ticket has its own spend.
      await page.goto('about:blank');
      await page.goto(base+'#detail=d1');
      await page.locator('#desk-detail .need-summary, #desk-detail .need').first().waitFor();
      assert.equal(await page.locator('#desk-detail .need .orchestrator').count(),0);
      // Usage: a rise from almost nothing, a total too long for the ring, and lines that stand on each other (#1321).
      // In the afternoon, because just after midnight there is no such rise: the same hour of yesterday had no work to compare with.
      const afternoon=await browser!.newPage({viewport:page.viewportSize()!,...(mobile?{isMobile:true,hasTouch:true}:{})});
      afternoon.setDefaultTimeout(8_000);
      await afternoon.clock.setFixedTime(new Date().setUTCHours(15,0,0,0));
      await afternoon.goto(base+'usage?period=Today');
      await afternoon.getByText('>999%').first().waitFor();
      assert.doesNotMatch(await afternoon.locator('main:visible').innerText(),/\+\d{4,}/);
      if(mobile)assert.match(await afternoon.locator('.ur-consumption .ur-read').innerText(),/^Stacked: the upper edge is the total/);
      await afternoon.close();
      await page.goto('about:blank');
      await page.goto(base+'usage?period=All+time');
      const wide=await page.locator('.ur-ring svg text').first().evaluate(node=>(node as SVGTextElement).getBBox().width);
      assert.ok(wide<145,'the total is '+wide+' wide in a ring of 145');
      // The title and the button of a long list stay in reach.
      await page.goto('about:blank');
      await page.goto(base+'projects');
      await page.getByRole('button',{name:/^\d+ goals delivered$/}).click();
      const card=page.locator('.map-card');
      assert.ok(await card.evaluate(node=>{node.scrollTop=node.scrollHeight;return node.scrollTop>50&&node.querySelector('.map-close')!.getBoundingClientRect().top>=node.getBoundingClientRect().top;}));
      // Back after two hours: three more requests ended meanwhile, and nothing from before, also when the phone had closed the page.
      const feed=page.locator('#now-since');
      await page.clock.install({time:new Date()});
      await page.goto('about:blank');
      await page.goto(base);
      await feed.locator('.now-since-item').first().waitFor();
      for(const closed of [false,true]){
        await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'});document.dispatchEvent(new Event('visibilitychange'));});
        await page.clock.fastForward(2*60*60_000);
        if(closed)await page.reload();
        else await page.evaluate(()=>{delete (document as unknown as {visibilityState?:string}).visibilityState;document.dispatchEvent(new Event('visibilitychange'));});
        await feed.locator('.now-since-when',{hasText:/^Since .* · 3 delivered\.$/}).waitFor();
        assert.equal(await feed.locator('.now-since-item').count(),3);
        assert.deepEqual(await readerFaults(page),[],'Now after two hours');
      }
      // What ended meanwhile is work of its own, with its own number, address and use (#1321).
      const ended=await page.evaluate(async()=>{
        const {snapshot}=await (await fetch('/api/dashboard')).json() as {snapshot:{history:{id:string;outcomes:{ticket:{url:string}}[]}[]}},urls=snapshot.history.flatMap(goal=>goal.outcomes.map(outcome=>outcome.ticket.url));
        return {mine:snapshot.history.filter(goal=>goal.id.startsWith('ended-')).length,twice:urls.filter((url,index)=>urls.indexOf(url)!==index)};
      });
      assert.ok(ended.mine>=6);
      assert.deepEqual(ended.twice,[]);
      await feed.locator('.now-since-item .desk-link').first().click();
      await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
      await page.locator('#sheet').getByRole('tab',{name:'Evidence'}).click();
      await page.locator('.desk-evidence-result').waitFor();
      assert.equal(await page.locator('.desk-earlier').count(),0);
      await page.locator('#sheet').getByRole('tab',{name:'Usage'}).click();
      await page.locator('#sheet').getByText(/claude-|gpt-/).first().waitFor();
      await page.goto('about:blank');await page.goto(base);

      await page.locator('#usage-link:visible,.desk-rail button:has-text("Usage"):visible').first().click();
      await page.locator('.ur-page,.ur-cards,.ur-consumption').first().waitFor();
      assert.equal(new URL(page.url()).pathname,'/crucible/usage');
      await page.reload();
      await page.getByRole('heading',{name:'Usage',level:1,exact:true}).waitFor();
      await page.locator('.ur-tabs').getByRole('button',{name:'Tickets'}).click();
      // On a phone a value stands under its name, so a row without one has no name either.
      if(mobile)assert.equal(await page.locator('.usage-report td').filter({hasText:/^$/}).filter({visible:true}).count(),0);
      const report=await page.evaluate(async()=>(await (await fetch('/api/usage?export=1&period=All+time')).text()));
      for(const provider of ['claude','codex','copilot'])assert.ok(report.includes(`"${provider}"`),provider+' is missing from Usage');
      await page.locator('#superagent-link').click();
      await page.locator('#superagent-panel-title').waitFor();
      assert.equal(new URL(page.url()).pathname,'/crucible/superagent');
      await page.goto(base+'project?project=expense-report');
      await page.getByText('LEDGER-001').first().waitFor();
      assert.equal(await overflow(page),0);
      await page.close();
    }
    assert.deepEqual({missing,errors},{missing:[],errors:[]});
  }finally{
    server.closeAllConnections();server.close();
    rmSync(directory,{recursive:true,force:true});
  }
});
