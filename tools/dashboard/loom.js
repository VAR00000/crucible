/**
 * The loom (#1234): a woven bundle of threads on each count of Now, one beside the events of "Since you last looked", and one along the
 * steps of a ticket's pipeline.
 * It is decoration. It shows no dependency, no progress and no state that the words beside it don't say, so screen readers skip it.
 */
const TAU = Math.PI*2, INTERVAL = 42, STILL = 40; // 24 pictures a second; with reduced motion one picture, of this second
/** A number from -1 to 1 that is always the same for the same seed, so a repaint or a poll never reshuffles the threads. */
const chance = seed => {const value = Math.sin(seed*127.1+11.7)*43758.5453;return (value-Math.floor(value))*2-1;};

/**
 * Which events the bundles beside the timeline join: pairs of indexes, newest first. Bundles overlap and cross on purpose, and the last event
 * always belongs to one, whatever the number of events.
 */
export function timelineBundles(count) {
  const last = count-1, bundles = [];
  if (last<1) return bundles;
  bundles.push({from:0,to:Math.min(3,last),threads:7,style:0});
  if (last>3) bundles.push({from:0,to:4,threads:5,style:1});
  if (last===3) bundles.push({from:1,to:2,threads:3,style:1});
  for (let to = 5; to<=last; to++) bundles.push({from:to-3,to,threads:7,style:to%2+1});
  return bundles;
}
/** The bundles of a pipeline: one from each step to the next, and in a longer round one more that holds them together. */
export function pipelineBundles(ys) {
  const bundles = ys.slice(1).map((y,index)=>({from:index,to:index+1,threads:6,style:index%3,reach:(y-ys[index])*.62}));
  if (ys.length>2) bundles.push({from:0,to:ys.length-1,threads:5,style:1});
  return bundles;
}
/** How far left of its dots a bundle runs on its way down, as parts of the gutter. */
const ARCS = [[.52,.83,.64,.34],[.28,.42,.82,.54],[.39,.79,.52,.74]], HEIGHTS = [.135,.37,.62,.86];
/** The turns of a bundle: where, as parts of its height, and how far out. A tall bundle, as on a phone, turns more often and is no straight rail. */
function turns(style, height, reach) {
  const arcs = ARCS[style], count = Math.min(10,Math.round(height/reach/.9));
  if (count<=4) return arcs.map((arc,k)=>[HEIGHTS[k],arc]);
  return Array.from({length:count},(_,k)=>[(k+.62)/(count+.24),(k+style)%2 ? .3+.12*arcs[k%4] : .5+.42*arcs[k%4]]);
}
/**
 * One thread of a bundle at a time (s): its start and the curves that lead to its end. It starts and ends on the dots and stays inside the
 * gutter, or within `reach` of its dots. A slow wave runs down the bundle, a little earlier or later in each thread; without a time the thread rests.
 */
