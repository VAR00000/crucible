import './require-harness.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {fixture,nextDashboardPoll,now,open,skip,states} from './dashboard-browser-fixture.ts';

test('an open page is sent only what changed, and still shows every change',async t=>{
  if(skip())return t.skip(String(skip()));
  const first={...states['phone-run']!,at:new Date(now).toISOString()},page=await open('phone-run',{snapshot:first});
  try{
    const poll=async()=>{
      const answer=page.waitForResponse('**/api/dashboard');
      await nextDashboardPoll(page);
      return (await (await answer).json() as {parts:Record<'core'|'history',{tag:string;value?:unknown}>}).parts;
    };
    const write=async(snapshot:unknown)=>{
      writeFileSync(fixture,JSON.stringify(snapshot));
      for(let i=0;i<10;i++){const parts=await poll();if(parts.core.value)return parts;await new Promise(done=>setTimeout(done,1000));}
      throw Error('the change never arrived');
    };
    const quiet=await poll();
    assert.deepEqual([quiet.core.value,quiet.history.value],[undefined,undefined],'nothing changed, so nothing is sent again');
    const title='A title that changed while the page was open';
    const next={...first,running:first.running.map((goal,index)=>index?goal:{...goal,title})};
    assert.equal((await write(next)).history.value,undefined,'finished requests stay as they are');
    await page.getByText(title).first().waitFor();
    // The page writes the pause into its copy, so that copy is not used again once the pause is over.
    assert.ok((await write({...next,factoryPause:{since:first.at,by:'owner'}})).history.value);
    assert.ok((await write(next)).history.value);
  }finally{await page.close();}
});
