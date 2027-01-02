// The shared map for Projects and goal sheets: draws what projectGraph and graphLayout in view.js describe. The threads and dots are
// one canvas; names, requests and lines are real buttons over it that move with the camera, so they read, focus and click as such.
import {attemptLabel,clock,dotReason,DOTS,graphLayout,linkCurves,repairLabel,stagesOf,twoLines} from '/view.js';

const NAMED = .74; // from this zoom on the tickets show their names, in full; further away they could not be read
const COLOURS = {needs:'--attention',repairing:'--attention',running:'--live',progress:'--waiting',wait:'--waiting',paused:'--waiting',
  next:'--dim',stopped:'--quiet',unknown:'--quiet',over:'--quiet',queued:'--dim',done:'--done',ink:'--bg',tag:'--surface-2',text:'--text',thread:'--thread',chosen:'--lilac'};
const clamp = (value, low, high) => Math.min(high,Math.max(low,value));
const rgba = (hex, alpha) => `rgba(${[1,3,5].map(at=>parseInt(hex.slice(at,at+2),16)).join(',')},${alpha})`;
const STAR = '#fffbee', CORE = '#10141e'; // the light on a thread and in a running ticket, and the dark inside of a ticket at work
const TURN = Math.PI*2;
const LOW = 720; // px: a graph that needs no more than this is shown in full, also where the screen has less room

