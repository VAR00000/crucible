import {ticketUsage,usagePage} from './usage.js';
import {ago,answerPlaces,answerWhere,arrangement,checkRunName,checkRunResult,checkSeconds,clock,dayName,goalStatus,lastKnown,stepsWithRulings,stillLanes,longestWaitFirst,pipelineMarkers as markers,mergeChanged,pillWord,needLine,needsTotal,nowBoard,outcomeCase,outcomeStatus,ownerSaid,phaseOf,pipelineLanes,plainText,plural,projectGraph,queueGroups,queueRow,runAgainText,sameControl,since,sinceLastLooked,spendText,splitProgress,statusHint,stepDuration,ticketLabel,ticketStatusItem,trackerLabelOf,trackerLinks,waitsSince} from './view.js';
import {actionTitle,decisionKey,stopCard,superagentDecisionLink} from './superagent-view.js';
import {contractCheckRecord,projectPage,recommendationsPage} from './project-view.js';
import {rulesState} from './rules-view.js';
import {projectGraphPanel} from './project-graph.js';
import {createLoom} from './loom.js';

/** A step's note keeps to its first line. What stands behind it, such as the reason for each criterion, opens on demand. */
function stepNote(ui,step,owner) {
  const {h} = ui, [first,...rest] = String(step.note??'').split('\n').filter(Boolean);
  return rest.length?ui.kept(owner+':lane:'+step.id+':note',{class:'desk-triage'},h('summary',null,first),h('div',null,rest.map(line=>h('p',null,line)))):null;
}

