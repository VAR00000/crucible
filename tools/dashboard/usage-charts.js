const day = 86_400_000, iso = time => new Date(time).toISOString().slice(0,10);
export const roles = ['developer','verifier','orchestrator','triage','rulingReview'];
const activities = ['Implementation','Verification','Planning','Repairs','Re-verification','Recovery','Coordination','Parallel review','Final review'];
export const sizes = ['XS','S','M','L','XL'];

/** Soft colours like the loom's threads (#1234); the first three are Developer, Verifier and Orchestrator. */
const palette = ['#e8a383','#b39cde','#79c6c0','#e3bd62','#e0819f','#7fabea','#a3c577'];
const warm = '#fffbe9', others = '#8d94a3', muted = 'var(--muted)', plain = 'var(--text)';
const fixed = {role:roles,activity:activities};
/** One colour for a value on every chart of the page, whatever is filtered: `known` lists all values of the dimension. */
export function colors(known) {
  return (key,value) => {
    const index = (fixed[key]??known[key]??[]).indexOf(value);
    return index<0||index>=(fixed[key]?palette.length:Infinity) ? others : palette[index%palette.length];
  };
}

function node(tag, attributes, ...children) {
  const element = document.createElementNS('http://www.w3.org/2000/svg',tag);
  for (const [name,value] of Object.entries(attributes)) if (value!=null) element.setAttribute(name,value);
  element.append(...children.filter(child=>child!=null));
  return element;
}
/** A chart fills its panel, but only so far that its lettering stays about as large as the text around it. */
const chart = (width, height, name, ...children) => {
  const element = node('svg',{role:'group','aria-label':name,viewBox:`0 0 ${width} ${height}`},...children);
  element.style.maxWidth = Math.round(width*1.4)+'px';
  return element;
};
const text = (x, y, value, attributes={}) => node('text',{x,y,'font-size':13,fill:muted,...attributes},value);
/** A mark with its evidence on hover, and the same action for a pointer, a finger and the keyboard. */
function active(element, tip, action) {
  element.setAttribute('data-tip',tip);
  if (!action) {element.setAttribute('role','img');element.setAttribute('aria-label',tip.replaceAll('\n',', '));return element;}
  element.setAttribute('role','button');
  element.setAttribute('tabindex','0');
  element.setAttribute('aria-label',tip.replaceAll('\n',', '));
  element.addEventListener('click',action);
  element.addEventListener('keydown',event=>{if (event.key==='Enter'||event.key===' ') {event.preventDefault();action(event);}});
  return element;
}
/** A part of a whole in percent; a small one does not read as nothing. */
const portion = percent => percent<.05?'<0.1%':percent.toFixed(1)+'%';
let gradients = 0;
/** `span` gives the start and the end in the chart's own units, which a level thread needs: it has no height of its own. */
function fade(color, from, to, across=false, span) {
  const id = 'usage-fade-'+(++gradients), stop = (offset,value,opacity) => node('stop',{offset,'stop-color':value,'stop-opacity':opacity});
  const [start,end] = Array.isArray(color)?color:[color,color];
  return {fill:`url(#${id})`,defs:node('defs',{},node('linearGradient',{id,...(span?{gradientUnits:'userSpaceOnUse',x1:span[0],x2:span[1]}:{x2:across?1:0,y2:across?0:1})},stop(0,start,from),stop(1,end,to)))};
}
/**
 * Light in the charts (#1234): a soft glow along a line and a small light at its end. The mark itself stays sharp and exactly as large as its
 * number; a screen reader and the pointer pass the light by.
 */
