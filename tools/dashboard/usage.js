import {clock,colors,flow,heatmap,lanes,moment,monthDay,palette,ring,roles,scatter,sizes,spark,timeline} from './usage-charts.js';

const NA = 'N/A', UNKNOWN = 'Unknown', day = 86_400_000;
const trim = (value,digits) => String(+value.toFixed(digits));
// The limits are where rounding would give 1000 of the smaller unit.
const short = value => value>=999_995_000?trim(value/1e9,2)+'B':value>=999_950?trim(value/1e6,2)+'M':trim(value/1e3,1)+'K';
const tokens = value => value==null?UNKNOWN:value>=1e3?short(value):String(Math.round(value));
const money = value => value==null?UNKNOWN:'$'+(value>=1e5?short(value):value.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}));
const time = value => value==null?UNKNOWN:value>=2880?Math.floor(value/1440)+'d '+Math.floor(value%1440/60)+'h':value>=60?Math.floor(value/60)+'h '+Math.floor(value%60)+'m':value>0&&value<1?'<1m':Math.round(value)+'m';
const percent = value => value==null?NA:value>0&&value<.0005?'<0.1%':trim(100*value,1)+'%';
const count = value => value==null?NA:trim(value,2);
/** A total that misses some use is a floor, and says so. */
const least = (text,partial) => partial&&text!==UNKNOWN&&text!==NA?'≥ '+text:text;
const plural = (value,word) => value+' '+(value===1?word:word==='delivery'?'deliveries':word+'s');
const metrics = {tokens:{name:'Tokens',format:tokens},usd:{name:'Est. cost',format:money,axis:value=>'$'+(value>=1e3?short(value):trim(value,2))},
  minutes:{name:'Agent time',format:time,axis:value=>value>=60?trim(value/60,1)+'h':trim(value,1)+'m',round:clock}};
const roleNames = {developer:'Developer',verifier:'Verifier',orchestrator:'Orchestrator',triage:'Triage',rulingReview:'Ruling Review'};
const fields = {project:'Project',goal:'Goal',ticket:'Ticket',role:'Role',model:'Model',provider:'Provider',effort:'Effort',activity:'Activity',
  size:'Size',round:'Repair round',outcome:'Run outcome',status:'Ticket status',invocation:'Invocation'};
const tabs = ['Overview','Tickets','Agents','Efficiency','Optimization'];
const periods = ['Today','Yesterday','Last 7 days','Last 30 days','This month','Previous month','All time','Custom'];
const dimensions = {role:'By role',project:'By project',model:'By model',activity:'By activity'};
const defaults = {tab:'Overview',compare:'1',metric:'tokens',dimension:'role',group:'role',sort:'tokens',down:'1',pairs:'0',rank:'count',bars:'0'};
const known = {tab:tabs,metric:Object.keys(metrics),dimension:Object.keys(dimensions),group:Object.keys(fields),sort:['tokens','last','repairs','elapsed'],rank:['count','first','tokens','repairs'],
  compare:['0','1'],down:['0','1'],pairs:['0','1'],bars:['0','1']};
