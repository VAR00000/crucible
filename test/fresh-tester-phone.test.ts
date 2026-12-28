// The fresh tester may only be told what a person could see, or it overlooks exactly the texts that are cut off.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {lines,phoneNamed,phoneTools,wordsOnScreen} from '../scripts/portal-walk/phone.ts';
import {browser,skip} from './dashboard-browser-fixture.ts';

test('the tester gets the words on the screen and nothing that is hidden, cut off, covered or below it',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await browser!.newPage({viewport:{width:390,height:600}});
  try{
    await page.setContent(`<style>body{margin:0;font:16px/20px monospace}p{margin:0}.over{position:absolute;inset:0}</style>
      <p>Plain words <b>beside</b></p>
      <p style="width:120px;overflow:hidden;white-space:nowrap">Start of a title that never ends</p>
      <p style="height:20px;width:200px;overflow:hidden">One line only and then clamped lines nobody reads</p>
      <span style="position:absolute;clip-path:inset(50%)">reader label</span><p style="opacity:0">ghost</p>
      <div style="position:relative"><p>tappable row</p><a class="over"></a></div>
      <div style="position:relative"><p>tinted row</p><i class="over" style="background:color-mix(in srgb,red 5%,transparent)"></i></div>
      <div style="position:relative"><p>covered row</p><i class="over" style="background:#000"></i></div>
      <p style="width:96px;overflow:hidden;white-space:nowrap">feature/very-long-branch-name</p>
      <select><option>Today</option><option selected>Last 7 days</option></select><input placeholder="Search tickets"><input value="median"><select style="opacity:0"><option>unseen</option></select>
      <p style="margin-top:900px">below the screen</p>`);
    const seen=lines(await wordsOnScreen(page));
    assert.match(seen,/^Plain words \| beside$/m);
    assert.match(seen,/^Start of a.*…$/m);
    assert.match(seen,/^One line only.* …$/m);
    assert.match(seen,/^tappable row$/m);
    assert.match(seen,/^tinted row$/m);
    assert.match(seen,/^feature\/v[a-z]*…$/m);
    for(const field of ['Last 7 days','Search tickets','median'])assert.ok(seen.includes(field),field);
    assert.doesNotMatch(seen,/never ends|nobody|reader label|ghost|covered|below|Today|unseen/);
  }finally{await page.close();}
});

test('a phone on its side gets the page it gets in the hand: the wide layout, shown smaller, with every tap where it belongs',async t=>{
  if(skip())return t.skip(skip() as string);
  const pictures=mkdtempSync(join(tmpdir(),'hf-tester-phone-'));
  const boot=readFileSync(new URL('../tools/dashboard/boot.js',import.meta.url),'utf8');
  const server=createServer((_,response)=>response.writeHead(200,{'Content-Type':'text/html'}).end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><script>${boot}</script>
    <style>body{margin:0;height:3000px}button,select{position:fixed;left:900px;width:100px;height:40px}</style>
    <button style="top:300px" onclick="this.textContent='pressed'">press</button><select style="top:400px"><option>one</option><option>two</option></select>`));
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=`http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const context=await browser!.newContext(phoneNamed('iPhone 15 landscape'));
  try{
    const page=await context.newPage(),tools=phoneTools(page,{address,pictures,ahead:0}),button=page.locator('button'),again=()=>button.evaluate(item=>{item.textContent='press';});
    await tools.open!.run({});
    assert.equal(await page.evaluate(()=>innerWidth),1024);
    await tools.tap!.run({words:'press'});
    assert.equal(await button.textContent(),'pressed');
    await again();
    // The same button on the picture, which is as wide as the phone.
    const by=page.viewportSize()!.width/1024;
    await tools.tap!.run({x:950*by,y:320*by});
    assert.equal(await button.textContent(),'pressed');
    await tools.choose!.run({x:950*by,y:420*by,option:'two'});
    assert.equal(await page.locator('select').inputValue(),'two');
    await tools.scroll!.run({down:1});
    const [moved,high]=await page.evaluate(()=>[scrollY,innerHeight]);
    assert.ok(moved!>high!*.7&&moved!<high!,`one step moves ${moved} of ${high}`);
  }finally{
    await context.close();server.closeAllConnections();server.close();
    rmSync(pictures,{recursive:true,force:true});
  }
});