const soft = (...children) => node('g',{class:'ur-soft','aria-hidden':'true'},...children);
const lit = (d, stroke, width=1.7) => [[width*3.6,.13],[width,1]].map(([wide,opacity])=>node('path',{d,stroke,fill:'none','stroke-width':wide,'stroke-opacity':opacity,'stroke-linecap':'round'}));
/** The light around a point, strongest at its middle. One per colour is enough for a whole chart. */
function halo(color) {
  const id = 'usage-fade-'+(++gradients);
  return {fill:`url(#${id})`,defs:node('defs',{},node('radialGradient',{id},...[[0,.7],[.21,.37],[.51,.11],[1,0]].map(([offset,opacity])=>node('stop',{offset,'stop-color':color,'stop-opacity':opacity}))))};
}
function light(x, y, color, size=2.6) {
  const {fill,defs} = halo(color), circle = (radius,attributes) => node('circle',{cx:x,cy:y,r:radius*size,...attributes});
  return [defs,circle(3.6,{fill}),circle(1,{fill:color}),circle(.45,{fill:warm})];
}
/** A curve that never swings past its points. */
const smooth = points => points.map(([x,y],index)=>{
  if (!index) return `M${x} ${y}`+(points.length>1?'':'h0'); // a point alone shows as a dot
  const [px,py] = points[index-1], middle = (px+x)/2;
  return `C${middle} ${py} ${middle} ${y} ${x} ${y}`;
}).join(' ');
/** The runs of steps that somebody measured: a line and its area stop between them. */
const known = values => values.reduce((runs,value,index)=>{
  if (value!=null) {if (index&&values[index-1]!=null) runs.at(-1).push(index);else runs.push([index]);}
  return runs;
},[]);
/** A round number just above the largest value, so the axis reads 5M and not 4.87M. */
function ceiling(value) {
  const unit = 10**Math.floor(Math.log10(value));
  return [1,2,4,5,8,10].map(step=>step*unit).find(step=>step>=value*1.02)??20*unit;
}
/** The same for minutes: whole hours once there is more than one. */
export const clock = value => value>60?ceiling(value/60)*60:value>30?60:ceiling(value);
const monthDay = time => new Date(time).toLocaleDateString('en-GB',{month:'short',day:'numeric',timeZone:'UTC'});
const hour = time => new Date(time).toISOString().slice(11,16);

/** What a step of the trend is called: its hour, its day or its days. */
export const moment = ({start,end,step}) => index => {
  const from = start+index*step;
  const to = Math.min(end,from+step)-day;
  return step>=day?monthDay(from)+(to>from?' to '+monthDay(to):''):monthDay(from)+' '+hour(from)+' UTC';
};

export function spark(values, color, name) {
  const drawn = values.map(value=>value??0), low = Math.min(...drawn), high = Math.max(...drawn), {fill,defs} = fade(color,.22,0);
  const points = drawn.map((value,index)=>[index*104/(drawn.length-1||1),28-(value-low)/(high-low||1)*22]), line = smooth(points);
  return node('svg',{viewBox:'0 0 110 34',class:'ur-spark',role:'img','aria-label':name},defs,node('path',{d:line+' L104 34H0Z',fill}),
    soft(...lit(line,color,1.5),...light(...points.at(-1),color,2.1)));
}

export function ring(entries, {format,least,label,color,choose,caption}) {
  const all = entries.reduce((total,{value})=>total+(value??0),0);
  const arc = {cx:98,cy:98,r:80,transform:'rotate(-90 98 98)',pathLength:100,fill:'none'}, glow = [];
  let offset = 0;
  const parts = entries.filter(({value})=>value).map(({name,value,partial})=>{
    const part = value*100/all, start = offset, dashes = Math.max(.2,part-.8)+' 100';
    offset += part;
    glow.push(node('circle',{...arc,stroke:color(name),'stroke-width':24,'stroke-opacity':.1,'stroke-dashoffset':-start,'stroke-dasharray':dashes}));
    return active(node('circle',{...arc,stroke:color(name),'stroke-width':15,'stroke-dasharray':dashes,'stroke-dashoffset':-start}),`${label(name)}\n${least(format(value),partial)} · ${portion(part)}`,()=>choose(name));
  });
  if (!parts.length) parts.push(node('circle',{cx:98,cy:98,r:80,fill:'none',stroke:'var(--line)','stroke-width':15}));
  const total = least(format(entries.some(({value})=>value!=null)?all:null),entries.some(({partial})=>partial));
  // Seven signs at full size fill the ring; a longer total is smaller.
  return chart(196,196,caption+' by role',soft(...glow),...parts,text(98,97,total,{'text-anchor':'middle','font-size':Math.min(27,Math.floor(190/total.length)),'font-weight':600,fill:plain}),
    text(98,119,caption,{'text-anchor':'middle'}));
}

/**
 * `trend` holds equal steps from `start`, and for each key its value in every step; null is a step that nobody measured, and leaves a gap in the
 * line. With `inspect` a finger that moves across the chart reads one step after the other, in place of the note under a pointer; the callback
 * gets the step, or nothing. The legend then chooses, and the chart does not.
 * `wide` is for a chart that takes the whole width of the page, so its words keep the size of the other charts.
 */
