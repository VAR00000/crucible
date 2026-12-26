// Sign in from the machine that runs Crucible's own browser without a terminal command (#903).
import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {open,skip} from './dashboard-browser-fixture.ts';

test('a signed-out page signs in on this machine and offers nothing to repeat',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('sibling-recheck',{width:1440});
  try {
    await page.context().clearCookies();
    await page.evaluate(()=>{localStorage.clear();sessionStorage.clear();});
    await page.reload();
    const note = page.locator('#readonly');
    await note.waitFor();
    assert.match(await note.innerText(),/Sign in on this machine/);
    await note.getByRole('button',{name:'Sign in on this machine'}).click();
    await page.waitForFunction(()=>document.getElementById('signout')?.hidden===false);
    assert.equal(await page.locator('#toast .toast-action').count(),0);
  } finally {await page.close();}
});