const views = [['now','Now'],['needs','Needs you'],['projects','Projects'],['history','History'],['drafts','Drafts']];
const columns = [['ticket','Ticket'],['project','Project'],['status','Status'],['role','Current role'],['activity','Latest activity'],['updated','Updated']];
/** History, Drafts and Now's Needs you: no role is at work there, and the room goes to what the row is about. */
const queueColumns = columns.filter(([key])=>key!=='role'&&key!=='activity');
/** The columns of a section of Now. */
const nowColumns = id => id==='running'?workColumns:id==='needs'?queueColumns:columns;
/** Work in progress (#979): one row per running goal with its stage, who works on it, time in that stage and spend so far. */
const workColumns = [['ticket','Goal or ticket'],['project','Project'],['status','Stage'],['role','Who'],['activity','Latest activity'],['updated','In stage'],['spend','Spend']];
const permissions = {
  yolo:['full access','Workers run with full access and no approval prompts.'],
  mixed:['mixed','Some live workers have full access and others run in the Codex sandbox.'],
  sandboxed:['sandboxed','Codex workers ask for approval before working outside their sandbox.'],
};
/** The signs of the menu (#1234): two tones of one colour. The first two after Usage are the projects' own. */
const glyphs = {
  now:'<path d="M3 14a9.3 9.3 0 1 1 17-1L15 19a4 4 0 0 1-6 0Z" fill="currentColor" fill-opacity=".18" stroke="none"/><path d="M3 13a9 9 0 0 1 17.4-4M21 13a9 9 0 0 1-16 5" opacity=".65"/><path d="M2 13h5l3-7 3.7 11 2.8-6h5"/><circle cx="21" cy="11" r="1.5" fill="currentColor" stroke="none"/>',
  needs:'<path d="M3 9a6 6 0 0 1 6-6h6a6 6 0 0 1 6 6v4a6 6 0 0 1-6 6H9l-5 2 1-4a6 6 0 0 1-2-4Z" fill="currentColor" fill-opacity=".17"/><path d="M12 7v5" stroke-width="2.3"/><circle cx="12" cy="15" r="1.2" fill="currentColor" stroke="none"/>',
  projects:'<path d="m5 7 7-4 7 4q3 1.5 0 3l-7 4-7-4Q2 8.5 5 7Z" fill="currentColor" fill-opacity=".32"/><path d="m3 13 7.5 4.2q1.5.8 3 0L21 13" opacity=".85"/><path d="m3 17 7.5 4q1.5.8 3 0l7.5-4" opacity=".52"/>',
  history:'<circle cx="12" cy="12" r="8.5" fill="currentColor" fill-opacity=".14" stroke="none"/><path d="M3 11a9 9 0 1 1 3 8M2 6l1 5 5-1"/><path d="M12 7v5l4 2" stroke-width="2.15"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  drafts:'<path d="M13 3H8Q3 3 3 8v8q0 5 5 5h8q5 0 5-5v-4" fill="currentColor" fill-opacity=".15"/><path d="m8 16 1-4 9-9q1.4-1.4 3 0t0 3l-9 9-4 1Z" fill="currentColor" fill-opacity=".42"/><path d="m16 5 3 3"/>',
  usage:'<path d="M3 16v-3a2 2 0 0 1 4 0v3a2 2 0 0 1-4 0Z" fill="currentColor" opacity=".55"/><rect x="10" y="6" width="4" height="14" rx="2" fill="currentColor" fill-opacity=".5"/><rect x="17" y="2" width="4" height="15" rx="2" fill="currentColor" fill-opacity=".18"/>',
  cube:'<path d="m4 8 8-5 8 5v9l-8 5-8-5Z" fill="currentColor" fill-opacity=".14"/><path d="m4 8 8 5 8-5m-8 5v9"/>',
  star:'<path d="M4 12h16M12 4v16M6 6l12 12M6 18 18 6"/><circle cx="12" cy="12" r="5" fill="currentColor" stroke="none"/>',
  graph:'<path d="M2 9h5v6H2zM17 2h5v6h-5zM17 16h5v6h-5zM7 12h5m5-7h-5v14h5"/>',search:'<path d="M15.5 10a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0Zm-1.6 3.9L20 20"/>',
  next:'<path d="m9 6 6 6-6 6"/>',layout:'<rect x="2" y="3" width="20" height="18" rx="3"/><path d="M2 9h20M9 9v12m6-12v12"/>',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  for (const [key,value] of Object.entries({width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
    'stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(key,value);
  svg.innerHTML = glyphs[name];
  return svg;
}

/** How long a request has waited for the owner, not when it began to. */
const waited = at => 'waits '+since(at);
/** The sign in a finished row's lamp. */
const lampSigns = {done:'✓',blocked:'×',attention:'!',live:'›'};
const gridKey = 'crucible-dashboard-grid', minColumn = 64;
/** Every column of every grid in its usual order. One arrangement holds for all grids, as one width does (#1234). */
const usualOrder = workColumns.map(([key])=>key);
const nowParts = [['needs','Needs you'],['since','Since you last looked'],['running','Work in progress'],['queued','Up next'],['delivered','Delivered in the last 24 hours']];
/** Filters, sort, column widths and the arrangement live in this browser so a refresh keeps the owner's view of the grids. */
function readGrid() {
  try {
    const saved = JSON.parse(localStorage.getItem(gridKey)??'{}');
    return saved&&typeof saved==='object'&&!Array.isArray(saved) ? saved : {};
  } catch {return {};}
}

/** "2 checks passed", for a step whose every check run has passed. */
const checksPassed = step => {
  const runs = step.checkRuns?.filter(run=>run.repeat!=='on the old version')??[];
  return runs.length&&runs.every(run=>/^pass/.test(run.result))?runs.length+(runs.length===1?' check':' checks')+' passed':'';
};

export function desktopDashboard(root, ui) {
  const {h,empty,external,ownerTarget,decidedLine,placeOf,accentOf,archivedLink,openSheet,hashParams,replaceKeepingScroll} = ui;
  const rail = root.querySelector('.desk-rail'), content = root.querySelector('.desk-content');
  const trackerQueues = new Map();
  let projectSetup;
  const saved = readGrid(), text = value => typeof value==='string' ? value : '';
  const historyView = {search:text(saved.search),project:text(saved.project),status:text(saved.status),
    ...(queueColumns.some(([key])=>key===saved.sort)?{sort:saved.sort,descending:saved.descending!==false}:{sort:undefined,descending:true})};
  // Drafts and Now have a search of their own, so that one on History never hides anything there. The one on Drafts lasts until the page closes.
  const noFilters = () => ({search:'',project:'',status:'',sort:undefined,descending:true}), draftsView = noFilters();
  let filters = historyView;
  const nowView = {search:text(saved.now?.search),project:text(saved.now?.project),status:text(saved.now?.status)};
  const widths = Object.fromEntries(Object.entries(saved.widths??{}).filter(([key,value])=>
    [...columns,...workColumns].some(([name])=>name===key)&&Number.isFinite(value)&&value>=minColumn));
  let sections = arrangement(saved.sections,nowParts.map(([key])=>key)), order = arrangement(saved.order,usualOrder);
  const grid = () => JSON.parse(JSON.stringify({...historyView,now:nowView,widths,sections,order}));
  let lastGrid = grid();
  // Another tab may have stored since: only what this one changed goes over it. A reset replaces the whole arrangement.
  const saveGrid = reset => {
    const mine = grid(), stored = readGrid();
    if (reset) Object.assign(lastGrid,{sections:undefined,order:undefined,widths:stored.widths});
    try {localStorage.setItem(gridKey,JSON.stringify(mergeChanged(mine,lastGrid,stored)));} catch {/* Storage may be disabled; the view lasts for this page. */}
    lastGrid = mine;
  };
  let usage, loom;
  let page, blocks, snapshot, selected, signature, railSignature, rows = [], board, looked, projectId = '', graph, shownTab;
  const sortColumn = () => filters.sort ?? 'updated';
  const sortValue = () => sortColumn()+':'+filters.descending;
  let detailKey, detailTab = 'pipeline', nextTab;
  const usageTab = ticketUsage(ui);
  const button = (text,click,{className='secondary',glyph,focus,...attrs}={}) => h('button',
    {type:'button',class:className,onclick:click,'data-desk-focus':focus,...attrs},glyph?icon(glyph):null,text);
  const mark = block => h('span',{class:'desk-mark',style:'--project:'+accentOf(block.id),'aria-hidden':'true'},icon(placeOf(block.id)%2?'star':'cube'));
  const chip = value => {
    const word = value.pill??pillWord(value.label);
    return h('span',{class:'desk-chip '+value.tone,title:pillTitle(value.label,word)},h('i',{'aria-hidden':'true'}),word);
  };
  const target = row => ({detail:row.goal.id,ticket:row.outcome?.key});
  const openRow = row => {selected=row.id;openSheet(row.url?{tracker:row.id}:target(row));};
  const title = (name, ...actions) => h('header',{class:'desk-heading'},h('div',null,h('h1',null,name)),
    h('div',{class:'desk-heading-actions'},actions));
  const select = (name, options, value, change) => h('select',{'aria-label':name,onchange:event=>change(event.currentTarget.value),
    'data-desk-focus':name},options.map(([id,text])=>h('option',{value:id,selected:id===value},text)));
  const count = value => h('span',{class:'desk-count'},String(value));
  const projectSelect = (change,value=filters.project) => select('Filter by project',[['','All projects'],...blocks.map(block=>[block.id,block.name])],value,
    chosen=>{ui.dropProject();change(chosen);});
  const navigate = (next, project) => {
    // The filters stay as they were set: only History and Drafts read them.
    ui.navigate(next,project);
  };
  function drawRail(needs, full) {
    rail.inert = full;
    const key = JSON.stringify([page,projectId,needs,blocks.map(({id,name,mark,archived})=>[id,name,mark,archived]),ui.archived()]);
    if (railSignature===key) return;
    railSignature = key;
    const focused = rail.contains(document.activeElement) && document.activeElement.dataset.deskFocus;
    rail.replaceChildren(
      h('nav',{'aria-label':'Dashboard'},views.map(([name,label])=>button(
        [h('span',null,label),name==='needs'&&needs?count(needs):null],()=>navigate(name),
        {className:'desk-nav '+name+'-nav',glyph:name,focus:name,'aria-current':page===name?'page':undefined})),
        // A phone has this entry in its header, so the bottom bar keeps its five.
        button(h('span',null,'Usage'),()=>navigate('usage'),{className:'desk-nav usage-nav',glyph:'usage',focus:'usage','aria-current':page==='usage'?'page':undefined})),
      h('nav',{class:'desk-project-nav','aria-label':'Project list'},h('h2',null,'Project list'),
        blocks.map(block=>button([mark(block),h('span',null,block.name),block.archived?h('small',null,'Archived'):null],
          ()=>navigate('project',block.id),{className:'desk-nav desk-project-link',focus:'project:'+block.id,
            'aria-current':page==='project'&&projectId===block.id?'page':undefined})),
        archivedLink()));
    if (focused) restoreFocus(rail,focused);
  }
  function restoreFocus(scope, key, selection) {
    const next = scope.querySelector(`[data-desk-focus="${CSS.escape(key)}"]`);
    next?.focus({preventScroll:true});
    if (selection?.[0]!=null) next?.setSelectionRange(...selection);
  }
  function nowPage(board) {
    const cards=board.map(({id,label,tone})=>button(
      [h('span',null,label,h('strong'),h('small')),icon('next')],()=>{
        const section=content.querySelector('#now-'+id);
        section.focus({preventScroll:true});
        section.scrollIntoView({block:'start'});
      },{className:'desk-metric '+tone,focus:'metric:'+label,'aria-controls':'now-'+id}));
    loom?.dispose();
    loom=createLoom();
    loom.counts=cards.map((card,index)=>loom.count(card,index));
    // The controls outlive this board: a snapshot update keeps the page and swaps the board, so they filter the current one.
    const refilter = () => {saveGrid();refreshNow(currentBoard());refreshSince();};
    const search = h('input',{type:'search',placeholder:'Search tickets…','aria-label':'Search tickets',value:nowView.search,
      'data-desk-focus':'search',oninput:event=>{nowView.search=event.currentTarget.value;refilter();}});
    const list=h('ul',{class:'now-since-list'}), dialog=layoutDialog();
    const parts={since:h('section',{id:'now-since',class:'now-since','aria-labelledby':'now-since-heading'},
      h('h2',{id:'now-since-heading'},'Since you last looked'),h('p',{class:'now-since-when muted'}),h('div',{class:'now-since-feed'},list))};
    loom.events=loom.timeline(list,()=>[...list.querySelectorAll('.now-since-item')]);
    for(const {id,label} of board)parts[id]=h('section',{id:'now-'+id,'data-now-section':id,
      'aria-labelledby':'now-heading-'+id,tabIndex:-1},h('h2',{id:'now-heading-'+id},label),
      // Needs you starts with what stops all work, and says where to answer (#977).
      id==='needs'?h('div',{class:'now-stop'}):null,
      id==='needs'?h('div',{class:'now-answer-where'}):null,
      h('div',{class:'now-table-wrap'},queueTable(false,nowColumns(id)),h('p',{class:'now-empty muted'})));
    return [title('Now'),h('nav',{class:'desk-metrics','aria-label':'Now sections'},cards),
      h('div',{class:'desk-filters now-filters',role:'search','aria-label':'Filter tickets'},
        h('label',{class:'desk-search'},icon('search'),search),
        projectSelect(value=>{nowView.project=value;refilter();},nowView.project),
        select('Filter by status',nowStatuses(board),nowView.status,value=>{nowView.status=value;refilter();}),
        button(h('span',null,'Layout'),()=>dialog.showModal(),{className:'secondary now-layout',glyph:'layout',focus:'layout','aria-label':'Layout','aria-haspopup':'dialog'})),
      // Unless the owner moved them: Needs you first, then what happened since this browser last looked (#980).
      h('div',{class:'now-board'},sections.map(id=>parts[id])),dialog];
  }
  /** Arranges Now's sections and the columns of the grids, for this browser only (#1234). */
  function layoutDialog() {
    const lists=h('div');
    const move=(kind,keys,key,step)=>{
      const from=keys.indexOf(key);
      keys.splice(from+step,0,...keys.splice(from,1));
      saveGrid();arrange();draw();
      const [same,other]=[step,-step].map(way=>lists.querySelector(`[data-move="${kind}:${key}:${way}"]`));
      (same.disabled?other:same).focus();
    };
    const group=(kind,name,keys,names)=>h('fieldset',{class:'layout-'+kind},h('legend',null,name),h('ol',null,keys.map((key,index)=>h('li',null,h('span',null,names.get(key)),
      [[-1,'up','↑'],[1,'down','↓']].map(([step,word,sign])=>h('button',{type:'button',class:'secondary','data-move':[kind,key,step].join(':'),
        'aria-label':'Move '+names.get(key)+' '+word,disabled:!keys[index+step],onclick:()=>move(kind,keys,key,step)},sign))))));
    const columnNames=new Map(columns);
    columnNames.set('ticket','Ticket or goal').set('status','Status or stage').set('role','Current step or who').set('updated','Time').set('spend','Spend');
    const draw=()=>lists.replaceChildren(group('sections','Sections',sections,new Map(nowParts)),group('columns','Columns, in every table',order,columnNames));
    draw();
    const close=()=>dialog.close();
    const dialog=h('dialog',{class:'layout-dialog','aria-labelledby':'layout-title',onclick:event=>{if(event.target===dialog)close();}},
      h('div',null,h('header',null,h('h2',{id:'layout-title'},'Layout'),h('button',{type:'button',class:'secondary',onclick:close},'Close')),
        h('p',{class:'muted'},'Kept in this browser.',h('span',{class:'layout-columns'},' You can also drag a column heading to move it, or its edge to resize it.')),lists,
        h('button',{type:'button',class:'secondary',onclick:()=>{
          sections=nowParts.map(([key])=>key);order=[...usualOrder];
          for(const key of Object.keys(widths)){delete widths[key];for(const col of content.querySelectorAll('col.desk-col-'+key))col.style.removeProperty('width');}
          saveGrid(true);arrange();draw();
        }},'Reset layout')));
    return dialog;
  }
  /** Puts sections, headings and cells that are already on the page in the arranged order; nothing is drawn again. */
  function arrange() {
    const now=content.querySelector('.now-board');
    if(now)orderChildren(now,sections.map(id=>now.querySelector(':scope > #now-'+id)),now.firstElementChild);
    for(const table of content.querySelectorAll('.desk-table')){
      for(const parent of [table.querySelector('colgroup'),table.tHead.rows[0],...table.querySelectorAll('[data-desk-row]')]){
        const byKey=new Map([...parent.children].map(node=>[node.dataset.column,node]));
        orderChildren(parent,order.map(key=>byKey.get(key)).filter(Boolean),parent.firstElementChild);
      }
    }
  }
  const arranged = shown => order.map(key=>shown.find(([name])=>name===key)).filter(Boolean);
  const sinceLabels = {yours:['Needs you','attention'],delivered:['Delivered','done'],unchanged:['No change','quiet'],cancelled:['Cancelled','quiet'],ended:['Ended','quiet'],failed:['Failed','blocked'],said:['You decided','done'],decided:['Decided for you','attention']};
  function sinceItem(item) {
    const [label,tone] = sinceLabels[item.kind], name = [item.ticket,item.title].filter(Boolean).join(' ');
    // A decision opens its row in the Superagent action log; a delivery or a failure opens its goal.
    const target = item.row ? h('a',{class:'desk-link',href:'/superagent?decision='+encodeURIComponent(decisionKey(item.row)),'data-desk-focus':'since:'+decisionKey(item.row)},name)
      : button(name,()=>openSheet({detail:item.goal}),{className:'desk-link',focus:'since:'+item.goal});
    const said = item.row&&item.text!==item.title ? item.row.decision&&item.row.decision!=='As owner' ? item.text : actionTitle(item.row) : '';
    const note = item.row ? (item.said?(item.kind==='cancelled'?'by you, ':'')+'passed on by '+item.superagent:(item.kind==='cancelled'?'by ':'for you by ')+item.superagent)+(said?': '+said:'') : ['delivered','failed','yours','ended','unchanged'].includes(item.kind) ? item.text : '';
    return h('li',{class:'now-since-item '+tone,'data-since-kind':item.kind,onclick:event=>{if (!event.target.closest('button,a')) target.click();}},chip({label,tone}),
      h('span',{class:'now-since-project muted'},item.projectName??''),h('div',{class:'now-since-what'},target,note?h('span',{class:'now-since-note'},note):null),
      h('time',{dateTime:item.at,title:item.at,class:'muted'},clock(item.at)));
  }
  /** The timeline follows the page's filters; without one it says how much happened. */
  function refreshSince() {
    const filtering = !!(nowView.search.trim()||nowView.project||nowView.status);
    const feed = sinceLastLooked(snapshot,looked.since,looked.projects,8,filtering?item=>
      nowMatches(item,sinceLabels[item.kind][0],[item.ticket,item.title,item.names,item.projectName,item.text,item.superagent]):undefined);
    const section = content.querySelector('#now-since'), key = JSON.stringify([feed,filtering,new Date().toDateString()]);
    if (!section||section.dataset.key===key) return;
    section.dataset.key = key;
    const {counts} = feed;
    const tally = filtering ? feed.total+(feed.total===1?' matching event':' matching events')
      : [[counts.delivered,'delivered'],[counts.unchanged,'without a change'],[counts.cancelled,'cancelled'],[counts.ended,'ended'],[counts.failed,'failed'],[counts.yours,'waiting for you'],[counts.said,'decided by you'],[counts.decided,'decided for you']]
        .filter(([value])=>value).map(([value,word])=>value+' '+word).join(' · ');
    setText(section.querySelector('.now-since-when'),
      (feed.first?'First look from this browser: the last 24 hours':'Since '+clock(feed.since))+(tally?' · '+tally:'')+'.');
    const empty = filtering ? 'No events match your filters.'
      : feed.first ? 'No goal ended and nothing was decided for you in the last 24 hours.' : 'Nothing new since you last looked.';
    section.toggleAttribute('data-empty',!feed.items.length);
    const list = section.querySelector('.now-since-list'), focused = list.contains(document.activeElement)&&document.activeElement.dataset.deskFocus;
    list.replaceChildren(...(feed.items.length?feed.items.map(sinceItem):[h('li',{class:'muted'},empty)]),
      feed.more?h('li',{class:'muted'},feed.more+' more in ',button('History',()=>navigate('history'),{className:'desk-link',focus:'since:history'}),
        ' and the ',h('a',{class:'desk-link',href:'/superagent','data-desk-focus':'since:log'},'Superagent action log'),'.'):'');
    if (focused) restoreFocus(list,focused);
    loom.events.update();
  }
  /** Whether a row or an event passes Now's three filters: its project, the word its chip shows, and every word typed. */
  function nowMatches({project,statuses=[]}, label, texts) {
    const text = [label,pillWord(label),...texts].join(' ').toLocaleLowerCase();
    return (!nowView.project||project===nowView.project)&&(!nowView.status||label===nowView.status||statuses.includes(nowView.status))&&
      nowView.search.toLocaleLowerCase().trim().split(/\s+/).every(word=>text.includes(word));
  }
  /** Since when all work stands still, or undefined while it goes on. */
  const stoodSince = () => snapshot?.standstill ? snapshot.stop?.since??snapshot.at : undefined;
  function currentBoard() {return board;}
  /** Now filters by the status its chips show, so Paused rows can be picked out too. */
  function nowStatuses(board) {
    const events = sinceLastLooked(snapshot,looked.since,looked.projects).counts;
    const labels = new Set([...board.flatMap(({rows})=>rows.flatMap(row=>[row.chip.label,...row.statuses??[]])),...Object.keys(sinceLabels).filter(kind=>events[kind]).map(kind=>sinceLabels[kind][0])]);
    if (nowView.status) labels.add(nowView.status);
    return [['','All statuses'],...[...labels].sort().map(label=>[label,label])];
  }
  function refreshNow(board) {
    // Whatever stands under Needs you needs the owner, also a draft or a stuck ticket, whose pill says something else.
    const matches = (row,id) => nowMatches(row,id==='needs'&&nowView.status==='Needs you'?nowView.status:row.chip.label,[row.chip.label,row.ticket,row.title,row.names,row.summary,row.projectName,row.status,row.role,row.who,row.currentStep,row.activity,row.wants,row.outcome?.handLandingNotice]);
    for (const [index,{id,label,rows:all}] of board.entries()) {
      const items = all.filter(row=>matches(row,id)), count = items.length+board[index].count-all.length, places = id==='needs'?answerPlaces(items):{rows:[]};
      const card=content.querySelector(`[data-desk-focus="metric:${label}"]`), section=content.querySelector('#now-'+id);
      const changed=card.querySelector('strong').textContent!==String(count);
      setText(card.querySelector('strong'),String(count));
      // A filter narrows the count, and the card still says of how many.
      setText(card.querySelector('small'),count===board[index].count?'':'of '+board[index].count);
      for (const part of [card,section]) part.toggleAttribute('data-empty',!count);
      if(changed)loom.counts[index].update();
      const table=section.querySelector('table'), body=table.tBodies[0];
      table.hidden=!items.length;
      const message=section.querySelector('.now-empty');
      message.hidden=!!items.length;
      if (id==='needs') {
        // An empty list is no good news while a card says what is wrong.
        const {stop}=snapshot, box=section.querySelector('.now-stop'), card=JSON.stringify(stop??null);
        if (box.dataset.key!==card) {box.dataset.key=card;box.replaceChildren(...stop?[stopCard(h,stop)]:[]);}
        section.querySelector('.now-table-wrap').hidden=!items.length&&!!stop;
        // The card already says that no chat takes the answer.
        const where=section.querySelector('.now-answer-where'), shared=stop?.chat?undefined:places.shared, key=JSON.stringify(shared??null);
        if (where.dataset.key!==key) {where.dataset.key=key;where.replaceChildren(...shared?[answerWhere(h,shared.chats,shared.projects)]:[]);}
      }
      const filtered = nowView.search.trim()||nowView.project||nowView.status;
      setText(message,filtered?'Nothing here matches your filters.':{needs:'Nothing needs your attention.',running:'Nothing is running.',queued:'No tickets are queued.',
        delivered:'No deliveries in the last 24 hours.'}[id]);
      const current=new Map([...body.rows].map(node=>[node.dataset.deskRow,node]));
      const nodes=items.map((row,index)=>{
        const node=current.get(row.id)??createRow(row,true,nowColumns(id));
        updateRow(node,row,true,places.rows[index]);
        return node;
      });
      orderChildren(body,nodes,body.firstElementChild);
    }
  }
  function queueTable(sortable=true,shown=queueColumns) {
    const headings=arranged(shown).map(([key,label])=>{
      const name=sortable||shown===workColumns?label:({role:'Current step',updated:'Time'}[key]??label);
      const control=sortable?button([name,h('span',{'aria-hidden':'true'})],()=>{
        filters.descending = key===sortColumn() ? !filters.descending : key==='updated';
        filters.sort = key;saveGrid();refreshQueue('sort:'+key);
      },{className:'desk-sort',focus:'sort:'+key}):name;
      const heading=h('th',{scope:'col',role:'columnheader','aria-label':name,title:'Drag to move this column, or press Alt and an arrow key','data-sort':key,'data-column':key},control,resizeHandle(key,name));
      movable(heading,key);
      headingSizes.observe(heading,{box:'border-box'});
      return heading;
    });
    return h('table',{class:'desk-table',role:'table','aria-label':'Tickets'},
      h('colgroup',null,arranged(shown).map(([key])=>h('col',{class:'desk-col-'+key,'data-column':key,style:widths[key]?'width:'+widths[key]+'px':undefined}))),
      h('thead',{role:'rowgroup'},h('tr',{role:'row'},headings)),
      sortable?null:h('tbody',{role:'rowgroup'}));
  }
  /** Moves a column to where another one is; both stay in the grids that show them. */
  function moveColumn(key, to) {
    const place = order.indexOf(to);
    order.splice(order.indexOf(key),1);
    order.splice(place,0,key);
    saveGrid();arrange();
  }
  /** A heading moves with the mouse or a pen, or with Alt and an arrow key from its controls. A finger scrolls; the Layout panel serves it. */
  function movable(heading, key) {
    const siblings = () => [...heading.parentElement.children];
    let dragged = false;
    heading.addEventListener('pointerdown',event=>{
      dragged = false;
      if (event.button!==0||event.pointerType==='touch'||event.target.closest('.desk-resize')) return;
      const from = event.clientX;
      let over = heading;
      const aim = next => {
        if (over!==next) over.classList.remove('desk-drop');
        over = next;
        over.classList.toggle('desk-drop',over!==heading);
        heading.classList.add('desk-moving');
      };
      const move = other => {
        if (!dragged&&Math.abs(other.clientX-from)<6) return;
        // Taken only now: a plain click must still reach the sort button.
        if (!dragged) {dragged = true;heading.setPointerCapture(event.pointerId);}
        aim(siblings().find(node=>{const {left,right} = node.getBoundingClientRect();return other.clientX>=left&&other.clientX<right;})??over);
      };
      const stop = drop => {
        ended.abort();
        heading.classList.remove('desk-moving');over.classList.remove('desk-drop');
        if (drop&&dragged&&over!==heading&&over.isConnected) moveColumn(key,over.dataset.column);
      };
      const ended = new AbortController(), {signal} = ended;
      addEventListener('pointermove',move,{signal});
      addEventListener('pointerup',()=>stop(true),{signal});
      addEventListener('pointercancel',()=>stop(false),{signal});
      addEventListener('keydown',other=>{if (dragged&&other.key==='Escape') {other.preventDefault();other.stopPropagation();stop(false);}},{signal,capture:true});
    });
    heading.addEventListener('click',event=>{if (dragged) {dragged = false;event.preventDefault();event.stopPropagation();}},true);
    heading.addEventListener('keydown',event=>{
      const step = {ArrowLeft:-1,ArrowRight:1}[event.key];
      if (!step||!event.altKey) return;
      event.preventDefault();event.stopPropagation(); // Alt and an arrow is also the browser's Back
      const list = siblings(), next = list[list.indexOf(heading)+step], control = document.activeElement;
      if (next) {moveColumn(key,next.dataset.column);control.focus();}
    },true);
  }
  function setWidth(key, pixels) {
    widths[key] = Math.round(Math.max(minColumn,pixels));
    for (const col of content.querySelectorAll('col.desk-col-'+key)) col.style.width = widths[key]+'px';
  }
  /** A handle tells screen readers how wide its column is now; the widest it can be is its whole grid. */
  function announceWidth(heading) {
    const handle = heading.querySelector('.desk-resize'), width = Math.round(heading.getBoundingClientRect().width);
    if (!handle||!width) return; // not on screen
    handle.setAttribute('aria-valuemin',String(Math.min(minColumn,width)));
    handle.setAttribute('aria-valuemax',String(Math.max(width,Math.round(heading.closest('table').getBoundingClientRect().width))));
    handle.setAttribute('aria-valuenow',String(width));
  }
  // Every heading is watched: a resize also narrows or widens its neighbours, and so does the window.
  const headingSizes = new ResizeObserver(entries=>{for (const {target} of entries) announceWidth(target);});
  function resizeHandle(key, label) {
    const handle = h('span',{class:'desk-resize',role:'separator','aria-orientation':'vertical','aria-label':'Resize '+label+' column',
      tabIndex:0,title:'Drag to resize, double-click to reset','data-resize':key});
    const current = () => handle.parentElement.getBoundingClientRect().width;
    const announce = () => announceWidth(handle.parentElement);
    handle.addEventListener('focus',announce);
    handle.addEventListener('pointerdown',event=>{
      // Only the primary button drags; a right-click opens the menu and must not leave a drag running.
      if (event.button!==0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const x = event.clientX, width = current();
      const move = other => setWidth(key,width+other.clientX-x);
      // Capture ends on pointerup, pointercancel, or when a re-render removes the handle.
      const stop = () => {
        handle.removeEventListener('pointermove',move);
        handle.removeEventListener('lostpointercapture',stop);
        saveGrid();
      };
      handle.addEventListener('pointermove',move);
      handle.addEventListener('lostpointercapture',stop);
    });
    handle.addEventListener('dblclick',()=>{
      delete widths[key];
      for (const col of content.querySelectorAll('col.desk-col-'+key)) col.style.removeProperty('width');
      saveGrid();
    });
    handle.addEventListener('keydown',event=>{
      const step = {ArrowLeft:-16,ArrowRight:16}[event.key];
      if (step===undefined) return;
      event.preventDefault();
      setWidth(key,current()+step);saveGrid();announce();
    });
    return handle;
  }
  /** A caption with how many rows stand under it, such as "Today · 5". */
  function createGroup() {
    return h('tbody',{role:'rowgroup'},h('tr',{class:'desk-group',role:'row'},h('th',{class:'desk-cap',scope:'rowgroup',role:'rowheader',colSpan:queueColumns.length})));
  }
  function createRow(row,now=false,shown=queueColumns) {
    // A reused node opens the row it shows now (node.row, set by updateRow), not the one it was created for.
    const ticket = button([now?null:h('span',{class:'desk-lamp','aria-hidden':'true'}),h('span',{class:'desk-ticket-number'}),h('strong')],()=>openRow(node.row),
      {className:'desk-ticket',focus:'row:'+row.id});
    const node = h('tr',{role:'row','data-desk-row':row.id,class:row.sub?'desk-contributor':undefined,
      onclick:event=>{if (!event.target.closest('button,a')) {ticket.focus();ticket.click();}}},
      arranged(shown).map(([key])=>h('td',{role:'cell',class:'desk-cell-'+key,'data-column':key},
        h('div',{class:key==='activity'?'desk-cell-value desk-activity-cell':'desk-cell-value'},key==='ticket'?ticket:null))));
    node.row = row;
    // By name and not by place: the owner may have moved the columns.
    node.values = Object.fromEntries([...node.cells].map(cell=>[cell.dataset.column,cell.lastElementChild]));
    return node;
  }
  function updateRow(node, row, now=false, place=undefined) {
    node.row = row;
    const {ticket,project,status,role,activity,updated,spend} = node.values;
    const link = ticket.firstElementChild, number = link.querySelector('.desk-ticket-number'), lamp = link.querySelector('.desk-lamp');
    if (lamp) {lamp.dataset.tone = row.chip.tone;setText(lamp,lampSigns[row.chip.tone]??'·');}
    setText(number,row.ticket||(now||row.goal?.state==='planning'?'':'—'));
    if (number.title!==(row.ticket??'')) number.title = row.ticket??'';
    setText(link.lastElementChild,row.title);
    const tooltip=row.summary?row.title+'\n'+row.summary:row.title;
    if (link.title!==tooltip) link.title = tooltip;
    const landing=row.outcome?.handLandingNotice;
    const landingNote=ticket.querySelector('.desk-landing-note');
    if(landing&&!landingNote)ticket.append(h('p',{class:'muted desk-landing-note'},landing));
    else if(!landing)landingNote?.remove();
    if((ticket.dataset.wants??'')!==(row.wants??'')){
      ticket.querySelector('.desk-row-wants')?.remove();
      ticket.dataset.wants=row.wants??'';
      if(row.wants)link.after(h('p',{class:'muted desk-row-wants',title:row.wants},row.wants));
    }
    const stagesKey=row.stages?JSON.stringify(row.stages):'';
    if((ticket.dataset.stages??'')!==stagesKey){
      ticket.querySelector('.desk-row-stages')?.remove();
      ticket.dataset.stages=stagesKey;
      if(stagesKey)link.after(h('ul',{class:'muted desk-row-stages'},row.stages.map(stage=>h('li',{title:stage},stage))));
    }
    const placeKey=place?.chats?JSON.stringify(place):'';
    if((ticket.dataset.answerPlace??'')!==placeKey){
      ticket.querySelector('.desk-answer-place')?.remove();
      ticket.dataset.answerPlace=placeKey;
      if(placeKey)ticket.append(h('div',{class:'muted desk-answer-place'},answerWhere(h,place.chats,place.projects,true)));
    }
    // An answer to an earlier question says nothing about what waits now.
    const newer=row.sub?undefined:(row.outcome??row.goal)?.runAgain;
    if((ticket.dataset.runAgain??'')!==(newer?.id??'')){
      ticket.querySelector('.desk-run-again')?.remove();
      ticket.dataset.runAgain=newer?.id??'';
      if(newer)ticket.append(h('p',{class:'muted desk-run-again'},button(runAgainText({runAgain:newer}),()=>openSheet({detail:(node.row.outcome??node.row.goal).runAgain.id}),{className:'desk-link'})));
    }
    const pullKey=row.pullRequest?JSON.stringify([row.pullRequest.url,row.pullRequest.name,row.pullRequest.text]):'';
    if((ticket.dataset.pullRequest??'')!==pullKey){
      ticket.querySelector('.desk-pull-request')?.remove();
      ticket.dataset.pullRequest=pullKey;
      if(pullKey)link.after(pullRequestLine(ui,row.pullRequest));
    }
    const answer=row.sub||row.bucket==='needs'||newer?undefined:(row.outcome??row.goal)?.superagentAnswer;
    if(ticket.dataset.superagentAnswer!==String(answer?.id??'')){
      ticket.querySelector('.superagent-attribution')?.remove();
      ticket.dataset.superagentAnswer=String(answer?.id??'');
      if(answer)ticket.append(superagentDecisionLink(h,answer));
    }
    setText(project,row.projectName??row.project??'');
    if (project.title!==project.textContent) project.title = project.textContent;
    const statusKey = JSON.stringify([row.chip.tone,row.chip.label,row.pill]);
    if (status.dataset.chip!==statusKey) {
      status.dataset.chip = statusKey;
      status.replaceChildren(chip({...row.chip,pill:row.pill}));
    }
    const step=now?row.who??row.currentStep:undefined;
    const roleKey = JSON.stringify([row.role,row.since,step]);
    if (role&&role.dataset.role!==roleKey) {
      role.dataset.role = roleKey;
      role.title = step??row.role;
      role.replaceChildren(role.title||'—',!now&&row.since?ui.live(row.since,' · '):'');
    }
    const activityKey = JSON.stringify([row.active,row.activity]);
    if (activity&&activity.dataset.activity!==activityKey) {
      activity.dataset.activity = activityKey;
      activity.title = row.activity||'';
      activity.replaceChildren(...(row.active&&row.activity?[h('i',{'aria-hidden':'true'})]:[]),row.activity||'—');
    }
    if (spend) {
      setText(spend,row.spend);
      spend.classList.toggle('unknown',row.spend==='None recorded');
      if (spend.title!==row.spendTitle) spend.title = row.spendTitle;
    }
    if (now&&row.since) {
      if(updated.dataset.stepStartedAt!==row.since){
        updated.dataset.stepStartedAt=row.since;
        const time=h('time',{dateTime:row.since,title:'Time in this step'});
        time.append(ui.live(row.since,'','',true));
        updated.replaceChildren(time);
      }
    } else if (row.bucket==='running') {
      delete updated.dataset.stepStartedAt;
      setText(updated,'—');
    } else {
      delete updated.dataset.stepStartedAt;
      if (row.updated) {
        const time = updated.firstElementChild??h('time');
        if (!time.isConnected) updated.replaceChildren(time);
        time.dateTime = row.updated;
        time.title = clock(row.updated)+' · '+row.updated;
        const said = ago(row.updated), dated = page==='history'&&sortColumn()==='updated';
        setText(time,dated?said.replace(/^yesterday /,''):said); // its caption already says Yesterday
      } else setText(updated,'—');
    }
  }
  function setText(node, value) {
    if (node.textContent!==value) node.textContent = value;
  }
  function orderChildren(parent, nodes, first) {
    let cursor = first;
    for (const node of nodes) {
      if (node===cursor) cursor = cursor.nextElementSibling;
      else parent.insertBefore(node,cursor);
    }
    while (cursor) {
      const next = cursor.nextElementSibling;
      cursor.remove();cursor = next;
    }
  }
  function refreshQueue(focus) {
    const mount = content.querySelector('.desk-table-wrap');
    const table = mount.querySelector('table');
    const focused = table.contains(document.activeElement)?document.activeElement:null;
    const sort = sortColumn();
    // Newest or oldest first reads by day; any other order is one list. Drafts stand by what they wait for.
    const caption = page==='drafts' ? row=>row.goal.waitsForGoal ? 'Waiting for another goal' : row.goal.state==='question' ? 'Waiting for your reply' : 'Saved for later'
      : row=>sort==='updated' ? dayName(row.updated) : 'All';
    const visible = queueGroups(rows,{...filters,sort},caption);
    const bodies = new Map([...table.tBodies].map(body=>[body.dataset.group,body]));
    const currentRows = new Map([...table.querySelectorAll('[data-desk-row]')].map(node=>[node.dataset.deskRow,node]));
    const shown = visible.map(({label,rows:items})=>{
      const body = bodies.get(label)??createGroup();
      body.dataset.group = label;
      body.setAttribute('aria-label',label);
      const header = body.firstElementChild;
      setText(header.firstElementChild,label+' · '+items.length);
      const nodes = items.map(row=>{
        const node = currentRows.get(row.id)??createRow(row);
        updateRow(node,row);
        return node;
      });
      orderChildren(body,nodes,header.nextElementSibling);
      return body;
    });
    orderChildren(table,shown,table.tHead.nextElementSibling);
    for (const cell of table.tHead.querySelectorAll('th')) {
      const sorted = cell.dataset.sort===sort;
      if (sorted) cell.setAttribute('aria-sort',filters.descending?'descending':'ascending');
      else cell.removeAttribute('aria-sort');
      setText(cell.querySelector('button span'),sorted?(filters.descending?'↓':'↑'):'↕');
    }
    const total = visible.reduce((sum,group)=>sum+group.rows.length,0);
    const message = mount.querySelector('.empty');
    if (total) message?.remove();
    else {
      const text = rows.length?'No tickets match your filters.':'There are no tickets here yet.';
      if (message) setText(message.firstElementChild,text);
      else mount.append(empty(text));
    }
    setText(content.querySelector('.desk-queue-total'),total+(total===1?' entry':' entries'));
    content.querySelector('.desk-sort-select').value = sortValue();
    refreshQuestions(visible.flatMap(group=>group.rows));
    if (focus || (focused && document.activeElement!==focused)) restoreFocus(mount,focus??focused.dataset.deskFocus);
  }
  /** What the drafts ask, and where to answer: the answer to a draft goes through the same chat as any other. */
  function refreshQuestions(shown) {
    const box = content.querySelector('.desk-questions');
    if (!box) return;
    const asked = shown.filter(({goal})=>goal.state==='question'&&goal.question), places = answerPlaces(asked);
    // The minute's redraw must not drop text the reader selected here.
    const key = JSON.stringify([asked.map(({title,goal})=>[title,goal.question]),places]);
    if (box.dataset.key===key) return;
    box.dataset.key = key;
    box.hidden = !asked.length;
    box.replaceChildren(h('h2',{id:'desk-questions-title'},'Open questions'),...asked.map((row,index)=>h('div',null,
      h('strong',null,row.title),h('p',{class:'desk-question'},row.goal.planningQuestion?.text||row.goal.question),
      places.rows[index]?.chats?answerWhere(h,places.rows[index].chats,places.rows[index].projects,true):null)),
    ...places.shared?[answerWhere(h,places.shared.chats,places.shared.projects)]:[]);
  }
  function queueStatuses() {
    const statuses = [...new Set(rows.map(row=>row.status))].sort().map(word=>[word,word]);
    if (filters.status&&!statuses.some(([id])=>id===filters.status)) statuses.push([filters.status,filters.status]);
    return [['','All statuses'],...statuses];
  }
  function updateOptions(name, options, value) {
    const field = content.querySelector(`select[data-desk-focus="${name}"]`);
    if (!field) return;
    if (JSON.stringify([...field.options].map(option=>[option.value,option.text]))!==JSON.stringify(options))
      field.replaceChildren(...options.map(([id,text])=>new Option(text,id)));
    field.value = value;
  }
  function tablePage() {
    const label = page==='history' ? 'History' : 'Drafts', searched = page==='history' ? 'Search tickets' : 'Search drafts';
    const search = h('input',{type:'search',placeholder:searched+'…','aria-label':searched,value:filters.search,
      'data-desk-focus':'search',oninput:event=>{filters.search=event.currentTarget.value;saveGrid();refreshQueue();}});
    const sortOptions = queueColumns.flatMap(([key,name])=>[[key+':false',name+' ↑'],[key+':true',name+' ↓']]);
    const sort = select('Sort tickets',sortOptions,sortValue(),value=>{
      const [key,descending] = value.split(':');
      filters.sort = key;
      filters.descending = descending==='true';saveGrid();refreshQueue();
    });
    sort.className = 'desk-sort-select';
    return [title(label),
      h('section',{class:'desk-queue','aria-label':'Ticket queue'},h('div',{class:'desk-filters'},
        h('label',{class:'desk-search'},icon('search'),search,h('kbd',{'aria-hidden':'true'},'/')),
        projectSelect(value=>{filters.project=value;saveGrid();refreshQueue();}),
        page==='drafts'?null:select('Filter by status',queueStatuses(),filters.status,value=>{filters.status=value;saveGrid();refreshQueue();}),
        sort,
        h('span',{class:'desk-queue-total muted','aria-live':'polite'})),
      h('div',{class:'desk-table-wrap'},queueTable())),
      page==='drafts'?h('section',{class:'desk-card desk-questions','aria-labelledby':'desk-questions-title'}):null,
      h('p',{class:'desk-queue-foot'},h('span',{class:'desk-shortcuts'},h('kbd',null,'J'),h('kbd',null,'K'),' Move ',h('kbd',null,'Enter'),' Open'))];
  }
  function attentionData() {
    const cases = blocks.flatMap(block=>block.attention.map(entry=>({...entry,block}))).sort(longestWaitFirst);
    const decisions = blocks.flatMap(block=>block.running.flatMap(goal=>goal.outcomes.filter(outcome=>outcome.decided)
      .map(outcome=>({block,goal,outcome}))));
    return {cases,decisions};
  }
  /** What a request asks for, in a few words. */
  const requestStatus = ({content:{ruleCard,kind},goal,outcome},value) => {
    const {rounds=0} = outcome??goal;
    if (value.label==='Waiting') return value.label; // answered already, and on its way to the worker
    return ruleCard ? 'Review proposed ruling' : goal.draft ? 'Draft question' : kind==='question' ? 'Waits for your answer' : kind==='approval' ? 'Asks for approval'
      : value.tone==='blocked'&&rounds ? 'Blocked after '+plural(rounds,'repair') : value.label;
  };
  /** One row per request; its ticket's page lists the ways to answer it (#1234). */
  function needsPage({cases,decisions:applied}) {
    const {stop} = snapshot, places = stop?.chat?{rows:[]}:answerPlaces(cases.map(({goal,block})=>({goal,projectName:block.name}))), total = needsTotal(snapshot,blocks);
    const requests = cases.map((card,index)=>{
      const {block,goal,outcome,content:{kind}} = card;
      const value = outcome?outcomeStatus(outcome,card):goalStatus(goal,card), at = waitsSince(card), place = places.rows[index];
      return h('li',{class:'desk-case desk-request '+value.tone,'data-goal':goal.id,'data-outcome':outcome?.key,'data-need-key':card.key,'data-need':kind},
        h('div',{class:'desk-request-meta'},h('span',null,block.name+' · '+(value.wholeGoalHold?'Goal':card.trackerLabel||(goal.draft?'Draft':'Goal'))),
          at?h('time',{dateTime:at,title:at},waited(at)):null),
        h('h3',null,button(plainText(card.title),()=>openSheet(ownerTarget(card)),{className:'desk-request-open',focus:'need:'+card.key})),
        h('p',{class:'need-summary'},needLine(card)),
        place?.chats?answerWhere(h,place.chats,place.projects,true):null,
        h('span',{class:'desk-request-status',title:statusHint(value.label)},requestStatus(card,value)),icon('next'));
    });
    const decisions = applied.map(({block,goal,outcome})=>
      h('li',{class:'desk-request done'},h('div',{class:'desk-request-meta'},h('span',null,block.name+' · '+ticketLabel(outcome))),
        h('h3',null,button(plainText(outcome.title||ticketLabel(outcome)),()=>openSheet({detail:goal.id,ticket:outcome.key}),{className:'desk-request-open',focus:'decision:'+goal.id+'/'+outcome.key})),
        decidedLine({goal,outcome,decided:outcome.decided}),icon('next')));
    return [title('Needs you',total?chip({label:total===cases.length?plural(total,'request'):total+' waiting',tone:'attention'}):null),
      h('section',{'aria-label':'Action required'},stop?stopCard(h,stop):null,places.shared?answerWhere(h,places.shared.chats,places.shared.projects):null,
        requests.length?h('ul',{class:'desk-requests'},requests):stop?null:empty('Nothing needs you right now.')),
      decisions.length?h('section',{'aria-labelledby':'desk-applied'},h('h2',{id:'desk-applied',class:'desk-cap'},'Applied decisions · '+decisions.length),
        h('ul',{class:'desk-requests'},decisions)):null];
  }
  function trackerQueue(project) {
    const previous = trackerQueues.get(project);
    if (previous?.pending || (previous?.expires??0)>Date.now()) return previous.value;
    const entry = {pending:true,value:previous?.value};
    trackerQueues.set(project,entry);
    void ui.loadTrackerQueue(project).then(value=>{entry.value=value;}).finally(()=>{
      entry.pending = false;
      entry.expires = Date.now()+30_000;
      if (page==='now'||page==='projects'&&projectId===project) ui.render();
    });
    return entry.value;
  }
  /** The page's head, over the graph. The graph itself stays in place while the page is open: a drag, its zoom and its focus outlive an update. */
  function projectsHead(block) {
    return [h('div',{class:'desk-heading'},h('div',null,h('h1',null,'Projects')),h('div',{class:'desk-heading-actions'},
        h('a',{class:'desk-link',href:'/knowledge?'+new URLSearchParams({project:block.id})},'Knowledge'),
        h('a',{class:'desk-link',href:'/project?'+new URLSearchParams({project:block.id})+'#recommendations=1'},'Recommendations'),
        h('a',{class:'desk-link',href:'/project?'+new URLSearchParams({project:block.id})},'Project details'))),
      h('nav',{class:'desk-project-tabs','aria-label':'Projects','data-scroll-key':'project-tabs'},blocks.map(item=>button(
        item.name,()=>navigate('projects',item.id),
        {className:'desk-project-tab',focus:'tab:'+item.id,title:item.line,'aria-current':item.id===block.id?'page':undefined})),archivedLink()),
      block.details?h('p',{class:'desk-project-summary muted'},block.details):null,
      // Project details lists them; the map needs the screen (#1086). A project whose folder is gone still says so here.
      block.missing?h('p',{class:'desk-setup-notes',role:'status'},block.warnings):
      block.warnings.length?h('p',{class:'desk-setup-notes'},h('a',{class:'desk-link',href:'/project?'+new URLSearchParams({project:block.id})},plural(block.warnings.length,'setup note'))):null].filter(Boolean);
  }
  function showProjects(block, queue, full) {
    graph ??= projectGraphPanel({...ui,
      foot:()=>getComputedStyle(rail).position==='fixed' ? rail.offsetHeight : innerWidth<1024 ? 0 : 14+Math.ceil(document.getElementById('state').getBoundingClientRect().height)});
    if (graph.root.parentNode!==content) {content.replaceChildren(h('header',{class:'desk-projects-head'}),graph.root);shownTab=undefined;}
    replaceKeepingScroll(content.firstElementChild,projectsHead(block));
    showTab();
    graph.update({project:block,graph:projectGraph(snapshot,block.id,queue),note:queue?.note,full});
    selectInGraph();
  }
  /** A row of tabs wider than the screen shows the chosen project's: after a load, another project or a turn. An update
   * leaves the row where the reader scrolled it. */
  function showTab() {
    const nav = content.querySelector('.desk-project-tabs'), current = nav?.querySelector('[aria-current]');
    const shown = projectId+':'+innerWidth;
    if (!current || !nav.clientWidth || shown===shownTab) return;
    shownTab = shown;
    const row = nav.getBoundingClientRect(), tab = current.getBoundingClientRect();
    if (tab.left<row.left) nav.scrollLeft -= row.left-tab.left;
    else if (tab.right>row.right) nav.scrollLeft += tab.right-row.right;
  }
  addEventListener('resize',showTab);
  // The web font is wider than the one that stands in for it.
  document.fonts.addEventListener('loadingdone',()=>{shownTab=undefined;showTab();});
  /** The ticket whose sheet is open is the chosen one in the graph too. */
  const selectInGraph = () => graph?.select(hashParams().get('detail'),hashParams().get('ticket'));
  function loadProject(block) {
    if(projectSetup?.id===block.id&&(projectSetup.pending||projectSetup.expires>Date.now()))return projectSetup.value;
    const entry={id:block.id,pending:true,value:projectSetup?.id===block.id?projectSetup.value:undefined};
    projectSetup=entry;
    void ui.loadProject(block.id).then(value=>{entry.value=value;}).finally(()=>{
      entry.pending=false;
      // The server reads a project's rules in the background the first time; ask again soon while it does.
      entry.expires=Date.now()+(entry.value?.rules?.pending?2_000:30_000);
      if(projectSetup===entry&&page==='project')ui.render();
    });
    return entry.value;
  }
  function projectDetailsPage(block,details,days,selection) {
    if(!block)return [title('Project',h('a',{href:'/projects',class:'desk-link'},'Projects')),empty('Project is unavailable.')];
    if(hashParams().has('recommendations'))return [
      title('Recommendations',button('Back to '+block.name,ui.closeRecommendations,{className:'desk-link',focus:'recommendations-back'})),
      ...recommendationsPage(h,{details,name:block.name}),
    ];
    return [
      title(block.name,h('a',{href:'/usage?'+new URLSearchParams({project:block.id}),class:'desk-link','data-desk-focus':'link:usage'},'Usage'),
        h('a',{href:'/projects?'+new URLSearchParams({project:block.id}),class:'desk-link','data-desk-focus':'link:graph'},'Project graph')),
      ...projectPage(h,{details,snapshot,id:block.id,days,now:Date.now(),selection,selectMetric:ui.selectMetric,openTicket:openSheet,
        rulesState:rulesState(hashParams()),selectRules:ui.selectRules,openRecommendations:ui.openRecommendations,
        windowControl:select('Stats window',[['7','7 days'],['30','30 days']],String(days),ui.statsWindow)}),
    ];
  }
  /** Needs you keeps its rows while time passes: only their ages change, so a text selected there stays selected. */
  const redrawAges = () => {for (const time of content.querySelectorAll('.desk-request-meta time')) setText(time,waited(time.dateTime));};
  let drawnAt, drawnFrom, heldSince;
  function render(view, next, nextBlocks) {
    const samePage = root.dataset.view===next;
    document.addEventListener('keydown',queueKeys);
    snapshot = view;page = next;blocks = nextBlocks;
    filters = page==='drafts' ? draftsView : historyView;
    if (!blocks.some(block=>block.id===filters.project)) filters.project = '';
    if (!blocks.some(block=>block.id===nowView.project)) nowView.project = '';
    const projectParam=ui.query().get('project');
    const scopedProject=blocks.find(({id})=>id===projectParam);
    // A linked archived project is still readable when the project list hides it.
    const block = page==='project'?scopedProject??snapshot.projects.find(item=>item.id===projectParam)
      : scopedProject ?? blocks.find(block=>block.id===filters.project) ?? blocks[0];
    projectId = block?.id??'';
    if(page!=='project')projectSetup=undefined;
    const details=page==='project'&&block?loadProject(block):undefined;
    const days=ui.query().get('days')==='30'?30:7, metric=hashParams().get('metric');
    const queue = page==='projects'&&block ? trackerQueue(block.id) : undefined;
    // A project named in the address is the choice Now's project box shows, until the owner chooses again.
    if(page==='now'&&scopedProject)nowView.project=scopedProject.id;
    board=page==='now'?nowBoard(snapshot,blocks,new Map(blocks.map(({id})=>[id,trackerQueue(id)])),Date.now()):undefined;
    looked=page==='now'?{since:ui.lookedSince(),projects:blocks}:undefined;
    const feed=looked?sinceLastLooked(snapshot,looked.since,looked.projects):undefined;
    const needs = needsTotal(snapshot,blocks);
    const full = hashParams().get('full')==='1'&&page==='projects';
    drawRail(needs,full);
    if(page!=='now'){loom?.dispose();loom=undefined;}
    // Superagent and What's new draw their own part; the menu beside them is this one.
    content.hidden=page==='superagent'||page==='whats-new';
    if(content.hidden){
      usage?.dispose();usage=undefined;
      content.replaceChildren();signature=undefined;root.dataset.view=page;
      return;
    }
    if(page==='usage'){
      root.dataset.view=page;
      signature=undefined;
      usage??=usagePage(content,{...ui,openUsage(next) {nextTab='usage';openSheet(next);}});
      usage.update(view);
      return;
    }
    usage?.dispose();
    usage=undefined;
    const attention = page==='needs'?attentionData():undefined;
    const options = blocks.map(({id,name,mark})=>[id,name,mark]);
    // A new minute or snapshot draws the project's page again: for three minutes not while text on it is selected, which that would drop.
    const chosen = getSelection();
    if (page!=='project'||!samePage||chosen.isCollapsed||!content.contains(chosen.anchorNode)) heldSince = undefined;
    else heldSince ??= Date.now();
    if (heldSince===undefined||Date.now()-heldSince>180_000) {drawnAt = Math.floor(Date.now()/60_000);drawnFrom = snapshot.at;}
    const key = JSON.stringify(page==='projects'
      ? [page,block,blocks.map(({id,name,line,tickets})=>[id,name,line,tickets]),queue,full]
      : page==='project'?[page,projectId,block?.name,details,days,metric,hashParams().has('recommendations'),rulesState(hashParams()),drawnFrom,drawnAt]
      : attention ? [page,options,snapshot.stop,
        attention.cases.map(({goal,outcome,block,...card})=>[card.key,card,goal.id,goal.title,goal.project,goal.revision,goal.reason,goal.recheck,
          goal.actions,outcome?.key]),
        attention.decisions.map(({goal,outcome})=>[goal.id,goal.revision,outcome.key,outcome.title,ticketLabel(outcome),outcome.decisions,outcome.decided])]
        // The minute redraws ages and day captions that the data alone would leave standing.
        : board?[page,board,feed,snapshot.stop,nowView.project,Math.floor(Date.now()/60_000)]:[page,blocks,filters,Math.floor(Date.now()/60_000)]);
    if (key===signature) {
      if (page==='projects') selectInGraph();
      if (attention) redrawAges();
      return;
    }
    signature = key;
    root.dataset.view = page;
    const focused = content.contains(document.activeElement) ? document.activeElement : null;
    const focus = focused?.dataset.deskFocus, find = focused&&samePage ? sameControl(content,focused) : undefined;
    const selection = focused?.selectionStart!=null ? [focused.selectionStart,focused.selectionEnd,focused.selectionDirection] : undefined;
    if (page==='history') rows = blocks.flatMap(block=>block.history.flatMap(goal=>[queueRow(goal),...(goal.earlier??[]).map(item=>queueRow(item))]));
    else if (page==='drafts') rows = blocks.flatMap(block=>block.drafts.map(goal=>queueRow(goal)));
    if (samePage && content.querySelector('.desk-table-wrap')) {
      const search = content.querySelector('.desk-search input');
      if (search.value!==filters.search) search.value = filters.search;
      updateOptions('Filter by project',[['','All projects'],...blocks.map(block=>[block.id,block.name])],filters.project);
      updateOptions('Filter by status',queueStatuses(),filters.status);
      refreshQueue();
      return;
    }
    if(board&&samePage){
      updateOptions('Filter by project',[['','All projects'],...blocks.map(block=>[block.id,block.name])],nowView.project);
      updateOptions('Filter by status',nowStatuses(board),nowView.status);
    }
    if (page==='projects'&&block) showProjects(block,queue,full);
    else if(!board||!samePage){
      const section = board?nowPage(board):page==='projects'?[title('Projects'),archivedLink(),empty('No projects are registered yet.')]
        :page==='project'?projectDetailsPage(block,details,days,metric):attention?needsPage(attention):tablePage();
      replaceKeepingScroll(content,section.filter(Boolean));
    }
    if(board){refreshNow(board);refreshSince();}
    if (content.querySelector('.desk-table-wrap')) refreshQueue();
    // Left alone when it kept the focus, so that a redraw never disturbs what is being typed.
    if (focused && document.activeElement!==focused) {
      if (focus) restoreFocus(content,focus,selection);
      else find?.(content)?.focus({preventScroll:true});
    }
  }
  /** A new minute on an unchanged snapshot. Needs you rewrites only its ages; the other lists redraw in place. */
  function minute() {
    if (page==='needs') redrawAges();
    else if (['now','history','drafts'].includes(page)) render(snapshot,page,blocks);
  }
  function queueKeys(event) {
    if (root.hidden||!document.getElementById('sheet').hidden||document.querySelector('dialog[open]')||event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||
        event.target.closest?.('input,textarea,select,[contenteditable]')||!content.querySelector('.desk-table')) return;
    const key = event.key.toLowerCase();
    if (key==='/') {
      if(page==='now')return;
      event.preventDefault();
      content.querySelector('.desk-search input').focus();
      return;
    }
    if (!['j','k','enter'].includes(key)) return;
    const visible = [...content.querySelectorAll('.desk-ticket')];
    const index = visible.findIndex(button=>button===document.activeElement);
    if (!visible.length) return;
    if (key==='enter') {
      if (event.target!==document.body && !event.target.matches?.('.desk-content, main')) return;
      const row = visible.find(button=>button.closest('tr').dataset.deskRow===selected);
      if (row) {event.preventDefault();row.focus();row.click();}
      return;
    }
    event.preventDefault();
    const current = index<0 ? visible.findIndex(button=>button.closest('tr').dataset.deskRow===selected) : index;
    const next = visible[current<0?(key==='j'?0:visible.length-1):Math.min(visible.length-1,Math.max(0,current+(key==='j'?1:-1)))];
    selected = next.closest('tr').dataset.deskRow;next.focus();
  }
  return {
    render,
    minute,
    /** The name of the page under an open ticket, for the way back to it. */
    pageName() {return page==='project' ? 'Project' : page==='superagent' ? 'Superagent' : page==='usage' ? 'Usage' : views.find(([name])=>name===page)?.[1]??'Back';},
    unmount(signedOut) {
      usage?.dispose(); usage=undefined;
      loom?.dispose(); loom=undefined;
      document.removeEventListener('keydown',queueKeys);
      rail.replaceChildren();content.replaceChildren();
      signature = railSignature = undefined;
      delete root.dataset.view;
      page = blocks = snapshot = board = looked = undefined;rows = [];
      if (signedOut) {
        graph?.clear();
        for (const list of [historyView,draftsView]) Object.assign(list,noFilters());
        nowView.search = nowView.project = nowView.status = '';saveGrid();
        selected = detailKey = undefined;detailTab = 'pipeline';
      }
    },
    initialProject(id) {if (id) historyView.project=draftsView.project=id;},
    contractCheck(goal,ticket,name) {
      const coverage=projectSetup?.value?.contractCoverage;
      if(coverage?.goal!==goal)return;
      const proof=coverage.invariants?.find(item=>item.id===name)?.proof;
      if(proof?.kind==='check'&&(proof.run.outcome??null)===ticket)return proof;
    },
    /** The tab to show. Opened from Needs you (`need`) it is the one with the question. */
    selectDetail(goal,outcome,need=false) {
      const key = goal.id+'/'+(outcome?.key??'');
      if (detailKey!==key||nextTab||need) {detailKey=key;detailTab=nextTab??'pipeline';nextTab=undefined;}
      return detailTab;
    },
    detail(goal,outcome,presentation) {
      return ticketDetail(ui,{goal,outcome,...presentation,stoodSince:stoodSince(),usageTab,tab:detailTab,setTab(value) {detailTab=value;ui.render();}});
    },
    /** The state of an open ticket, for the top row of its page. */
    ticketChip(goal,outcome,card) {
      const item = ticketStatusItem(goal,outcome);
      const value = item===goal?goalStatus(goal,card):outcomeStatus(item,card);
      return chip(stoodSince()?lastKnown(item,value):value);
    },
    chip,
    queuedTicket(id) {return board?.find(section=>section.id==='queued')?.rows.find(row=>row.id===id&&row.url);},
    queuedDetail(row) {
      return h('article',{id:'desk-detail',class:'desk-detail'},h('header',{class:'desk-detail-heading'},h('div',null,
        h('h2',{'aria-level':'1'},row.title),row.summary?h('p',{class:'muted'},row.summary):null,
        external('Open '+row.ticket+' in tracker',row.url,'link desk-tracker-link'))));
    },
    focusedRow() {return [...content.querySelectorAll('.desk-ticket')].find(button=>button.closest('tr').dataset.deskRow===selected);},
  };
}

/** What a pill says on hover: its status in full where the pill has a shorter word, and what the status means. */
const pillTitle = (label,word=pillWord(label)) => [word===label?undefined:label,statusHint(label)].filter(Boolean).join(': ')||undefined;

/** The earlier runs of a ticket: closed, one line that says how often it was started before and how the last run ended. */
function earlierRuns(ui,goal,outcome) {
  const {h,openSheet,withEarlier,kept} = ui, one = outcome?.ticket;
  const runs = withEarlier(one?{...goal,tickets:[one]}:goal).earlier.toSorted((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt)), shown = runs.slice(0,5);
  if (!runs.length) return null;
  const ended = run=>goalStatus(run).label+', '+clock(run.endedAt??run.startedAt), several = !one&&goal.tickets?.length>1;
  return kept('desk:'+goal.id+'/'+(outcome?.key??'')+':earlier',{class:'method desk-earlier'},
    h('summary',null,(runs.length===1?'Started once before: ':'Started '+runs.length+' times before. Last: ')+ended(runs[0])),
    h('p',{class:'muted'},'Earlier runs of '+(several?'these tickets':'this ticket')+', newest first. Open one to see what happened in it.'),
    h('ul',{'aria-label':'Earlier runs'},shown.map(run=>h('li',null,h('button',{type:'button',class:'desk-link',onclick:()=>openSheet({detail:run.id})},ended(run)),
      run.title!==goal.title?h('span',{class:'muted'},run.title):null))),
    runs.length>shown.length?h('p',{class:'muted'},(runs.length-shown.length)+' older ones are in History.'):null);
}

/** How the pull request stands; its name opens it. */
function pullRequestLine({h,external},{url,name,text}) {
  return h('p',{class:'muted desk-pull-request'},name?[external(name,url,'desk-link'),' ']:null,text);
}

function ticketDetail(ui,{goal,outcome,scoped,cases,card,checkProof,stoodSince,usageTab,tab,setTab}) {
  const {h,external,openSheet,needBlock,activityBlock,decidedLine,decisionDetail,requestTickets,splitLine,helpFor,
    reviewList,story,stepAnchor,acceptanceList,invariantList,checkResultsBlock,finishedWorkerBlock,findingsBlock,memoryUsageLine,guardObservationLine,conversation,chosenBlock,commitLink,live} = ui;
  const item = outcome??(goal.outcomes.length===1 ? goal.outcomes[0] : goal);
  const statusItem = ticketStatusItem(goal,outcome);
  const shown = (ticket,status) => stoodSince?lastKnown(ticket,status):status;
  const value = shown(statusItem,statusItem===goal?goalStatus(goal,card):outcomeStatus(statusItem,card));
  const owner = 'desk:'+goal.id+'/'+(outcome?.key??'');
  const pipeline = (goal.outcomes.length===1 ? goal.pipeline : item.pipeline)??[];
  // A goal that asks about one of its tickets has waited as long as that ticket.
  const asked = statusItem===goal&&card?.outcome&&card.attention?{since:waitsSince(card)}:{};
  const lanes = pipelineLanes({...statusItem,...asked,pipeline,rulingSteps:item.rulingSteps},card), flow = stoodSince?stillLanes(lanes,stoodSince):lanes;
  const evidenceSteps = flow.flatMap(group=>group.steps).filter(step=>step.verdict||step.findings?.length);
  const reviewAnchors = new Set(item.reviews?.map(review=>review.anchor).filter(Boolean));
  const current = flow.flatMap(group=>group.steps).findLast(step=>step.current);
  const currentText = value.currentText;
  // The same clock as In stage on Now: since the step that the text names began.
  const stageSince = current?.marker==='running'&&(statusItem.since??current.at);
  const button = (text,click,attrs={}) => h('button',{type:'button',class:'desk-link',onclick:click,...attrs},text);
  const open = (other,ticket) => openSheet({detail:other.id,ticket:ticket?.key});
  const links = entry => h('div',{class:'desk-detail-links'},entry);
  const inlineDecisions = new Set(flow.flatMap(group=>group.steps.flatMap(step=>(step.decisions??[]).map(decision=>decision.id))));
  const decisions = (item.decided?[item.decided]:item.decisions??[])
    .filter(decision=>tab!=='pipeline'||!inlineDecisions.has(decision.id));
  /** An answer the superagent gave leaves no decision record of its own, but it is the decision (portal fault 99). */
  const passedOn = answer => answer ? h('p',null,(ownerSaid(answer)?'You decided, passed on by '+answer.superagent:answer.superagent+' decided')+
    ' at '+clock(answer.time)+(answer.decision?': '+plainText(answer.decision):'.')) : null;
  const decisionBlock = decision => decision.id===item.decided?.id
    ? decidedLine({goal,outcome:item,decided:decision})
    : ui.kept(owner+':decision:'+decision.id,null,h('summary',null,decision.title),decisionDetail(decision));
  const dependencies = (item.dependsOn??[]).map(key=>goal.outcomes.find(ticket=>ticket.key===key)).filter(Boolean);
  // Closed until asked for, except what explains the result and, while a worker runs, what it does.
  // A hold that already says its failure in one line keeps the whole output folded.
  const openContext = new Set([...item.asks&&item.findings?.length?[]:['Findings'],'Check results',...goal.active?['Worker output']:[]]);
  const context = (heading, ...children) => ui.kept(owner+':context:'+heading,{class:'desk-context-section',open:openContext.has(heading)},
    h('summary',null,heading),...children);
  const recent = activityBlock(item,owner) ?? (item!==goal && goal.outcomes.length===1 ? activityBlock(goal,owner) : null);
  const tabs = [['pipeline','Pipeline'],['events','Event history'],['evidence','Evidence'],['usage','Usage']];
  const showTab = (next, focus=true) => {
    setTab(next);
    if (focus) queueMicrotask(()=>document.querySelector(`#desk-detail [data-detail-tab="${next}"]`)?.focus());
  };
  const showEvidence = (event, anchor) => {
    event.preventDefault();
    showTab('evidence',false);
    const target = document.getElementById(anchor);
    if (target) {
      target.open = true;
      target.scrollIntoView({block:'center'});
      target.querySelector('summary')?.focus({preventScroll:true});
    }
  };
  const temporal = external('Technical log (Temporal) ↗',item.temporal??goal.temporal,'secondary desk-workflow');
  // The tracker's ticket stands beside it on every tab: this ticket's own, or the one that the whole goal came from.
  const single = outcome??(goal.outcomes.length===1?item:undefined);
  const source = single?.ticket??(outcome&&goal.outcomes.length>1?undefined:goal.tickets?.find(ticket=>ticket.requested)??(goal.tickets?.length===1?goal.tickets[0]:undefined));
  const ticketLink = external('Open ticket'+(source?.label?' '+source.label:'')+' ↗',source?.url,'secondary desk-workflow');
  const tracker = value.wholeGoalHold?[]:trackerLinks(goal,single);
  const workers = stoodSince?[]:goal.workers??[];
  const permission = goal.active&&permissions[goal.permission];
  const beside = tab==='pipeline'||!!checkProof;
  const requests = !outcome&&!value.wholeGoalHold&&goal.outcomes.length>1 ? requestTickets(goal,
    h('ul',null,goal.outcomes.map(ticket=>{
      const state = shown(ticket,outcomeStatus(ticket,outcomeCase(goal,ticket,cases)));
      return h('li',null,
        button(trackerLabelOf(ticket)?[h('span',{class:'desk-ticket-number'},trackerLabelOf(ticket)),ticket.title?' '+ticket.title:'']:ticketLabel(ticket),()=>open(goal,ticket)),
        h('span',{class:'desk-chip '+state.tone,'data-phase':phaseOf(ticket),title:pillTitle(state.label)},pillWord(state.label)),
        h('span',{class:'order'},ticket.after?.length?'after '+ticket.after.join(' and '):'runs first'),
        h('p',{class:'muted'},state.currentText));
    }))) : null;
  const asks = cases.some(entry=>entry.attention&&!entry.answered);
  // The question comes first where the page opens. A tab that the reader picks shows its own content first, or on a phone nothing would seem to happen.
  const question = cases.length ? h('section',{class:'desk-ticket-owner','aria-label':'Owner action'},cases.map(entry=>needBlock(entry))) : null;
  return h('article',{id:'desk-detail',class:'desk-detail','aria-label':item.title??goal.title},
    h('header',{class:'desk-detail-heading'},h('div',null,
      h('h2',{'aria-level':'1'},plainText(scoped.title)),
      goal.state==='planning'&&tracker.length>1?links(tracker.map(link=>external(`${link.text} ${link.title}`,link.url,'link desk-tracker-link'))):null,
      h('p',{class:'desk-current'},currentText),
      stageSince||permission?h('div',{class:'desk-detail-meta'},
        stageSince?live(stageSince):null,
        permission?h('span',{class:'mode '+goal.permission,title:permission[1]},permission[0]):null):null,
      item.next&&!cases.length&&item.state!=='delivered'?h('p',{class:'muted desk-next'},item.next):null,
      goal.pullRequest?pullRequestLine(ui,goal.pullRequest):null,
      outcome&&goal.outcomes.length>1
        ? h('p',{class:'in-request'},'In goal: ',h('strong',null,goal.title),' ',button('Open the whole goal',()=>open(goal)))
        : !outcome&&goal.outcomes.length>1
          ? h('div',{class:'desk-request-progress'},goal.split?splitLine(goal):h('p',{class:'muted'},splitProgress(goal)))
          : null),
    ticketLink||temporal?h('div',{class:'desk-run-controls'},ticketLink,temporal):null),
    item.runAgain?button('Open the newer run',()=>open(item.runAgain)):
    goal.result==='cancelled'&&goal.replacedBy?button('Replaced by '+plainText(goal.replacedBy.title),()=>open(goal.replacedBy)):
    asks?null:superagentDecisionLink(h,(outcome??goal).superagentAnswer),
    h('div',{class:'desk-detail-tabs',role:'tablist','aria-label':'Ticket detail',
        onkeydown:event=>{
          const index = tabs.findIndex(([key])=>key===tab);
          const next = {ArrowLeft:(index+tabs.length-1)%tabs.length,ArrowRight:(index+1)%tabs.length,Home:0,End:tabs.length-1}[event.key];
          if (next!==undefined) {event.preventDefault();showTab(tabs[next][0]);}
        }},tabs.map(([key,name])=>button(name,()=>showTab(key),{id:'desk-tab-'+key,'data-detail-tab':key,'data-keep':'tab:'+key,role:'tab',
          'aria-selected':String(tab===key),'aria-controls':'desk-ticket-panel',tabIndex:tab===key?0:-1}))),
    h('div',{class:beside?'desk-duo':undefined},h('div',{class:'desk-detail-main'},
      tab==='pipeline'?question:null,
      tab==='pipeline'?chosenBlock(goal,outcome):null,
      h('div',{id:'desk-ticket-panel',class:tab==='usage'?null:'desk-card',role:'tabpanel','aria-labelledby':'desk-tab-'+tab,tabIndex:0},
        tab==='pipeline' ? h('div',{class:'desk-lanes','aria-label':'Pipeline'},flow.map(group=>h('section',{class:'desk-lane'},
          group.label?h('h3',{class:'desk-cap'},group.label):null,h('ol',null,group.steps.map(step=>{
            const [mark,state] = markers[step.marker];
            const time = stepDuration(step);
            const details = [step.verdict?.summary,...step.verdict?.points??[],...step.findings??[],step.note].filter(Boolean);
            const anchor = step.verdict||step.findings?.length ? stepAnchor(owner,step) : undefined;
            const triage = step.triage;
            const keptAcceptance = triage?.keptAcceptance;
            const triageSummary = triage && [triage.status,
              triage.decision??step.note??(triage.status==='Completed'?'No decision recorded':null)].filter(Boolean).join(' · ');
            return h('li',{class:'desk-step'+(step.connected?' connected':''),'data-marker':step.marker,'aria-current':step.current?'step':undefined,
              title:helpFor(step.name)||helpFor(step.role)||undefined},
              h('span',{class:'desk-marker','aria-hidden':'true'},mark),
              h('div',{class:'desk-step-content'},h('div',{class:'desk-step-line'},h('strong',null,anchor
                ? h('a',{href:'#'+anchor,class:'desk-step-evidence',onclick:event=>showEvidence(event,anchor)},step.name) : step.name),
                h('span',{class:'visually-hidden'},' ('+state+')'),
                step.runUrl?external('CI run',step.runUrl,'desk-link'):null,
                step.hosted?external(step.hosted.runner+' session',step.hosted.url,'desk-link')??h('span',{class:'muted'},step.hosted.runner):null,
                step.currentStatus?h('span',{class:'desk-step-current'},step.currentStatus):null,
                time?h('span',{class:'desk-step-time'},!step.end&&!step.heldAt&&(step.marker==='running'||step.current)?live(step.idle?new Date(Date.parse(step.at)+step.idle).toISOString():step.at):time):null),
              step.name==='Planning'&&goal.conversation?.length?button('What was asked and agreed',()=>{
                showTab('evidence',false);
                queueMicrotask(()=>{
                  const talk = document.querySelector('#desk-detail .talk');
                  if (talk) {talk.open = true;talk.querySelector('summary')?.focus();}
                });
              }):null,
              step.state==='stopped'&&step.reason&&details.every(text=>text===step.reason) ? h('p',{class:'muted'},step.reason) : step.reason ? ui.kept(owner+':lane:'+step.id+':'+step.name,{class:'desk-rejection'},h('summary',null,step.reason),
                h('div',null,[...new Set(details)].map(text=>h('p',null,text)))) : !step.triage&&(step.note||step.verdict?.pass||checksPassed(step)||step.name==='Developer'&&step.end&&step.marker==='passed')?stepNote(ui,step,owner)??h('p',{class:'muted'},step.note||(step.verdict?.pass?'Passed':checksPassed(step)||'Implementation')):null,
              step.earlierCiRuns?.length ? ui.kept(owner+':lane:'+step.id+':earlier-ci',null,h('summary',null,'Earlier CI attempts'),
                h('ul',null,step.earlierCiRuns.map(run=>h('li',null,external(run.note,run.url,'desk-link'))))) : null,
              triage && (triage.reason||triage.direction||keptAcceptance?.length) ? ui.kept(owner+':lane:'+step.id+':triage',{class:'desk-triage'},
                h('summary',null,triageSummary),triage.reason?h('p',null,triage.reason):null,
                keptAcceptance?.length?h('div',null,h('p',null,h('strong',null,'Acceptance to keep')),
                  h('ul',{'aria-label':'Acceptance to keep'},keptAcceptance.map(criterion=>h('li',null,criterion)))):null,
                triage.direction?h('p',null,triage.direction):null)
                : triageSummary ? h('p',{class:'muted'},triageSummary) : null,
              step.decisions?.map(decisionBlock),
              step.checkRuns?.length&&!step.end ? h('div',{class:'desk-check-runs'}, // finished runs stand under Check results

                [['candidate','Candidate'],['integration','Integration']].map(([phase,label])=>{
                  const runs = step.checkRuns.filter(run=>run.phase===phase);
                  return runs.length ? h('div',null,h('strong',null,label),h('ul',{'aria-label':label},runs.map(run=>h('li',null,
                    checkRunName(run)+' · '+checkRunResult(run,step)+(Number.isFinite(run.runMs)?' in '+checkSeconds(run.runMs/1000):''))))) : null;
                })) : null));
          }))))) : null,
        tab==='events' ? eventHistory(ui,{...item,pipeline}) : null,
        tab==='usage' ? usageTab.show(goal,outcome) : null,
        tab==='evidence' ? h('div',{class:'desk-evidence'},
          value.headlineText?h('p',{class:'desk-evidence-result '+value.tone},value.headlineText):null,
          item.next&&item.state!=='delivered'&&(!asks||item.state==='blocked')?h('p',null,h('strong',null,asks?'Before it runs again: ':'Next: '),item.next):null,
          item.knowledge?h('a',{class:'desk-link',href:'/knowledge?'+new URLSearchParams({project:goal.project,goal:goal.id,ticket:item.key})},'Knowledge impact'):null,
          reviewList({...item,pipeline:evidenceSteps},owner,pipeline),
          item.reviews?.length?story(evidenceSteps.filter(step=>!reviewAnchors.has(step.id)),owner,pipeline):null,
          acceptanceList(item.checklist,item.reviewedAt),invariantList(item.invariants,item.reviewedAt,owner,item.invariantsOutOfScope),
          item.verdict&&item.verdict!==value.headlineText?h('p',null,item.verdict):null,
          memoryUsageLine(item.codebaseMemoryUsage,item.codebaseMemoryUsageByRole),
          guardObservationLine(item.observedGuardDenials),
          conversation(goal),!goal.active?earlierRuns(ui,goal,outcome):null,
          links([...tracker.map(link=>external('Open '+link.text+' ↗',link.url,'link desk-tracker-link')),commitLink(item.commit)]),
          !item.pipeline?.some(step=>step.verdict||step.findings?.length)&&!item.checklist?.length&&!goal.conversation?.length?h('p',{class:'muted'},!outcome&&goal.outcomes?.length>1?'Each ticket lists its own reviews.':'No review evidence recorded yet.'):null) : null),
      tab==='pipeline'?null:question,
      requests?h('div',{class:'desk-card'},requests):null),
      beside?h('aside',{class:'desk-context desk-card','aria-label':'Ticket context'},
        h('header',null,h('h2',null,'Context'),h('a',{class:'desk-link',href:'/usage?'+new URLSearchParams({project:goal.project,goal:goal.id,...(outcome?{ticket:outcome.key}:{})})},'Usage report')),
        context('Worker output',finishedWorkerBlock(item)??recent??(workers.length?null:h('p',{class:'muted'},'No worker output recorded.')),
          item.team?.map(member=>h('p',{class:'desk-team-line'},h('strong',null,member.name),member.tail?' · '+member.tail.text:null)),
          workers.length?h('ul',{'aria-label':'Live worker models'},workers.map(worker=>h('li',null,
            (worker.name??worker.role)+' · '+worker.model+' ('+worker.cli+(worker.reasoning?', '+worker.reasoning:'')+')'))):null),
        context('Spend',spendBlock(h,goal,item===goal||!outcome&&goal.outcomes.length>1?undefined:item)),
        context('Findings',findingsBlock(item,true)),
        item.caseList?.length?context('Cases it must handle',h('ul',{'aria-label':'Cases it must handle'},
          item.caseList.map(item=>h('li',null,h('code',null,item.id),' · '+item.text)))):null,
        context('Check results',checkProof?contractCheckRecord(h,checkProof):null,checkResultsBlock(item,!checkProof)),
        decisions.length?context('Decisions',decisions.map(decisionBlock)):
          inlineDecisions.size?null:context('Decisions',passedOn(item.superagentAnswer??(outcome?undefined:goal.superagentAnswer))??h('p',{class:'muted'},'No decisions recorded.')),
        context('Dependencies',dependencies.length?h('ul',null,dependencies.map(ticket=>h('li',null,
          button([...new Set([ticketLabel(ticket),ticket.title])].join(' '),()=>open(goal,ticket)))))
          : h('p',{class:'muted'},item.after?.length?item.after.join(', '):'No prerequisites.'))):null));
}

/**
 * Recorded agent spend: the ticket and each repair round, or the goal and each ticket; dollars are estimated (#619). The lists show the
 * goal's total, so it stands beside the ticket's own here, and a sentence says what the difference is.
 */
function spendBlock(h, goal, ticket) {
  const line = (label, spend) => h('li',null,h('span',{class:'muted'},label+' · '),spendText(spend)), note = text => h('p',{class:'muted'},text);
  const own = ticket?.spend, several = goal.outcomes.length>1;
  if (!goal.spend&&!own) return note('No spend recorded for this goal yet. A daily budget also counts the other work of that day.');
  const lines = ticket ? [own?line('This ticket',own.spend):null,...(own?.repairs??[]).map(({round,spend})=>line('Repair '+round,spend))]
    : goal.outcomes.filter(item=>item.spend).map(item=>line(ticketLabel(item),item.spend.spend));
  return [h('ul',{'aria-label':'Spend'},goal.spend?line('Whole goal',goal.spend):null,...lines),
    !goal.spend||!ticket&&!lines.length ? null : note(!ticket ? 'The whole goal also counts planning and the final review, which belong to no ticket.'
      : (own?'':'Nothing recorded for this ticket itself yet. ')+
      // Only a goal at work shows its spend on Now, and only one of several tickets has a final review of its own.
      (goal.active?'The spend on the page Now is that of the whole goal, which also counts planning':'The whole goal also counts planning')+
      (several?', the other tickets and the final review.':' and the final review.'))];
}

/** What happened, oldest first like the pipeline, as the same line of lamps. */
function eventHistory({h},item) {
  const markOf = step => ({failed:'failed',stopped:'stopped',current:'running',waiting:'neutral'})[step.state] ?? 'passed';
  const events = stepsWithRulings(item).filter(step=>step.state!=='todo'&&step.at).flatMap(step=>[
      step.at?{at:step.at,label:step.label??step.name,text:step.end&&step.end!==step.at?'Started':step.note??step.verdict?.summary,mark:step.end&&step.end!==step.at?'started':markOf(step)}:null,
      step.end&&step.end!==step.at?{at:step.end,label:step.label??step.name,text:step.stopReason??step.verdict?.summary??step.note??'Finished',mark:markOf(step)}:null,
    ]).filter(Boolean).sort((a,b)=>a.at.localeCompare(b.at)); // where two have the same time, the later step stands below
  return events.length ? h('ol',{class:'desk-events'},events.map((event,index)=>h('li',{class:'desk-step'+(index?' connected':''),'data-marker':event.mark},
    h('span',{class:'desk-marker','aria-hidden':'true'},event.mark==='started'?'›':markers[event.mark][0]),
    h('div',{class:'desk-step-content'},h('div',{class:'desk-step-line'},h('strong',null,event.label),h('time',{class:'desk-step-time',dateTime:event.at,title:event.at},clock(event.at))),
      event.text?h('p',{class:'muted'},event.text):null))))
    : h('p',{class:'muted'},'No timed events recorded yet.');
}
