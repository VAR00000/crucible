// The static demo of the dashboard (scripts/dashboard-demo), served from a folder as GitHub Pages does. It is built from the dashboard's own
// files, so a change there that the demo's build does not know fails here and not on the public page.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {extname,join} from 'node:path';
import {test} from 'node:test';
import {buildDemo} from '../scripts/dashboard-demo/build.ts';
import {browser,overflow,skip,tab} from './dashboard-browser-fixture.ts';

const types:Record<string,string>={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2','.ttf':'font/ttf','.webmanifest':'application/manifest+json'};
const DAY=86_400_000;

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
    buildDemo(join(directory,'crucible'),Date.now()-10*DAY);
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
      // Every backend is at work: the page names the live models, and a hand-made ticket has its own usage.
      const now=await page.locator('.desk-content').textContent();
      for(const worker of ['Developer · gpt-6.2-sol','Developer · claude-sonnet-5-6','Orchestrator · gpt-6.3-astra'])assert.ok(now!.includes(worker),worker+' is not at work');
      await page.locator('.desk-ticket',{hasText:'Add --version option'}).first().click();
      await page.locator('#sheet').getByRole('tab',{name:'Usage'}).click();
      await page.locator('#sheet').getByText('gpt-6.2-sol').first().waitFor();
      await page.locator('#sheet-close').click();
      for(const name of ['Needs you','Projects','History','Drafts','Now'] as const)await tab(page,name);
      assert.equal(page.url().split('#')[0],base);
      // A ticket's link names an example address, so it must not open.
      await tab(page,'History');
      await page.locator('.desk-ticket').first().click();
      await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
      await page.locator('#sheet a[target=_blank]').first().click();
      await page.locator('#toast.show',{hasText:'example data'}).waitFor();
      assert.equal(page.context().pages().length,1);

      await page.locator('#usage-link:visible,.desk-rail button:has-text("Usage"):visible').first().click();
      await page.locator('.ur-page,.ur-cards,.ur-consumption').first().waitFor();
      assert.equal(new URL(page.url()).pathname,'/crucible/usage');
      await page.reload();
      await page.getByRole('heading',{name:'Usage',level:1,exact:true}).waitFor();
      await page.locator('.ur-tabs').getByRole('button',{name:'Tickets'}).click();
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