export function timelineThread({from,to,threads,style,reach=Infinity},index,ys,x,time) {
  const top = ys[from], height = ys[to]-top, spread = index/(threads-1)-.5, seed = index*2.39+to*4.1+from*1.3;
  const vary = k => Math.sin(seed*1.7+k*4.14), beat = time*(.79+.115*style+.05*vary(4))+style*2.1+spread*.85;
  const wave = k => time===undefined ? 0 : .113*Math.sin(beat-k*1.32)+.051*Math.sin(time*.61+seed-k*1.67);
  const wide = Math.min(x-5,reach), points = [[x,top]];
  turns(style,height,wide).forEach(([part,arc],k,all)=>{
    const small = 4/all.length;
    const out = arc+.11*vary(k)+.22*spread*Math.cos(2*k+style)+.065*Math.sin(seed+k)+wave(k);
    points.push([x-wide*Math.max(.16,Math.min(.96,out)),top+height*(part+small*(.062*vary(k+3)+spread*.054))]);
  });
  points.push([x,ys[to]]);
  const curves = [];
  for (let k = 0; k<points.length-1; k++) {
    const p = points[k], q = points[k+1], before = points[k-1]??p, after = points[k+2]??q, ease = .178+.027*vary(k);
    curves.push([k ? p[0]+(q[0]-before[0])*ease : x-wide*(.22+.12*vary(6)),p[1]+(q[1]-before[1])*ease,
      k===points.length-2 ? x-wide*(.2+.1*vary(5)) : q[0]-(after[0]-p[0])*ease,q[1]-(after[1]-p[1])*ease,q[0],q[1]]);
  }
  return {start:points[0],curves};
}
/** The point at `part` (0 to 1) of the way along a thread. */
function along({start,curves},part) {
  const at = Math.min(curves.length-.001,Math.max(0,part)*curves.length), index = Math.floor(at), t = at-index, u = 1-t;
  const [x0,y0] = index ? curves[index-1].slice(4) : start, [x1,y1,x2,y2,x3,y3] = curves[index];
  return [u**3*x0+3*u*u*t*x1+3*u*t*t*x2+t**3*x3,u**3*y0+3*u*u*t*y1+3*u*t*t*y2+t**3*y3];
}

/** Paints with one alpha per call, so a colour from the style sheet needs no parsing. */
function disc(pen, x, y, radius, colour, alpha) {
  pen.globalAlpha = alpha;pen.fillStyle = colour;pen.beginPath();pen.arc(x,y,radius,0,TAU);pen.fill();
}
const faded = (colour, share) => `color-mix(in srgb,${colour} ${share}%,transparent)`, clear = colour => faded(colour,0);
/** A light: strongest at its middle and gone at `radius`. `stops` are pairs of a place and a colour. */
function glow(pen, x, y, radius, stops) {
  const light = pen.createRadialGradient(x,y,0,x,y,radius);
  for (const [at,colour] of stops) light.addColorStop(at,colour);
  disc(pen,x,y,radius,light,1);
}
function ring(pen, x, y, radius, colour, alpha) {
  pen.globalAlpha = alpha;pen.strokeStyle = colour;pen.lineWidth = 1;pen.beginPath();pen.arc(x,y,radius,0,TAU);pen.stroke();
}
const WARM = '#fffbe9'; // the bright middle of a light

/** A count's bundle: thirteen threads that turn round each other, each at its own speed, and meet in a dot at the right. */
function paintCount(pen, {width,height,left,colour,seed,rest}, time) {
  const x = width*193/220, y = height/2, span = x-left, unit = height/60;
  const fade = pen.createLinearGradient(left,0,x,0);
  fade.addColorStop(0,clear(colour));fade.addColorStop(.45,colour);fade.addColorStop(1,colour);
  pen.strokeStyle = fade;pen.lineWidth = .85;
  for (let index = 0; index<13; index++) {
    const key = seed*31+index, own = chance(key+.3)*3+3, phase = index*.483+.14*chance(key)+(seed%2?-1:1)*(.44+.12*chance(key+.6))*time+.35*Math.sin(time*.37+own);
    const depth = Math.cos(phase), swing = 18+5*chance(key+.9), drift = 3*Math.sin(.27*time+seed*2);
    pen.globalAlpha = (.42+.21*depth)*(rest ? .45 : 1);
    pen.beginPath();
    pen.moveTo(left,y+unit*(10*depth+3*Math.sin(own+time*.44)));
    pen.bezierCurveTo(left+span*.383,y+unit*(swing*1.53*Math.sin(phase)+drift),
      left+span*.611,y+unit*(swing*.92*Math.sin(phase+1.35+.64*Math.sin(own+time*.24))+drift),x,y);
    pen.stroke();
  }
  if (rest) {disc(pen,x,y,3.2,colour,.6);return;}
  const size = Math.max(.8,unit);
  glow(pen,x,y,27*size,[[0,'#fff'],[.09,colour],[.21,faded(colour,53)],[.51,faded(colour,16)],[1,clear(colour)]]);
  ring(pen,x,y,8.7*size,colour,.48);
  disc(pen,x,y,4.4*size,colour,1);disc(pen,x,y,2.2*size,WARM,1);
}

