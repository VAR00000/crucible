// Generates the iOS launch images (apple-touch-startup-image): the Crucible logo centred on the app background, light and dark,
// for the common iPhone screens. Run after the logo or the background changes: node tools/dashboard/icons/splash.ts <master.png>
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

/** CSS width, height and pixel ratio of the iPhones the launch images cover. */
export const SPLASH:[number,number,number][] = [
  [375,667,2],[414,896,2],[375,812,3],[414,896,3],[390,844,3],[393,852,3],[402,874,3],[428,926,3],[430,932,3],[440,956,3]];
/** The shell's background, the same as the page's first paint. */
export const BACKGROUND = {light:'#f4f5f7',dark:'#0e1015'};
export const splashName = (width:number,height:number,ratio:number,scheme:'light'|'dark') => `splash-${width*ratio}x${height*ratio}-${scheme}.png`;

if (import.meta.url===`file:///${process.argv[1]?.replace(/\\/g,'/')}` || process.argv[1]?.endsWith('splash.ts')) {
  const master = process.argv[2];
  if (!master) throw Error('Usage: node tools/dashboard/icons/splash.ts <crucible-transparent.png>');
  const {chromium} = await import('playwright-core');
  const out = join(fileURLToPath(new URL('.',import.meta.url)),'splash');
  mkdirSync(out,{recursive:true});
  const logo = 'data:image/png;base64,'+readFileSync(master).toString('base64');
  const browser = await chromium.launch({channel:'msedge'});
  try {
    for (const [width,height,ratio] of SPLASH) for (const scheme of ['light','dark'] as const) {
      const page = await browser.newPage({viewport:{width,height},deviceScaleFactor:ratio});
      await page.setContent(`<html style="margin:0;height:100%;background:${BACKGROUND[scheme]}"><body style="margin:0;height:100%;display:grid;place-items:center">
        <img src="${logo}" style="width:${Math.round(width*0.34)}px;height:auto" alt=""></body></html>`);
      await page.locator('img').evaluate(image=>(image as HTMLImageElement).decode());
      writeFileSync(join(out,splashName(width,height,ratio,scheme)),await page.screenshot({type:'png'}));
      await page.close();
    }
  } finally {await browser.close();}
}
