// Generates the iOS launch images (apple-touch-startup-image) for the common iPhone screens: the page's own loading screen with
// nothing but the logo, so the logo stays where it is when the page takes over. Run after the logo, the loading screen or the
// background changes: node tools/dashboard/icons/splash.ts
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

/** CSS width, height and pixel ratio of the iPhones the launch images cover. */
export const SPLASH:[number,number,number][] = [
  [375,667,2],[414,896,2],[375,812,3],[414,896,3],[390,844,3],[393,852,3],[402,874,3],[428,926,3],[430,932,3],[440,956,3]];
export const splashName = (width:number,height:number,ratio:number) => `splash-${width*ratio}x${height*ratio}-dark.png`;

if (import.meta.url===`file:///${process.argv[1]?.replace(/\\/g,'/')}` || process.argv[1]?.endsWith('splash.ts')) {
  const {chromium} = await import('playwright-core');
  const icons = fileURLToPath(new URL('.',import.meta.url)), out = join(icons,'splash');
  mkdirSync(out,{recursive:true});
  const page = (name:string) => readFileSync(join(icons,'..',name),'utf8');
  const logo = 'data:image/png;base64,'+readFileSync(join(icons,'logo-128.png')).toString('base64');
  const boot = page('index.html').match(/ {2}<div id="boot"[\s\S]*?\n {2}<\/div>/)![0].replace('/logo-128.png',logo);
  const browser = await chromium.launch({channel:'msedge'}).catch(()=>chromium.launch());
  try {
    for (const [width,height,ratio] of SPLASH) {
      const tab = await browser.newPage({viewport:{width,height},deviceScaleFactor:ratio,reducedMotion:'reduce'});
      await tab.setContent(`<!doctype html><html class="booting"><style>${page('dashboard.css')}${page('desktop.css')}
        .boot > :not(.boot-mark) { visibility:hidden; }</style><body>${boot}</body></html>`);
      await tab.locator('.boot-mark').evaluate(image=>(image as HTMLImageElement).decode());
      writeFileSync(join(out,splashName(width,height,ratio)),await tab.screenshot({type:'png'}));
      await tab.close();
    }
  } finally {await browser.close();}
}