/** The bundles between rows that belong together, from the light of one to the light of the other. Without a time they rest. */
function weave(pen, bundles, rows, ys, x, time) {
  for (const bundle of bundles) {
    const ink = pen.createLinearGradient(0,ys[bundle.from],0,ys[bundle.to]), start = rows[bundle.from].colour, end = rows[bundle.to].colour;
    ink.addColorStop(0,start);ink.addColorStop(.45,bundle.style?'#86bdf3':'#97d4cb');ink.addColorStop(1,end);
    for (let index = 0; index<bundle.threads; index++) {
      const thread = timelineThread(bundle,index,ys,x,time);
      const draw = (wide, alpha) => {
        pen.lineWidth = wide;pen.globalAlpha = alpha;
        pen.beginPath();pen.moveTo(...thread.start);
        for (const curve of thread.curves) pen.bezierCurveTo(...curve);
        pen.stroke();
      };
      pen.strokeStyle = ink;
      if (index===1||index===3) {draw(6.5,.045);draw(4,.07);} // a soft light along two threads of each bundle
      draw(.77+.19*Math.sin((index*2.39+bundle.to*4.1)*1.7+12.42),.39+.19*Math.cos(index*3));
      // A spark runs down one thread and then waits; it lies on the thread, so it moves with the wave.
      const part = (time/(12+bundle.from+bundle.to)+bundle.to*.37)%1/.62;
      if (index===2&&part<1) {
        const [sx,sy] = along(thread,part);
        glow(pen,sx,sy,7,[[0,faded(end,80)],[.35,faded(end,34)],[1,clear(end)]]);
        pen.strokeStyle = end;pen.lineWidth = 2.5;pen.lineCap = 'round';pen.globalAlpha = 1;
        pen.beginPath();pen.moveTo(...along(thread,part-.004));pen.lineTo(...along(thread,part+.004));pen.stroke();
      }
    }
  }
}

/** The gutter of the timeline: threads that enter from the left, the bundles, then a dot per event with a short thread to its row. */
function paintTimeline(pen, {width,x,rows,above}, time, still) {
  const ys = rows.map(row=>row.y+above), first = rows[0];
  const entry = pen.createLinearGradient(0,0,x,0);
  entry.addColorStop(0,clear(first.colour));entry.addColorStop(1,first.colour);
  pen.strokeStyle = entry;pen.lineWidth = .8;pen.globalAlpha = .6;
  for (let index = 0; index<5; index++) {
    pen.beginPath();pen.moveTo(0,above+index*1.4);
    pen.quadraticCurveTo(x*.8,above+index*1.5,x-4,ys[0]);pen.stroke();
  }
  weave(pen,timelineBundles(rows.length),rows,ys,x,still?undefined:time);
  rows.forEach(({colour},index)=>{
    const y = ys[index], line = pen.createLinearGradient(x,0,width,0);
    line.addColorStop(0,colour);line.addColorStop(1,faded(colour,8));
    pen.globalAlpha = 1;pen.strokeStyle = line;pen.lineWidth = 1.8;pen.beginPath();pen.moveTo(x,y);pen.lineTo(width,y);pen.stroke();
    glow(pen,x,y,Math.min(26,x),[[0,faded(colour,82)],[.4,faded(colour,27)],[1,clear(colour)]]);
    disc(pen,x,y,9.7,'#12131a',.44);
    ring(pen,x,y,9.7,colour,.55);
    disc(pen,x,y,6.2,colour,1);disc(pen,x-1.1,y-1.65,2.1,WARM,.98);
  });
}

/**
 * The gutter of a pipeline. Threads run only along steps that follow each other, as the plain line under them does; the first step of a
 * round, and a step that was not reached, has none. The marker with its sign lies above the light.
 */