export function timeline(trend, {format,least=value=>value,axis=format,round=ceiling,label,color,choose,zoom,area,compact,wide,inspect,name='Usage over time'}) {
  const {start:from,end:until,step,count} = trend, W = compact?395:wide?1120:765, H = compact?240:296, L = 58, R = W-10, B = H-30;
  const at = index => from+index*step, sums = Array.from({length:count},(_,index)=>trend.keys.reduce((total,{values})=>total+(values[index]??0),0)), top = Math.max(...sums);
  if (!top) return null;
  const max = round(top), width = (R-L)/count, line = area&&count>1;
  const x = index => line?L+(R-L)*index/(count-1):L+width*(index+.5), y = value => B-(B-14)*value/max;
  const when = moment(trend);
  const root = chart(W,H,name+'. Select a date to look closer, or drag across the chart.');
  root.classList.add('ur-timeline');
  for (let part=0;part<=4;part++) root.append(node('path',{d:`M${L} ${y(max*part/4)}H${R}`,stroke:'var(--line-strong)','stroke-dasharray':'3 5'}),
    text(L-8,y(max*part/4)+4,axis(max*part/4),{'text-anchor':'end'}));
  const value = ({values,floors},index) => least(format(values[index]),floors?.[index]);
  const said = (key,index) => `${label(key.name)} · ${value(key,index)}\n${when(index)}${trend.running&&index===count-1?', so far':''}\nTotal ${trend.keys.some(({values,floors})=>values[index]==null||floors?.[index])?'≥ ':''}${format(sums[index])}`;
  const cross = node('path',{d:'M0 0',stroke:plain,'stroke-dasharray':'4 4','pointer-events':'none'}), brush = node('rect',{y:14,height:B-14,fill:plain,'fill-opacity':.12,width:0});
  const lights = [], edges = [];
  let base = sums.map(()=>0), dragged = false;
  const pick = key => () => {if (!dragged) choose(key);};
  for (const series of [...trend.keys].reverse()) {
    const {name:key,values} = series;
    const next = base.map((value,index)=>value+(values[index]??0)), shade = color(key);
    edges.push([shade,next,values]);
    if (line) {
      const {fill,defs} = fade(shade,.2,.02), runs = known(values), along = (run,line) => run.map(index=>[x(index),y(line[index])]);
      const below = base, areas = runs.filter(run=>run.length>1).map(run=>smooth(along(run,next))+' '+smooth(along(run,below).reverse()).replace('M','L')+'Z').join('');
      const shape = active(node('path',{d:areas||'M0 0',fill}),label(key),inspect?undefined:pick(key));
      if (inspect) shape.removeAttribute('data-tip');
      else {
        // The keyboard reads what the pointer reads: the name holds every step, and the arrows walk them.
        shape.setAttribute('aria-label',label(key)+': '+values.map((_,index)=>when(index)+' '+value(series,index)).join(', '));
        let read = count-1;
        const show = index => {read = index;shape.setAttribute('data-tip',said(series,index));mark(index);};
        shape.addEventListener('pointermove',event=>shape.setAttribute('data-tip',said(series,slot(event))));
        shape.addEventListener('focus',()=>{if (shape.matches(':focus-visible')) show(read);});
        shape.addEventListener('blur',()=>mark());
        shape.addEventListener('keydown',event=>{
          const by = {ArrowLeft:-1,ArrowRight:1}[event.key];
          if (!by) return;
          event.preventDefault();
          show(Math.max(0,Math.min(count-1,read+by)));
          shape.dispatchEvent(new Event('focusin',{bubbles:true}));
        });
      }
      root.append(defs,shape,soft(...runs.flatMap(run=>lit(smooth(along(run,next)),shade))));
      if (values.at(-1)) lights.push(...light(x(count-1),y(next.at(-1)),shade));
    } else {
      const {fill,defs} = fade([`color-mix(in srgb,${shade} 82%,#fff)`,shade],1,.62);
      root.append(defs);
      next.forEach((value,index)=>{
        if (value<=base[index]) return;
        const box = {x:x(index)-width*.36,width:width*.72}, height = Math.max(.8,y(base[index])-y(value)-.7);
        const bar = active(node('rect',{...box,y:y(value),height,rx:Math.min(4,box.width/2,height/2),fill}),said(series,index),inspect?undefined:pick(key));
        if (inspect) bar.removeAttribute('data-tip');
        root.append(bar);
      });
    }
    base = next;
  }
  root.append(soft(...lights));
  // Dates below the chart: each one narrows the report to itself.
  const hourly = until-from===day, each = hourly?1:Math.max(1,day/step), parts = Math.ceil(count/each), labels = Math.min(parts,compact&&parts>7?4:hourly?6:7);
  // Hours stand evenly apart; dates spread over the whole period.
  const stride = Math.ceil(parts/labels);
  for (let part=0;part<(hourly?Math.ceil(parts/stride):labels);part++) {
    const slotAt = (hourly?part*stride:Math.floor(part*parts/labels))*each, begin = at(slotAt), after = Math.min(count,slotAt+each);
    // Under the points of an area, in the middle of the bars.
    const middle = line?x((slotAt+after-1)/2):L+(R-L)*(slotAt+after)/2/count;
    const name = hourly?hour(begin):monthDay(begin), to = Math.min(until,begin+each*step)-day;
    const mark = text(middle,B+22,name,{'text-anchor':'middle'});
    if (hourly) {root.append(mark);continue;}
    const tip = 'Show '+name+(to>begin?' to '+monthDay(to):''), show = ()=>zoom([iso(begin),iso(to)]);
    // The words alone are too low for a finger: a target below the plot reaches at least 24 pixels on the narrowest chart.
    const wide = Math.min(70,(R-L)/labels), target = node('rect',{class:'ur-hit',x:middle-wide/2,y:B+2,width:wide,height:42,fill:'transparent','data-tip':tip,'aria-hidden':'true'});
    target.addEventListener('click',show);
    root.append(target,active(mark,tip,show));
  }
  const points = soft();
  root.append(cross,points,brush);
  /** The guide and a point on every line at one step. */
  const mark = index => {
    cross.setAttribute('d',index===undefined?'M0 0':`M${x(index)} 10V${B}`);
    points.replaceChildren(...(index===undefined?[]:edges.filter(([,,values])=>values[index]).map(([shade,line])=>
      node('circle',{cx:x(index),cy:y(line[index]),r:3.6,fill:shade,stroke:'var(--surface)','stroke-width':1.6}))));
    inspect?.(index);
  };
  const local = event => {const box = root.getBoundingClientRect();return (event.clientX-box.left)*W/box.width;};
  const slotOf = px => Math.max(0,Math.min(count-1,line?Math.round((px-L)/(R-L)*(count-1)):Math.floor((px-L)/width)));
  const slot = event => slotOf(local(event));
  let start;
  root.addEventListener('pointerdown',event=>{
    dragged = false;start = event.pointerType==='touch'||hourly?undefined:local(event);
    if (event.pointerType==='touch'&&!event.target.closest('text,.ur-hit')) mark(slot(event));
  });
  root.addEventListener('pointermove',event=>{
    const x0 = local(event);
    mark(x0>=L-9&&x0<=R+9?slot(event):undefined);
    if (start===undefined||Math.abs(x0-start)<8) return;
    dragged = true;
    brush.setAttribute('x',Math.max(L,Math.min(x0,start)));
    brush.setAttribute('width',Math.min(R,Math.max(x0,start))-Math.max(L,Math.min(x0,start)));
  });
  // A finger that lifts leaves the values it read; one that scrolls the page takes them back.
  root.addEventListener('pointerleave',event=>{if (event.pointerType!=='touch') mark();start = undefined;brush.setAttribute('width',0);});
  root.addEventListener('pointercancel',()=>mark());
  root.addEventListener('pointerup',event=>{
    if (dragged&&start!==undefined) {
      const ends = [start,local(event)].sort((a,b)=>a-b).map(slotOf);
      zoom([iso(at(ends[0])),iso(Math.min(until-1,at(ends[1]+1)-1))]);
    }
    start = undefined;
  });
  return root;
}

