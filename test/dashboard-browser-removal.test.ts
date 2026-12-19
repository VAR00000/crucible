// The Remove project dialog in a real browser: the fixture server has no removal backend, so the preview request is answered by the test.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fromMore,open,recorded,recordedAction,skip} from './dashboard-browser-fixture.ts';

const preview=(over:Record<string,unknown>={})=>({
  project:{id:'fixture-toolkit',repo:'C:\\repo',target:'main',archived:false},goals:[],blocking:[],
  removes:{goals:0,assignments:0,tickets:0,landings:0,events:0,queuedEvents:0,openHolds:0,evidence:[],worktrees:[],branches:[],bytes:0,
    dirty:[],leftovers:[],broken:[],watchers:[],grants:[],reminders:[],scopes:0,answers:0},
  mentioned:[],identities:[],keeps:{repository:'C:\\repo',text:'Kept.',shared:[]},unlanded:[],backup:'C:\\state\\backups',...over});
const longLine='  C:\\Users\\Owner\\AppData\\Local\\Crucible\\worktrees\\assignment-0123456789abcdef0123456789abcdef\\work: bin/Debug/net8.0/Some.Very.Long.Assembly.Name.dll';

test('Remove project asks to delete build output, wraps the preview on a phone, and shows no stray text',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop',{width:1280,height:800});
  let release!:()=>void;
  const gate = new Promise<void>(resolve=>{release=resolve;});
  const leftovers=[1,2,3].map(index=>({path:'C:\\state\\worktrees\\a'+index+'\\work',files:['bin/Debug/a.dll','obj/b.cache']}));
  await page.route('**/api/project-removal?*',async route=>{
    await gate;
    await route.fulfill({json:{preview:preview({removes:{...preview().removes,leftovers,worktrees:leftovers.map(item=>({path:item.path,bytes:1,kind:'worktree'}))}}),
      text:'Warning: worktrees with untracked or ignored files\n'+longLine+'\nA database backup is saved in C:\\state\\backups first.'}});
  });
  const desk = page.locator('#desktop');
  try {
    await desk.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:'Projects',exact:true}).click();
    await fromMore(desk.locator('.desk-project-summary'),'Remove project');
    const dialog = page.locator('dialog.remove-project');
    assert.match(await dialog.innerText(),/Building preview/,'the dialog is up before the preview arrives');
    release();
    await dialog.locator('pre.remove-preview').waitFor();
    assert.doesNotMatch(await dialog.innerText(),/\bnull\b|undefined/);
    await page.setViewportSize({width:390,height:844});
    const box = await dialog.locator('pre.remove-preview').evaluate(node=>({style:getComputedStyle(node).whiteSpace,client:node.clientWidth,scroll:node.scrollWidth}));
    assert.equal(box.style,'pre-wrap');
    assert.ok(box.scroll<=box.client,'no line is cut off at the right edge');
    const check = dialog.getByLabel(/untracked, ignored and uncommitted files in 3 worktree/);
    const remove = dialog.getByRole('button',{name:'Remove project',exact:true});
    await dialog.getByLabel('Type the project ID to confirm').fill('fixture-toolkit');
    assert.equal(await remove.isDisabled(),true,'Remove waits for the checkbox');
    await check.check();
    assert.equal(await remove.isDisabled(),false);
    await remove.click();
    await recordedAction('remove-project');
    assert.deepEqual(recorded().at(-1),{kind:'remove-project',project:'fixture-toolkit',confirm:'fixture-toolkit',removeIdentities:[],discardUnlanded:true});
  } finally {await page.close();}
});

test('Remove project sends no discard flag when nothing needs discarding, and shows no checkbox',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop',{width:1280,height:800});
  await page.route('**/api/project-removal?*',route=>route.fulfill({json:{preview:preview(),text:'Remove project.'}}));
  const desk = page.locator('#desktop');
  try {
    await desk.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:'Projects',exact:true}).click();
    await fromMore(desk.locator('.desk-project-summary'),'Remove project');
    const dialog = page.locator('dialog.remove-project');
    await dialog.locator('pre.remove-preview').waitFor();
    assert.equal(await dialog.locator('#remove-unlanded').count(),0);
    await dialog.getByLabel('Type the project ID to confirm').fill('fixture-toolkit');
    await dialog.getByRole('button',{name:'Remove project',exact:true}).click();
    await recordedAction('remove-project');
    assert.deepEqual(recorded().at(-1),{kind:'remove-project',project:'fixture-toolkit',confirm:'fixture-toolkit',removeIdentities:[]});
  } finally {await page.close();}
});

test('Remove project treats broken worktrees as blocking, focuses the ID field, and shows the preview again after a refusal',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop',{width:1280,height:800});
  let previews=0;
  const broken=[{path:'C:\\state\\worktrees\\gone\\work',reason:'its .git file is gone'}];
  await page.route('**/api/project-removal?*',route=>{
    previews++;
    return route.fulfill({json:{preview:preview(previews===1?{}:{removes:{...preview().removes,broken}}),text:previews===1?'First preview.':'Second preview.'}});
  });
  await page.route('**/api/action',route=>route.fulfill({json:{ok:false,message:'Project fixture-toolkit has worktrees that are not a Crucible worktree any more.'}}));
  const desk = page.locator('#desktop');
  try {
    await desk.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:'Projects',exact:true}).click();
    await fromMore(desk.locator('.desk-project-summary'),'Remove project');
    const dialog = page.locator('dialog.remove-project');
    await dialog.locator('pre.remove-preview').waitFor();
    const typed = dialog.getByLabel('Type the project ID to confirm');
    assert.equal(await typed.evaluate(node=>node===document.activeElement),true,'the ID field has the focus');
    await typed.fill('fixture-toolkit');
    await dialog.getByRole('button',{name:'Remove project',exact:true}).click();
    // The server refuses: the preview is read again, and a broken worktree now blocks Remove.
    await dialog.getByText('Second preview.').waitFor();
    assert.equal(previews,2);
    await typed.fill('fixture-toolkit');
    assert.equal(await dialog.getByRole('button',{name:'Remove project',exact:true}).isDisabled(),true,'broken worktrees block removal');
  } finally {await page.close();}
});

test('Remove project lists a scoped superagent identity, keeps it by default, and sends the ones the owner ticks (#925)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop',{width:1280,height:800});
  const identities=[{name:'lookout',note:'scoped to this project only'},{name:'scout',note:'scoped to this project only'}];
  await page.route('**/api/project-removal?*',route=>route.fulfill({json:{preview:preview({identities}),text:'Remove project.'}}));
  const desk = page.locator('#desktop');
  try {
    await desk.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:'Projects',exact:true}).click();
    await fromMore(desk.locator('.desk-project-summary'),'Remove project');
    const dialog = page.locator('dialog.remove-project');
    await dialog.locator('pre.remove-preview').waitFor();
    assert.equal(await dialog.locator('[data-identity]').count(),2);
    assert.equal(await dialog.locator('[data-identity]:checked').count(),0,'an identity is kept unless the owner ticks it');
    await dialog.locator('[data-identity="scout"]').check();
    await dialog.getByLabel('Type the project ID to confirm').fill('fixture-toolkit');
    await dialog.getByRole('button',{name:'Remove project',exact:true}).click();
    await recordedAction('remove-project');
    assert.deepEqual(recorded().at(-1),{kind:'remove-project',project:'fixture-toolkit',confirm:'fixture-toolkit',removeIdentities:['scout']});
  } finally {await page.close();}
});