function paintPipeline(pen, {width,x,rows,chains}, time, still) {
  for (const chain of chains) {
    const ys = chain.map(row=>row.y);
    weave(pen,pipelineBundles(ys),chain,ys,x,still?undefined:time);
  }
  for (const {y,colour,lit} of rows) {
    const line = pen.createLinearGradient(x,0,width,0);
    line.addColorStop(0,faded(colour,lit?100:45));line.addColorStop(1,faded(colour,8));
    pen.globalAlpha = 1;pen.strokeStyle = line;pen.lineWidth = lit?1.8:1;pen.beginPath();pen.moveTo(x,y);pen.lineTo(width,y);pen.stroke();
    if (lit) glow(pen,x,y,Math.min(30,x),[[0,faded(colour,82)],[.4,faded(colour,27)],[1,clear(colour)]]);
    disc(pen,x,y,14,'#12131a',lit?.44:1);
    ring(pen,x,y,14,colour,lit?.55:.22);
  }
}

const canvas = name => {
  const node = document.createElement('canvas');
  node.className = name;node.setAttribute('aria-hidden','true');
  return node;
};
const toneOf = node => getComputedStyle(node).getPropertyValue('--tone').trim();
const ABOVE = 12; // room over the first row and under the last one, so that no halo is cut off

/**
 * One loom per visit to Now, and one per open pipeline. A single timer moves every picture that is on the screen; it stops while the page is hidden, nothing is in
 * view or motion is reduced, and draws nothing while a sheet covers the page, unless it is `inSheet` itself. `dispose` lets go of everything.
 */
