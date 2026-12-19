// Sign in from the Factory machine's own browser without a terminal command, and finish the action the owner had clicked (#903).
import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {open,recorded,recordedAction,skip,tab} from './dashboard-browser-fixture.ts';

test('a click with no session offers Sign in on this machine, and the Re-check runs only after the owner confirms it',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('sibling-recheck',{width:1440});
  const detail = page.locator('#desk-detail');
  try {
    await tab(page,'Now');
    await page.getByRole('button',{name:/Unlabelled sibling/}).click();
    await detail.waitFor();
    await detail.getByRole('button',{name:'Open the whole request'}).click();
    const recheck = detail.getByRole('button',{name:'Re-check',exact:true});
    await recheck.waitFor();
    // The owner session ends (30 days unused, revoked): this browser keeps the page but no longer has the cookie or proof.
    await page.context().clearCookies();
    await page.evaluate(()=>localStorage.clear());
    await recheck.click();
    const box = page.locator('#signedout');
    await box.waitFor();
    assert.match(await box.innerText(),/Sign in on this machine/);
    assert.match(await box.innerText(),/run crucible dashboard and open/,'the command path stays');
    assert.deepEqual(recorded(),[],'the click did not reach the Factory without a session');
    assert.match(await page.evaluate(()=>sessionStorage.getItem('hf-pending-action')??''),/"kind":"recheck"/);
    await box.getByRole('button',{name:'Sign in on this machine'}).click();
    // The page reloads signed in and asks before it repeats the action.
    const toast = page.locator('#toast');
    await toast.getByRole('button',{name:'Run Re-check'}).waitFor();
    assert.match(await toast.innerText(),/Signed in\. Re-check on .* was waiting/);
    assert.deepEqual(recorded(),[],'nothing runs until the owner confirms');
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('hf-pending-action')),null,'the pending action is used once');
    await toast.getByRole('button',{name:'Run Re-check'}).click();
    await recordedAction('recheck');
    assert.deepEqual(recorded(),[{kind:'recheck',intake:'t1',outcome:'capture',hold:'H2'}]);
  } finally {await page.close();}
});

test('a signed-out page with no earlier click signs in and offers nothing to repeat',async t=>{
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
    assert.deepEqual(recorded(),[]);
  } finally {await page.close();}
});
