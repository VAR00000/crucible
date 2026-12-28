// Turning a phone on the Projects page (#1234): the same page goes from upright to its side and back, again and again.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Locator} from 'playwright-core';
import {open,shot,skip} from './dashboard-browser-fixture.ts';
import {dot,graphIn,phoneView,rested} from './dashboard-graph-fixture.ts';

for (const [[width,height],[across,down]] of [[[440,746],[832,304]],[[390,844],[844,390]],[[375,667],[667,375]],[[320,568],[568,320]]] as const) test(`turning a phone of ${width}x${height} back and forth keeps the Projects page readable, whole and in working order, also full screen with a ticket, a filter and an own zoom (#1234)`,async t=>{
  if (skip()) return t.skip(skip() as string);
  /** What the owner sees: the size of names, which requests, lines and controls are on the stage, and whether the picture has the stage's size and shows something. */
  const look = (graph:Locator) => graph.evaluate(root=>{
    const box = (node:Element) => node.getBoundingClientRect(), stage = box(root.querySelector('.map-stage')!), canvas = root.querySelector('canvas')!;
    const seen = (node:Element) => {const {width,height} = box(node);return width>0&&height>0;}, inside = (node:Element) => {const {left,right,top,bottom} = box(node);return left>=stage.left-1&&right<=stage.right+1&&top>=stage.top-1&&bottom<=stage.bottom+1;};
    const controls = [...root.querySelectorAll('.map-bar button, .map-tools button')].filter(seen), frames = [...root.querySelectorAll('.map-request, .map-line')];
    const data = canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data;
    let ink = 0;
    for (let index = 3; index<data.length; index += 4) if (data[index]!>40) ink++;
    const over = controls.flatMap((one,index)=>controls.slice(index+1).filter(other=>{const a = box(one), b = box(other);return a.left<b.right-1&&b.left<a.right-1&&a.top<b.bottom-1&&b.top<a.bottom-1;}).map(other=>one.textContent+' / '+other.textContent));
    const [first] = root.querySelectorAll('.map-request');
    // The links in the page's header, unless the graph covers them.
    const head = [...document.querySelectorAll('.top-nav a, .desk-projects-head .desk-link')].filter(node=>seen(node)&&!root.classList.contains('full')).map(box);
    if (head.some((a,index)=>head.slice(index+1).some(b=>a.left<b.right-1&&b.left<a.right-1&&a.top<b.bottom-1&&b.top<a.bottom-1))) over.push('two links in the header');
    if (innerWidth>innerHeight && root.querySelector('.map-bar')!.getBoundingClientRect().height>90) over.push('the row of counts is '+box(root.querySelector('.map-bar')!).height+' px high');
    return {sharp:Math.abs(canvas.width-stage.width*devicePixelRatio)<2&&Math.abs(canvas.height-stage.height*devicePixelRatio)<2,ink:ink/(data.length/4)>.004,over,
      outside:controls.filter(node=>{const {left,right} = box(node);return left<0||right>innerWidth;}).length,whole:frames.every(inside),wide:box(first!).width/stage.width,near:root.querySelector('.map-stage')!.classList.contains('near'),
      sideways:document.documentElement.scrollWidth-innerWidth};
  });
  const well = (seen:Awaited<ReturnType<typeof look>>,said:string) => assert.deepEqual({sharp:seen.sharp,ink:seen.ink,over:seen.over,outside:seen.outside,sideways:seen.sideways},{sharp:true,ink:true,over:[],outside:0,sideways:0},said);
  for (const full of [false,true]) {
    const errors:string[] = [], page = await open('split-graph',{width,height,mobile:true,path:'/projects',errors}), said = `${width}x${height}${full?' full screen':''}`;
    try {
      const phone = await page.context().newCDPSession(page), graph = graphIn(page), card = graph.locator('.map-card'), turn = async (sideways:boolean) => {
        // A native full-screen window can't be resized: there the turn is emulated.
        const [wide,tall] = sideways ? [across,down] : [width,height];
        if (!full) await page.setViewportSize({width:wide,height:tall});
        else await phone.send('Emulation.setDeviceMetricsOverride',{width:wide,height:tall,screenWidth:wide,screenHeight:tall,mobile:true,deviceScaleFactor:1,
          screenOrientation:sideways?{type:'landscapePrimary',angle:90}:{type:'portraitPrimary',angle:0}});
        await page.clock.runFor(700);
        return rested(graph);
      };
      await dot(graph,'#41').waitFor();
      if (full) await page.locator('#graph-full').tap();
      const opened = await rested(graph);
      await page.evaluate(()=>{for (const node of document.querySelectorAll('.map-request')) (node as HTMLElement & {kept?:boolean}).kept = true;});
      for (let round = 0; round<3; round++) {
        const up = await look(graph);
        well(up,said+' upright');
        assert.ok(up.near && up.wide>=.9 && up.wide<=1,said+' reads at full width with narrow gutters: '+up.wide);
        await turn(true);
        const side = await look(graph);
        well(side,said+' on its side');
        assert.ok(full || side.whole,said+' on its side shows every request and the delivered row');
        assert.equal(await graph.locator('.map-counts button').evaluateAll(items=>items.every(item=>item.getBoundingClientRect().width>0)),true,'no status is hidden');
        if (!round && !full) await shot(page,`projects-turned-${across}x${down}`);
        const back = await turn(false);
        assert.ok(back.every((value,axis)=>Math.abs(value!-opened[axis]!)<2),said+' comes back as it was: '+JSON.stringify([opened,back]));
      }
      assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.map-request')].every(node=>(node as HTMLElement & {kept?:boolean}).kept)),true,'without building the graph again');
      // A place further down is still there after a look at the phone on its side.
      const stage = (await graph.locator('.map-stage').boundingBox())!, end = (await graph.locator('.map-line').last().boundingBox())!, longer = end.y+end.height>stage.y+stage.height+40;
      await page.mouse.move(stage.x+stage.width-20,stage.y+stage.height*.55);await page.mouse.down();
      await page.mouse.move(stage.x+stage.width-20,stage.y+stage.height*.55-90,{steps:6});await page.waitForTimeout(150);await page.mouse.up();
      const moved = await rested(graph);
      assert.ok(!longer || Math.abs(moved[1]!-opened[1]!)>40,'moved down: '+JSON.stringify([opened,moved]));
      await turn(true);
      const again = await turn(false);
      assert.ok(again.every((value,axis)=>Math.abs(value!-moved[axis]!)<2),said+' comes back where it was: '+JSON.stringify([moved,again]));
      // Fit and Width need no reload.
      await phoneView(graph,'fit');
      assert.equal((await look(graph)).whole,true,said+' Fit shows the whole project');
      await phoneView(graph,'width');
      assert.ok((await look(graph)).wide>=.9);
      // An open ticket and a filter stay, and the ticket is in sight.
      await dot(graph,'#41').tap();
      await card.waitFor();
      await rested(graph);
      await turn(true);
      assert.match((await card.getAttribute('aria-label'))!,/^#41/);
      const [ticket,over] = [(await dot(graph,'#41').boundingBox())!,(await graph.locator('.map-stage').boundingBox())!];
      assert.ok(ticket.y>=over.y-24 && ticket.y<=over.y+over.height && ticket.x>=over.x-24 && ticket.x<=over.x+over.width,'the ticket is in sight: '+JSON.stringify([ticket,over]));
      await turn(false);
      assert.equal(await card.isVisible(),true);
      await card.getByRole('button',{name:'Open full ticket'}).tap();
      await page.locator('#sheet:not([hidden])').waitFor();
      for (const [wide,tall] of full ? [] : [[across,down],[width,height]] as const) {
        await page.setViewportSize({width:wide,height:tall});
        await page.clock.runFor(700);
      }
      await page.locator('#sheet-close').tap();
      await page.locator('#sheet').waitFor({state:'hidden'});
      await card.getByRole('button',{name:'Close'}).tap();
      await graph.locator('.map-counts [data-kind=repairing]').tap();
      await turn(true);
      assert.equal(await graph.locator('.map-counts [data-kind=repairing]').getAttribute('aria-pressed'),'true');
      // An own zoom stays about the same point.
      await graph.locator('.map-stage').focus();
      await page.keyboard.press('+');await page.keyboard.press('+');
      const zoomedIn = await rested(graph);
      await turn(false);
      const kept = await turn(true);
      assert.ok(Math.abs(kept[2]!-zoomedIn[2]!)<1,'the owner’s zoom stays: '+[zoomedIn,kept]);
      await graph.locator('.map-whole').tap();
      await rested(graph);
      assert.equal((await look(graph)).whole,true);
      await turn(false);
      if (full) {
        await page.locator('#graph-exit').tap();
        await page.locator('.project-graph:not(.full)').waitFor();
        well(await look(graph),said+' after Exit');
      }
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  }
});