export function createLoom({inSheet=false}={}) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)'), ended = new AbortController(), pictures = new Map();
  let timer = 0, frameId = 0;
  const covered = () => !inSheet&&document.documentElement.classList.contains('sheet-open');
  const moves = picture => picture.seen&&!picture.shape?.rest&&!calm.matches;
  function paint(picture, time) {
    const {node,shape} = picture;
    if (!shape) return;
    const scale = Math.min(3,devicePixelRatio||1,8000/shape.height), wide = Math.round(shape.width*scale), high = Math.round(shape.height*scale);
    if (node.width!==wide||node.height!==high) {node.width = wide;node.height = high;}
    const pen = node.getContext('2d');
    if (!pen) return; // a phone that is out of canvas memory
    pen.setTransform(1,0,0,1,0,0);pen.clearRect(0,0,wide,high);pen.setTransform(scale,0,0,scale,0,0);
    // Decoration never stops the page from showing its data.
    try {picture.paint(pen,shape,time,calm.matches);} catch (error) {console.warn('The threads could not be drawn.',error);}
    pen.globalAlpha = 1;
  }
  const now = () => calm.matches ? STILL : STILL+performance.now()/1000;
  function frame() {
    frameId = 0;
    if (ended.signal.aborted||document.hidden) return;
    const moving = [...pictures.values()].filter(moves);
    if (!covered()) for (const picture of moving) paint(picture,now());
    if (moving.length) next(covered()?400:INTERVAL);
  }
  function next(wait = 0) {
    if (timer||frameId||ended.signal.aborted) return;
    timer = setTimeout(()=>{timer = 0;frameId = requestAnimationFrame(frame);},wait);
  }
  /** Measures a picture again and shows it at once, also when nothing moves. */
  function refresh(picture) {
    if (ended.signal.aborted||!picture.node.isConnected) return;
    picture.shape = picture.measure();
    paint(picture,picture.shape?.rest ? STILL : now());
    next();
  }
  const refreshAll = () => {for (const picture of pictures.values()) refresh(picture);};
  const sizes = new ResizeObserver(entries=>{
    for (const picture of new Set(entries.map(({target})=>[...pictures.values()].find(item=>item.watched.has(target))))) if (picture) refresh(picture);
  });
  const views = new IntersectionObserver(entries=>{
    for (const {target,isIntersecting} of entries) {const picture = pictures.get(target);if (picture) picture.seen = isIntersecting;}
    next();
  });
  calm.addEventListener('change',refreshAll,{signal:ended.signal});
  document.addEventListener('visibilitychange',()=>next(),{signal:ended.signal});
  function add(node, picture) {
    const entry = {node,seen:false,watched:new Set(),...picture};
    entry.watch = targets => {
      const wanted = new Set(targets);
      for (const target of entry.watched) if (!wanted.has(target)) sizes.unobserve(target);
      for (const target of wanted) if (!entry.watched.has(target)) sizes.observe(target);
      entry.watched = wanted;
    };
    pictures.set(node,entry);views.observe(node);
    return entry;
  }
  return {
    /** The threads of a count's card. They begin behind the number, however many digits it has. `update` says that the number changed. */
    count(card, seed) {
      const node = canvas('loom-count');
      card.append(node);
      const entry = add(node,{paint:paintCount,measure() {
        const box = node.getBoundingClientRect(), number = card.querySelector('strong');
        if (!box.width||!number) return;
        const range = document.createRange();
        range.selectNodeContents(number);
        return {width:box.width,height:box.height,left:Math.max(0,range.getBoundingClientRect().right+6-box.left),
          colour:toneOf(card),seed,rest:card.hasAttribute('data-empty')};
      }});
      entry.watch([card]);
      return {update() {refresh(entry);}};
    },
    /** The gutter beside a list of events. `update` says that the list changed; a row that wraps is noticed by itself. */
    timeline(list, items) {
      const node = canvas('loom-timeline');
      list.before(node);
      const entry = add(node,{paint:paintTimeline,measure() {
        const rows = items(), box = list.getBoundingClientRect();
        node.hidden = !rows.length;
        if (!rows.length||!box.width) return;
        const gutter = parseFloat(getComputedStyle(list).paddingLeft), width = gutter+5, height = box.height+2*ABOVE;
        node.style.width = width+'px';node.style.height = height+'px';node.style.top = -ABOVE+'px';
        return {width,height,above:ABOVE,x:gutter*.56,rows:rows.map(row=>{
          const {top,height} = row.getBoundingClientRect();
          return {y:top-box.top+height/2,colour:toneOf(row)};
        })};
      }});
      return {update() {entry.watch([list,...items()]);refresh(entry);}};
    },
    /** The gutter of a ticket's pipeline. The steps may still be outside the page: the first measure follows once they are in it. */
    pipeline(lanes, steps) {
      const node = canvas('loom-pipeline');
      lanes.prepend(node);
      const entry = add(node,{paint(...picture) {paintPipeline(...picture);lanes.classList.add('woven');},measure() {
        const box = lanes.getBoundingClientRect(), first = steps[0]?.querySelector('.desk-marker').getBoundingClientRect();
        if (!box.width||!first) return;
        const width = steps[0].querySelector('.desk-step-content').getBoundingClientRect().left-box.left, height = box.height+2*ABOVE;
        node.style.width = width+'px';node.style.height = height+'px';node.style.top = -ABOVE+'px';
        const rows = steps.map(step=>{
          const {top,height} = step.querySelector('.desk-marker').getBoundingClientRect();
          return {y:top-box.top+height/2+ABOVE,colour:toneOf(step),lit:step.dataset.marker!=='unreached',joined:step.classList.contains('connected')};
        }), chains = [];
        for (const row of rows) if (row.joined&&chains.length) chains.at(-1).push(row);else chains.push([row]);
        return {width,height,x:first.left+first.width/2-box.left,rows,chains};
      }});
      entry.watch([lanes,...steps]);
    },
    dispose() {
      ended.abort();sizes.disconnect();views.disconnect();pictures.clear();
      clearTimeout(timer);cancelAnimationFrame(frameId);
    },
  };
}