/** One graph for the page's life: `update` shows a project's latest tickets and keeps the camera, the open card and the focus. */
export function projectGraphPanel({h,external,openSheet,attemptItems,enterFull,exitFull,foot,embedded=false}) {
  const canvas = h('canvas',{'aria-hidden':'true'}), stage = h('div',{class:'map-stage',tabindex:'0',role:'group'},canvas);
  const counts = h('div',{class:'map-counts',role:'group','aria-label':'Tickets by status'});
  const card = h('section',{class:'map-card',tabindex:'-1',hidden:true});
  const empty = h('p',{class:'map-empty muted',hidden:true},'This project has no tickets yet.');
  const note = h('p',{class:'map-note muted',role:'status',hidden:true}), title = h('strong',{class:'map-title'});
  const button = (text, attributes, click) => h('button',{type:'button',class:'secondary',onclick:click,...attributes},text);
  const scope = embedded ? 'Whole goal' : 'Whole project';
  // A dot and its word wrap together.
  const key = (kind,word=kind) => h('span',null,h('i',{class:kind}),word);
  const whole = button(scope,{class:'secondary map-whole'},()=>{open();if (narrow) arrange(!far); else goHome(layout.scale.all);});
  const root = h('section',{class:'project-graph','aria-label':embedded?'Goal graph':'Project graph'},
    h('div',{class:'map-bar'},title,counts,
      h('div',{class:'map-tools'},button('−',{class:'secondary map-zoom','aria-label':'Zoom out'},()=>zoom(1/1.3)),whole,
        button('+',{class:'secondary map-zoom','aria-label':'Zoom in'},()=>zoom(1.3)),
        embedded?null:button([h('span',null,'Full screen'),h('span',{'aria-hidden':'true'},'⤢')],{id:'graph-full','aria-label':'Full screen'},enterFull)),
      embedded?null:button('Exit',{id:'graph-exit',class:'primary'},exitFull)),note,
    h('div',{class:'map-space'},stage,
      h('div',{class:'map-key','aria-hidden':'true'},key('done'),h('i',{class:'thread'}),key('now'),h('i',{class:'thread later'}),key('next'),key('wait','waiting'),key('needs','needs you')),
      empty,card));

  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let graph, layout, project, shape, colours, font;
  let width = 0, height = 0, narrow = false, strip = 0, all = 0; // `all` is the height that shows the whole graph at reading size
  let windowed, leaving;         // the view before the full screen, and the one to bring back when it ends
  let upright, side;             // the view before the phone was turned on its side, and the one it had there; it returns unless the owner moved the map
  let far = false;               // an upright phone shows the whole project (Fit), in a layout of its own; else it reads at full width
  let camera, target;            // {x,y,s}: the point of the graph in the middle of the stage, and the zoom
  let back;                      // what the owner looked at before a card opened, until they move the map themselves
  let flown = 0, tapped = [0,0], aimed; // when a tap last opened a card or flew in, where it was, and where the camera was heading when a finger came down
  let chosen, list, only, hot;   // the open ticket, the open list, the status filter and the ticket under the pointer
  let lit;                       // the nodes that stay bright while something is chosen
  let covered = 0, cardText = ''; // how much of the stage's foot the open card hides, and what it says
  let placed = {};               // the camera the buttons were last placed for
  let moved = true, named = 0, names = 0, last = 0, drawn = 0, frameId = 0, busyUntil = 0;
  let pen = canvas.getContext('2d'), dot;                  // the canvas context, and how large dots are drawn: they shrink less than the graph

  // ---------- the open ticket or list ----------
  function open(next={}) {
    const key = chosen ?? list, inside = card.contains(document.activeElement);
    const opens = next.ticket || next.list, from = opens ? undefined : back;
    if (opens) {back ??= target && layout && {...anchor() ?? {opening:true},far};flown = performance.now();}
    ({ticket:chosen,list} = next);
    showCard();
    light();
    if (chosen) show(graph.byKey.get(chosen)); else {if (from && layout) {if (narrow) arrange(from.far,graph.byKey.get(key)?.block);target = from.opening ? opening() : found(from);}keep();}
    // From the keyboard the card takes the focus and gives it back.
    if (next.focus) card.focus({preventScroll:true});
    else if (inside && !chosen && !list) ((target?.s<NAMED&&graph.byKey.get(key)?.block?.element)||buttonOf(key)||stage).focus({preventScroll:true});
    wake();
  }
  const buttonOf = key => [...stage.querySelectorAll('button')].find(item=>item.dataset.node===key||item.dataset.list===key);
  const openTicket = node => openSheet({detail:node.entry.goal.id,ticket:node.request?undefined:node.entry.outcome.key});
  const toggle = (node, event) => chosen===node.key ? open() : open({ticket:node.key,focus:event?.detail===0});
  /** A tap on a request seen from afar flies in to it; one with a single ticket opens its card at once. Close by, a tap beside the tickets closes the card. */
  const enter = (block, event) => block.solo ? toggle(block.open[0],event) : target.s>=NAMED&&event.detail ? open() : dive(block);
  const toggleList = (key, event) => list===key ? open() : open({list:key,focus:event.detail===0});
  const listOf = key => graph.lines.find(line=>line.key===key) ??
    graph.blocks.filter(block=>block.key===key).map(block=>({...block,kind:'done',name:block.name,groups:[{key,solo:true,nodes:block.done}]}))[0];
  function showCard() {
    if (!graph) return;
    const node = graph.byKey.get(chosen), shown = listOf(list);
    if (chosen && !node) chosen = undefined;
    if (list && !shown) list = undefined;
    if (!chosen && !list) back = undefined;
    const body = node ? ticketCard(node) : shown ? listCard(shown) : undefined;
    const parts = body?.filter(Boolean) ?? [], text = parts.map(part=>part.outerHTML).join('');
    // The page updates every few seconds: an unchanged card keeps its place, its focus and what is unfolded.
    if (text!==cardText) {
      const same = card.dataset.for===(chosen??list), unfolded = same&&card.querySelector('details')?.open;
      const focus = card.contains(document.activeElement) ? document.activeElement.dataset.deskFocus ?? '' : undefined;
      cardText = text;card.dataset.for = chosen ?? list ?? '';
      card.hidden = !body;
      card.replaceChildren(...parts);
      card.setAttribute('aria-label',node?.name??shown?.name??'');
      if (unfolded) card.querySelector('details')?.setAttribute('open','');
      if (!same) card.scrollTop = 0;
      if (body && focus!==undefined) (same&&card.querySelector(`[data-desk-focus="${CSS.escape(focus)}"]`)||card).focus({preventScroll:true});
    }
    covered = body && narrow ? card.offsetHeight+24 : 0;
    for (const item of stage.querySelectorAll('.map-ticket')) item.setAttribute('aria-pressed',String(item.dataset.node===chosen));
    root.classList.toggle('opened',!!body);
  }
  const heading = (kind, word, name) => h('header',null,h('div',null,h('span',{class:'map-word '+kind},word),h('h3',null,name)),
    button('×',{class:'ghost map-close','aria-label':'Close','data-desk-focus':'card:close'},()=>open()));
  function ticketCard(node) {
    const {outcome,goal,runs,earlier=[]} = node.entry, text = dotReason(node);
    const repairs = repairLabel(outcome);
    const related = (name, nodes) => nodes.length ? h('div',{class:'map-related'},h('span',{class:'muted'},name),
      nodes.map(other=>button([h('i',{class:'map-dot '+other.kind}),other.name],{'data-related':other.key,'data-desk-focus':'card:'+other.key},()=>open({ticket:other.key})))) : null;
    return [heading(node.kind,node.word,node.name),
      node.active&&!node.request ? h('ol',{class:'map-steps '+node.kind},stagesOf(outcome).map((name,stage)=>h('li',{class:stage<node.stage?'done':stage===node.stage?'current':'',
        'aria-current':stage===node.stage?'step':undefined},name))) : null,
      text ? h('p',{class:'map-text'},text) : null,
      repairs ? h('p',{class:'muted'},'Repairs: '+repairs+'.') : null,
      runs>1 ? h('details',{class:'map-attempts'},h('summary',null,attemptLabel(runs)),
        h('ol',null,attemptItems(earlier))) : null,
      related(node.kind==='done'?'Waited for':'Waits for',node.before),related(node.kind==='done'?'Held up':'Holds up',node.after),
      h('div',{class:'map-actions'},goal?button(node.request?'Open full goal':'Open full ticket',{class:'primary','data-desk-focus':'card:open'},()=>openTicket(node)):null,
        outcome.ticket?.url?external('Open in the tracker',outcome.ticket.url):null)];
  }
  function listCard({kind,name,groups}) {
    const item = (node, ended) => {
      const waits = node.before.length ? 'after '+node.before.map(other=>other.label).join(', ') : '';
      // The list's heading says what most of its tickets are.
      const more = [node.word===DOTS[node.kind].word&&node.kind!=='stopped'?'':node.word,waits,ended&&clock(ended)].filter(Boolean).join(', ');
      // What the tracker says of a queued item: somebody else's work on it, and the first line of its description.
      const {summary,inProgressElsewhere} = node.kind==='queued' ? node.entry.outcome.ticket??{} : {};
      const content = [h('i',{class:'map-dot '+node.kind}),h('span',null,node.name,more?h('span',{class:'muted'},' · '+more):null,
        inProgressElsewhere?h('span',{class:'map-elsewhere'},' · In progress elsewhere'):null,
        summary?h('span',{class:'map-summary muted'},summary):null)];
      return h('li',null,node.entry.goal ? button(content,{class:'map-item','data-item':node.key,'data-desk-focus':'card:'+node.key},()=>openTicket(node))
        : h('a',{class:'map-item','data-item':node.key,href:node.entry.outcome.ticket.url,target:'_blank',rel:'noreferrer'},content));
    };
    // Requests of one ticket have no heading of their own: one after the other they are one list.
    const sections = [];
    for (const group of groups) {
      const items = group.nodes.map(node=>item(node,group.solo&&group.ended));
      if (group.solo && sections.at(-1)?.solo) sections.at(-1).items.push(...items);
      else sections.push({...group,items});
    }
    return [heading(kind,DOTS[kind].word,name),...sections.flatMap(group=>[
      group.solo?null:h('p',{class:'map-group'},group.name,group.ended?h('span',{class:'muted'},' · '+clock(group.ended)):null),
      h('ul',{class:'map-items'},group.items)])];
  }

  /** A count lights its tickets up; when some of them are out of sight, the whole project comes into view. */
  function filter(kind) {
    only = only===kind ? undefined : kind;
    for (const item of counts.children) item.setAttribute('aria-pressed',String(item.dataset.kind===only));
    open();
    const counted = ({nodes}) => nodes.some(node=>node.kind===only), [mx,my] = middle();
    const spots = [...graph.blocks.flatMap(({open})=>open).filter(node=>node.kind===only),...graph.lines.filter(counted).map(({x,y,height})=>({x:x+24,y:y+height/2})),
      ...graph.blocks.filter(({done})=>counted({nodes:done})).map(({startX,startY})=>({x:startX,y:startY}))];
    const hidden = ({x,y}) => Math.abs(x-target.x)*target.s>mx||Math.abs(y-target.y)*target.s>my;
    if (!spots.some(hidden)) return;
    goHome(overview());
    // A project longer than the screen shows the first of them.
    const first = spots.reduce((a,b)=>b.y<a.y?b:a);
    if (hidden(first)) {target = held({...target,y:first.y});settle();}
  }

  // ---------- the page's elements ----------
  const said = node => [node.name,node.word,node.entry.outcome.rounds&&node.active?'repair round '+node.entry.outcome.rounds:'',
    node.active&&node.stage?'step '+stagesOf(node.entry.outcome)[node.stage]:'',node.before.length?(node.kind==='done'?'waited for ':'waits for ')+node.before.map(other=>other.label).join(', '):'',
    node.after.length?(node.kind==='done'?'held up ':'holds up ')+node.after.map(other=>other.label).join(', '):'','from the goal '+node.block.name].filter(Boolean).join(', ');
  function build() {
    counts.replaceChildren(...graph.counts.map(({kind,word,count,hint})=>h('button',{type:'button',title:hint,'data-kind':kind,'data-desk-focus':'count:'+kind,
      'aria-pressed':String(only===kind),onclick:()=>filter(kind)},
      h('span',null,h('i',{class:'map-dot '+kind}),h('b',null,String(count))),' ',h('span',null,word))));
    // In reading order, which is also the order of Tab: a request, its delivered tickets, its open tickets; then the lines.
    stage.replaceChildren(canvas,...graph.blocks.flatMap(block=>[
      block.element = h('button',{type:'button',class:'map-request','data-request':block.key,'data-desk-focus':'request:'+block.key,
        'aria-label':block.name+(block.solo?'':', '+block.delivered+' of '+block.total+' tickets delivered'),
        onclick:event=>enter(block,event)},
        h('span',null,h('b',{title:block.name},block.name),block.solo?null:h('small',{class:block.delivered?'done':''},block.delivered+' of '+block.total))),
      // Up close its name opens the goal itself. In a goal's own sheet that is open already, and a goal of one ticket has its card.
      block.opener = embedded||block.solo ? undefined : h('button',{type:'button',class:'map-goal','data-goal':block.key,'data-desk-focus':'goal:'+block.key,
        title:block.name,'aria-label':'Open full goal: '+block.name,onclick:()=>openSheet({detail:block.key})}),
      block.start = block.done.length ? h('button',{type:'button',class:'map-start','data-list':block.key,'data-desk-focus':'start:'+block.key,
        title:'Delivered tickets of this goal','aria-label':block.done.length+' delivered of '+block.name,onclick:event=>toggleList(block.key,event)}) : undefined,
      ...block.open.map(node=>node.element = h('button',{type:'button',class:'map-ticket '+node.kind,'data-node':node.key,'data-desk-focus':'ticket:'+node.key,
        'aria-pressed':String(chosen===node.key),'aria-label':said(node),title:said(node),onclick:event=>toggle(node,event)},
        block.solo?null:h('span',{class:'map-name'},node.name),node.says?h('span',{class:'map-state'},node.word):null)),
    ].filter(Boolean)),...graph.lines.map(line=>line.element = h('button',{type:'button',class:'map-line','data-list':line.key,'data-desk-focus':'line:'+line.key,
      onclick:event=>toggleList(line.key,event)},h('span',null,h('b',null,line.name)))));
  }
  function update(next) {
    const {id,name} = next.project, fresh = project!==id;
    const key = JSON.stringify([id,next.graph.counts.map(item=>[item.kind,item.count]),next.graph.lines.map(line=>[line.key,line.nodes.map(node=>[node.key,node.name,node.word])]),
      next.graph.blocks.map(block=>[block.key,block.name,block.done.map(node=>[node.key,node.name,node.word]),block.open.map(node=>[node.key,node.name,node.kind,node.word,node.ready,node.stage,node.entry.outcome.rounds,node.before.map(other=>other.key)])])]);
    if (fresh) {
      project = id;chosen = list = only = hot = upright = side = undefined;far = false;
      stage.setAttribute('aria-label','Graph of '+name+'. Drag to move it; pinch, Ctrl+wheel or the zoom buttons to zoom. Tab reaches every goal and ticket.');
    }
    title.textContent = name;
    note.textContent = next.note??'';note.hidden = !next.note;
    // The zoom of the full screen stays there: leaving it brings back what the page showed before.
    const full = root.classList.contains('full');
    if (next.full&&!full) windowed = {hold:layout&&anchor(),far};
    else if (!next.full&&full) leaving = windowed;
    root.classList.toggle('full',next.full);
    empty.hidden = !!next.graph.nodes.length;
    root.classList.toggle('no-tickets',!empty.hidden);
    const changed = key!==shape;
    const hold = changed && !fresh ? anchor() : undefined;
    if (changed) {
      const before = graph?.byKey;
      graph = next.graph;shape = key;hot = undefined;
      for (const node of graph.nodes) node.bright = before?.get(node.key)?.bright??1;
      // A filter whose last ticket moved on ends with its count.
      if (!graph.counts.some(item=>item.kind===only)) only = undefined;
      build();
    } else for (const node of graph.nodes) node.entry = next.graph.byKey.get(node.key).entry;
    // Once the page holds the graph its size is known.
    queueMicrotask(()=>{
      if (!graph) return;
      const turned = place(changed,fresh,hold);
      showCard();light();
      if (turned && !changed && chosen) show(graph.byKey.get(chosen));
      wake();
    });
  }

  // ---------- size and camera ----------
  /** The room for its name above a request's tickets; it differs with the size of the screen. */
  const lead = block => block.open ? layout.lead : 0;
  /** What the owner looks at, to find it again after a new layout: the chosen ticket, else the request in the middle; nothing at the opening view. */
  function anchor() {
    if (!layout || !target) return;
    const start = opening();
    if (['x','y','s'].every(axis=>Math.abs(start[axis]-target[axis])<.01)) return;
    const node = graph.byKey.get(chosen), away = block => Math.hypot(...[['x','width'],['y','height']]
      .map(([axis,size])=>Math.max(block[axis]-target[axis],0,target[axis]-block[axis]-block[size])));
    const block = node?.block ?? [...graph.blocks,...graph.lines].reduce((best,item)=>!best||away(item)<away(best)?item:best,undefined);
    return block && {s:target.s,scale:['home','all'].find(name=>target.s===layout.scale[name]),node:node?.block&&{key:node.key,x:target.x-node.x,y:target.y-node.y},
      block:{key:block.key,x:(target.x-block.x)/block.width,y:(target.y-block.y-lead(block))/(block.height-lead(block))}};
  }
  const opening = () => held({x:narrow?0:layout.width/2,y:0,s:layout.scale.home});
  /** The camera that shows what `anchor` held, wherever that stands now. A zoom the owner did not choose follows the size of the screen and of the project. */
  function found(hold) {
    const s = hold.scale ? layout.scale[hold.scale] : hold.s, node = graph.byKey.get(hold.node?.key);
    const block = [...graph.blocks,...graph.lines].find(item=>item.key===hold.block.key);
    if (node?.block) return {s,x:node.x+hold.node.x*hold.s/s,y:node.y+hold.node.y*hold.s/s};
    if (block) return {s,x:block.x+hold.block.x*block.width,y:block.y+lead(block)+hold.block.y*(block.height-lead(block))};
    return {...target,s};
  }
  /** The line that explains the colours stands over the stage's foot, on a phone beside the round buttons. */
  const stripOf = slim => slim ? 62 : 28;
  const arranged = (tall, whole) => {
    font = getComputedStyle(root).fontFamily;
    pen.font = '550 13px '+font;
    return graphLayout(graph,{width:stage.clientWidth,height:tall,narrow:stage.clientWidth<620,whole},text=>pen.measureText(text).width);
  };
  /** How tall the panel has to be to show the whole graph at reading size. */
  function wanted() {
    if (!stage.clientWidth) return 0;
    const {height:tall,scale,margin} = arranged(4000,false);
    return Math.ceil(root.offsetHeight-stage.clientHeight+tall*Math.min(scale.home,.9)+2*margin+stripOf(stage.clientWidth<620));
  }
  /** Takes the rest of the screen and lays the graph out for it, when the size or the tickets changed. `hold` is the anchor from before the tickets changed. */
  function place(changed, fresh, hold) {
    if (!root.isConnected || !graph) return;
    if (changed || fresh || lettered || stage.clientWidth!==width) {
      if (!changed) hold = anchor();
      all = wanted();
    }
    // The style sheet holds the least and the most of both heights. A small project on a low screen reads in full, and the page scrolls over it; upright a phone scrolls the graph.
    if (embedded) root.style.height = all+'px';
    else root.style.height = root.classList.contains('full') ? '' : Math.max(all<=LOW&&stage.clientWidth>=620?all:0,Math.floor(innerHeight-(root.getBoundingClientRect().top+scrollY)-foot()))+'px';
    const w = stage.clientWidth, tall = stage.clientHeight, ratio = Math.min(3,devicePixelRatio||1);
    if (!w || !tall) {width = 0;layout = undefined;return;} // out of sight: laid out again once it has a size
    if (layout && !changed && !fresh && !lettered && w===width && tall===height && canvas.width===Math.round(w*ratio)) return;
    if (!changed) hold ??= anchor();
    let started = !fresh && target;
    const before = layout && narrow, rested = side && target && ['x','y','s'].every(axis=>side[axis]===target[axis]);
    lettered = false;
    if (leaving) {hold = leaving.hold;far = leaving.far;started &&= !!hold;leaving = undefined;}
    width = w;height = tall;narrow = width<620;
    if (before && !narrow) upright = far ? {} : {hold};
    else if (narrow && !before && upright && rested) hold = upright.hold;
    far &&= narrow;
    strip = stripOf(narrow);
    const style = getComputedStyle(root);
    colours = Object.fromEntries(Object.entries(COLOURS).map(([kind,name])=>[kind,style.getPropertyValue(name).trim()]));
    canvas.width = Math.round(width*ratio);canvas.height = Math.round(height*ratio);
    layout = arranged(height-strip,far);
    for (const node of graph.blocks.flatMap(block=>block.open)) {
      node.element.style.width = node.textWidth+'px';
      node.element.classList.toggle('beside',node.beside);
    }
    if (!started || !hold) goHome(layout.scale.home);
    else {target = found(hold);keep();}
    side = !narrow && (before || rested) ? {...target} : undefined;
    // What the owner looks at stays where it was, without a flight across the graph, and with its names.
    camera = {...target};
    names = named = target.s>=NAMED ? 1 : 0;
    if (pointers.size) begin();
    moved = true;
    return true;
  }
  /** Changes between the whole project and reading size. `block`, where given, stays where it is, so that a flight can start or end there. */
  function arrange(value, block) {
    if (far===value) return;
    const at = block && {s:camera.s,x:(block.x+block.width/2-camera.x)*camera.s,y:(block.y+block.height/2-camera.y)*camera.s};
    far = value;aimed = undefined;
    place(true,true);
    if (at && !still()) {
      camera = {s:at.s,x:block.x+block.width/2-at.x/at.s,y:block.y+block.height/2-at.y/at.s};
      names = at.s>=NAMED ? 1 : 0;
    }
  }
  const middle = () => [width/2,(height-strip)/2];
  const still = () => calm.matches;
  const settle = () => {if (still()) camera = {...target};wake();};
  /** The size that shows the most and still reads: an upright phone scrolls, everything else sees the whole. */
  const overview = () => narrow ? layout.scale.home : layout.scale.all;
  const goHome = s => {target = held({x:narrow?0:layout.width/2,y:0,s});settle();};
  const keep = () => {if (!target || !layout) return;target = held(target);settle();};
  /** The graph never leaves the stage, and what fits is centred. `soft` lets a finger pull a little past the edge. */
  function held({x,y,s}, soft=0) {
    const [mx,my] = middle(), {min,home} = layout.scale, margin = layout.margin;
    s = clamp(s,min*(soft?.85:1),Math.max(1.6,home*1.2)*(soft?1.1:1));
    const hold = (value, size, half, rest) => {
      const room = (half-margin)/s;
      if (size<=room*2) return soft ? rest+(value-rest)*.3 : rest;
      const low = room, high = size-room;
      return value<low ? low+(value-low)*soft : value>high ? high+(value-high)*soft : value;
    };
    // A small project stands near the top of the stage, where the eye starts; under an open card it may move up.
    const extra = covered/s, rest = Math.max(layout.height/2,(my-margin-(narrow?22:36))/s);
    return {s,x:hold(x,layout.width,mx,layout.width/2),y:extra?clamp(y,Math.min((my-margin)/s,rest),Math.max(rest,layout.height+extra-(my-margin)/s)):hold(y,layout.height,my,rest)};
  }
  function zoom(factor, px=middle()[0], py=middle()[1], soft=0) {
    const [mx,my] = middle(), {min,home} = layout.scale;
    const s = clamp(target.s*factor,min*(soft?.85:1),Math.max(1.6,home*1.2)*(soft?1.1:1));
    const x = (px-mx)/target.s+target.x, y = (py-my)/target.s+target.y;
    target = held({s,x:x-(px-mx)/s,y:y-(py-my)/s},soft);
    if (soft) camera = {...target};
    back = undefined;
    settle();
  }
  /** The least zoom to read a request's tickets at. On a small phone it is a little less, when the whole request then fits across. */
  const reading = block => {
    const wide = (width-2*layout.margin)/block.width;
    return narrow&&wide>=NAMED ? Math.min(.92,wide) : .92;
  };
  /** A request seen from afar flies in to the size where its tickets can be read. */
  function dive(block) {
    arrange(false,block);
    const {margin} = layout, [mx,my] = middle();
    const top = block.y+layout.lead, tall = block.height-layout.lead;
    const s = clamp(Math.min((width-2*margin)/block.width,(height-strip-2*margin)/tall),reading(block),narrow?1.15:1.3);
    const fits = tall*s<=(my-margin)*2, across = block.width*s<=mx*2-2*margin+1;
    chosen = list = undefined;flown = performance.now();
    showCard();light();
    target = held({s,x:across?block.x+block.width/2:block.x+(mx-margin)/s,y:fits?top+tall/2:top+(my-margin)/s});
    settle();
  }
  /** Brings a ticket into view, clear of its open card. */
  function show(node) {
    if (!node?.block || !layout) return keep();
    if (node.x===undefined) return; // the page puts the focus back before the new layout, which keeps the view itself
    arrange(false,node.block);
    const [mx,my] = middle(), s = Math.max(target.s,reading(node.block));
    let {x,y} = target.s<NAMED ? node : target;
    const px = mx+(node.x-x)*s, py = my+(node.y-y)*s;
    if (narrow) {
      const low = height-covered-(node.textHeight+22)*s;
      if (py>low) y += (py-low)/s;
      else if (py<30) y -= (30-py)/s;
      // Its whole request where that fits across, else at least the ticket.
      if (node.block.width*s<=mx*2-2*layout.margin+1) x = node.block.x+node.block.width/2;
      else x += px<50 ? (px-50)/s : px>width-60 ? (px-width+60)/s : 0;
    } else {
      // Its name stands under the dot, or to the right of it.
      pen.font = '550 13px '+font;
      const left = node.beside ? 36 : node.textWidth/2*s+10;
      const right = node.beside ? (Math.min(node.textWidth,pen.measureText(node.name).width+8)+24)*s+10 : left;
      const free = !card.hidden && py>height-card.offsetHeight-80 ? width-card.offsetWidth-20 : width;
      // A long name may stay partly under the card, which says it in full; the dot itself never leaves the stage.
      if (px>free-right) x += Math.min(px-free+right,Math.max(0,px-left))/s; else if (px<left) x += (px-left)/s;
      if (py<40) y += (py-40)/s; else if (py>height-90) y += (py-height+90)/s;
    }
    target = narrow ? held({s,x,y}) : {s,x,y};
    settle();
  }
  function light() {
    const node = graph.byKey.get(chosen) ?? hot;
    if (node) {
      lit = new Set([node]);
      for (const side of ['before','after']) {
        const seen = new Set([node]), follow = other => {if (!seen.has(other)) {seen.add(other);lit.add(other);other[side].forEach(follow);}};
        node[side].forEach(follow);
      }
    } else lit = only ? new Set(graph.nodes.filter(item=>item.kind===only)) : undefined;
  }

  // ---------- fingers, mouse and keys: drag moves, pinch and Ctrl+wheel zoom; a drag never counts as a tap ----------
  const pointers = new Map();
  let from, dragged = false, track = [];
  const at = event => {const box = stage.getBoundingClientRect();return [event.clientX-box.left,event.clientY-box.top];};
  const begin = () => {const [point] = pointers.values();from = point&&{point,x:target.x,y:target.y};};
  // Two fingers are always the graph's.
  stage.addEventListener('touchstart',event=>{if (event.touches.length>1) event.preventDefault();},{passive:false});
  stage.addEventListener('pointerdown',event=>{
    if (event.button || !target) return;
    pointers.set(event.pointerId,at(event));
    if (pointers.size===1) {dragged = false;track = [];aimed = target;target = {...camera};}
    begin();
  });
  stage.addEventListener('pointermove',event=>{
    const before = pointers.get(event.pointerId);
    if (!before) return;
    const point = at(event);
    pointers.set(event.pointerId,point);
    if (pointers.size===2) {
      const [,other] = [...pointers].find(([id])=>id!==event.pointerId);
      dragged = true;back = undefined;
      target.x -= (point[0]-before[0])/2/target.s;target.y -= (point[1]-before[1])/2/target.s;
      zoom(Math.hypot(point[0]-other[0],point[1]-other[1])/(Math.hypot(before[0]-other[0],before[1]-other[1])||1),(point[0]+other[0])/2,(point[1]+other[1])/2,.35);
      begin();
      return;
    }
    if (pointers.size>2 || !from) return;
    const dx = point[0]-from.point[0], dy = point[1]-from.point[1];
    if (!dragged) {
      if (Math.hypot(dx,dy)<7) return;
      dragged = true;back = undefined;
      // From here the drag is the graph's, also outside the stage.
      try {stage.setPointerCapture(event.pointerId);} catch {/* The pointer already left. */}
    }
    track = [...track.slice(-5),[event.timeStamp,...point]];
    target = held({s:target.s,x:from.x-dx/target.s,y:from.y-dy/target.s},.35);
    camera = {...target};
    wake();
  });
  const release = event => {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size) {begin();track = [];return;}
    const [first] = track, end = track.at(-1), time = end&&end[0]-first[0];
    if (event.type==='pointerup' && dragged && time>10 && event.timeStamp-end[0]<60 && !still()) {
      target.x -= (end[1]-first[1])/time*190/target.s;target.y -= (end[2]-first[2])/time*190/target.s;
    }
    keep();
  };
  for (const type of ['pointerup','pointercancel','pointerleave']) stage.addEventListener(type,event=>{
    if (type!=='pointerleave' || !stage.hasPointerCapture(event.pointerId)) release(event);
  });
  root.addEventListener('click',event=>{
    const onStage = stage.contains(event.target), spot = [event.clientX,event.clientY];
    const again = event.detail && (onStage||card.contains(event.target)) && performance.now()-flown<400 && Math.hypot(spot[0]-tapped[0],spot[1]-tapped[1])<30;
    tapped = spot;
    // The finger stopped the camera; a tap lets a zoom go on. The second tap of a double tap does no more than that, whatever came under it.
    if (event.detail && onStage && !dragged && aimed && aimed.s!==target.s) {target = aimed;settle();}
    aimed = undefined;
    if (again || dragged && event.detail && onStage) {event.stopPropagation();event.preventDefault();}
    else if (event.target===stage || event.target===canvas) open();
    dragged = false;
  },true);
  stage.addEventListener('wheel',event=>{
    if (!target) return;
    const unit = event.deltaMode===1 ? 18 : 1, before = {...target};
    if (event.ctrlKey || event.metaKey) zoom(Math.exp(-clamp(event.deltaY*unit,-60,60)*.006),...at(event));
    else {target = held({s:target.s,x:target.x+event.deltaX*unit/target.s,y:target.y+event.deltaY*unit/target.s});settle();}
    // A graph that has nowhere to go leaves the wheel to the page.
    if (event.ctrlKey || event.metaKey || before.x!==target.x || before.y!==target.y) {back = undefined;event.preventDefault();}
  },{passive:false});
  const point = node => {if (hot!==node) {hot = node;light();wake();}};
  const nodeOf = event => graph?.byKey.get(event.target.closest?.('.map-ticket')?.dataset.node);
  stage.addEventListener('pointerover',event=>{if (event.pointerType==='mouse') point(nodeOf(event));});
  stage.addEventListener('pointerleave',()=>point(undefined));
  let brought = false;
  stage.addEventListener('focusin',event=>{
    if (!event.target.matches(':focus-visible') || event.target===stage || !target) return;
    const node = nodeOf(event), box = event.target.dataset;
    brought = true;requestAnimationFrame(()=>{brought = false;}); // after this frame's scroll event
    point(node);
    if (node) return show(node);
    const place = graph.blocks.find(block=>block.key===(box.request??box.goal??box.list)) ?? graph.lines.find(line=>line.key===box.list);
    const [mx,my] = middle(), spot = box.list&&place.startX ? {x:place.startX,y:place.startY} : {x:place.x+Math.min(place.width/2,(mx-20)/target.s),y:place.y+20};
    const x = mx+(spot.x-target.x)*target.s, y = my+(spot.y-target.y)*target.s;
    if (x<20 || x>width-20 || y<20 || y>height-60) {target = held({...target,...spot});settle();}
  });
  stage.addEventListener('focusout',()=>point(undefined));
  // The browser itself scrolls the stage to a button out of sight, for a screen reader or Find in page. That moves the camera instead,
  // before a tap that follows at once, so that dots, threads and buttons stay together. What the keyboard focuses was brought into view above.
  const scrolled = () => {
    const {scrollLeft:x,scrollTop:y} = stage;
    if (!x && !y) return;
    stage.scrollTo(0,0);
    if (!target || brought) return;
    target = held({s:target.s,x:target.x+x/target.s,y:target.y+y/target.s});
    camera = {...target};
    settlePositions();wake();
  };
  stage.addEventListener('scroll',scrolled);
  for (const name of ['pointerdown','click']) stage.addEventListener(name,scrolled,true);
  // Esc closes the open card first, then what is under it. On the document, because Safari does not focus a clicked button.
  document.addEventListener('keydown',event=>{
    // Help, or a dialog, lies over the card and takes Esc first.
    if (event.key!=='Escape' || !root.isConnected || !(chosen||list) || sheetOpen() || document.querySelector('#help[open],dialog[open]')) return;
    event.preventDefault();event.stopPropagation();open();
  },true);
  stage.addEventListener('keydown',event=>{
    if (event.target!==stage || event.ctrlKey || event.metaKey || event.altKey) return;
    const step = {ArrowLeft:[-60,0],ArrowRight:[60,0],ArrowUp:[0,-60],ArrowDown:[0,60]}[event.key];
    if (step) {target = held({s:target.s,x:target.x+step[0]/target.s,y:target.y+step[1]/target.s});back = undefined;settle();}
    else if (event.key==='+'||event.key==='=') zoom(1.3);
    else if (event.key==='-') zoom(1/1.3);
    else if (event.key==='0') {if (narrow) arrange(true);goHome(layout.scale.all);}
    else return;
    event.preventDefault();
  });

  // ---------- one picture ----------
  function wake() {
    busyUntil = performance.now()+600;
    if (!frameId) {last = 0;frameId = requestAnimationFrame(frame);}
  }
  calm.addEventListener('change',()=>{moved = true;wake();});
  let measured = 0, settled = 0, lettered = false;
  const resized = () => {
    measured = 0;
    if (!graph) return;
    const turned = place();
    if (turned && !sheetOpen()) paint(still() ? 3 : last/1000,still(),0); // a new size empties the picture: drawn at once, it never shows empty
    showCard();
    if (turned && chosen) show(graph.byKey.get(chosen));
    wake();
  };
  // A turned phone reports several sizes while its header, its tabs and the browser's own bars settle. One picture's changes are measured once,
  // and once more when they have stopped (#1234).
  const resize = () => {
    const next = () => {if (!measured) measured = requestAnimationFrame(resized);};
    next();
    clearTimeout(settled);settled = setTimeout(next,260);
  };
  const sizes = new ResizeObserver(resize);
  sizes.observe(stage);
  for (const part of document.querySelectorAll('.top')) sizes.observe(part);
  addEventListener('resize',resize);
  addEventListener('orientationchange',resize);
  // Names measured before the page's own font was there are measured again.
  document.fonts.addEventListener('loadingdone',()=>{lettered = true;resize();});
  window.visualViewport?.addEventListener('resize',resize);
  const sheetOpen = () => !embedded && document.documentElement.classList.contains('sheet-open');
  function frame(time) {
    frameId = 0;
    if (!root.isConnected || !layout || !camera) return; // `update` starts it again
    if (sheetOpen()) {setTimeout(()=>{if (!frameId) frameId = requestAnimationFrame(frame);},400);return;}
    const calmed = still(), moving = performance.now()<busyUntil;
    // Threads that only breathe need half the pictures; a hand on the graph gets all of them.
    if (calmed || moving || time-drawn>30) {
      const steps = last ? Math.min(50,time-last)/16.7 : 1;
      last = drawn = time;
      paint(calmed ? 3 : time/1000,calmed,calmed ? 1 : 1-.83**steps);
    }
    // Nothing breathes in a finished project, so its picture rests.
    if (!calmed && (moving || graph.blocks.length)) frameId = requestAnimationFrame(frame);
  }
  const sx = x => width/2+(x-camera.x)*camera.s, sy = y => (height-strip)/2+(y-camera.y)*camera.s;
  function paint(time, calmed, ease) {
    const away = Math.abs(target.s-camera.s)*400+Math.abs(target.x-camera.x)+Math.abs(target.y-camera.y);
    if (away>.05) {
      for (const key of ['x','y','s']) camera[key] += (target[key]-camera[key])*ease;
      if (away>1) busyUntil = performance.now()+200;
    }
    dot = clamp(camera.s,.4,2)**.62;
    // Names fade in or out on the way; at rest they are there or they are not. Fingers that tremble at the limit do not make them flicker.
    if (pointers.size<2 || Math.abs(target.s-NAMED)>.03) named = target.s>=NAMED ? 1 : 0;
    if (names!==named) {
      names = Math.abs(named-names)<.02 ? named : names+(named-names)*ease;
      moved = true;busyUntil = performance.now()+200;
    }
    for (const node of graph.nodes) {
      const wanted = !lit||lit.has(node) ? 1 : .16, before = node.bright;
      node.bright += (wanted-before)*(calmed?1:ease*.8);
      if (Math.abs(node.bright-before)>.002) moved = true;
    }
    const ratio = canvas.width/width;
    pen.setTransform(ratio,0,0,ratio,0,0);
    pen.clearRect(0,0,width,height);
    pen.lineCap = 'round';pen.lineJoin = 'round';
    draw(time,calmed);
    // The buttons go wherever the picture was drawn, also when a finger put the camera there at once.
    if (moved || ['x','y','s'].some(axis=>camera[axis]!==placed[axis])) settlePositions();
  }
  /** A request's frame, top and height: the room its name needs from afar becomes a gap above the frame up close. */
  const frameOf = block => [block.y+layout.lead*names,block.height-layout.lead*names];
  /** How tall a request's frame is; a flat one has room for one line of its name. */
  const tallOf = block => frameOf(block)[1];
  /** Moves the buttons with the graph. */
  function settlePositions() {
    const {s} = camera, near = names>.5;
    placed = {...camera};moved = false;
    stage.classList.toggle('near',near);
    // A graph that has nowhere to go up or down leaves the finger to the page.
    stage.style.touchAction = layout.height*s<=height-strip-2*layout.margin+1 ? 'pan-y' : 'none';
    const bright = nodes => Math.max(...nodes.map(node=>node.bright));
    for (const block of graph.blocks) {
      const size = clamp(s,tallOf(block)*s<76?.8:.9,1.25), two = twoLines(block.width*s,narrow)&&tallOf(block)*s>76, pad = (two?narrow?11:9:14)*Math.max(s,.8), text = block.element.firstChild, [y,tall] = frameOf(block);
      Object.assign(block.element.style,{transform:`translate(${sx(block.x)}px,${sy(y)}px)`,width:block.width*s+'px',height:tall*s+'px'});
      block.element.classList.toggle('two-lines',two);
      Object.assign(text.style,{transform:`translate(${pad}px,${9*s+(s<.8?1:0)}px) scale(${size})`,width:(block.width*s-2*pad)/size+'px',opacity:clamp(bright(block.nodes)*1.2,.3,1)});
      // The bar of the name, as high as a finger needs; the green start and the tickets lie over it.
      if (block.opener) Object.assign(block.opener.style,{transform:block.element.style.transform,width:block.element.style.width,height:Math.max(44,9*s+(two?34:20)*size+4)+'px'});
      if (block.start) block.start.style.transform = `translate(${sx(block.startX)-22}px,${sy(block.startY)-22}px)`;
    }
    for (const line of graph.lines) {
      const size = clamp(s,.9,1.25), pad = 46*Math.max(s,.7), text = line.element.firstChild;
      Object.assign(line.element.style,{transform:`translate(${sx(line.x)}px,${sy(line.y)}px)`,width:line.width*s+'px',height:Math.max(24,line.height*s)+'px'});
      Object.assign(text.style,{transform:`translate(${pad}px,${line.height*s/2-10*size}px) scale(${size})`,width:(line.width*s-pad-30*s)/size+'px',opacity:clamp(bright(line.nodes)*1.2,.3,1)});
    }
    for (const node of graph.blocks.flatMap(block=>block.open)) {
      // The button covers the dot and its name, so both answer a tap.
      const x = node.beside ? node.x+node.radius+8 : node.x-node.textWidth/2, y = node.beside ? node.y-node.textHeight/2 : node.y+node.radius+8;
      Object.assign(node.element.style,{transform:`translate(${sx(x)}px,${sy(y)}px) scale(${s})`,opacity:names*(node.bright<.9?node.bright*.9:1)});
    }
    // Upright, the button goes both ways and says where.
    const text = narrow ? far ? 'Width' : 'Fit' : scope;
    if (whole.textContent!==text) {whole.textContent = text;whole.setAttribute('aria-label',text==='Width'?'Width: back to reading size':text==='Fit'?'Fit: the '+scope.toLowerCase():text);}
  }

  // ---------- brushes ----------
  const glows = new Map();
  function glow(x, y, radius, colour, alpha) {
    if (alpha<=.004) return;
    let sprite = glows.get(colour);
    if (!sprite) {
      glows.set(colour,sprite = document.createElement('canvas'));
      sprite.width = sprite.height = 128;
      const brush = sprite.getContext('2d'), fill = brush.createRadialGradient(64,64,0,64,64,64);
      for (const [stop,strength] of [[0,1],[.21,.53],[.51,.16],[1,0]]) fill.addColorStop(stop,rgba(colour,strength));
      brush.fillStyle = fill;brush.fillRect(0,0,128,128);
    }
    pen.globalAlpha = Math.min(1,alpha);pen.globalCompositeOperation = 'lighter';
    pen.drawImage(sprite,x-radius,y-radius,radius*2,radius*2);
    pen.globalAlpha = 1;pen.globalCompositeOperation = 'source-over';
  }
  function disc(x, y, radius, colour, alpha=1) {
    pen.globalAlpha = alpha;pen.fillStyle = colour;
    pen.beginPath();pen.arc(x,y,radius,0,TURN);pen.fill();
    pen.globalAlpha = 1;
  }
  function halo(x, y, radius, colour, alpha) {
    pen.globalAlpha = alpha;pen.strokeStyle = colour;pen.lineWidth = 1;
    pen.beginPath();pen.arc(x,y,radius,0,TURN);pen.stroke();
    pen.globalAlpha = 1;
  }
  /** Where a share of the way along joined curves lies on the screen. */
  function pointOn(curves, share) {
    const part = share*curves.length, at = Math.min(curves.length-1,Math.floor(part)), u = part-at, v = 1-u, curve = curves[at];
    return [0,1].map(axis=>v*v*v*curve[axis]+3*v*v*u*curve[axis+2]+3*v*u*u*curve[axis+4]+u*u*u*curve[axis+6]);
  }
  function strand(points, colour, thick, alpha) {
    pen.globalAlpha = Math.min(1,alpha);pen.strokeStyle = colour;pen.lineWidth = thick;
    pen.beginPath();
    for (const [x,y] of points) pen.lineTo(x,y);
    pen.stroke();pen.globalAlpha = 1;
  }
  /** Four fine strands that leave together, wave apart and meet again, and one light that travels along them (#1266). `curves` are screen coordinates. */
  function silk(curves, first, end, {wide,seed,time,alpha}) {
    if (!curves.some(([ax,ay,,,,,bx,by])=>Math.max(ax,bx)>-60&&Math.min(ax,bx)<width+60&&Math.max(ay,by)>-60&&Math.min(ay,by)<height+60)) return;
    const [ax,ay] = curves[0], [bx,by] = curves.at(-1).slice(6), across = bx-ax, down = by-ay, length = Math.hypot(across,down)||1;
    // From afar a big project has many short threads: they need fewer points, and no soft light under them. A link past other columns is joined from many curves: each stays round.
    const steps = Math.max(clamp(Math.round(length/6),12,36),curves.length*14), middle = Array.from({length:steps+1},(_,step)=>pointOn(curves,step/steps));
    const spread = Math.min(length*.19,wide*.55), inspected = lit&&alpha>.6;
    const colour = pen.createLinearGradient(ax,ay,bx+.01,by);
    colour.addColorStop(0,first);colour.addColorStop(.5,end);colour.addColorStop(1,end);
    for (let index = 0; index<4; index++) {
      const lane = index/3*2-1, phase = seed*3.17+index*2.4, inner = index===1||index===2;
      const points = middle.map(([x,y],step)=>{
        const share = step/steps, off = (lane*.46+.26*Math.sin(share*7+phase+time*.38))*spread*Math.sin(Math.PI*share);
        return [x-down/length*off,y+across/length*off];
      });
      if (inner&&(inspected||length>80)) strand(points,colour,7,alpha*(inspected?.14:.05));
      strand(points,colour,1.15,alpha*(inspected?.98:.55));
      if (index===1) starlight(points,(time*(.065+.031*(1+Math.sin(seed+1)))+seed*.87+.391)%1,end,alpha,Math.min(18,length*.25));
    }
  }
  /** The light: it fades in as it leaves, draws a short tail behind it and fades out before it arrives. */
  function starlight(points, share, colour, alpha, reach) {
    const way = share*(points.length-1), at = Math.floor(way), strength = alpha*Math.sin(Math.PI*share);
    const [x,y] = [0,1].map(axis=>points[at][axis]+(points[at+1][axis]-points[at][axis])*(way-at));
    const tail = Math.min(8,Math.round(points.length/4.6));
    for (let back = 1; back<=Math.min(tail,at); back++) strand([points[at-back],points[at-back+1]],colour,1.85,strength*(1-back/(tail+1)));
    glow(x,y,reach,colour,strength*.75);glow(x,y,5,colour,strength);disc(x,y,1.75,STAR,strength);
  }
  /** From a request's start to a ticket: steep at first, so it passes beside the names above and below. */
  function branch(ax, ay, bx, by) {
    const steep = Math.min(1,Math.abs(by-ay)/(60*camera.s)), across = bx-ax;
    return [ax,ay,ax+across*(.42-.36*steep),ay+(by-ay)*steep*.9,ax+across*(.58-.3*steep),by,bx,by];
  }
  function tick(x, y, radius, alpha) {
    glow(x,y,radius*2.8,colours.done,alpha*.34);
    disc(x,y,radius,colours.done,alpha);
    pen.globalAlpha = alpha;pen.strokeStyle = colours.ink;pen.lineWidth = Math.max(1.5,radius*.27);
    pen.beginPath();pen.moveTo(x-radius*.42,y+radius*.04);pen.lineTo(x-radius*.1,y+radius*.36);pen.lineTo(x+radius*.45,y-radius*.32);pen.stroke();
    pen.globalAlpha = 1;
  }
  const seedOf = node => node.seed ??= [...node.key].reduce((sum,letter)=>(sum*31+letter.charCodeAt(0))%628,7)/100;
  const threadColour = node => node.active||node.kind==='done' ? colours[node.kind] : colours.thread;
  const inView = (x, y) => x>-60&&x<width+60&&y>-60&&y<height+60;

  function draw(time, calmed) {
    const {s} = camera, wide = 18*Math.max(s,.55), startSize = 9*Math.max(dot,.72);
    const bright = nodes => Math.max(...nodes.map(node=>node.bright));
    for (const item of [...graph.blocks,...graph.lines]) {
      pen.globalAlpha = .4+bright(item.nodes)*.6;
      pen.fillStyle = item.open ? 'rgba(148,157,194,.024)' : 'rgba(255,255,255,.032)';
      const [y,tall] = item.open ? frameOf(item) : [item.y,item.height];
      pen.beginPath();pen.roundRect(sx(item.x),sy(y),item.width*s,tall*s,14*Math.max(s,.7));pen.fill();
      if (item.open) opens(sx(item.x+item.width)-15,sy(y+tall)-15,1-names);
      pen.globalAlpha = 1;
    }
    for (const line of graph.lines) {
      const x = sx(line.x+24), y = sy(line.y+line.height/2), alpha = Math.max(.3,bright(line.nodes)), end = sx(line.x+line.width)-20*Math.max(s,.8);
      if (line.kind==='done') tick(x,y,startSize,alpha);
      else {
        pen.globalAlpha = alpha;pen.strokeStyle = colours[line.kind];pen.lineWidth = 1.8;
        pen.beginPath();
        if (['queued','unknown'].includes(line.kind)) pen.arc(x,y,startSize*.8,0,TURN); else pen.roundRect(x-startSize*.7,y-startSize*.7,startSize*1.4,startSize*1.4,3);
        pen.stroke();
      }
      opens(end,y,alpha);
      pen.globalAlpha = 1;
    }
    // Every thread runs from a request's start to a ticket, or from a ticket to one that waits for it: none starts or ends in the open.
    for (const block of graph.blocks) {
      const x = sx(block.startX), y = sy(block.startY), alpha = Math.max(.3,bright(block.done.length?block.done:block.open));
      for (const node of block.open) if (!node.depth) silk([branch(x,y,sx(node.x),sy(node.y))],colours.done,threadColour(node),
        {wide,seed:seedOf(node),time,alpha:node.bright});
      if (block.done.length) tick(x,y,startSize,alpha);
      else {glow(x,y,startSize*2.2,colours.done,alpha*.3);halo(x,y,startSize*1.1,colours.done,alpha*.48);disc(x,y,startSize*.55,colours.done,alpha);disc(x,y,startSize*.26,'#fffbe9',alpha);} // planned, nothing delivered yet
    }
    const heads = [];
    for (const link of layout.links) {
      const {from:source,to} = link, colour = threadColour(source), alpha = Math.min(source.bright,to.bright)*(link.far&&!lit?.5:1);
      const curves = linkCurves(link).map(curve=>curve.map((value,index)=>index%2?sy(value):sx(value))), end = curves.at(-1), tip = sx(to.x)-to.radius*dot-3;
      end[4] = Math.min(end[4],tip-12*s);end[6] = tip-5*dot;
      silk(curves,colour,colour,{wide:wide*.8,seed:seedOf(source)+seedOf(to),time,alpha});
      heads.push([tip,sy(to.y),colour===colours.thread?colours.next:colour,alpha]);
    }
    for (const [x,y,colour,alpha] of heads) {
      const size = Math.max(dot,.7);
      pen.globalAlpha = alpha;pen.fillStyle = colour;
      pen.beginPath();pen.moveTo(x,y);pen.lineTo(x-9*size,y-5*size);pen.lineTo(x-9*size,y+5*size);pen.fill();
      pen.globalAlpha = 1;
    }
    for (const node of graph.blocks.flatMap(block=>block.open)) if (inView(sx(node.x),sy(node.y))) ticket(node,time,calmed);
    if (names<.98) for (const node of graph.blocks.flatMap(block=>block.open)) tag(node,1-names);
  }
  /** The sign that a tap opens something: a line, or a request seen from afar. */
  function opens(x, y, alpha) {
    pen.globalAlpha = alpha;pen.strokeStyle = colours.next;pen.lineWidth = 1.8;
    pen.beginPath();pen.moveTo(x-2.7,y-4.5);pen.lineTo(x+1.8,y);pen.lineTo(x-2.7,y+4.5);pen.stroke();
  }
  /** From afar only a ticket that needs the owner, or those of the chosen status, carry a tag. */
  function tag(node, alpha) {
    const needs = node.kind==='needs'&&!node.block.solo; // the frame of a single ticket says it
    if (!needs && !(only && lit?.has(node)) || node.bright<.5 || camera.s<.4) return;
    const short = node.label.length>12 ? node.label.slice(0,11)+'…' : node.label, text = needs ? node.word : short, x = sx(node.x), y = sy(node.y)+node.radius*dot+17;
    pen.font = '700 11.5px '+font;
    const size = pen.measureText(text).width+14;
    // Where it would cover another ticket's dot, the ball's own sign has to do.
    const covers = other => Math.abs(sx(other.x)-x)<size/2+other.radius*dot && Math.abs(sy(other.y)-y)<9+other.radius*dot;
    if (node.block.open.some(other=>other!==node&&covers(other))) return;
    pen.globalAlpha = alpha;pen.fillStyle = needs ? colours[node.kind] : colours.tag;
    pen.beginPath();pen.roundRect(x-size/2,y-9,size,18,9);pen.fill();
    pen.fillStyle = needs ? colours.ink : colours.text;pen.textAlign = 'center';pen.textBaseline = 'middle';
    pen.fillText(text,x,y+.5);
    pen.globalAlpha = 1;
  }
  function ticket(node, time, calmed) {
    const colour = colours[node.kind], radius = node.radius*dot, x = sx(node.x), y = sy(node.y), alpha = node.bright;
    const breath = calmed ? .5 : .5+.5*Math.sin(time*(node.kind==='needs'?3:1.9)+seedOf(node));
    if (node.active) {
      glow(x,y,radius*(4.4+breath),colour,alpha*(.4+breath*.2));
      disc(x,y,radius,CORE,alpha);
      pen.globalAlpha = alpha;pen.strokeStyle = colour;pen.lineWidth = 1.45;
      pen.beginPath();pen.arc(x,y,radius,0,TURN);pen.stroke();
      if (!['needs','wait','paused'].includes(node.kind)) {glow(x,y,12*dot,colour,alpha);disc(x,y,2.6*dot,STAR,alpha);} // those carry a sign
      if (!node.request) ring(node,x,y,radius,colour,{time,calmed,breath,alpha});
      sign(node,x,y,radius,{time,calmed,alpha,colour});
    } else if (node.kind==='done') tick(x,y,radius,alpha);
    else {
      pen.globalAlpha = alpha;pen.fillStyle = colours.ink;pen.strokeStyle = lit?.has(node) ? colours.text : colours.next;pen.lineWidth = 1.8;
      if (node.ready) pen.setLineDash([3,3]); // waits for a free place only
      pen.beginPath();
      if (node.kind==='stopped') pen.roundRect(x-radius*.9,y-radius*.9,radius*1.8,radius*1.8,2.5); else pen.arc(x,y,radius,0,TURN);
      pen.fill();pen.stroke();pen.setLineDash([]);
    }
    if (node.key===chosen) {
      pen.globalAlpha = alpha;pen.strokeStyle = colours.chosen;pen.lineWidth = 2;
      pen.beginPath();pen.arc(x,y,radius+(node.active?15:6)*dot,0,TURN);pen.stroke();
    }
    pen.globalAlpha = 1;
  }
  /** The ring grows longer and thicker with every step and closes at Merged: green for passed steps, the status colour for the current one. */
  function ring(node, x, y, radius, colour, {time,calmed,breath,alpha}) {
    const inner = radius+3.5*dot, size = Math.max(dot,.75), thick = share => (1.4+6.4*share)*size, angle = share => share*TURN-Math.PI/2;
    const band = (start, end, fill) => {
      const points = Array.from({length:13},(_,index)=>start+(end-start)*index/12);
      pen.fillStyle = fill;pen.beginPath();
      for (const share of points) pen.lineTo(x+Math.cos(angle(share))*(inner+thick(share)),y+Math.sin(angle(share))*(inner+thick(share)));
      for (const share of points.reverse()) pen.lineTo(x+Math.cos(angle(share))*inner,y+Math.sin(angle(share))*inner);
      pen.fill();
    };
    const passed = Math.max(0,node.stage-1)/4, tip = node.stage/4;
    pen.globalAlpha = alpha;pen.strokeStyle = 'rgba(163,168,179,.26)';pen.lineWidth = 1.2*size;
    pen.beginPath();pen.arc(x,y,inner+.8*size,0,TURN);pen.stroke();
    if (passed) band(0,passed,colours.done);
    if (tip) {
      const hue = rgba(colour,calmed?1:.7+.3*breath), end = thick(tip)/2;
      band(passed,tip,hue);
      pen.beginPath();pen.arc(x+Math.cos(angle(tip))*(inner+end),y+Math.sin(angle(tip))*(inner+end),end,0,TURN);pen.fill();
      if (!calmed && ['running','repairing'].includes(node.kind)) {
        const share = (time*.3+seedOf(node))%1, along = tip*share, out = inner+thick(along)/2;
        disc(x+Math.cos(angle(along))*out,y+Math.sin(angle(along))*out,1.9*size,'#fff',alpha*Math.sin(share*Math.PI));
      }
    }
  }
  /** What reads without colour: "!" for the owner, two bars for a wait or a pause. */
  function sign(node, x, y, radius, {time,calmed,alpha,colour}) {
    pen.globalAlpha = alpha;
    if (node.kind==='needs') {
      if (!calmed) {
        const share = (time*.5+seedOf(node))%1;
        pen.strokeStyle = rgba(colour,(1-share)*.5);pen.lineWidth = 1.5;
        pen.beginPath();pen.arc(x,y,radius+12*dot+share*16*dot,0,TURN);pen.stroke();
      }
      pen.fillStyle = colour;pen.font = `800 ${Math.round(17*dot)}px ${font}`;pen.textAlign = 'center';pen.textBaseline = 'middle';
      pen.fillText('!',x,y+1);
    } else if (node.kind==='wait'||node.kind==='paused') {
      const unit = radius*.22;
      pen.fillStyle = colour;
      pen.fillRect(x-unit*1.7,y-unit*2,unit*1.2,unit*4);pen.fillRect(x+unit*.5,y-unit*2,unit*1.2,unit*4);
    }
    pen.globalAlpha = 1;
  }

  /** Marks the ticket whose sheet is open, also when a link opened it. */
  function select(goal, ticket) {
    if (goal) queueMicrotask(()=>{ // after an update that is still taking its size
      const node = layout && graph.nodes.find(({block,request,entry})=>block&&entry.goal.id===goal&&(request?!ticket:entry.outcome.key===ticket));
      if (node && node.key!==chosen) open({ticket:node.key});
    });
  }
  /** Forgets everything, for a signed-out page. */
  function clear() {
    graph = layout = project = shape = target = camera = chosen = list = only = hot = lit = undefined;
    cardText = '';card.hidden = true;
    stage.replaceChildren(canvas);counts.replaceChildren();card.replaceChildren();
  }
  return {root,update,select,clear};
}