/** Up to seven days by hour of the day. */
export function heatmap({first,last,cells}, {format,least,zoom,compact}) {
  if (!cells.length) return null;
  const days = Array.from({length:Math.round((last-first)/day)+1},(_,index)=>first+index*day), W = compact?380:560, L = compact?50:62, size = (W-L)/24;
  const values = new Map(cells.map(({hour,value})=>[hour,value])), floors = new Set(cells.filter(cell=>cell.partial).map(cell=>cell.hour)), max = Math.max(...values.values());
  const root = chart(W,days.length*size+20,'Activity by hour of the day'), shine = halo(palette[0]), lights = [];
  root.append(shine.defs);
  days.forEach((time,line)=>{
    root.append(text(0,(line+.5)*size+4,monthDay(time)));
    for (let at=0;at<24;at++) {
      const key = iso(time)+'T'+String(at).padStart(2,'0'), value = values.get(key)??0, box = {x:L+at*size+1.5,y:line*size+1.5,width:size-3,height:size-3,rx:3};
      root.append(node('rect',{...box,fill:'var(--surface-2)'}));
      if (value) root.append(active(node('rect',{...box,fill:palette[0],'fill-opacity':(.16+.84*Math.sqrt(value/max)).toFixed(2)}),
        `${monthDay(time)}, ${String(at).padStart(2,'0')}:00 UTC\n${least(format(value),floors.has(key))}`,()=>zoom([iso(time),iso(time)])));
      // The busiest hours glow.
      if (value>max*.3) lights.push(node('circle',{cx:box.x+box.width/2,cy:box.y+box.height/2,r:size*1.15,fill:shine.fill,opacity:(value/max*.7).toFixed(2)}));
    }
  });
  root.append(soft(...lights));
  for (const at of [0,6,12,18]) root.append(text(L+at*size+2,days.length*size+16,at+':00'));
  return root;
}