const KEY = 'crucible-usage';
/** The parameters of the page's address. */
export const usageParams = [...Object.keys(fields),...Object.keys(defaults),'period','from','through'];
const icons = {filter:'M3 7h5m4 0h9M3 17h10m4 0h4M8 5h4v4H8zM13 15h4v4h-4z',export:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',area:'M2 18 9 9l5 5 8-10',
  bars:'M4 20V10m5 10V4m5 16v-7m5 7V7',refresh:'M20 5v5h-5M4 19v-5h5M5.5 9a7 7 0 0 1 12-2.5L20 10M4 14l2.5 3.5A7 7 0 0 0 18.5 15',signal:'M13 2 4 14h7l-1 8 10-13h-8z'};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns,'svg'), path = document.createElementNS(ns,'path');
  for (const [key,value] of Object.entries({width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.75,
    'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(key,value);
  path.setAttribute('d',icons[name]);
  svg.append(path);
  return svg;
}
function download(name, body, type) {
  const url = URL.createObjectURL(new Blob([body],{type})), link = document.createElement('a');
  link.href = url;link.download = 'crucible-usage-'+name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1500);
}
export function csv(rows) {
  return rows.map(row=>row.map(value=>{
    const text = String(value??'');
    return '"'+(/^\s*[=+@-]|^[\t\r\n]/.test(text)&&!/^-?\d+(\.\d+)?$/.test(text)?"'":'')+text.replaceAll('"','""')+'"';
  }).join(',')).join('\r\n');
}
/** Values of the mark under the pointer. Touch shows them until the next tap. */
function tips(root, h) {
  const box = h('div',{class:'ur-tip',hidden:true,'aria-hidden':'true'});
  const put = (text,x,y) => {
    box.hidden = !text;
    if (!text) return;
    box.textContent = text;
    const {width,height} = box.getBoundingClientRect();
    box.style.left = Math.max(8,Math.min(innerWidth-width-8,x+14))+'px';
    box.style.top = (y+height+22>innerHeight?y-height-12:y+16)+'px';
  };
  const show = event => put(event.target.closest?.('[data-tip]')?.getAttribute('data-tip'),event.clientX,event.clientY);
  root.addEventListener('pointermove',show);
  root.addEventListener('pointerdown',show);
  // The keyboard has no pointer, so the values stand at the mark that has the focus.
  root.addEventListener('focusin',({target})=>{
    const mark = target.closest('[data-tip]');
    if (!mark?.matches(':focus-visible')) return;
    const {left,top,width,height} = mark.getBoundingClientRect();
    put(mark.getAttribute('data-tip'),left+width/2,top+height/2);
  });
  root.addEventListener('focusout',()=>{box.hidden = true;});
  for (const gone of ['pointerleave','pointercancel','wheel']) root.addEventListener(gone,()=>{box.hidden = true;});
  return box;
}

/** The page draws what the server calculated for its address. Every choice changes the address and asks again. */
export function usagePage(root, {h,query,openUsage,loadUsage}) {
  const phone = matchMedia('(max-width: 1023px)'), small = matchMedia('(max-width: 700px)'), disposed = new AbortController();
  let view, report, problem = '', reading, address, limit, showFilters = false, table, choice = {}, filters = {}, color;
  // A row is a card of its own on an upright phone, so fewer of them come at once.
  const page = () => phone.matches?12:50;
  const tip = tips(root,h);

  // The address holds every choice, so a reload, a link and the way back from a ticket keep it. An unknown value reads as the default, as on the server.
  function readAddress() {
    const q = query();
    address = location.search;
    filters = Object.fromEntries(Object.keys(fields).filter(key=>q.has(key)).map(key=>[key,q.get(key)]));
    choice = Object.fromEntries(Object.entries(defaults).map(([key,value])=>{
      const asked = q.get(key);
      return [key,asked==null||known[key]&&!known[key].includes(asked)?value:asked];
    }));
    let saved;
    try {saved = localStorage.getItem(KEY);} catch {/* Storage may be disabled. */}
    choice.period = periods.find(name=>name===q.get('period'))??(filters.goal?'All time':periods.find(name=>name===saved&&name!=='Custom')??'Last 7 days');
    for (const key of ['from','through']) if (q.has(key)) choice[key] = q.get(key);
    limit = page();
  }
  const asked = () => new URLSearchParams({...filters,...Object.fromEntries(Object.entries(choice).filter(([key,value])=>value!==defaults[key]))});
  function change(changes) {
    Object.assign(choice,changes);
    if (choice.period!=='Custom') {delete choice.from;delete choice.through;}
    limit = page();
    address = '?'+asked();
    history.replaceState(history.state,'',location.pathname+address+location.hash);
    try {localStorage.setItem(KEY,choice.period);} catch {/* Storage may be disabled. */}
    void load();
  }
  const choose = values => {
    // Choosing the value that is set already takes the filter off again.
    const off = Object.entries(values).every(([key,value])=>filters[key]===String(value));
    for (const [key,value] of Object.entries(values)) if (off||value==='') delete filters[key];else filters[key] = String(value);
    change({});
  };
  const zoom = ([from,through]) => change({period:'Custom',from,through});
  const ask = (extra,signal) => {
    const params = asked();
    for (const [key,value] of Object.entries(extra)) params.set(key,value);
    return loadUsage('',params,signal);
  };
  /** The last report stays while a new one is read, also when that fails. */
  async function load(fresh=false) {
    reading?.abort();
    const mine = reading = new AbortController();
    root.firstElementChild?.setAttribute('aria-busy','true');
    try {
      const next = await ask({limit,...(fresh?{fresh:1}:{})},AbortSignal.any([mine.signal,disposed.signal]));
      if (mine!==reading) return;
      report = next;problem = '';
    } catch {
      if (mine!==reading||disposed.signal.aborted) return;
      problem = report?'Usage could not be read again. These are the figures from before. It is read again every few seconds.':'Usage history is unavailable. It is read again every few seconds.';
    }
    reading = undefined;
    draw();
  }

  const projectName = id => view.projects?.find(project=>project.id===id)?.name??id;
  const goalName = id => report?.options.goal.find(goal=>goal.id===id)?.title??id;
  const nameOf = (key,value) => key==='role'?roleNames[value]??value:key==='project'?projectName(value):key==='goal'?goalName(value):
    key==='ticket'?report?.ticket??value:key==='round'?(value==='0'?'None':value):value;
  const box = (name,...children) => h('div',{class:'ur-'+name},...children);
  const button = (content,click,{focus=typeof content==='string'?content:undefined,...attributes}={}) =>
    h('button',{type:'button',onclick:click,'data-focus':focus,...attributes},...[content].flat());
  const select = (name,options,value,click) => h('select',{'aria-label':name,'data-focus':name,onchange:event=>click(event.currentTarget.value)},
    options.map(([id,text])=>h('option',{value:id,selected:id===value},text)));
  const panel = (title,tools,...children) => h('section',{class:'ur-panel'},h('div',{class:'ur-head'},
    h('div',null,h('h2',null,title[0]),title[1]?h('small',null,title[1]):null),tools?box('tools',...[tools].flat()):null),...children.flat());
  const blank = text => h('p',{class:'ur-blank'},text);
  const link = (text,click,focus=text) => button(text,click,{class:'ur-link',focus});
  const pickMetric = () => select('Measure',Object.entries(metrics).map(([key,{name}])=>[key,name]),choice.metric,metric=>change({metric}));
  const openTicket = ({project,goal,ticket,name,open},text=name) => link(text,()=>{
    if (open) return openUsage({detail:goal,ticket});
    // What has no page of its own is filtered to, and Back returns from it.
    history.pushState(history.state,'',location.href);
    choose({project,goal,...(ticket?{ticket}:{})});
  },'ticket-'+goal+'-'+ticket);
  const more = left => left?button('Show more · '+left+' left',()=>{limit += page();void load();},{class:'ur-more',focus:'more'}):null;
  /** Columns are [name, raw value, shown value]; one shown as false is only in the file. The first table of a tab is the one that Export saves. */
  function grid(columns, rows, left=0) {
    table ??= {columns,rows};
    if (!rows.length) return [blank('No matching usage in this period.')];
    const shown = columns.filter(column=>column[2]!==false);
    return [box('scroll',h('table',null,h('thead',null,h('tr',null,shown.map(([name])=>h('th',{scope:'col'},name)))),
      h('tbody',null,rows.map(row=>h('tr',{class:row.child?'ur-child':undefined},shown.map(([name,value,display])=>h('td',{'data-label':name},display?display(value(row),row):String(value(row)??UNKNOWN)))))))),more(left)];
  }
  /** Only in the file: a total that misses some use, which the page marks with ≥. */
  const floor = (name,test) => [name+' incomplete',row=>test(row)?'yes':'no',false];
  const floors = [floor('Tokens',row=>row.partial.tokens),floor('Est. cost',row=>row.partial.usd)];
  const amounts = [['Tokens',row=>row.tokens,(value,row)=>least(tokens(value),row.partial.tokens)],['Est. cost',row=>row.usd,(value,row)=>least(money(value),row.partial.usd)]];

  /** A picked date applies at once, a typed one on Enter or on leaving the field: while typing, the field holds dates the owner does not mean. */
  function dateField(value, index) {
    let typing = false;
    const apply = field => {
      const [from,through] = [...field.closest('.ur-dates').querySelectorAll('input')].map(input=>input.value);
      if (choice.period==='Custom'&&from&&through&&from<=through&&(from!==choice.from||through!==choice.through)) zoom([from,through]);
    };
    return h('label',null,index?'Through ':'From ',h('input',{type:'date',value,'data-focus':'date'+index,
      onpointerdown:()=>{typing = false;},
      onkeydown:event=>{
        if (event.key==='Enter') apply(event.currentTarget);
        else if (!event.altKey&&/^(\d|ArrowUp|ArrowDown|Backspace|Delete)$/.test(event.key)) typing = true;
      },
      onchange:event=>{if (!typing) apply(event.currentTarget);},
      onblur:event=>apply(event.currentTarget)}));
  }
  /** A date field that has the focus stays as it is, with what is half typed; the rest is drawn around it. */
  function place(next) {
    const old = root.querySelector(':scope>.usage-report'), active = document.activeElement;
    const kept = active?.type==='date'&&old?.contains(active)?active.closest('.ur-dates'):null, fresh = next.querySelector(':scope>.ur-dates');
    if (!kept||!fresh) {root.replaceChildren(next,tip);return;}
    const inputs = [...fresh.querySelectorAll('input')];
    kept.querySelectorAll('input').forEach((input,index)=>{if (input!==active) input.value = inputs[index].value;});
    const nodes = [...next.childNodes], at = nodes.indexOf(fresh);
    for (const child of [...old.childNodes]) if (child!==kept) child.remove();
    kept.before(...nodes.slice(0,at));
    kept.after(...nodes.slice(at+1));
    old.setAttribute('aria-busy',next.getAttribute('aria-busy'));
  }
  function draw() {
    // A mark without a name of its own cannot be found again. The focus then stays off rather than landing on another control.
    const focused = root.contains(document.activeElement)?document.activeElement.dataset.focus:undefined;
    const {options,dates} = report??{options:{}}, chosen = Object.entries(filters);
    table = undefined;tip.hidden = true;
    color = colors(options);
    const content = report?body(report):[];
    const values = key => (key==='role'?roles:key==='size'?[...sizes,'Shared',UNKNOWN]:key==='goal'?(options.goal??[]).map(goal=>goal.id):[...options[key]??[]].sort()).map(value=>[value,nameOf(key,value)]);
    const picker = (key,all='All') => {
      const list = values(key), value = filters[key]??'';
      return select(fields[key],[['',all],...list,...value&&!list.some(([id])=>id===value)?[[value,nameOf(key,value)]]:[]],value,next=>choose({[key]:next}));
    };
    // An upright phone has room for the period and Export; the rest waits behind Filters.
    const upright = phone.matches;
    const refresh = () => button([icon('refresh')],()=>void load(true),{focus:'refresh','aria-label':'Refresh',title:'Refresh'});
    const compare = () => choice.period==='All time'?null:h('label',{class:'ur-switch'},h('input',{type:'checkbox',checked:choice.compare==='1','data-focus':'compare',onchange:event=>change({compare:event.currentTarget.checked?'1':'0'})}),'Compare previous period');
    place(h('div',{class:'usage-report','aria-busy':String(!!reading||!report&&!problem)},
      h('header',{class:'desk-heading'},h('h1',null,'Usage'),box('tools',upright?null:picker('project','All projects'),
        select('Period',periods.map(name=>[name,name]),choice.period,period=>period==='Custom'&&dates?zoom([dates[0]<'0002'?new Date(Date.parse(dates[1])-29*day).toISOString().slice(0,10):dates[0],dates[1]]):change({period})),
        button([icon('filter'),h('span',null,'Filters')],()=>{showFilters = !showFilters;draw();},{focus:'filters','aria-expanded':String(showFilters),'aria-label':'Filters'}),
        upright?null:refresh(),report?exports():null)),
      box('tabs',tabs.map(name=>button(name,()=>change({tab:name}),{'aria-current':name===choice.tab?'page':undefined}))),
      box('sub',h('span',null,report?(dates[0]<'0002'?'All time':monthDay(dates[0])+(dates[0].slice(0,4)===dates[1].slice(0,4)?'':' '+dates[0].slice(0,4))+(dates[0]===dates[1]?'':' to '+monthDay(dates[1]))+' '+dates[1].slice(0,4))+
        ' · as of '+report.asOf.slice(11,16)+' UTC':''),
        upright?null:compare()),
      choice.period==='Custom'&&dates?box('tools ur-dates',...dates.map(dateField)):null,
      showFilters?box('filters',upright?h('div',{class:'ur-tools'},compare(),refresh()):null,...[...upright?['project']:[],'goal','role','model','provider','effort','activity','size','round','outcome','status'].map(key=>h('label',null,h('span',null,fields[key]),picker(key)))):null,
      chosen.length?box('chips',...chosen.map(([key,value])=>button(fields[key]+': '+nameOf(key,value)+' ×',()=>choose({[key]:''}),{focus:'chip-'+key,'aria-label':'Remove filter '+fields[key]})),
        link('Reset',()=>{filters = {};change({});})):null,
      problem?h('p',{class:'ur-blank',role:'alert'},problem):!report?blank('Reading usage…'):null,
      report?h('div',{class:'ur-body'},...content.flat()):null,
      report?h('footer',{class:'ur-foot'},guide(),h('p',null,coverage(report))):null));
    if (focused!==undefined&&!root.contains(document.activeElement)) (root.querySelector(`[data-focus="${CSS.escape(focused)}"]`)??root.querySelector('.ur-chips .ur-link'))?.focus({preventScroll:true});
  }
  const coverage = ({total,machine}) => plural(total.runs,'invocation')+' · '+(total.runs?percent(total.measured/total.runs)+' fully measured · '+percent(total.priced/total.runs)+' priced':'nothing recorded')+
    (total.pending?' · '+total.pending+' running':'')+(machine?.tokens!=null?' · this machine today, every installation: '+least(tokens(machine.tokens),machine.partial)+' tokens':'');

  function body(shown) {
    if (shown.empty) return [blank('No recorded usage yet. It appears here once an agent has run.')];
    return {Overview:overview,Tickets:ticketsTab,Agents:agents,Efficiency:efficiency,Optimization:optimization}[shown.tab](shown.body,shown);
  }

  /** The five figures of the overview, each with its change since the period before. */
  function figures({values,prior,priorPartial,firstKnown,lines},{total,delivered,dates,asOf}) {
    const {tokens:unmeasured,usd:unpriced} = total.partial, names = ['Total tokens','Est. cost','Delivered','Tokens / delivery','First-pass delivery'];
    const notes = ['in period','estimated','tickets','all use ÷ deliveries','known for '+firstKnown+' of '+delivered];
    const text = [least(tokens(values[0]),unmeasured),least(money(values[1]),unpriced),values[2].toLocaleString('en-US'),delivered?least(tokens(values[3]),unmeasured):NA,percent(values[4])];
    const before = 'Previous period'+(dates[1]===asOf.slice(0,10)?', to the same time of day':'')+': ';
    return names.map((name,index)=>{
      const past = prior?.[index], value = values[index], delta = past==null||value==null||index<4&&!past?null:index===4?100*(value-past):100*(value-past)/past;
      const good = index<2||!delta?'':(delta>0)===(index!==3)?'good':'bad';
      return {name,text:text[index],line:lines[index],compared:delta!=null,tip:prior?before+[value=>least(tokens(value),priorPartial.tokens),value=>least(money(value),priorPartial.usd),String,
          value=>value==null?NA:least(tokens(value),priorPartial.tokens),percent][index](past):undefined,
        change:h('small',{class:good},delta==null?notes[index]:(delta>999?'>999%':(delta>0?'+':'')+trim(delta,1)+(index===4?' pp':'%')))};
    });
  }
  const cards = (data,shown) => box('cards',...figures(data,shown).map(({name,text,line,tip,change:delta},index)=>h('section',{class:'ur-card','data-tip':tip},h('h2',null,name),h('strong',null,text),
    box('card-foot',delta,line?.some(Boolean)?spark(line,palette[index],name+' over the period'):null))));
  const breakdown = () => {
    const stacked = choice.bars==='1';
    return [select('Breakdown',Object.entries(dimensions),choice.dimension,value=>change({dimension:value})),
      h('span',{class:'ur-seg'},button([icon('area')],()=>change({bars:'0'}),{focus:'area','aria-label':'Area chart','aria-pressed':String(!stacked)}),
        button([icon('bars')],()=>change({bars:'1'}),{focus:'bars','aria-label':'Stacked bars','aria-pressed':String(stacked)}))];
  };
  const drawTrend = (data,more) => {
    const {format,axis,round} = metrics[choice.metric], {dimension} = choice;
    return timeline(data,{format,least,axis,round,compact:small.matches,area:choice.bars!=='1',label:value=>nameOf(dimension,value),color:value=>color(dimension,value),choose:value=>choose({[dimension]:value}),zoom,...more});
  };
  const noTrend = data => blank(data.keys.length?'Nothing measured in this period.':'No matching usage in this period.');
  function trend(data) {
    const {metric,dimension} = choice, {format} = metrics[metric], chart = drawTrend(data);
    return panel(['Consumption'],[pickMetric(),...breakdown()],chart??noTrend(data),
      chart?box('legend',...data.keys.map(({name,value,partial})=>button([dot(color(dimension,name)),nameOf(dimension,name)],()=>choose({[dimension]:name}),{focus:'legend-'+name,'data-tip':nameOf(dimension,name)+'\n'+least(format(value),partial)}))):null);
  }
  /** An upright phone: tokens and cost are the two switches of one chart, and a finger on it reads its steps (#1234). */
  function consumption(data,list) {
    const {metric,dimension} = choice, {format} = metrics[metric], name = moment(data), read = h('p',{class:'ur-read'});
    const all = data.keys.map(({value})=>value), sum = (values,floors) => values.every(value=>value==null)?format(null):least(format(values.reduce((total,value)=>total+(value??0),0)),values.includes(null)||floors.includes(true));
    const amounts = data.keys.map(()=>h('b')), {step} = data, hint = metric==='minutes'?metrics.minutes.name:step===day?'Daily '+metrics[metric].name.toLowerCase():'';
    const total = data.keys.length<2?hint:hint?hint+', stacked: the upper edge is the total':'Stacked: the upper edge is the total';
    const show = index => {
      const values = index===undefined?all:data.keys.map(({values})=>values[index]);
      const floors = data.keys.map(key=>index===undefined?key.partial:key.floors[index]);
      read.replaceChildren(h('span',null,index===undefined?total:name(index)+(data.running&&index===data.count-1?', so far':'')+' · '+sum(values,floors)),index===undefined&&data.count>1?h('small',null,'Drag to inspect'):'');
      amounts.forEach((amount,at)=>{amount.textContent = least(format(values[at]),floors[at]);});
    };
    const chart = drawTrend(data,{inspect:show});
    show();
    return h('section',{class:'ur-panel ur-consumption'},h('h2',{class:'visually-hidden'},'Consumption'),
      h('div',{class:'ur-measures',role:'group','aria-label':'Measure'},list.slice(0,2).map(({name,text,change:delta},index)=>{
        const key = ['tokens','usd'][index];
        return button([h('span',null,name),h('strong',null,text),delta],()=>change({metric:key}),{focus:'measure-'+key,'aria-pressed':String(metric===key)});
      })),
      list.slice(0,2).some(({compared})=>compared)?h('small',{class:'ur-against'},'Changes are '+against()):null,
      ...(chart?[read,chart,box('legend',...data.keys.map(({name},index)=>button([dot(color(dimension,name)),h('span',null,nameOf(dimension,name)),amounts[index]],()=>choose({[dimension]:name}),{focus:'legend-'+name})))]:[noTrend(data)]),
      box('tools',...breakdown()),
      chart?h('details',{class:'ur-values'},h('summary',null,'The same as a table'),h('table',null,h('thead',null,h('tr',null,['Time',...data.keys.map(({name})=>nameOf(dimension,name))].map(text=>h('th',{scope:'col'},text)))),
        h('tbody',null,Array.from({length:data.count},(_,index)=>h('tr',null,h('td',null,name(index)),data.keys.map(({name:key,values,floors})=>h('td',{'data-label':nameOf(dimension,key)},least(format(values[index]),floors[index])))))))):null);
  }
  /** The share that came from the cache: Unknown when nobody reported it, N/A only where nothing was read. */
  const share = ({share:value,partial,none}) => value==null?none?NA:UNKNOWN:(partial?'≈ ':'')+percent(value);
  /** What agents read, by where it came from. Its share and the values of a step stand above and below the chart. */
  function cached(data) {
    const names = {cached:'From the cache',writes:'Written to the cache',fresh:'New input'}, shades = {cached:'#79c6c0',writes:'#e3bd62',fresh:'#8d94a3'};
    const name = moment(data), read = h('p',{class:'ur-read'}), keys = [...data.keys].reverse(), amounts = keys.map(()=>h('b'));
    const said = from => from.share!=null?share(from)+' from the cache':from.none?'nothing read':'share from the cache unknown';
    const show = index => {
      read.replaceChildren(h('span',null,index===undefined?said(data):name(index)+(data.running&&index===data.count-1?', so far':'')+' · '+said(data.shares[index])));
      amounts.forEach((amount,at)=>{amount.textContent = tokens(index===undefined?keys[at].value:keys[at].values[index]);});
    };
    const chart = timeline(data,{format:tokens,compact:small.matches,wide:!phone.matches,area:choice.bars!=='1',label:key=>names[key],color:key=>shades[key],choose:()=>{},zoom,inspect:show,name:'Cached tokens over time'});
    show();
    return h('section',{class:'ur-panel ur-cache','aria-label':'Cached tokens'},h('div',{class:'ur-head'},h('div',null,h('h2',null,'Cached tokens'),
      h('small',null,'What agents read again from the cache costs a fraction of new input. The parts are stacked, so the upper edge is all they read.'))),
    ...(chart?[read,chart,box('legend',...keys.map(({name:key},index)=>h('span',null,dot(shades[key]),h('span',null,names[key]),amounts[index]))),
      h('details',{class:'ur-values'},h('summary',null,'The same as a table'),h('table',null,h('thead',null,h('tr',null,['Time',...keys.map(({name:key})=>names[key]),'Share from the cache'].map(text=>h('th',{scope:'col'},text)))),
        h('tbody',null,Array.from({length:data.count},(_,index)=>h('tr',null,h('td',null,name(index)),keys.map(({name:key,values})=>h('td',{'data-label':names[key]},tokens(values[index]))),
          h('td',{'data-label':'Share from the cache'},share(data.shares[index])))))))]
      :[blank(data.keys.some(({value})=>value==null)?'No run in this period reported its cache.':'No matching usage in this period.')]));
  }
  const against = () => 'vs. previous '+(/\d+ days/.exec(choice.period)?.[0]??'period');
  const deliveries = (list,prior) => h('section',{class:'ur-panel ur-lines'},h('div',{class:'ur-head'},h('h2',null,'Delivery'),prior?h('small',null,against()):null),...list.slice(2).map(({name,text,change:delta})=>h('section',null,h('h3',null,name),h('strong',null,text),delta)));
  const dot = shade => h('i',{class:'ur-dot',style:'--series:'+shade+';color:var(--series)','aria-hidden':'true'});
  function split(entries) {
    const {format,name} = metrics[choice.metric], all = entries.reduce((total,{value})=>total+(value??0),0);
    return panel(['Role split'],choice.tab==='Overview'?link('Agents',()=>change({tab:'Agents'}),'to-agents'):null,box('ring',
      ring(entries,{format,least,label:key=>nameOf('role',key),color:key=>color('role',key),choose:role=>choose({role}),caption:name}),
      box('key',...entries.map(({name:key,value})=>button([dot(color('role',key)),h('span',null,nameOf('role',key)),h('strong',null,value==null?UNKNOWN:all?percent(value/all):NA)],()=>choose({role:key}),{focus:'role-'+key})))));
  }
  function bars(entries, format, shade, label, click) {
    const most = Math.max(...entries.map(({value})=>value??0));
    return entries.length?box('bars',...entries.map(({name,value,partial})=>{
      const content = [h('span',null,label(name)),h('b',null,least(format(value),partial)),h('i',null,value&&most?h('em',{style:`width:${100*value/most}%;--series:${shade(name)};color:var(--series)`}):null)];
      return click?button(content,()=>click(name),{focus:'bar-'+name}):h('div',null,...content);
    })):blank('No matching usage in this period.');
  }
  const byActivity = entries => panel(['By activity'],pickMetric(),bars(entries,metrics[choice.metric].format,name=>color('activity',name),String,activity=>choose({activity})));
  const projects = rows => panel(['Projects'],button('View tickets ›',()=>change({tab:'Tickets'}),{class:'ur-more',focus:'to-tickets'}),
    bars(rows.map(row=>({name:row.id,value:row[choice.metric],partial:row.partial[choice.metric]})),metrics[choice.metric].format,id=>color('project',id),projectName,project=>choose({project})),
    h('details',{class:'ur-values'},h('summary',null,'All figures'),...grid([['Project',row=>projectName(row.id),(name,row)=>button([dot(color('project',row.id)),name],()=>choose({project:row.id}),{class:'ur-link',focus:'project-'+row.id})],
    ...amounts,...floors,['Delivered',row=>row.delivered],['Tokens / delivery',row=>row.effective,(value,row)=>row.delivered?least(tokens(value),row.partial.tokens):NA],['First pass',row=>row.first,percent]],rows)));
  function hours(data) {
    const {format,name} = metrics[choice.metric], chart = heatmap(data,{format,least,zoom,compact:small.matches});
    return panel(['Activity by hour','When runs began · '+name.toLowerCase()+' · UTC · brighter is more'],null,chart??blank(data.timed?'Nothing measured in this period.':'No run in this period has a recorded start time.'),
      chart&&data.missing?h('small',null,plural(data.missing,'invocation')+' without a recorded start time '+(data.missing===1?'is':'are')+' not shown.'):null);
  }
  const signalList = list => list.length?h('ul',{class:'ur-signals'},list.map(signal=>h('li',null,icon('signal'),h('div',null,h('b',null,signal.title),...(signal.goal?[' ',openTicket(signal),' ',h('small',null,projectName(signal.project))]:[' ',link('Compare versions',()=>change({tab:'Efficiency'}),'versions')]),h('p',null,signal.evidence)),signal.goal?h('strong',null,least(tokens(signal.tokens),signal.partial)):null))):blank('No signals in this period.');
  function streams(data) {
    const chart = flow(data,{format:metrics[choice.metric].format,least,label:(key,value)=>nameOf(key,value),color,choose});
    return panel(['Usage flow','Select a stream to look at that work alone'+(phone.matches?'. Swipe sideways to see all of it':'')],pickMetric(),chart?box('scroll ur-flow',chart):blank('No matching usage in this period.'));
  }
  function totals(data,shown) {
    if (!phone.matches) return [cards(data.cards,shown),box('pair',trend(data.trend),split(data.ring))];
    const list = figures(data.cards,shown);
    return [consumption(data.trend,list),deliveries(list,list.slice(2).some(({compared})=>compared)),split(data.ring)];
  }
  const overview = (data,shown) => [...totals(data,shown),cached(data.cache),box('pair',projects(data.projects),byActivity(data.activity)),
    box('halves',hours(data.hours),panel(['Optimization opportunities'],shown.count?link('View all '+shown.count,()=>change({tab:'Optimization'}),'to-optimization'):null,signalList(data.signals))),streams(data.flow)];
  function ticketsTab({tickets}) {
    const rows = tickets.rows.flatMap(row=>[row,...row.tickets.map(ticket=>({...ticket,child:true}))]);
    const when = (value,row) => row.elapsed==null?row.status==='Unknown'||row.ticket?UNKNOWN:'':time(value);
    return [panel(['Tickets','Use in this period, with the goal’s planning and final review beside it. Open a ticket for its whole history.'],[select('Sort by',[['tokens','Tokens'],['last','Latest run'],['repairs','Repairs'],['elapsed','Elapsed']],choice.sort,sort=>change({sort})),
      button(choice.down==='1'?'Highest first':'Lowest first',()=>change({down:choice.down==='1'?'0':'1'}),{focus:'order'})],grid([['Row',row=>row.child?'ticket of the goal above':row.tickets.length?'goal':row.ticket?'ticket':'shared work',false],['Goal',row=>row.goal,false],
      ['Ticket',row=>row.name,(name,row)=>h('span',null,openTicket(row),row.tickets?.length?h('small',null,' '+plural(row.tickets.length,'ticket')):null)],
      ['Project',row=>projectName(row.project),(name,row)=>row.child?'':name],['Size',row=>row.size,value=>value??''],...amounts,['Of which shared',row=>row.shared,(value,row)=>value==null?'':least(tokens(value),row.sharedPartial)],
      ...floors,floor('Of which shared',row=>row.sharedPartial),
      ['Repairs',row=>row.repairs,(value,row)=>value==null?row.ticket?UNKNOWN:'':String(value)],['Elapsed',row=>row.elapsed==null?null:Math.round(row.elapsed),when],
      ['Status',row=>row.status,value=>value?h('span',{class:{Delivered:'good',Stopped:'bad',Blocked:'bad'}[value]??''},value):'']],rows,tickets.more))];
  }
  function agents(data, {total}) {
    const {group} = choice, part = (label,key) => [label,row=>row[key],tokens];
    const name = row => group==='ticket'?row.name:group==='goal'?row.title??row.name:nameOf(group,row.name);
    return [box('pair',trend(data.trend),split(data.ring)),cached(data.cache),panel(['Agent breakdown',plural(total.runs,'invocation')+' · '+least(time(total.minutes),total.partial.minutes)+' of agent time'],
      select('Group by',Object.entries(fields),group,value=>change({group:value})),grid([[fields[group],name,(text,row)=>link(text,()=>choose(group==='ticket'?{project:row.project,goal:row.goal,...(row.ticket?{ticket:row.ticket}:{})}:{[group]:row.name}),'group-'+row.name)],
        ['Invocations',row=>row.runs],amounts[0],['Share',row=>row.tokens==null||!total.tokens?null:row.tokens/total.tokens,(value,row)=>row.tokens==null?UNKNOWN:percent(value)],['Input',row=>row.input,(value,row)=>least(tokens(value),row.inputPartial)],part('Cache read','cached'),
        part('Cache write','writes'),['From cache',row=>row.from.share,(value,row)=>share(row.from)],part('Output','output'),amounts[1],['Agent time',row=>row.minutes,(value,row)=>least(time(value),row.partial.minutes)],
        ...floors,floor('Input',row=>row.inputPartial),floor('Agent time',row=>row.partial.minutes)],data.breakdown.rows,data.breakdown.more)),
    panel(['Invocations','The latest '+data.runs.rows.length+' of '+(data.runs.rows.length+data.runs.more)+' records. Export has all of them.'],null,grid([['Ticket',row=>row.name,(value,row)=>openTicket(row)],
      ['Started',row=>row.startedAt??row.day,(value,row)=>row.startedAt?monthDay(value)+' '+value.slice(11,16):monthDay(value)],['Role',row=>nameOf('role',row.role)],['Model',row=>row.model],['Effort',row=>row.effort],
      ['Activity',row=>row.activity],['Tokens',row=>row.tokens,(value,row)=>least(tokens(value),row.partial)],
      ['Outcome',row=>row.outcome,value=>h('span',{class:{Accepted:'good',Rejected:'bad',Interrupted:'bad'}[value]??''},value)]],data.runs.rows,data.breakdown.more?0:data.runs.more))];
  }
  function efficiency({efficiency:data}, {delivered,total}) {
    const each = (value,format) => delivered?format(value):NA, some = use => least(tokens(use.tokens),use.partial), partial = total.partial, pairs = choice.pairs==='1';
    const stats = [['Direct / delivery',each(data.direct,tokens)],['Effective / delivery',each(data.effective,value=>least(tokens(value),partial.tokens))],
      ['Direct cost / delivery',each(data.directCost,money)],['Effective cost / delivery',each(data.effectiveCost,value=>least(money(value),partial.usd))],
      ['First-pass delivery',percent(data.first)],['First verification',percent(data.verified)],['Spent on stopped tickets',some(data.stopped)],['Repairs / delivery',count(data.repairs)],
      ['Median delivery',each(data.median,time)],['P95 delivery',each(data.slowest,time)],['Review / development',data.review.unknown?UNKNOWN:(data.review.partial&&data.review.share!=null?'≈ ':'')+percent(data.review.share)],['Spent on interrupted runs',some(data.interrupted)]];
    const plot = data.points.length?scatter(data.points,{number:tokens,time,color,compact:small.matches,open:point=>openUsage({detail:point.goal,ticket:point.ticket})}):null;
    const spent = {elapsed:'Elapsed',agent:'Agent time',tests:'Tests',waiting:'Other waiting',owner:'Waiting for you',commands:'Its commands'};
    return [box('stats',...stats.map(([name,value])=>h('div',null,h('span',null,name),h('b',null,value),name.startsWith('Direct')&&data.measured<delivered?h('small',null,data.measured+' of '+delivered+' measured'):null))),
      panel(['Delivery comparison','Whole direct use of the tickets delivered in this period'],[select('Size',[['','All sizes'],...[...sizes,UNKNOWN].map(size=>[size,size])],filters.size??'',size=>choose({size})),
        select('Rank by',[['count','Most delivered'],['first','Best first pass'],['tokens','Lowest tokens'],['repairs','Fewest repairs']],choice.rank,rank=>change({rank})),button(pairs?'Show Developers':'Compare pairs',()=>change({pairs:pairs?'0':'1'}),{focus:'pairs'})],
      grid([[pairs?'Developer → Verifier':'Developer',row=>row.name],['Delivered',row=>row.count],['First pass',row=>row.first,percent],['Median tokens',row=>row.tokens,tokens],
        ['Median time',row=>row.elapsed,time],['Repairs / ticket',row=>row.repairs,count],['Evidence',row=>row.measured<data.few?'Limited':'Enough',(value,row)=>(value==='Limited'?'Limited, ':'')+row.measured+' measured']],data.comparison)),
      versionTable(data.versions),
      box('halves',panel(['Delivery time against tokens','Larger circles were planned as larger tickets'],null,plot??blank('No delivery with measured tokens and time.'),
          plot?box('key',...[...new Set(data.points.map(point=>point.developer))].map(model=>h('span',null,dot(color('model',model)),' '+model+' '))):null),
        panel(['Time per delivery','Medians. Agents side by side add up in agent time.'],null,delivered?bars(data.spent,time,name=>palette[Object.keys(spent).indexOf(name)],name=>spent[name]):blank('No delivery in this period.')))];
  }
  /** Every recorded delivery by the version that built it. Like for like compares only tickets of one kind. */
  function versionTable({rows,mixed,unknown,few}) {
    const against = change => {
      if (!change) return ['Nothing earlier'];
      return [!change.enough?'Too few to tell':change.clear?change.time.toFixed(1)+'× as long':'No clear change',
        'from '+change.version+', '+change.count+' against '+change.earlier];
    };
    const left = [mixed&&mixed+' that an update came in between',unknown&&unknown+' without a known version'].filter(Boolean).join(' and ');
    return panel(['Versions','All recorded deliveries, whatever the period. Working time leaves out the waiting for you.'+(left?' Not shown: '+left+'.':'')],null,
      rows.length?grid([['Version',row=>row.version],['Delivered',row=>row.count],['Like for like',row=>against(row.change).join(' '),(value,row)=>{
        const [word,sides] = against(row.change);
        return h('span',{class:'ur-verdict'},h('b',{class:{slower:'bad',faster:'good'}[row.change?.clear]??''},word),sides?h('small',null,sides+' tickets'):null);
      }],['Working time',row=>row.time,time],['Slowest tenth',row=>row.slowest,(value,row)=>row.few?'Under '+few+' tickets':time(value)],
        ['Commands',row=>row.commands,time],['Thinking',row=>row.thinking,time],['Tokens',row=>row.tokens,tokens],['Repairs',row=>row.repairs,count],['First pass',row=>row.first,percent],
        ['Acceptance',row=>row.demand,value=>value==null?UNKNOWN:Math.round(value).toLocaleString('en-US')+' chars']],rows):blank('No delivery with a known version yet.'));
  }
  function optimization(data, {count:all}) {
    table = {columns:[['Signal',row=>row.title],['Ticket',row=>row.name??''],['Project',row=>row.project?projectName(row.project):''],['Evidence',row=>row.evidence],['Tokens',row=>row.tokens],floor('Tokens',row=>row.partial)],rows:data.signals.rows};
    return [panel(['Optimization opportunities · '+all,'A signal is work to look at, not a promised saving. Tokens of several signals can overlap.'],null,signalList(data.signals.rows),more(data.signals.more)),hours(data.hours)];
  }

  function exports() {
    const span = report.dates[0]<'0002'?'all':report.dates.join('-to-');
    const save = make => async()=>{
      menu.open = false;
      try {await make();} catch {problem = 'The file could not be made. Try again.';draw();}
    };
    const item = (name,make) => button(name,save(make));
    const menu = h('details',{class:'ur-export'},h('summary',{'data-focus':'export'},icon('export'),h('span',null,'Export')),h('div',null,
      table?item(choice.tab==='Overview'?'Projects table (CSV)':'This table (CSV)',async()=>{
        const whole = await ask({limit:0},disposed.signal), before = table;
        table = undefined;body(whole);
        const {columns,rows} = table??{columns:[],rows:[]};
        table = before;
        download(whole.tab.toLowerCase()+'-'+span+'.csv',csv([columns.map(([name])=>name),...rows.map(row=>columns.map(([,value])=>value(row)))]),'text/csv');
      }):null,
      item('All records (CSV)',async()=>{
        const {records} = await ask({export:1},disposed.signal), keys = ['day','startedAt','finishedAt',...Object.keys(fields),'version','commandMs','tokens','input','cached','writes','output','usd','minutes','usageStatus','costStatus','running'];
        download('records-'+span+'.csv',csv([keys,...records.map(row=>keys.map(key=>row[key]))]),'text/csv');
      }),
      item('Full analysis (JSON)',async()=>download('analysis-'+span+'.json',JSON.stringify(await ask({export:1},disposed.signal),null,2),'application/json'))));
    return menu;
  }
  const guide = () => h('details',{class:'ur-guide'},h('summary',{'data-focus':'guide'},'About these numbers'),h('ul',null,[
    'Days and hours are UTC. Tokens count on the day the agent got its message. What it uses after midnight still counts on that day, until its next message, so an agent that works through the night can be missing from Today. It stays one invocation.',
    'Tokens are input, cache reads, cache writes and output together. Codex and Copilot count what they read from the cache inside their input, and it is not added twice.',
    'The share from the cache is cache reads divided by everything agents read: new input, cache writes and cache reads. ≈ marks a share that misses runs which are still going or did not report their cache.',
    'Costs are estimates from list prices, not your bill. A model without a price is left out. ≥ marks a total that misses use nobody reported, or a run that is still going.',
    'Tokens / delivery divides all use of the period by its deliveries. Direct / delivery is the whole use of the delivered tickets alone, also from before the period. The two do not subtract. Deliveries from before the first recorded use are left out.',
    'A period that is still going is compared with the one before up to the same time of day.',
    'Planning and the final review belong to the goal. They are counted there once, not split over its tickets.',
    'First-pass delivery had no repair at all. First verification passed the first finished review, also when a check had failed before.',
    'Agent time adds up the time of every run, without waits for a usage limit or a budget, so two agents side by side count twice. Models that worked in one run share its time by their tokens. Other waiting is what remains of a ticket’s time after agents, tests and you.',
    'Its commands is the part of an agent’s time in which its own commands ran, such as tests and measurements. Thinking is the rest. A command in the background counts too. Runs from before Crucible timed them, and hosted Developers, are unknown.',
    'Versions compares only tickets of the same project, size, models and effort, each with every one of the earlier version. It says slower or faster from a quarter up, and only when chance hardly explains it. Canaries count with the version they lead to. It shows where to look and proves no cause: what you asked for changes too.',
    'Sizes were estimated when the ticket was planned. Older tickets have none and show Unknown.',
    'A hosted Developer works in the cloud and does not report its tokens. Its run counts as unknown, under a name such as Claude cloud, so its ticket shows ≥.',
    'Your superagent chat is your own session and not in this report. Neither are the short calls with which Crucible brings its messages to that chat, about 25,000 mostly cached tokens each.',
    'Your providers do not tell Crucible how much of a subscription limit is left, so it is not shown.'].map(line=>h('li',null,line))));

  for (const width of [phone,small]) width.addEventListener('change',()=>draw(),{signal:disposed.signal});
  // The figures come back by themselves with the connection.
  const again = setInterval(()=>{if (problem&&!reading&&!document.hidden) void load();},5_000);
  disposed.signal.addEventListener('abort',()=>clearInterval(again));
  // An open list would close under the owner's finger when the page is drawn again. It keeps the focus after a choice, so the focus does not tell.
  let choosing = 0;
  for (const event of ['pointerdown','keydown']) root.addEventListener(event,({target})=>{if (target.closest('select')) choosing = Date.now();},{signal:disposed.signal});
  // Nor does the chart change under a finger that reads it, or take back at once what it read.
  for (const event of ['pointerdown','pointermove']) root.addEventListener(event,({target,pointerType})=>{if (pointerType==='touch'&&target.closest('.ur-timeline')) choosing = Date.now();},{signal:disposed.signal});
  // Nor under a keyboard that reads its values, until a minute after the last key.
  for (const event of ['focusin','keydown']) root.addEventListener(event,({target})=>{if (target.closest('[data-tip]')) choosing = Date.now();},{signal:disposed.signal});
  root.addEventListener('change',()=>{choosing = 0;},{signal:disposed.signal});
  readAddress();
  return {
    update(snapshot) {
      const first = !view;
      view = snapshot;
      if (first) {draw();void load();}
      else if (location.search!==address) {readAddress();void load();}
      // The figures follow by themselves once a minute, unless the owner is choosing something.
      else if (report&&!reading&&Date.now()-Date.parse(report.asOf)>60_000&&Date.now()-choosing>60_000&&!root.querySelector('details[open],input[type=date]:focus')) void load();
    },
    dispose() {disposed.abort();},
  };
}

/** The Usage tab of an open ticket: what it used, and what happened when. It stays one element, so a new snapshot closes nothing. */
export function ticketUsage({h,loadUsage}) {
  const root = h('div',{class:'ur-ticket'}), tip = tips(root,h), open = new Set(), small = matchMedia('(max-width: 700px)');
  let shown = '', loaded, at = 0, abort, latest, reading = false, failed = false;
  const stat = (name,value) => h('div',null,h('span',null,name),h('b',null,value));
  // The other tabs of the panel tell local time, so this one does too. A day alone is a UTC day.
  const stamp = value => value.length>10?new Date(value).toLocaleString('en-GB',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}):monthDay(value);
  const length = ({spans}) => spans.reduce((total,[from,to])=>total+to-from,0)/60_000;
  function draw() {
    const {single,direct,shared,time:times,events} = loaded, color = colors({}), names = {owner:'You',test:'Tests'};
    const tracks = [...Map.groupBy(events.filter(event=>event.spans.length),event=>names[event.kind]??roleNames[event.role]??event.role)].map(([name,list])=>({name,spans:list.flatMap(event=>event.spans.map(([from,to])=>({from,to,faint:true,
      color:event.kind==='run'?color('role',event.role):palette[event.kind==='owner'?4:5],tip:(event.kind==='run'?event.activity+' · '+event.outcome:event.name)+'\n'+time((to-from)/60_000)})))}));
    const focused = document.activeElement?.closest?.('[data-run]')?.dataset.run;
    for (const {open:shows,dataset} of root.querySelectorAll('[data-run]')) if (shows) open.add(dataset.run);else open.delete(dataset.run);
    const edges = tracks.flatMap(track=>track.spans.flatMap(({from,to})=>[from,to]));
    root.replaceChildren(h('div',{class:'ur-stats'},stat(single?'Direct tokens':'Its tickets\u2019 tokens',least(tokens(direct.tokens),direct.partial.tokens)),
      stat('Shared by the goal',least(tokens(shared.tokens),shared.partial.tokens)),stat('Est. cost without shared work',least(money(direct.usd),direct.partial.usd)),
      ...(times?[...(times.elapsed==null?[]:[stat('Elapsed',time(times.elapsed))]),stat('Agent time',least(time(direct.minutes),direct.partial.minutes)),stat('Its commands',time(times.commands)),stat('Tests',time(times.tests)),...(times.waiting==null?[]:[stat('Other waiting',time(times.waiting))]),...(times.elapsed==null&&!times.owner?[]:[stat('Waiting for you',time(times.owner))]),
        stat('Most agents at once',String(times.peak??UNKNOWN))]:[stat('Agent time',least(time(direct.minutes),direct.partial.minutes))])),
    ...(edges.length?[lanes(tracks,Math.min(...edges),Math.max(...edges),{time,at:value=>stamp(new Date(value).toISOString()),compact:small.matches})]:[]),
    h('ol',{class:'ur-events'},events.map(event=>event.kind==='run'?run(event):h('li',null,h('time',{dateTime:event.at},stamp(event.at)),h('div',null,h('b',null,event.name),h('small',null,time(length(event))+(event.failed?' · failed':'')))))),
    ...(events.length?[]:[h('p',{class:'ur-blank'},'No usage recorded for this ticket.')]),tip);
    if (focused) root.querySelector(`[data-run="${CSS.escape(focused)}"] summary`)?.focus({preventScroll:true});
  }
  function run({id,at:began,ticket,role,activity,outcome,models,parts,review,partial,...total}) {
    const details = h('details',{open:open.has(id),'data-run':id},
      h('summary',null,h('b',null,activity),h('span',null,ticket?ticket+' · ':'',roleNames[role]??role,' · ',models.join(' + ')),h('strong',null,least(tokens(total.tokens),partial.tokens)),
        h('small',{class:{Accepted:'good',Rejected:'bad',Interrupted:'bad'}[outcome]??''},time(total.minutes)+' · '+outcome)),
      h('dl',null,...parts.flatMap(part=>[h('dt',null,part.model+(parts.length>1?' · '+part.day:'')),h('dd',null,['input '+tokens(part.input),'cache read '+tokens(part.cached),'cache write '+tokens(part.writes),'output '+tokens(part.output),
        money(part.usd),'effort '+part.effort].join(' · '))]),...(review?[h('dt',null,'Review'),h('dd',null,review.summary,review.findings.length?h('ul',null,review.findings.map(finding=>h('li',null,finding))):null)]:[])));
    return h('li',null,h('time',{dateTime:began},stamp(began)),details);
  }
  async function load() {
    abort?.abort();
    abort = new AbortController();
    const {signal} = abort, {goal,outcome} = latest;
    at = Date.now();
    reading = true;
    if (!loaded) root.replaceChildren(h('p',{class:'ur-blank'},'Reading usage…'));
    try {
      const next = await loadUsage('/ticket',new URLSearchParams({goal:goal.id,...(outcome?{ticket:outcome.key}:{})}),signal);
      if (signal.aborted) return;
      reading = failed = false;
      loaded = next;draw();
    } catch {
      if (signal.aborted) return;
      reading = false;failed = true;
      if (!loaded) root.replaceChildren(h('p',{class:'ur-blank',role:'alert'},'Usage history is unavailable. It is read again in a minute.'));
    }
  }
  const due = () => !reading&&Date.now()-at>60_000&&(latest.goal.active||failed);
  // A page that nothing draws again still reads: the clock asks, as long as the tab is on the screen.
  setInterval(()=>{if (latest&&root.getClientRects().length&&due()) void load();},5_000);
  small.addEventListener('change',()=>{if (loaded) draw();});
  return {
    element:root,
    show(goal,outcome) {
      const key = goal.id+'/'+(outcome?.key??'');
      // A ticket that has just ended is read once more, for what its last run used.
      const ended = key===shown&&latest.goal.active&&!goal.active;
      latest = {goal,outcome};
      if (key!==shown) {shown = key;loaded = undefined;failed = false;open.clear();void load();}
      // An open tab of a running ticket reads its new use once a minute.
      else if (ended||due()) void load();
      return root;
    },
  };
}
