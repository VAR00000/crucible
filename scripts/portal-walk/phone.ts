// A phone for the fresh tester: an MCP server on stdin and stdout with one page in Chromium that behaves like the named device.
// Every tool answers with what the screen shows, as a picture and as words, and with nothing that the owner could not see.
import {existsSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import type {Page} from 'playwright-core';

export interface PhoneSettings {address:string;device:string;profile:string;pictures:string;/** How far the page's clock runs ahead, in milliseconds. */ahead:number}

/** The page's clock runs ahead, so a later visit is later for the page too. */
const clock=(ahead:number)=>`(()=>{const real=Date;globalThis.Date=new Proxy(real,{
  construct:(date,given,type)=>Reflect.construct(date,given.length?given:[real.now()+${ahead}],type),
  apply:()=>new real(real.now()+${ahead}).toString(),get:(date,name)=>name==='now'?()=>real.now()+${ahead}:Reflect.get(date,name)});})();`;

/** How the pictures of a visit begin, by its clock. */
export const pictureName=(ahead:number):string=>String(ahead/3_600_000).padStart(2,'0')+'h-';

interface Word {text:string;x:number;y:number;top:number}
/** The words on the screen now, top to bottom. Text that is cut off, scrolled away, under something else or unseen is left out. */
export const wordsOnScreen=(page:Page):Promise<Word[]>=>page.evaluate(()=>{
  const words:{text:string;x:number;y:number;top:number}[]=[],walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),range=document.createRange();
  /** What the boxes around an element leave visible of it, or undefined for labels that only screen readers get. */
  const opening=(from:Element)=>{
    let [left,top,right,bottom]=[0,0,innerWidth,innerHeight];
    for(let item:Element|null=from;item;item=item.parentElement){
      const style=getComputedStyle(item);
      if(/inset\(50%|rect\([01]px/.test(style.clipPath+style.clip))return undefined;
      if(style.overflow!=='visible'&&!/^(?:inline|contents)$/.test(style.display)&&item!==document.body&&item!==document.documentElement){
        const box=item.getBoundingClientRect();
        left=Math.max(left,box.left);top=Math.max(top,box.top);right=Math.min(right,box.right);bottom=Math.min(bottom,box.bottom);
      }
      if(style.position==='fixed')break;
    }
    return right-left>2&&bottom-top>2?{left,top,right,bottom}:undefined;
  };
  /** Something see-through on top, such as the area that makes a whole row tappable, hides nothing. */
  const opaque=(item:Element)=>{
    const color=getComputedStyle(item).backgroundColor,alpha=/^rgba\(.*,\s*([\d.]+)\)$|\/\s*([\d.]+)\)$/.exec(color);
    return color!=='transparent'&&(!alpha||Number(alpha[1]??alpha[2])>=0.5);
  };
  const onTop=(item:Element,x:number,y:number)=>{
    const above=document.elementsFromPoint(x,y),own=above.findIndex(other=>other===item||other.contains(item)||item.contains(other));
    return own>=0&&!above.slice(0,own).some(opaque);
  };
  for(let node=walk.nextNode();node;node=walk.nextNode()){
    const text=node.textContent!,parent=node.parentElement!;
    if(!text.trim()||!parent.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue;
    range.selectNodeContents(node);
    const whole=range.getBoundingClientRect(),view=whole.bottom>0&&whole.top<innerHeight?opening(parent):undefined;
    if(!view)continue;
    let shown='',first:{left:number;right:number;top:number;y:number}|undefined,cut=false;
    for(const part of text.matchAll(/\S+/g)){
      range.setStart(node,part.index);range.setEnd(node,part.index+part[0].length);
      const box=range.getBoundingClientRect(),left=Math.max(box.left,view.left),right=Math.min(box.right,view.right),y=(box.top+box.bottom)/2;
      if(right-left<=2||y<=view.top||y>=view.bottom||!onTop(parent,(left+right)/2,y)){cut=true;continue;}
      let word=part[0];
      if(box.left<left-1||box.right>right+1){
        const letters=[...word.matchAll(/./gsu)].filter(letter=>{
          range.setStart(node,part.index+letter.index);range.setEnd(node,part.index+letter.index+letter[0].length);
          const own=range.getBoundingClientRect(),x=(own.left+own.right)/2;
          return x>left&&x<right;
        }).map(letter=>letter[0]).join('');
        if(!letters){cut=true;continue;}
        word=(box.left<left-1?'…':'')+letters+(box.right>right+1?'…':'');
      }
      if(cut&&shown){shown+=' …';cut=false;}
      shown+=(shown?' ':'')+word;first??={left,right,top:box.top,y};
    }
    if(first)words.push({text:shown+(cut&&!shown.endsWith('…')?' …':''),x:(first.left+first.right)/2,y:first.y,top:first.top});
  }
  // What stands in a field is no text of the page.
  for(const field of document.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('select,textarea,input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=file],[type=hidden],[type=password])')){
    const text=(field instanceof HTMLSelectElement?field.selectedOptions[0]?.label:field.value||field.placeholder)?.trim();
    const view=field.checkVisibility({opacityProperty:true,visibilityProperty:true})?opening(field):undefined;
    if(!text||!view)continue;
    const box=field.getBoundingClientRect(),x=(Math.max(box.left,view.left)+Math.min(box.right,view.right))/2,y=(Math.max(box.top,view.top)+Math.min(box.bottom,view.bottom))/2;
    if(onTop(field,x,y))words.push({text,x,y,top:Math.max(box.top,y-10)});
  }
  return words.sort((a,b)=>a.top-b.top||a.x-b.x);
});

/** Words of one line stand beside each other. */
export function lines(words:Word[]):string{
  const rows:Word[][]=[];
  for(const word of words){
    const row=rows.at(-1);
    if(row&&Math.abs(row[0]!.top-word.top)<6)row.push(word);else rows.push([word]);
  }
  return rows.map(row=>row.sort((a,b)=>a.x-b.x).map(word=>word.text).join(' | ')).join('\n');
}

const flat=(text:string)=>text.replace(/\s+/g,' ').trim().toLowerCase();

const playwright=()=>createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
/** The named device. Playwright leaves the screen of a turned one upright; a real one turns too, and the page asks the screen which layout it gets. */
export function phoneNamed(name:string){
  const {defaultBrowserType:_,...device}=playwright().devices[name]!;
  return device.viewport.width>device.viewport.height?{...device,screen:device.viewport}:device;
}

export async function openPhone(settings:PhoneSettings){
  const {chromium}=playwright();
  // The browser Playwright installed, or the one this machine provides.
  const executablePath=existsSync(chromium.executablePath())?chromium.executablePath():'/opt/pw-browsers/chromium';
  // The same profile on every visit, so the page remembers the earlier ones.
  const context=await chromium.launchPersistentContext(settings.profile,{...phoneNamed(settings.device),executablePath,args:process.getuid?.()===0?['--no-sandbox']:[]});
  await context.addInitScript(clock(settings.ahead));
  const page=context.pages()[0]??await context.newPage();
  page.setDefaultTimeout(10_000);
  return {page,tools:phoneTools(page,settings),close:()=>context.close()};
}

/** What the tester can do with the phone. */
export function phoneTools(page:Page,settings:Pick<PhoneSettings,'address'|'pictures'|'ahead'>){
  let number=0,before='';
  const screen=async(note='')=>{
    // A tap can open another page, whose loading screen fades out over the new words.
    await page.locator('#boot').waitFor({state:'hidden',timeout:5_000}).catch(()=>{});
    await page.waitForTimeout(700);
    const picture=await page.screenshot({type:'jpeg',quality:80,scale:'css'}),words=lines(await wordsOnScreen(page));
    writeFileSync(join(settings.pictures,pictureName(settings.ahead)+String(++number).padStart(3,'0')+'.jpg'),picture);
    const same=words===before;before=words;
    // Whoever scrolls feels how long a page is; the tester is told.
    const length=await page.evaluate(()=>{
      const {scrollTop,scrollHeight}=document.scrollingElement!;
      return `screen ${Math.round(scrollTop/innerHeight)+1} of ${Math.max(1,Math.ceil(scrollHeight/innerHeight-0.2))}`;
    });
    return [{type:'image',data:picture.toString('base64'),mimeType:'image/jpeg'},
      {type:'text',text:`${note}${same?'The words on the screen did not change.\n':''}${page.url().replace(settings.address,'/')} · ${length}\n\n${words}`}];
  };
  /** The size of the page on the screen. A phone on its side shows a wide page smaller, so a point of the picture is not the same point of the page. */
  const shown=async()=>{const [width,height]=await page.evaluate(()=>[innerWidth,innerHeight]);return {width:width!,height:height!,by:width!/page.viewportSize()!.width};};
  const tools:Record<string,{description:string;properties:Record<string,object>;run(input:any):Promise<object[]>}>={
    open:{description:'Open the page from its start, or an address below it such as "usage".',properties:{address:{type:'string'}},async run({address=''}){
      const url=new URL(String(address).replace(/^\/+/,''),settings.address).href;
      if(!url.startsWith(settings.address))return screen('That address is not part of the page.\n');
      await page.goto(url);return screen();
    }},
    look:{description:'Look at the screen again.',properties:{},run:()=>screen()},
    scroll:{description:'Move what you see: down by so many screens (negative goes up; 50 goes to the end), or to the right. Name a point to move only the list or table there.',
      properties:{down:{type:'number'},right:{type:'number'},x:{type:'number'},y:{type:'number'}},async run({down=0,right=0,x,y}){
        const {width,height,by}=await shown();
        // A little less than a screen, so no line is lost between two pictures.
        await page.mouse.move(x===undefined?width/2:x*by,y===undefined?height/2:y*by);await page.mouse.wheel(right*width*0.85,down*height*0.8);return screen();
      }},
    tap:{description:'Tap words that are on the screen, or a point (x, y) of the picture for something without words.',
      properties:{words:{type:'string'},x:{type:'number'},y:{type:'number'}},async run({words,x,y}){
        let note='';
        if(words){
          const seen=await wordsOnScreen(page),wanted=flat(words),found=[seen.filter(word=>flat(word.text)===wanted),seen.filter(word=>flat(word.text).includes(wanted)),
            seen.filter(word=>flat(word.text).length>3&&wanted.includes(flat(word.text)))].find(list=>list.length);
          if(!found)return screen(`"${words}" is not on the screen.\n`);
          if(found.length>1)note=`These words are on the screen ${found.length} times; you tapped the first.\n`;
          ({x,y}=found[0]!);
        }else if(typeof x!=='number'||typeof y!=='number')return screen('Name words or a point.\n');
        else{const {by}=await shown();x*=by;y*=by;}
        await page.touchscreen.tap(x!,y!);return screen(note);
      }},
    type:{description:'Type into the field you tapped.',properties:{text:{type:'string'}},async run({text}){await page.keyboard.type(String(text));return screen();}},
    choose:{description:'Choose an option of the selection list whose present choice is on the screen at (x, y). Without an option, it names them.',
      properties:{x:{type:'number'},y:{type:'number'},option:{type:'string'}},async run({x,y,option}){
        const {by}=await shown(),list=await page.evaluateHandle(([left,top])=>{const hit=document.elementFromPoint(left!,top!);return hit?.closest('select')??hit?.closest('label')?.querySelector('select')??null;},[x*by,y*by]);
        const select=list.asElement();
        if(!select)return screen('There is no selection list at this point.\n');
        if(option)await (select as import('playwright-core').ElementHandle<HTMLSelectElement>).selectOption({label:option}).catch(()=>{});
        return screen('Options: '+await select.evaluate(item=>[...(item as unknown as HTMLSelectElement).options].map(one=>one.label).join(' | '))+'\n');
      }},
    back:{description:'Go back, as with the phone\'s back button.',properties:{},async run(){await page.goBack().catch(()=>{});return screen();}},
  };
  return tools;
}

if(process.argv[2]==='--serve'){
  const phone=await openPhone(JSON.parse(process.argv[3]!));
  const reply=(id:unknown,result:object)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
  for await(const line of createInterface({input:process.stdin})){
    if(!line.trim())continue;
    const {id,method,params}=JSON.parse(line);
    if(id===undefined)continue;
    if(method==='initialize')reply(id,{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'phone',version:'1'}});
    else if(method==='tools/list')reply(id,{tools:Object.entries(phone.tools).map(([name,{description,properties}])=>({name,description,inputSchema:{type:'object',properties}}))});
    else if(method==='tools/call'){
      try{reply(id,{content:await phone.tools[params.name]!.run(params.arguments??{})});}
      catch(error){reply(id,{content:[{type:'text',text:String(error).split('\n')[0]}],isError:true});}
    }else reply(id,{});
  }
  await phone.close();
  process.exit();
}
