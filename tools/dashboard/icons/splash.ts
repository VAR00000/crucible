// Generates the mark in the header, the icons of the browser tab and of the installed app, the logo of the README, and the iOS launch images (apple-touch-startup-image) for the common iPhone screens: the glowing crucible
// where the page's own opening has it, so it stays in place when the page takes over. The other threads and the shade of the
// background start with the page: with them each picture would weigh 3 MB. Run after the opening changes: node tools/dashboard/icons/splash.ts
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
  const opening = page('index.html').match(/<div id="opening".*<\/div>/)![0];
  const browser = await chromium.launch({channel:'msedge'}).catch(()=>chromium.launch());
  try {
    for (const [width,height,ratio] of SPLASH) {
      const tab = await browser.newPage({viewport:{width,height},deviceScaleFactor:ratio,reducedMotion:'reduce'});
      await tab.setContent(`<!doctype html><html class="show-opening"><style>${page('dashboard.css')}
        .opening { background:#11151e !important; } .opening p { visibility:hidden; }
        .opening canvas { mask:radial-gradient(circle at 50% 46%,#000 24px,transparent 120px); }</style><body>${opening}<script type="module">${page('opening.js')}</script></body></html>`);
      await tab.waitForFunction(()=>document.querySelector<HTMLCanvasElement>('.opening-silk')!.width===innerWidth*Math.min(devicePixelRatio,2));
      writeFileSync(join(out,splashName(width,height,ratio)),await tab.screenshot({type:'png'}));
      await tab.close();
    }
    // The mark in the header: the same crucible, small and still, on a transparent ground that fades out before the edge.
    const tab = await browser.newPage({viewport:{width:72,height:54},deviceScaleFactor:3});
    await tab.setContent(`<!doctype html><style>body { margin:0; } canvas { display:block; width:72px; height:54px;
      mask-image:radial-gradient(ellipse 36px 25px at 50% 45%,#000 52%,transparent 100%); }</style><canvas width="216" height="162"></canvas>${opening}
      <script type="module">${page('opening.js')}
      const pen = document.querySelector('canvas').getContext('2d');
      pen.scale(3,3);pen.globalCompositeOperation = 'lighter';crucible(pen,36,22,16.5,0,3*16.5/32);</script>`);
    await tab.waitForFunction(()=>!document.getElementById('opening'));
    writeFileSync(join(icons,'mark.png'),await tab.screenshot({type:'png',omitBackground:true}));
    // The icons: the same crucible on a dark tile, so its pale rim also shows in a light browser. iOS rounds the corners itself.
    const icon = async (size:number,corner = .2) => {
      const tab = await browser.newPage({viewport:{width:size,height:size}});
      await tab.setContent(`<!doctype html><style>body { margin:0; } canvas { display:block; border-radius:${corner*100}%; }</style><canvas width="${size}" height="${size}"></canvas>${opening}
        <script type="module">${page('opening.js')}
        const pen = document.querySelector('canvas').getContext('2d'), size = ${size}, small = size<64;
        pen.fillStyle = '#11151e';pen.fillRect(0,0,size,size);
        crucible(pen,size*.5,size*(small?.36:.4),size*(small?.42:.34),0,size*.34/32);</script>`);
      await tab.waitForFunction(()=>!document.getElementById('opening'));
      const picture = await tab.screenshot({type:'png',omitBackground:true});
      await tab.close();
      return picture;
    };
    for (const size of [16,32]) writeFileSync(join(icons,`favicon-${size}.png`),await icon(size));
    for (const size of [192,512]) writeFileSync(join(icons,`icon-${size}.png`),await icon(size));
    writeFileSync(join(icons,'apple-touch-icon.png'),await icon(180,0));
    // An .ico file is a short list of pictures: a header, 16 bytes about each, then the pictures as PNG.
    const sizes = [16,32,48,64], pictures = await Promise.all(sizes.map(size=>icon(size)));
    const head = Buffer.alloc(6+16*sizes.length);
    head.writeUInt16LE(1,2);head.writeUInt16LE(sizes.length,4);
    let offset = head.length;
    sizes.forEach((size,index)=>{
      const at = 6+16*index;
      head[at] = head[at+1] = size;head.writeUInt16LE(1,at+4);head.writeUInt16LE(32,at+6);
      head.writeUInt32LE(pictures[index].length,at+8);head.writeUInt32LE(offset,at+12);
      offset += pictures[index].length;
    });
    writeFileSync(join(icons,'favicon.ico'),Buffer.concat([head,...pictures]));
    // The README's logo with the word, as in the header. On GitHub's dark page the crucible glows into the page; on its light one it needs a dark tile.
    const images = join(icons,'../../../docs/images'), inter = readFileSync(join(icons,'../fonts/inter.woff2')).toString('base64');
    for (const [theme,left,ink] of [['dark',112,'#fffaf4'],['light',108,'#1f2328']] as const) {
      const tab = await browser.newPage({viewport:{width:372,height:88},deviceScaleFactor:3});
      await tab.setContent(`<!doctype html><style>@font-face { font-family:Inter; font-weight:100 900; src:url(data:font/woff2;base64,${inter}); }
        body { margin:0; } canvas { display:block; width:372px; height:88px; } p { position:absolute; left:${left}px; top:0; margin:0; font:600 76px/88px Inter; letter-spacing:-.055em; color:${ink}; }
        ${theme==='dark'?'canvas { mask-image:radial-gradient(ellipse 60px 44px at 62px 42px,#000 52%,transparent 100%); }':''}</style>
        <canvas width="1116" height="264"></canvas><p>Crucible</p>${opening}
        <script type="module">${page('opening.js')}
        const pen = document.querySelector('canvas').getContext('2d');
        pen.scale(3,3);
        if (${theme==='dark'}) {pen.globalCompositeOperation = 'lighter';crucible(pen,62,34,32,0,3);}
        else {pen.beginPath();pen.roundRect(8,4,80,80,16);pen.clip();pen.fillStyle = '#11151e';pen.fill();crucible(pen,48,36,28,0,3*28/32);}</script>`);
      await tab.waitForFunction(()=>!document.getElementById('opening'));
      await tab.evaluate(()=>document.fonts.ready);
      writeFileSync(join(images,'readme',`wordmark-${theme}.png`),await tab.screenshot({type:'png',omitBackground:true}));
      await tab.close();
    }
    writeFileSync(join(images,'crucible-transparent.png'),await icon(512));
  } finally {await browser.close();}
}
