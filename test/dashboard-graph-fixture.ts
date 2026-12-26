// The parts of the project graph that its browser tests reach for.
import assert from 'node:assert/strict';
import type {Locator,Page} from 'playwright-core';

export const graphIn = (page:Page) => page.getByRole('region',{name:'Project graph',exact:true});
export const dot = (graph:Locator,key:string) => graph.locator(`.map-ticket[data-node="${key}"]`);
/** Waits until the graph came to rest, and says where its first request stands and the zoom in percent. A request's own width differs with the layout, which follows the fonts. */
export async function rested(graph:Locator) {
  const place = () => graph.locator('.map-stage').evaluate(stage=>{
    const {x,y} = stage.querySelector('button')!.getBoundingClientRect(), ticket = stage.querySelector<HTMLElement>('.map-ticket');
    return [x,y,ticket ? ticket.getBoundingClientRect().width/ticket.offsetWidth*100 : 0].map(value=>Math.round(value*10)/10);
  });
  for (let last = '', tries = 0; tries<40; tries++) {
    const now = JSON.stringify(await place());
    if (now===last) break;
    last = now;
    await graph.page().waitForTimeout(100);
  }
  return place();
}
/** An upright phone's round button goes both ways: Fit shows the whole project, Width goes back to reading size. */
export const phoneView = async (graph:Locator,to:'fit'|'width') => {
  const button = graph.locator('.map-whole');
  for (const word of to==='fit' ? ['Fit'] : ['Fit','Width']) {
    if ((await button.innerText())===word) await button.tap();
    await rested(graph);
  }
  assert.equal(await button.innerText(),to==='fit'?'Width':'Fit');
};