/** Project to role to activity, every stream as wide as its use. A stream without a project holds the small ones. */
export function flow(streams, {format,least,label,color,choose}) {
  if (!streams.length) return null;
  const OTHER = 'Other projects', amounts = streams.map(({path:[project,...rest],value,partial})=>[project??OTHER,...rest,value,partial]);
  const keys = ['project','role','activity'], W = 940, gap = 20, total = amounts.reduce((value,item)=>value+item[3],0);
  const layers = keys.map((key,index)=>[...Map.groupBy(amounts,item=>item[index])].map(([value,list])=>({value,amount:list.reduce((a,item)=>a+item[3],0),partial:list.some(item=>item[4])})).sort((a,b)=>b.amount-a.amount));
  const deepest = Math.max(...layers.map(layer=>layer.length)), H = 372, scale = (H-46-(deepest-1)*gap-6)/total;
  const root = chart(W,H,'Usage flow from project through role to activity'), places = [16,462,916];
  layers.forEach((layer,index)=>{
    let y = 40+(H-46-layer.reduce((a,item)=>a+Math.max(2,item.amount*scale),0)-(layer.length-1)*gap)/2;
    for (const item of layer) {Object.assign(item,{x:places[index],y,height:Math.max(2,item.amount*scale),out:y,into:y});y += item.height+gap;}
  });
  const named = (index,value) => value===OTHER?OTHER:label(keys[index],value), shade = (index,value) => value===OTHER?others:color(keys[index],value), names = document.createDocumentFragment();
  for (const index of [0,1]) for (const from of layers[index]) for (const to of layers[index+1]) {
    const within = amounts.filter(item=>item[index]===from.value&&item[index+1]===to.value), amount = within.reduce((a,item)=>a+item[3],0);
    if (!amount) continue;
    const height = amount*scale, a = from.x+8, b = to.x, middle = (a+b)/2, y = from.out, z = to.into;
    const {fill,defs} = fade([shade(index,from.value),shade(index+1,to.value)],1,1,true,[a,b]);
    from.out += height;to.into += height;
    root.append(defs,active(node('path',{class:'ur-stream',fill,
      d:`M${a} ${y}C${middle+58} ${y} ${middle-58} ${z} ${b} ${z}v${height}C${middle-58} ${z+height} ${middle+58} ${y+height} ${a} ${y+height}Z`}),
      `${named(index,from.value)} → ${named(index+1,to.value)}\n${least(format(amount),within.some(item=>item[4]))} · ${portion(100*amount/total)}`,
      ()=>choose({...(from.value===OTHER?{}:{[keys[index]]:from.value}),[keys[index+1]]:to.value})));
    // A few of the loom's threads, which change places on their way and never leave their stream.
    const count = Math.max(1,Math.min(9,Math.round(height/12))), seed = root.childElementCount, share = (k,turn) => (.5+.46*Math.sin(k*2.39+turn*1.7+seed))*height;
    root.append(soft(...Array.from({length:count},(_,k)=>node('path',{fill:'none',stroke:fill,'stroke-width':.9,'stroke-opacity':.5,
      d:`M${a} ${y+(k+.5)/count*height}C${middle+58} ${y+share(k,1)} ${middle-58} ${z+share(k,2)} ${b} ${z+((k*7+3)%count+.5)/count*height}`}))));
  }
  layers.forEach((layer,index)=>{
    const end = index===2;
    names.append(text(places[index]+(end?8:0),16,['PROJECT','ROLE','ACTIVITY'][index],{'text-anchor':end?'end':'start','letter-spacing':1.8,'font-size':12}));
    for (const item of layer) names.append(active(node('g',{},node('rect',{class:'ur-post',x:item.x,y:item.y,width:8,height:item.height,fill:shade(index,item.value),color:shade(index,item.value),rx:Math.min(3,item.height/2)}),
      text(item.x+(end?-10:17),item.y+item.height/2+5,named(index,item.value),{class:'ur-stream-name','text-anchor':end?'end':'start',fill:plain,'font-size':15,'font-weight':600})),
      named(index,item.value)+'\n'+least(format(item.amount),item.partial),item.value===OTHER?undefined:()=>choose({[keys[index]]:item.value})));
  });
  root.append(names);
  return root;
}

