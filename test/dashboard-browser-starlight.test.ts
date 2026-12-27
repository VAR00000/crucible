// The Starlight drawing of the project graph (#1266): what a ticket at work looks like, that a light travels, and that one timer draws it all.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Locator} from 'playwright-core';
import {open,skip,tab} from './dashboard-browser-fixture.ts';
import {dot,graphIn,rested} from './dashboard-graph-fixture.ts';

/** What is drawn in the column over the middle of a ticket's name, where its dot stands: how many CSS pixels are its dark inside, and how many its light. */
const column = (graph:Locator,key:string) => dot(graph,key).evaluate(ticket=>{
  const canvas = ticket.closest('.map-stage')!.querySelector('canvas')!, box = canvas.getBoundingClientRect(), ratio = canvas.width/box.width, spot = ticket.getBoundingClientRect();
  const {data} = canvas.getContext('2d')!.getImageData(Math.round((spot.left+spot.width/2-box.left)*ratio),Math.round((spot.top-45-box.top)*ratio),1,Math.round(45*ratio));
  let dark = 0, light = 0;
  for (let at = 0; at<data.length; at += 4) {
    const [red,green,blue,alpha] = data.slice(at,at+4) as unknown as [number,number,number,number];
    if (alpha>250 && Math.max(red,green,blue)<150) dark++;
    if (alpha>250 && Math.min(red,green,blue)>225) light++;
  }
  return {dark:dark/ratio,light:light/ratio};
});

test('a ticket at work has a dark inside, with a light in it unless it carries a sign (#1266)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{width:1440,path:'/projects'});
  try {
    const graph = graphIn(page);
    await dot(graph,'#41').waitFor();
    await page.emulateMedia({reducedMotion:'reduce'});
    await rested(graph);
    for (const [key,lit] of [['#41',true],['#47',true],['#43',false],['#44',false]] as const) {
      const seen = await column(graph,key);
      assert.ok(seen.dark>=6,key+' is dark inside: '+JSON.stringify(seen));
      assert.equal(seen.light>=3,lit,key+(lit?' has a light':' has a sign instead')+': '+JSON.stringify(seen));
    }
  } finally {await page.close();}
});

test('opening the graph again and again leaves one timer that draws it, and none once it is out of sight (#1266)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{width:1440});
  try {
    await page.evaluate(()=>{
      const seen = window as unknown as {pictures:number;most:number}, clear = CanvasRenderingContext2D.prototype.clearRect, ask = window.requestAnimationFrame;
      Object.assign(seen,{pictures:0,most:0});
      // Every picture starts with one clearing of the canvas.
      CanvasRenderingContext2D.prototype.clearRect = function(...size) {if (this.canvas.closest('.map-stage')) seen.pictures++;clear.apply(this,size);};
      // Two timers would run twice for one picture of the page, even where only one of them draws.
      let at = 0, times = 0;
      window.requestAnimationFrame = step=>step.name!=='frame' ? ask(step) : ask(time=>{
        times = time===at ? times+1 : 1;at = time;seen.most = Math.max(seen.most,times);
        step(time);
      });
    });
    const look = async () => {
      await page.evaluate(()=>{Object.assign(window,{pictures:0,most:0});});
      await page.waitForTimeout(1000);
      return page.evaluate(()=>{const {pictures,most} = window as unknown as {pictures:number;most:number};return {pictures,most};});
    };
    for (let visit = 0; visit<5; visit++) {await tab(page,'Projects');await dot(graphIn(page),'#41').waitFor();await rested(graphIn(page));await tab(page,'Now');}
    await page.waitForTimeout(100);
    assert.equal((await look()).pictures,0,'nothing is drawn behind another page');
    await tab(page,'Projects');
    await rested(graphIn(page));
    const {pictures,most} = await look();
    assert.ok(pictures>3,'it moves');
    assert.equal(most,1);
  } finally {await page.close();}
});

test('a light travels along a thread between two tickets (#1266)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{width:1440,path:'/projects'});
  try {
    const graph = graphIn(page);
    await dot(graph,'#45').waitFor();
    await rested(graph);
    /** How far the brightest spot between the names of two tickets has come, from the first to the second. */
    const spot = () => graph.evaluate(root=>{
      const canvas = root.querySelector('canvas')!, box = canvas.getBoundingClientRect(), ratio = canvas.width/box.width;
      const [from,to] = ['#41','#45'].map(key=>root.querySelector(`.map-ticket[data-node="${key}"]`)!.getBoundingClientRect()) as [DOMRect,DOMRect];
      const left = Math.round((from.left+from.width/2+40-box.left)*ratio), wide = Math.round((to.left+to.width/2-40-box.left)*ratio)-left, tall = Math.round(45*ratio);
      const {data} = canvas.getContext('2d')!.getImageData(left,Math.round((from.top-45-box.top)*ratio),wide,tall);
      let best = 0, at = -1;
      for (let index = 0; index<wide*tall; index++) {const [red,green,blue,alpha] = data.slice(index*4,index*4+4) as unknown as [number,number,number,number], light = Math.min(red,green,blue)*alpha/255;
        if (light>best) {best = light;at = index%wide/wide;}}
      return best>200 ? at : undefined;
    });
    const seen:number[] = [];
    for (let look = 0; look<60&&seen.length<4; look++) {const at = await spot();if (at!==undefined) seen.push(at);await page.waitForTimeout(250);}
    assert.equal(seen.length,4,'the light is seen: '+JSON.stringify(seen));
    assert.ok(seen.filter((at,index)=>index&&at>seen[index-1]!).length>=2,'and moves on to the ticket that waits: '+JSON.stringify(seen));
  } finally {await page.close();}
});
