// The same area map serves every lens. Repository text always enters the DOM as text.
const $=s=>document.querySelector(s);
const el=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
const button=(title,run)=>{const b=el('button',title);b.onclick=run;return b;};
// A mark is an outline, a filled shape or both.
const symbols={
  Invariant:['','M12 2.5 21.5 12 12 21.5 2.5 12Z'],
  Decision:['M12 3.5 20.5 12 12 20.5 3.5 12Z'],
  Component:['M3.5 3.5H20.5V20.5H3.5Z','M7 7H17V17H7Z'],
  Journey:['M2.5 14.5Q5 9 8 12T13.5 12H21 M17 8L21.5 12 17 16'],
  Check:['M4.5 13L9.5 18 20 6.5'],
  Proof:['M4 3L12 21 20 3M7 10H17'],
  Term:['M4 6V4H20V6 M12 4V20 M9 20H15'],
  Instruction:['M5 21V3H20L16 8 20 13H5'],
  Procedure:['M4 5H6 M4 12H6 M4 19H6 M10 5H20 M10 12H20 M10 19H20'],
  Area:['M3 5H10L12 8H21V20H3Z'],
  Project:['M2.5 12 12 3.5 21.5 12 M5.5 10V20.5H18.5V10'],
  Document:['M5 2H15L20 7V22H5Z M9 11H16 M9 16H16'],
};
// Every kind has a colour of its own. What only holds the others together stays grey.
const inks={Invariant:'#edb68c',Decision:'#b9a6e1',Component:'#5bc4be',Check:'#8ccf7e',Proof:'#62a7ff',Journey:'#e6cf6a',Term:'#dd9aa8'};
const ink=type=>inks[type]??'#aab1c0';
const typeName=n=>n.type==='Proof'?'Lean proof':n.property?'Property test':n.type;
function icon(type){
  const box=el('i','');
  box.style.color=ink(type);
  if(type==='Proof')box.className='proof';
  const [outline,fill]=symbols[type]??symbols.Document;
  const mark=svg(box,'svg',{viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':type==='Check'?3.4:2,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true});
  if(outline)svg(mark,'path',{d:outline});
  if(fill)svg(mark,'path',{d:fill,fill:'currentColor',stroke:'none'});
  return box;
}
function svg(parent,tag,attrs){
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
  parent.append(node);
  return node;
}
function explore({nodes,edges,findings,commit,target,base,plannedPaths,changedPaths,evidence={}}){
  const index=new Map(nodes.map(n=>[n.id,n]));
  const map=$('#map'),scroll=$('#scroll'),reader=$('aside');
  const links=edges.filter(e=>!['owns','contains'].includes(e.kind));
  const adjacency=new Map(nodes.map(n=>[n.id,[]]));
  for(const edge of edges){
    adjacency.get(edge.from)?.push(edge);
    if(edge.to!==edge.from)adjacency.get(edge.to)?.push(edge);
  }
  const neighbors=id=>adjacency.get(id)??[];
  const related=(e,id)=>index.get(e.from===id?e.to:e.from);
  // A Lean check and its proof share one entry. Files are the places where the rest is written, so they show on request.
  const proofNames=new Set(nodes.filter(n=>n.type==='Proof').map(n=>n.name));
  const twin=n=>n.type==='Check'&&proofNames.has(n.name);
  const wrapper=n=>twin(n)||n.type==='Document'&&!showFiles;
  const displayName=n=>['Check','Proof'].includes(n.type)?n.name.replace(/^(?:[A-Z][A-Z0-9_]*-|Invariant |Rule )\d+\s+/,''):n.name;
  /** A rule's own first sentence, which its ID leaves out. */
  const title=n=>n.text.replace('**'+n.id+'** ','').replaceAll('*','').split(/(?<=[.!?])\s/)[0].slice(0,160);
  const placement=new Map(),runs=new Map();
  for(const e of links){
    if(e.kind!=='formalizes'&&e.kind!=='tests')continue;
    const source=index.get(e.from),owner=index.get(e.to)?.owner;
    if(source?.owner==='project'&&owner&&['Check','Proof'].includes(source.type))placement.set(e.from,owner);
    const run=evidence[e.to]?.find(r=>r.name===index.get(e.from)?.name);
    if(run)runs.set(e.from,run);
  }
  const lenses=['Structure','Decisions','Assurance','Impact','Health'];
  let lens=base||plannedPaths?'Impact':'Structure',selected,showFiles=nodes.every(n=>['Project','Document'].includes(n.type));
  const storageKey='knowledge-layout:'+new URLSearchParams(location.search).get('project');
  let order=new Map(),dragging;
  try{order=new Map(JSON.parse(localStorage.getItem(storageKey)));}catch{}
  function save(){
    try{localStorage.setItem(storageKey,JSON.stringify([...order]));}catch{}
    draw();
  }
  $('#reset').onclick=()=>{order.clear();save();};
  $('#project').textContent=index.get('project')?.name||new URLSearchParams(location.search).get('project');
  $('#revision').textContent=(target?target+' / ':'')+(base?base.slice(0,7)+' → ':'')+commit.slice(0,7)+' · '+nodes.length+' items';
  if(new URLSearchParams(location.search).has('ticket')){
    $('#revision').textContent+=' · '+(plannedPaths?plannedPaths.length+' planned paths':'Plan unavailable')+' · '+(changedPaths?changedPaths.length+' changed paths':'Diff unavailable');
  }
  function select(id){
    const previous=selected;
    selected=id;
    reader.hidden=!id;
    reader.replaceChildren();
    if(id){
      const n=index.get(id);
      const close=button('Close',()=>select());close.className='close';
      const source=el('details','');source.className='source';
      source.append(el('summary',n.path),el('pre',n.text||n.name));
      reader.append(close,el('small',typeName(n)+(n.historical?' · Superseded':'')),el('h2',n.name),source);
      if(n.change)reader.append(el('p','Change · '+n.change));
      if(n.planned)reader.append(el('p',plannedPaths.includes(n.path)?'Source included in the plan.':'Inferred from planned paths and invariant scope.'));
      if(n.affected)reader.append(el('p',changedPaths.includes(n.path)?'Source changed in the diff.':'Base rule applies to the diff. Verification is separate.'));
      const prefix='**'+id+'** ';
      const body=n.text.startsWith(prefix)?n.text.slice(prefix.length):n.text;
      const prose=body.replace(/^(?:#{1,6} [^\n]+\n+)?/,'').replace(/^\*\*([^*]+)\*\*/, '$1')
        .replace(/(?:^|\s)(?:Area|Motivates|Constrains|Depends on|Exercises|Shapes|Supersedes):\s*\[[^\]]+\]\([^)]+\)\s*$/gim,'').trim();
      // The source below keeps the Markdown.
      const plain=prose.replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/\*\*([^*]+)\*\*/g,'$1').replace(/^#{1,6} /gm,'').replace(/^<[^\n]+>$/gm,'').replace(/\n{3,}/g,'\n\n').trim();
      if(plain)reader.append(el('pre',plain));
      const told={'Check named in the rule':'The rule names its own check. No configured check is linked to it.','Left to review':'The rule leaves this to the reviewer.'}[lens==='Assurance'&&n.type==='Invariant'?assurance(n):''];
      if(told)reader.append(el('p',told));
      if(n.scope)reader.append(el('p','Execution scope · '+n.scope.join(', ')));
      for(const f of findings.filter(f=>f.id===id)){
        reader.append(el('p',{block:'To fix',review:'To review',warn:'Gap'}[f.level]+' · '+f.message));
        if(f.comparison){
          const comparison=el('details','');
          comparison.append(el('summary','Compare passages'),el('strong','Rule'),el('pre',f.comparison.rule),
            el('strong','Passage'),el('pre',f.comparison.passage));
          reader.append(comparison);
        }
      }

      const connections=neighbors(id).filter(e=>{
        if(e.to===id&&['contains','owns'].includes(e.kind))return false;
        if(e.kind==='references'&&e.from===n.owner)return false;
        const other=related(e,id);
        return other&&!wrapper(other);
      });
      if(connections.length)reader.append(el('h2','Relationships'));
      for(const e of connections){
        const other=related(e,id);
        if(!other)continue;
        const b=button('',()=>go(other.id));
        b.className='relation';
        b.append(el('small',e.from===id?e.kind+' → ':'← '+e.kind+' '),el('span',displayName(other)));
        reader.append(b);
      }
      const results=evidence[id]??(runs.has(id)?[runs.get(id)]:[]);
      if(results.length){
        const details=el('details',''),summary=el('summary','');
        const passed=results.every(run=>run.result==='passed');
        const proofs=new Set(connections.filter(e=>e.kind==='formalizes').map(e=>index.get(e.from)?.name));
        const pair=results.length===2&&results.filter(run=>proofs.has(run.name)).length===1&&results[0].on===results[1].on;
        summary.className='result';
        if(passed)summary.append(icon('Check'));
        summary.append(passed?(pair?'Test and Lean check passed':results.length===1?'Last check passed':'Last checks passed'):'Review check failures');
        details.append(summary);
        for(const run of results)details.append(el('p',run.name+' · '+run.result+' on '+run.on));
        reader.append(details);
      }
      reader.scrollTop=0;
    }
    draw();
    if(id)look(id);
    if(id)reader.querySelector('.close').focus({preventScroll:true});
    else if(previous&&document.activeElement!==$('input[type=search]'))restore(previous);
  }
  /** Stay in the current view when it shows the item, so that a chain can be followed there. */
  function go(id){
    if(!keeps(id)){lens='Structure';$('input[type=search]').value='';}
    select(id);
  }
  function restore(id){
    if(id)Array.from(map.querySelectorAll('button')).find(b=>b.dataset.id===id)?.focus({preventScroll:true});
  }
  const decides=e=>index.get(e.from)?.type==='Decision'&&!['Document','Project','Area'].includes(index.get(e.to)?.type);
  const natural=(a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true});
  const severity=['block','review','warn'];
  const worst=new Map();
  for(const f of findings)if(!worst.has(f.id)||severity.indexOf(f.level)<severity.indexOf(worst.get(f.id)))worst.set(f.id,f.level);
  /** How sure we are that a rule or journey holds. A missing link says nothing about missing coverage. */
  function assurance(n){
    const linked=neighbors(n.id).filter(e=>e.to===n.id&&['tests','formalizes'].includes(e.kind)).map(e=>e.from);
    const observed=evidence[n.id]??[];
    if(observed.some(run=>run.result==='failed'))return 'Check failed';
    if(observed.length&&linked.every(id=>runs.has(id)))return 'Checks passed';
    if(linked.length)return 'Linked, no result here';
    return n.verification==='named'?'Check named in the rule':n.verification==='review'?'Left to review':'Nothing linked';
  }
  const assured=['Check failed','Nothing linked','Linked, no result here','Checks passed','Check named in the rule','Left to review'];
  function keeps(id){
    const query=$('input[type=search]').value.trim().toLowerCase(),n=index.get(id);
    if(query)return [n.name,n.id,n.path,n.text].some(v=>v?.toLowerCase().includes(query));
    if(lens==='Structure'&&selected!==id&&wrapper(n))return false;
    if(lens==='Health')return worst.has(id);
    if(lens==='Impact'&&(base||plannedPaths))return Boolean(n.change||n.planned||n.affected||neighbors(id).some(e=>e.change));
    if(lens==='Impact'&&selected!==id&&(twin(n)||n.type==='Document'))return false;
    if(lens==='Decisions')return n.type==='Decision'||links.some(e=>e.to===id&&decides(e));
    if(lens==='Assurance')return ['Invariant','Proof','Check','Journey'].includes(n.type)&&!twin(n);
    return true;
  }
  /** Stack what belongs together in one column, with what it points to or rests on beside it, and fill gaps with single items. */
  function pack(blocks,columns){
    const depth=Array(columns).fill(0),cells=[];
    for(const {chain,tail} of blocks.toSorted((a,b)=>Number(b.chain.length+b.tail.length>1)-Number(a.chain.length+a.tail.length>1))){
      const wide=tail.length&&columns>1?2:1;
      let col=0,row=Infinity;
      for(let c=0;c+wide<=columns;c++){
        const top=Math.max(...depth.slice(c,c+wide));
        if(top<row){row=top;col=c;}
      }
      chain.forEach((n,i)=>cells.push({n,col,row:row+i}));
      tail.forEach((n,i)=>cells.push(wide===2?{n,col:col+1,row:row+i}:{n,col,row:row+chain.length+i}));
      depth.fill(row+(wide===2?Math.max(chain.length,tail.length):chain.length+tail.length),col,col+wide);
    }
    return cells;
  }
  /** Newest decision first, the ones it replaced below it, and beside them the rules and components they led to. */
  function decisions(shown,columns){
    const seen=new Set(),groups=new Map();
    for(const n of shown.filter(n=>n.type==='Decision').sort((a,b)=>Number(Boolean(a.historical))-Number(Boolean(b.historical))||b.id.localeCompare(a.id,undefined,{numeric:true}))){
      if(seen.has(n.id))continue;
      seen.add(n.id);
      const chain=[n],tail=[];
      for(let i=0;i<chain.length;i++)for(const e of neighbors(chain[i].id)){
        const to=index.get(e.to);
        if(e.from!==chain[i].id||!to||seen.has(to.id))continue;
        if(e.kind==='supersedes'){seen.add(to.id);chain.push(to);}
        else if(decides(e)&&to.type!=='Decision'){seen.add(to.id);tail.push(to);}
      }
      const list=groups.get(n.owner)??[];
      list.push({chain,tail});
      groups.set(n.owner,list);
    }
    return [...groups].map(([id,blocks])=>({id,cells:pack(blocks,columns)}));
  }
  /** Rules grouped by what is known about them, each with the checks and proofs that speak for it. */
  function assurances(shown,columns){
    const seen=new Set(),groups=new Map(assured.map(name=>[name,[]]));
    for(const n of shown.filter(n=>['Invariant','Journey'].includes(n.type)).sort(natural)){
      const tail=neighbors(n.id).filter(e=>e.to===n.id&&['tests','formalizes'].includes(e.kind)).map(e=>index.get(e.from))
        .filter(m=>m&&!seen.has(m.id)&&keeps(m.id));
      tail.forEach(m=>seen.add(m.id));
      groups.get(assurance(n)).push({chain:[n],tail});
    }
    const other=shown.filter(n=>['Check','Proof'].includes(n.type)&&!seen.has(n.id)).map(n=>({chain:[n],tail:[]}));
    if(other.length)groups.set('Checks without a rule',other);
    return [...groups].filter(([,blocks])=>blocks.length).map(([name,blocks])=>({id:'group:'+name,name,cells:pack(blocks,columns)}));
  }
  /** What points to the selected item on the left, what it points to on the right. */
  function neighborhood(){
    const from=[],to=[],seen=new Set([selected]);
    for(const e of neighbors(selected)){
      const other=related(e,selected);
      if(!other||seen.has(other.id)||(e.to===selected&&['owns','contains'].includes(e.kind)))continue;
      if(wrapper(other)||e.kind==='references'&&e.from===index.get(selected).owner)continue;
      seen.add(other.id);
      (e.to===selected?from:to).push(other);
    }
    from.sort(natural);to.sort(natural);
    const cells=[],center={n:index.get(selected),col:0,row:0};
    if(!narrow){
      const rows=Math.max(1,from.length,to.length),middle=list=>(rows-list.length)/2;
      center.col=from.length?1:0;center.row=(rows-1)/2;
      from.forEach((n,i)=>cells.push({n,col:0,row:i+middle(from)}));
      to.forEach((n,i)=>cells.push({n,col:center.col+1,row:i+middle(to)}));
      return [{id:'group:impact',name:'Around '+displayName(center.n),cells:[center,...cells],across:200}];
    }
    // Two abreast above and below, and an odd one farthest away, so that no line runs behind another item.
    const flow=(list,top,below)=>{
      const odd=list.length%2,rows=Math.ceil(list.length/2);
      list.forEach((n,i)=>{const pair=Math.floor((below?i:i-odd)/2),alone=odd&&(below?i===list.length-1:i===0);cells.push({n,col:alone?1:(below?i:i-odd)%2*2,row:top+(alone?(below?rows-1:0):pair+(below?0:odd))});});
      return top+rows;
    };
    center.col=from.length||to.length?1:0;
    center.row=flow(from,0);
    flow(to,center.row+1,true);
    return [{id:'group:impact',name:'Around '+displayName(center.n),loose:true,cells:[center,...cells]}];
  }
  // ---------- the map: a fixed picture that a camera moves over ----------
  let narrow=false,regions=[],coords=new Map(),size={w:1,h:1},far=false,settled,stage={width:844,height:474};
  const STEP=136,gap=()=>narrow?28:16;
  const camera={x:0,y:0,s:1};
  let goal={...camera},moving=0,placedFor,resting=false;
  const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
  const still=()=>matchMedia('(prefers-reduced-motion:reduce)').matches;
  const pen=document.createElement('canvas').getContext('2d');
  /** The width and lines of a name as the page will break it. */
  function measure(text,limit){
    pen.font='560 13px '+getComputedStyle(document.body).fontFamily;
    let lines=1,line=0,widest=0,longest=0;
    const space=pen.measureText(' ').width;
    for(const word of text.split(/(?<=-)(?!\u2060)|\s|(?<=\u200b)/)){
      const w=pen.measureText(word).width;
      if(line&&line+space+w>limit){lines++;line=0;}
      line+=(line?space:0)+w;widest=Math.max(widest,line);longest=Math.max(longest,w);
    }
    return {w:Math.min(limit,widest+3),piece:Math.min(100,longest+3),lines:Math.min(2,lines)};
  }
  // The search for a readable arrangement stops here at the latest, on any computer at the same step.
  let effort=0;
  const telltale=e=>e.kind!=='references';
  /**
   * How badly these lines read: worst are lines through other items and their names, then crossings, steep lines, which run
   * through the name below their upper end, and long ones.
   */
  function tangle(own,spot){
    const side=(a,b,p)=>Math.sign((b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x)),all=[...spot.values()];
    const lines=own.map(e=>[spot.get(e.from),spot.get(e.to)]);
    let sum=0;
    effort-=lines.length*(all.length+lines.length/2);
    lines.forEach(([a,b],i)=>{
      const dx=b.x-a.x,dy=b.y-a.y,long=dx*dx+dy*dy;
      sum+=Math.sqrt(long)+long/700+(Math.abs(dx)<Math.abs(dy)*.35?260:0);
      for(const p of all){
        if(p===a||p===b)continue;
        for(const [y,near,price] of [[p.y,34,5000],[p.y+46,20,1800]]){
          const share=((p.x-a.x)*dx+(y-a.y)*dy)/long;
          if(share>0&&share<1&&Math.hypot(a.x+share*dx-p.x,a.y+share*dy-y)<near)sum+=price;
        }
      }
      for(let j=0;j<i;j++){
        const [c,d]=lines[j];
        if(side(a,b,c)*side(a,b,d)<0&&side(c,d,a)*side(c,d,b)<0)sum+=1500;
      }
    });
    return sum;
  }
  /** Swap the items of an area while that makes its lines read better. */
  function untangle(items,places){
    const own=links.filter(e=>telltale(e)&&items.some(n=>n?.id===e.from)&&items.some(n=>n?.id===e.to));
    if(!own.length)return;
    const cost=()=>tangle(own,new Map(items.flatMap((n,i)=>n?[[n.id,places[i]]]:[])));
    const first=[...items];
    let best=[...items],least=cost();
    // A search that only takes better steps can get stuck, so start from a few arrangements.
    for(let start=0;start<items.length&&effort>0;start++){
      items.splice(0,items.length,...first);
      [items[0],items[start]]=[items[start],items[0]];
      let now=cost();
      for(let better=true;better&&effort>0;){
        better=false;
        for(let i=0;i<items.length;i++)for(let j=i+1;j<items.length;j++){
          [items[i],items[j]]=[items[j],items[i]];
          const next=cost();
          if(next<now-1){now=next;better=true;}
          else [items[i],items[j]]=[items[j],items[i]];
        }
      }
      if(now<least-1){least=now;best=[...items];}
    }
    items.splice(0,items.length,...best);
  }
  /** A small area as rows that stand in each other's gaps, so that lines run aslant past the names. A large one as a sorted grid. */
  function area(id,list){
    const small=list.length<=12;
    const degree=n=>neighbors(n.id).filter(e=>e.kind!=='owns'&&e.kind!=='contains').length;
    const best=small&&list.length>2&&list.reduce((best,n)=>degree(n)>degree(best)?n:best,list[0]);
    const hub=best&&degree(best)>1?best:undefined;
    const priority=n=>lens==='Health'?severity.indexOf(worst.get(n.id)):({Decision:0,Component:1,Check:2,Proof:3}[n.type]??4);
    const sorted=list.toSorted((a,b)=>priority(a)-priority(b)||(hub?0:a.type.localeCompare(b.type)||natural(a,b)));
    let ordered=hub?[hub,...sorted.filter(n=>n!==hub)]:sorted,slots=[],across=narrow?130:161;
    if(list.length===2)slots=[{col:0,row:0},{col:0,row:1}];
    else if(small&&list.length>1){
      const wide=narrow||list.length<6?2:list.length<9?3:4;
      if(wide===4)across=140;
      for(let r=0;slots.length<list.length;r++)for(let c=0;c<wide-r%2;c++)slots.push({col:2*c+r%2,row:r});
      if(hub){
        const rows=1+slots.at(-1).row,distance=p=>Math.hypot(p.col-(wide-1),(p.row-(rows-1)/2)*1.1);
        slots.unshift(...slots.splice(slots.indexOf(slots.reduce((a,b)=>distance(b)<distance(a)?b:a)),1));
      }
      const items=slots.map((_,i)=>ordered[i]);
      untangle(items,slots.map(p=>({x:p.col*across,y:p.row*STEP})));
      slots=slots.filter((_,i)=>items[i]);ordered=items.filter(Boolean);
    }else{
      const cols=Math.max(1,Math.min(list.length,Math.round(Math.sqrt(list.length*(narrow?.7:1.6)))));
      slots=list.map((_,i)=>({col:i%cols,row:Math.floor(i/cols)}));
    }
    return {id,key:JSON.stringify([lens,id]),small,across,cells:ordered.map((n,i)=>({n,...slots[i]}))};
  }
  /** Give every item its place. The same items get the same places, whatever is selected or searched in between. */
  function arrange(shown,query){
    const shownIn=JSON.stringify([lens,Boolean(query),narrow,stage.width,[...order],lens==='Impact'&&!query&&selected,shown.map(n=>n.id)]);
    if(settled?.shownIn===shownIn)return settled;
    effort=400_000;
    // Files get a row of their own below the areas, so that showing them moves nothing else.
    const files=[];
    function areas(){
      const groups=new Map();
      const group=id=>{if(!groups.has(id))groups.set(id,[]);return groups.get(id);};
      for(const n of shown){
        if(n.type==='Area')group(n.id);
        else if(n.type==='Document'&&lens==='Structure'&&!query)files.push(n);
        else group(placement.get(n.id)??(n.type==='Project'?n.id:n.owner)??'project').push(n);
      }
      return [...groups].map(([id,items])=>area(id,items));
    }
    const columns=narrow?2:clamp(Math.round(Math.sqrt(shown.length*1.4)),2,8);
    const plan=query?areas():lens==='Decisions'?decisions(shown,columns):lens==='Assurance'?assurances(shown,columns):
      lens==='Impact'&&selected&&!base&&!plannedPaths?neighborhood():areas();
    const measured=block=>{
      const {cells,across=narrow?150:161}=block;
      const cols=Math.max(0,...cells.map(c=>c.col)),rows=Math.max(-1,...cells.map(c=>c.row));
      return {...block,across,w:Math.max(cols*across+(narrow?144:177),177),h:56+(rows+1)*STEP};
    };
    const blocks=plan.map(measured);
    /** Areas side by side as far as the width goes. */
    function shelves(limit){
      const rows=[];
      let line;
      for(const block of blocks){
        if(!line||line.w+gap()+block.w>limit){line={items:[],w:-gap(),h:0};rows.push(line);}
        line.items.push({block,x:line.w+gap()});
        line.w+=gap()+block.w;line.h=Math.max(line.h,block.h);
      }
      const w=Math.max(0,...rows.map(r=>r.w))+28,h=rows.reduce((sum,r)=>sum+r.h+16,8);
      return {rows,w,h,fit:Math.min(stage.width/w,stage.height/h)};
    }
    const widest=Math.max(0,...blocks.map(b=>b.w));
    let packed=shelves(Math.max(widest,stage.width-28));
    // More than a screenful takes the width that shows most of the project at once.
    if(packed.fit<(narrow?.4:.8)){
      const widths=[...new Set(blocks.flatMap((_,i)=>blocks.slice(i).map((__,j)=>blocks.slice(i,i+j+1).reduce((sum,b)=>sum+b.w+gap(),0))))].filter(w=>w>=widest).slice(0,600);
      packed=widths.map(shelves).reduce((best,next)=>next.fit>best.fit*1.02?next:best,packed);
    }
    const filed=[];
    if(files.length){
      const block={...area('files',files.sort(natural)),name:'Files'},line=measured(block);
      filed.push(block);
      packed={...packed,w:Math.max(packed.w,line.w+28),h:packed.h+line.h+16,rows:[...packed.rows,{h:line.h,items:[{block:line,x:0}]}]};
    }
    const regions=[],coords=new Map(),names=new Map();
    let y=12;
    for(const line of packed.rows){
      for(const {block:{id,name,cells,across,small,loose,w,h},x:at} of line.items){
        const x=at+14;
        regions.push({id,x,y,w,h});
        if(name)names.set(id,name);
        // The project's own area needs no heading: the project stands in it.
        if(name||index.get(id)?.type==='Area')coords.set(id,{x:x+23,y:y+25,area:true,w});
        for(const c of cells)c.at={x:x+(narrow?72:88)+across*c.col,y:y+84+STEP*c.row,room:small||loose?(narrow?1.65:2)*across:across};
      }
      y+=line.h+16;
    }
    // Now that the areas have their places, lines between them count too.
    const spots=new Map(plan.flatMap(({cells})=>cells.map(c=>[c.n.id,c.at])));
    const between=links.filter(e=>telltale(e)&&spots.has(e.from)&&spots.has(e.to)&&e.from!==e.to);
    if(between.length*(spots.size+between.length/4)<6000){
      let now=tangle(between,spots);
      for(let round=0,better=true;better&&round<4;round++){
        better=false;
        for(const block of plan)if(block.small)for(const a of block.cells)for(const b of block.cells){
          if(a.n.id>=b.n.id||effort<0)continue;
          const swapped=()=>{spots.set(a.n.id,b.at);spots.set(b.n.id,a.at);[a.n,b.n]=[b.n,a.n];};
          swapped();
          const next=tangle(between,spots);
          if(next<now-1){now=next;better=true;}
          else swapped();
        }
      }
    }
    plan.push(...filed);
    for(const {key,cells} of plan){
      // What someone arranged by hand comes last, so that it moves nothing else.
      const saved=order.get(key);
      if(Array.isArray(saved)){
        const rank=new Map(saved.map((entry,i)=>[entry,i])),place=n=>rank.get(n.id)??Infinity;
        const sorted=cells.map(c=>c.n).sort((a,b)=>place(a)-place(b)||0);
        cells.forEach((c,i)=>{c.n=sorted[i];});
      }
      for(const c of cells)coords.set(c.n.id,{...c.at});
    }
    return settled={shownIn,plan,regions,coords,names,size:{w:packed.w,h:packed.h}};
  }
  function draw(){
    for(const tab of document.querySelectorAll('nav button'))tab.setAttribute('aria-pressed',String(tab.textContent===lens));
    const query=$('input[type=search]').value.trim();
    const shown=nodes.filter(n=>keeps(n.id)).sort((a,b)=>Number(a.type==='Project')-Number(b.type==='Project'));
    narrow=stage.width<750;
    $('#reset').hidden=!order.size;
    $('#files').hidden=lens!=='Structure'||Boolean(query)||!nodes.some(n=>n.type==='Document');
    $('#files').textContent=showFiles?'Hide files':'Show files';
    const arrangements=new Map(),{plan,names}=arrange(shown,query);
    ({regions,coords,size}=settled);
    for(const {key,cells} of plan)if(key&&!query&&cells.length>1){
      const layout={key,ids:cells.map(c=>c.n.id)};
      for(const id of layout.ids)arrangements.set(id,layout);
    }
    function swap(a,b){
      const layout=arrangements.get(a);
      if(!layout||a===b||layout!==arrangements.get(b))return;
      const {ids,key}=layout;
      const i=ids.indexOf(a),j=ids.indexOf(b);
      ids[i]=b;ids[j]=a;
      order.set(key,ids);
      save();
      restore(a);
    }
    const focused=document.activeElement?.dataset?.id;
    map.replaceChildren();
    if(!regions.length){map.append(el('p',lens==='Health'?'No matching findings.':'No matching items.'));map.style.transform='';map.classList.add('empty');placedFor=undefined;return;}
    map.classList.remove('empty');
    map.style.width=size.w+'px';map.style.height=size.h+'px';
    const layer=svg(map,'svg',{width:size.w,height:size.h,viewBox:'0 0 '+size.w+' '+size.h}),defs=svg(layer,'defs',{});
    const tips=new Map();
    const tip=color=>{
      if(!tips.has(color)){
        const id='tip'+tips.size;
        tips.set(color,'url(#'+id+')');
        svg(svg(defs,'marker',{id,markerWidth:11,markerHeight:11,refX:9,refY:5,orient:'auto',markerUnits:'userSpaceOnUse'}),'path',{d:'M0 0L10 5L0 10Z',fill:color});
      }
      return tips.get(color);
    };
    for(const r of regions)svg(layer,'rect',{x:r.x,y:r.y,width:r.w,height:r.h,class:'region',rx:19,fill:'#17181e',stroke:'#373b47'});
    // A plain reference, or a link to the area an item already stands in, says little until someone looks at one of its ends.
    const implied=e=>!e.change&&(e.to===index.get(e.from)?.owner||e.kind==='references'&&lens!=='Decisions');
    const filed=e=>[e.from,e.to].some(id=>index.get(id)?.type==='Document');
    const regionOf=new Map(plan.flatMap(({id,cells})=>cells.map(c=>[c.n.id,id])));
    const lines=[];
    for(const e of links){
      if(e.kind==='references'&&e.from===index.get(e.to)?.owner)continue;
      const a=coords.get(e.from),b=coords.get(e.to);
      if(!a||!b||a===b||(a.area||b.area)&&(e.kind==='references'||e.from!==selected&&e.to!==selected))continue;
      lines.push({e,a,b,length:Math.hypot(b.x-a.x,b.y-a.y),across:regionOf.get(e.from)!==regionOf.get(e.to)});
    }
    // Names stand below their circles. Lines run behind them, and the word of a line keeps clear of them.
    const telling=lines.filter(({e})=>!implied(e));
    const rings=[...coords].filter(([,p])=>!p.area),taken=[];
    for(const [id,p] of coords)if(p.area)taken.push([p.x-4,p.y-13,p.x+Math.min(p.w-34,(names.get(id)??index.get(id)?.name??'').length*9),p.y+13]);
    const overlap=(a,b)=>Math.max(0,Math.min(a[2],b[2])-Math.max(a[0],b[0]))*Math.max(0,Math.min(a[3],b[3])-Math.max(a[1],b[1]));
    const inside=({a,b,length},box)=>{
      let sum=0;
      for(let at=0;at<length;at+=6){const x=a.x+(b.x-a.x)*at/length,y=a.y+(b.y-a.y)*at/length;if(x>box[0]&&x<box[2]&&y>box[1]&&y<box[3])sum+=6;}
      return sum;
    };
    // A long name without spaces breaks where one of its words begins, and an identity never breaks.
    const said=n=>(n.change?({added:'+ ',removed:'− ',changed:'Δ '})[n.change]:n.affected?'• ':'')+displayName(n).replace(/(?<=[A-Z]-)(?=\d)/g,'\u2060').replace(/(?<=[a-z\d])(?=[A-Z])|(?<=[a-z\d][_/])/g,'\u200b')+(n.planned?(n.affected?' · Both':' · Plan'):plannedPaths&&n.affected?' · Diff':'');
    const grown=narrow&&selected?1.25:1;
    // Two names side by side share the space between their circles, also across the border of two areas.
    const ranks=Map.groupBy(rings.map(([,p])=>p),p=>Math.round(p.y/32));
    for(const [rank,row] of ranks)for(const p of row)for(const q of [...row,...ranks.get(rank+1)??[]])
      if(q!==p&&Math.abs(q.y-p.y)<32){const gap=Math.abs(q.x-p.x);p.room=Math.min(p.room,gap);q.room=Math.min(q.room,gap);}
    for(const [id,p] of rings){
      const {w,piece,lines:rows}=measure(said(index.get(id)),Math.min(narrow?130:142,p.room-10));
      p.name=w;p.piece=piece;
      p.box=[p.x-(w/2+3)*grown,p.y+30,p.x+(w/2+3)*grown,p.y+31+(17+rows*17)*grown];
      taken.push(p.box);
    }
    for(const [,p] of rings)taken.push([p.x-26,p.y-26,p.x+26,p.y+26]);
    for(const l of lines){
      const {e,a,b,length}=l,dx=(b.x-a.x)/length,dy=(b.y-a.y)/length,start=a.area?0:29,end=b.area?0:29;
      const color=e.change==='added'?'#7dcbb5':e.change==='removed'?'#eb9592':selected&&(e.from===selected||e.to===selected)?'#cdd2de':'#7d8393';
      l.line=svg(layer,'line',{class:'link',x1:a.x+dx*start,y1:a.y+dy*start,x2:b.x-dx*end,y2:b.y-dy*end,stroke:color,'marker-end':tip(color)});
    }
    // Each line says what it means. With a selection only its own lines speak.
    const here=coords.has(selected)?selected:undefined,own=lines.filter(({e})=>e.from===here||e.to===here);
    const over=(box,t)=>box[0]<t[2]&&box[2]>t[0]&&box[1]<t[3]&&box[3]>t[1];
    for(const l of here?own.slice(0,80):lines.length>200?[]:telling){
      const {e,a,b,length}=l,w=e.kind.length*6.4+8,half=9,room=w/2*grown;
      // The middle reads best. Of a line that leaves the picture, the stretch by the selected item does.
      const shares=length>330&&here?[120,140,100,165,190,85].map(d=>e.from===selected?d/length:1-d/length):[.5,.54,.46,.58,.42,.62,.38,.66,.34,.7,.3];
      const spots=shares.map(share=>{
        const cx=a.x+(b.x-a.x)*share,cy=a.y+(b.y-a.y)*share,box=[cx-room,cy-half*grown,cx+room,cy+half*grown];
        return {cx,cy,box,bad:taken.reduce((sum,t)=>sum+(over(box,t)?200+overlap(box,t):0),0)+(here?own:telling).filter(o=>o!==l).reduce((sum,o)=>sum+inside(o,box),0)};
      });
      const spot=spots.reduce((best,next)=>next.bad<best.bad?next:best);
      if(!here&&spot.bad)continue;
      const {cx,cy,box}=spot;
      taken.push(box);
      const tag=svg(layer,'g',{class:here?'edge-label':'edge-label quiet'});
      svg(tag,'rect',{x:cx-w/2,y:cy-half,width:w,height:2*half,rx:5,fill:'#17181e'});
      const text=svg(tag,'text',{x:cx,y:cy+4,'text-anchor':'middle'});
      text.textContent=e.kind;
    }
    function highlight(id){
      for(const {line,e,across} of lines){
        const hit=e.from===id||e.to===id;
        line.setAttribute('class',hit?'link hot':'link');
        line.style.opacity=hit?'1':implied(e)?(!id&&filed(e)?'.3':'0'):id?'.13':across?'.5':'.8';
      }
    }
    highlight(here);
    for(const [id,p] of coords){
      const n=index.get(id);
      if(names.has(id)){
        const heading=el('strong',names.get(id));
        heading.className='area';
        heading.style.left=p.x+'px';heading.style.top=p.y-11+'px';heading.style.setProperty('--room',p.w-34+'px');
        map.append(heading);
        continue;
      }
      if(!n)continue;
      const b=button('',()=>p.area&&far?fly(regions.find(r=>r.id===id)):select(id));
      b.dataset.id=id;b.setAttribute('aria-label',n.name);b.title=n.name+' · '+typeName(n)+(n.type==='Invariant'?' · '+title(n):'');
      b.setAttribute('aria-pressed',String(selected===id));
      b.style.left=p.x+'px';b.style.top=(p.area?p.y-11:p.y)+'px';
      b.style.setProperty('--node',ink(n.type));
      const label=el('span',''),name=el('em',p.area?n.name:'');
      if(!p.area)name.append(...said(n).split('\u200b').flatMap((part,at)=>at?[el('wbr',''),part]:[part]));
      if(p.area){b.className='area';b.style.setProperty('--room',p.w-34+'px');}
      else {
        const ring=el('b','');ring.append(icon(n.type));b.append(ring);
        if(runs.get(id)?.result==='passed')ring.className='passed';
        if(n.historical)b.classList.add('old');
        label.style.setProperty('--name',p.name+'px');label.style.setProperty('--room',p.room+'px');label.style.setProperty('--piece',p.piece+'px');
      }
      label.append(name);
      if(!p.area)label.append(el('small',n.change||(lens==='Health'&&{block:'To fix',review:'To review',warn:'Gap'}[worst.get(id)])||(n.historical?'Superseded':lens==='Decisions'&&n.type==='Decision'?n.id:typeName(n))));
      b.append(label);
      if(arrangements.has(id)){
        b.draggable=matchMedia('(hover:hover)').matches;
        b.title+=' · Drag to swap or use Shift + arrow keys';
        b.ondragstart=e=>{dragging=id;e.dataTransfer.setData('text/plain',id);};
        b.ondragend=()=>{dragging=undefined;};
        b.ondragover=e=>{if(arrangements.get(dragging)===arrangements.get(id))e.preventDefault();};
        b.ondrop=e=>{e.preventDefault();swap(dragging,id);dragging=undefined;};
        b.onkeydown=e=>{
          if(!e.shiftKey||!e.key.startsWith('Arrow'))return;
          e.preventDefault();
          const axis=['ArrowUp','ArrowDown'].includes(e.key)?'y':'x';
          const sign=['ArrowUp','ArrowLeft'].includes(e.key)?-1:1;
          const distance=q=>Math.hypot(q.x-p.x,q.y-p.y);
          const target=arrangements.get(id).ids.filter(other=>sign*(coords.get(other)[axis]-p[axis])>0)
            .sort((a,b)=>distance(coords.get(a))-distance(coords.get(b)))[0];
          if(target)swap(id,target);
        };
      }
      // A tap leaves neither a hover nor a visible focus, so it never dims the map after the reader closed.
      b.onfocus=()=>{if(b.matches(':focus-visible'))highlight(id);};
      b.onpointerenter=event=>{if(event.pointerType==='mouse')highlight(id);};
      b.onblur=b.onpointerleave=()=>highlight(here);
      map.append(b);
    }
    restore(focused);
    // Another view, search or screen is another picture. A selection or a swap only moves within it.
    const picture=JSON.stringify([lens,query,narrow,lens==='Impact'&&!base&&!plannedPaths&&selected]);
    if(picture!==placedFor){placedFor=picture;home(true);}
    else apply();
  }

  // ---------- the camera: drag moves, pinch and Ctrl+wheel zoom, a drag never counts as a tap ----------
  const view=()=>({w:scroll.clientWidth||844,h:scroll.clientHeight||474});
  /** Read at the size of the page's own text, which grows on a large screen. */
  const reading=()=>narrow?1:parseFloat(getComputedStyle($('main')).fontSize)/16.27||1;
  const whole=()=>{const {w,h}=view();return Math.min(w/(size.w+16),h/size.h,reading());};
  /** The map opens with everything if that can be read or the screen is low, otherwise at reading size from the top. */
  const opening=()=>view().h<260?whole():Math.max(whole(),Math.min(reading(),Math.max(narrow?.8:.75,view().w/(narrow?Math.min(size.w,432):size.w))));
  /** Keep the picture on the stage, with a little give while a finger pulls. */
  function held(c,give=0){
    const {w,h}=view(),s=clamp(c.s,Math.min(whole(),.8),2.6);
    const hold=(at,full,room,top)=>{const half=room/2/s,slack=give*room/s,rest=top?half:full/2;return full<=2*half?clamp(at,rest-slack,rest+slack):clamp(at,half-slack,full-half+slack);};
    return {s,x:hold(c.x,size.w,w),y:hold(c.y,size.h,h,true)};
  }
  function apply(){
    if(map.classList.contains('empty'))return;
    const {w,h}=view(),{x,y,s}=camera;
    map.style.transform=`translate(${w/2-x*s}px,${h/2-y*s}px) scale(${s})`;
    far=s<.5;
    map.classList.toggle('distant',far);
    map.classList.toggle('close',s>=.62);
    // From afar names and circles shrink less than the map, in steps, so that they can still be read.
    const step=(value,most)=>String(Math.min(most,Math.max(1,Math.ceil(value*8)/8)));
    map.style.setProperty('--grow',step(.74/s,2));
    map.style.setProperty('--ring',step(.62/s,1.5));
    map.style.setProperty('--heading',step(.82/s,3.2));
  }
  function move(next,now=false){
    resting=false;
    goal=held(next);
    cancelAnimationFrame(moving);
    if(now||still()){Object.assign(camera,goal);apply();return;}
    let last=performance.now();
    const tick=time=>{
      const share=1-Math.exp(-(time-last)/85);
      last=time;
      for(const key of ['x','y'])camera[key]+=(goal[key]-camera[key])*share;
      camera.s*=(goal.s/camera.s)**share;
      const near=Math.hypot(goal.x-camera.x,goal.y-camera.y)*goal.s<.4&&Math.abs(goal.s/camera.s-1)<.002;
      if(near)Object.assign(camera,goal);
      apply();
      if(!near)moving=requestAnimationFrame(tick);
    };
    moving=requestAnimationFrame(tick);
  }
  const home=(now,fitted=false)=>{const s=fitted?whole():opening();move({s,x:size.w*s<=view().w?size.w/2:0,y:0},now);resting=fitted?'fit':'open';};
  /** Fill the stage with one area, or with as much of it as can be read. */
  function fly(r){
    const {w,h}=view(),s=clamp(Math.min(w/(r.w+24),h/(r.h+24)),narrow?.8:.7,Math.max(1,reading()));
    const low=(r.h+24)*s>h;
    move({s,x:r.x+r.w/2,y:low?r.y-12+h/2/s:r.y+r.h/2});
  }
  /** Show the selected item with everything it is linked to, as far as that can still be read. */
  function look(id){
    const p=coords.get(id);
    if(!p)return;
    if(p.area)return fly(regions.find(r=>r.id===id));
    // A map that fits stays whole beside the reader.
    if(whole()>=.8&&goal.s<=reading()*1.01)return home();
    const {w,h}=view(),low=narrow?.6:.8;
    const near=neighbors(id).map(e=>coords.get(e.from===id?e.to:e.from)).filter(q=>q&&!q.area).sort((a,b)=>Math.hypot(a.x-p.x,a.y-p.y)-Math.hypot(b.x-p.x,b.y-p.y));
    const reach=q=>[Math.min(q.x-30,q.box[0])-8,q.y-38,Math.max(q.x+30,q.box[2])+8,q.box[3]+8];
    let box=reach(p);
    for(const q of near){
      const r=reach(q),next=[Math.min(box[0],r[0]),Math.min(box[1],r[1]),Math.max(box[2],r[2]),Math.max(box[3],r[3])];
      if(Math.min(w/(next[2]-next[0]),h/(next[3]-next[1]))>=low)box=next;
    }
    const fit=Math.min(w/(box[2]-box[0]),h/(box[3]-box[1]));
    // Stay where it already reads well and nothing linked is out of sight.
    const seen=(goal.s>=low)&&Math.abs(box[0]-goal.x)*goal.s<=w/2&&Math.abs(box[2]-goal.x)*goal.s<=w/2&&Math.abs(box[1]-goal.y)*goal.s<=h/2&&Math.abs(box[3]-goal.y)*goal.s<=h/2;
    if(!seen)move({s:clamp(fit,low,Math.max(low,goal.s,Math.min(1,reading()))),x:(box[0]+box[2])/2,y:(box[1]+box[3])/2});
  }
  function zoom(by,x=view().w/2,y=view().h/2,now=false,give=0){
    const {w,h}=view(),from=now?camera:goal,s=clamp(from.s*by,Math.min(whole(),.8),2.6);
    const next=held({s,x:from.x+(x-w/2)*(1/from.s-1/s),y:from.y+(y-h/2)*(1/from.s-1/s)},give);
    if(now){cancelAnimationFrame(moving);Object.assign(camera,next);goal={...next};apply();}
    else move(next);
  }
  const pointers=new Map(),at=event=>{const box=scroll.getBoundingClientRect();return [event.clientX-box.left,event.clientY-box.top];};
  let from,dragged=false,track=[];
  const begin=()=>{const [point]=pointers.values();from=point&&{point,x:camera.x,y:camera.y};};
  scroll.addEventListener('touchstart',event=>{if(event.touches.length>1)event.preventDefault();},{passive:false});
  scroll.addEventListener('pointerdown',event=>{
    if(!pointers.size)dragged=false;
    // The mouse moves an item with a drag; a finger always moves the map.
    if(event.button||event.pointerType==='mouse'&&event.target.closest('[draggable=true]'))return;
    pointers.set(event.pointerId,at(event));
    if(pointers.size===1)track=[];
    cancelAnimationFrame(moving);goal={...camera};resting=false;
    begin();
  });
  scroll.addEventListener('pointermove',event=>{
    const before=pointers.get(event.pointerId);
    if(!before)return;
    const point=at(event);
    pointers.set(event.pointerId,point);
    if(pointers.size===2){
      const [,other]=[...pointers].find(([id])=>id!==event.pointerId);
      dragged=true;
      camera.x-=(point[0]-before[0])/2/camera.s;camera.y-=(point[1]-before[1])/2/camera.s;
      zoom(Math.hypot(point[0]-other[0],point[1]-other[1])/(Math.hypot(before[0]-other[0],before[1]-other[1])||1),(point[0]+other[0])/2,(point[1]+other[1])/2,true,.3);
      begin();
      return;
    }
    if(pointers.size>2||!from)return;
    const dx=point[0]-from.point[0],dy=point[1]-from.point[1];
    if(!dragged){
      if(Math.hypot(dx,dy)<7)return;
      dragged=true;
      try{scroll.setPointerCapture(event.pointerId);}catch{/* The pointer already left. */}
    }
    track=[...track.slice(-5),[event.timeStamp,...point]];
    Object.assign(camera,held({s:camera.s,x:from.x-dx/camera.s,y:from.y-dy/camera.s},.3));
    goal={...camera};
    apply();
  });
  for(const type of ['pointerup','pointercancel','pointerleave'])scroll.addEventListener(type,event=>{
    if(type==='pointerleave'&&scroll.hasPointerCapture(event.pointerId)||!pointers.delete(event.pointerId))return;
    if(pointers.size){begin();track=[];return;}
    if(!dragged)return;
    const [first]=track,end=track.at(-1),time=end&&end[0]-first[0];
    const glide=type==='pointerup'&&time>10&&event.timeStamp-end[0]<60&&!still()?170/time/camera.s:0;
    move({s:camera.s,x:camera.x-(glide?(end[1]-first[1])*glide:0),y:camera.y-(glide?(end[2]-first[2])*glide:0)});
  });
  scroll.addEventListener('click',event=>{
    if(event.detail&&dragged){event.stopPropagation();event.preventDefault();dragged=false;return;}
    if(event.target.closest('button'))return;
    // From afar a tap on an area flies in to it. Close by, a tap beside the items ends the selection.
    const [x,y]=at(event),{w,h}=view(),spot={x:camera.x+(x-w/2)/camera.s,y:camera.y+(y-h/2)/camera.s};
    const region=regions.find(r=>spot.x>r.x&&spot.x<r.x+r.w&&spot.y>r.y&&spot.y<r.y+r.h);
    if(far&&region)fly(region);
    else if(selected)select();
  },true);
  scroll.addEventListener('wheel',event=>{
    const unit=event.deltaMode===1?18:1,before={...goal};
    if(event.ctrlKey||event.metaKey)zoom(Math.exp(-clamp(event.deltaY*unit,-60,60)*.008),...at(event));
    else move({s:goal.s,x:goal.x+event.deltaX*unit/goal.s,y:goal.y+event.deltaY*unit/goal.s});
    // A map that has nowhere to go leaves the wheel to the page.
    if(event.ctrlKey||event.metaKey||before.x!==goal.x||before.y!==goal.y)event.preventDefault();
  },{passive:false});
  // Safari on a Mac has events of its own for a pinch on the trackpad.
  let pinched=1;
  scroll.addEventListener('gesturestart',event=>{pinched=1;event.preventDefault();});
  scroll.addEventListener('gesturechange',event=>{
    event.preventDefault();
    if(!pointers.size)zoom(event.scale/pinched,...at(event),true);
    pinched=event.scale;
  });
  // What the keyboard reaches comes into view. The browser's own scrolling would tear the map apart.
  scroll.addEventListener('focusin',event=>{
    const p=coords.get(event.target.dataset?.id);
    if(!p||!event.target.matches(':focus-visible'))return;
    const {w,h}=view();
    if(goal.s<.6||Math.abs(p.x-goal.x)*goal.s>w/2-50||Math.abs(p.y-goal.y)*goal.s>h/2-60)move({s:Math.max(goal.s,.8),x:p.x,y:p.y});
  });
  scroll.addEventListener('scroll',()=>scroll.scrollTo(0,0));
  for(const name of lenses)$('nav').append(button(name,()=>{lens=name;draw();}));
  $('input[type=search]').oninput=()=>select();
  $('#less').onclick=()=>zoom(1/1.35);
  $('#more').onclick=()=>zoom(1.35);
  $('#fit').onclick=()=>home(false,true);
  $('#files').onclick=()=>{
    showFiles=!showFiles;
    select();
    const box=showFiles&&regions.find(r=>r.id==='files');
    if(box)fly(box);else home();
    $('#files').focus({preventScroll:true});
  };
  $('#full').onclick=()=>document.fullscreenElement?document.exitFullscreen():$('#workspace').requestFullscreen();
  $('#full').hidden=!document.fullscreenEnabled;
  document.onfullscreenchange=()=>{$('#full').textContent=document.fullscreenElement?'Exit':'Full screen';};
  document.onkeydown=e=>{if(e.key==='Escape'&&selected)select();};
  // Another width draws another picture. Another height, as when a phone's address bar hides, and the reader only move the view.
  new ResizeObserver(()=>{
    const {width,height}=$('#workspace').getBoundingClientRect(),rested=resting;
    if(Math.round(width)!==stage.width||!placedFor){stage={width:Math.round(width),height:Math.round(height)};placedFor=undefined;draw();}
    if(selected)look(selected);else if(rested)home(true,rested==='fit');else move(goal,true);
  }).observe(scroll);
  // Names are measured, so draw once more when their font has arrived.
  document.fonts?.ready.then(()=>draw());
}
async function start(){
  const project=new URLSearchParams(location.search).get('project');
  const params=new URLSearchParams({project});
  for(const field of ['revision','base','goal','ticket']){
    const sha=new URLSearchParams(location.search).get(field);
    if(sha)params.set(field,sha);
  }
  const compare=$('#compare');
  for(const field of ['revision','base'])compare.elements[field].value=params.get(field)||'';
  compare.onsubmit=event=>{
    event.preventDefault();
    for(const field of ['revision','base']){
      const value=compare.elements[field].value.trim();
      if(value)params.set(field,value);else params.delete(field);
    }
    params.delete('goal');params.delete('ticket');
    location.search=params.toString();
  };
  $('#back').href='/projects?'+params;

  let proof=location.hash.match(/^#owner=([A-Za-z0-9_-]{43})$/)?.[1];
  if(proof)history.replaceState(null,'',location.pathname+location.search);
  try{
    if(proof)localStorage.setItem('hf-owner-origin',proof);
    else proof=localStorage.getItem('hf-owner-origin');
  }catch{/* Session storage can be disabled. */}
  const headers=proof?{'X-HF-Owner-Origin':proof}:{};
  const result=await fetch('/api/knowledge?'+params,{headers,cache:'no-store'});
  if(result.status===401)throw Error('Sign in to the dashboard as the owner to read this project’s knowledge.');
  if(!result.ok)throw Error('Knowledge is unavailable. Return to Projects and check the target branch.');
  explore(await result.json());
}
start().catch(error=>{$('#map').textContent=error.message;});