export function scatter(known, {number,time,color,open,compact}) {
  if (!known.length) return null;
  const right = ceiling(Math.max(...known.map(record=>record.tokens))), top = clock(Math.max(...known.map(record=>record.elapsed)));
  const W = compact?395:560, R = W-20, root = chart(W,262,'Delivery time against tokens, one circle for each delivery'), x = value => 58+value/right*(R-58), y = value => 211-value/top*190;
  for (let part=0;part<=4;part++) root.append(node('path',{d:`M58 ${y(top*part/4)}H${R+5}`,stroke:'var(--line-strong)','stroke-dasharray':'3 5'}),
    text(50,y(top*part/4)+4,time(top*part/4),{'text-anchor':'end'}),text(x(right*part/4),232,number(right*part/4),{'text-anchor':part===4?'end':'middle'}));
  root.append(text((58+R)/2,254,'Direct tokens',{'text-anchor':'middle'}));
  const shines = new Map();
  for (const record of [...known].sort((a,b)=>b.tokens-a.tokens)) {
    const shade = color('model',record.developer), radius = 5+Math.max(0,sizes.indexOf(record.size))*1.4, spot = {cx:x(record.tokens),cy:y(record.elapsed)};
    if (!shines.has(shade)) {const shine = halo(shade);shines.set(shade,shine.fill);root.append(shine.defs);}
    root.append(soft(node('circle',{...spot,r:radius*2.2,fill:shines.get(shade),opacity:.5})),active(node('circle',{...spot,r:radius,
    fill:shade,'fill-opacity':.72,stroke:'var(--surface)'}),
    `${record.title}\n${number(record.tokens)} tokens · ${time(record.elapsed)}\n${record.developer} · size ${record.size}`,()=>open(record)));
  }
  return root;
}

/** One ticket's runs, tests and owner waits side by side in real time. */
export function lanes(tracks, from, to, {time,at,compact}) {
  const W = compact?380:640, L = compact?92:108, H = tracks.length*24+24, scale = (W-L-6)/(to-from||1), root = chart(W,H,'Runs, tests and waits over time');
  tracks.forEach(({name,spans},line)=>{
    root.append(text(0,line*24+15,name),node('path',{d:`M${L} ${line*24+11}H${W-6}`,stroke:'var(--line)'}));
    for (const span of spans) {
      const width = Math.max(3,(span.to-span.from)*scale);
      root.append(active(node('rect',{x:L+(span.from-from)*scale,y:line*24+3,width,height:16,rx:Math.min(6,width/2),fill:span.color,'fill-opacity':span.faint?.42:1}),span.tip));
    }
  });
  root.append(text(L,H-3,at(from)),text(W-6,H-3,at(to)+' · '+time((to-from)/60_000),{'text-anchor':'end'}));
  return root;
}
export {palette,monthDay};
