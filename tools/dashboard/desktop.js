import {ticketUsage,usagePage} from './usage.js';
import {ago,answerPlaces,arrangement,answerWhere,checkSeconds,clock,goalStatus,nowBoard,sinceLastLooked,outcomeCase,outcomeStatus,phaseOf,pipelineLanes,pipelineMarkers as markers,plural,projectGraph,queueGroups,queueRow,spendText,splitProgress,stepDuration,ticketLabel,statusHint,ticketStatusItem,trackerLabelOf,trackerLinks} from './view.js';
import {decisionKey,superagentDecisionLink} from './superagent-view.js';
import {contractCheckRecord,projectPage} from './project-view.js';
import {rulesState} from './rules-view.js';
import {projectGraphPanel} from './project-graph.js';
import {createLoom} from './loom.js';

const views = [['now','Now','pulse'],['needs','Needs you','request'],['projects','Projects','stack'],['history','History','history'],['drafts','Drafts','draft']];
const columns = [['ticket','Ticket'],['project','Project'],['status','Status'],['role','Current role'],['activity','Latest activity'],['updated','Updated']];
/** Work in progress (#979): one row per running goal with its stage, who works on it, time in that stage and spend so far. */
const workColumns = [['ticket','Goal'],['project','Project'],['status','Stage'],['role','Who'],['activity','Latest activity'],['updated','In stage'],['spend','Spend']];
const permissions = {
  yolo:['full access','Workers run with full access and no approval prompts.'],
  mixed:['mixed','Some live workers have full access and others run in the Codex sandbox.'],
  sandboxed:['sandboxed','Codex workers ask for approval before working outside their sandbox.'],
};
const icons = {
  pulse:'M2 12h4.5l2.7-7 5 14 2.8-7h5', request:'M5 4.5h14a2 2 0 0 1 2 2v8.2a2 2 0 0 1-2 2h-6.8L7.5 20.5v-3.8H5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2ZM12 7.6v3.2M12 13.5v.1',
  stack:'m12 3 9 4.6-9 4.6-9-4.6ZM3 12.1l9 4.6 9-4.6M3 16.4 12 21l9-4.6', graph:'M2 9h5v6H2zM17 2h5v6h-5zM17 16h5v6h-5zM7 12h5m5-7h-5v14h5',
  history:'M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.4M3.5 3.9v4.5H8M12 7.4V12l3.2 2', draft:'m4 20 1-4.2L16.2 4.6a2 2 0 0 1 2.8 0l.4.4a2 2 0 0 1 0 2.8L8.2 19ZM14.1 6.7l3.2 3.2M13 20h7',
  plus:'M12 5v14M5 12h14', search:'M15.5 10a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0Zm-1.6 3.9L20 20',
  next:'m9 6 6 6-6 6', usage:'M4 20v-6M9.3 20V9M14.7 20V4M20 20v-9', layout:'M4 4h16v16H4zM4 9.5h16M11 9.5V20',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns,'svg'), path = document.createElementNS(ns,'path');
  for (const [key,value] of Object.entries({width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
    'stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(key,value);
  path.setAttribute('d',icons[name]);svg.append(path);
  return svg;
}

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

export function desktopDashboard(root, ui) {
  const {h,empty,external,needBlock,ownerTarget,decidedLine,accentOf,archivedLink,openSheet,hashParams,replaceKeepingScroll} = ui;
  const rail = root.querySelector('.desk-rail'), content = root.querySelector('.desk-content');
  const trackerQueues = new Map();
  let projectSetup;
  const saved = readGrid(), text = value => typeof value==='string' ? value : '';
  const filters = {search:text(saved.search),project:text(saved.project),status:text(saved.status),
    sort:columns.some(([key])=>key===saved.sort)?saved.sort:undefined,descending:saved.descending!==false};
  // Now keeps its own search and project so a History search never hides running work.
  const nowView = {search:text(saved.now?.search),project:text(saved.now?.project),status:text(saved.now?.status)};
  const widths = Object.fromEntries(Object.entries(saved.widths??{}).filter(([key,value])=>
    [...columns,...workColumns].some(([name])=>name===key)&&Number.isFinite(value)&&value>=minColumn));
  let sections = arrangement(saved.sections,nowParts.map(([key])=>key)), order = arrangement(saved.order,usualOrder);
  const saveGrid = () => {
    try {localStorage.setItem(gridKey,JSON.stringify({...filters,now:nowView,widths,sections,order}));} catch {/* Storage may be disabled; the view lasts for this page. */}
  };
  let usage, loom, pipelineLoom;
  let page, blocks, snapshot, selected, signature, railSignature, rows = [], board, looked, projectId = '', graph;
  const sortColumn = () => filters.sort ?? 'updated';
  const sortValue = () => sortColumn()+':'+filters.descending;
  let detailKey, detailTab = 'pipeline', nextTab;
  const usageTab = ticketUsage(ui);
  const button = (text,click,{className='secondary',glyph,focus,...attrs}={}) => h('button',
    {type:'button',class:className,onclick:click,'data-desk-focus':focus,...attrs},glyph?icon(glyph):null,text);
  const mark = block => h('span',{class:'desk-mark',style:'--project:'+accentOf(block.id),'aria-hidden':'true'},block.mark);
  const chip = value => {
    const wrap=['In progress elsewhere','Delivered (landed by hand)'].includes(value.label);
    return h('span',{class:'desk-chip '+value.tone+(wrap?' desk-chip-wrap':''),title:statusHint(value.label)},h('i',{'aria-hidden':'true'}),value.label);
  };
  const target = row => ({detail:row.goal.id,ticket:row.outcome?.key});
  const openRow = row => {selected=row.id;openSheet(row.url?{tracker:row.id}:target(row));};
  const title = (name, description, ...actions) => h('header',{class:'desk-heading'},h('div',null,h('h1',null,name),description?h('p',null,description):null),
    h('div',{class:'desk-heading-actions'},actions));
  const select = (name, options, value, change) => h('select',{'aria-label':name,onchange:event=>change(event.currentTarget.value),
    'data-desk-focus':name},options.map(([id,text])=>h('option',{value:id,selected:id===value},text)));
  const count = value => h('span',{class:'desk-count'},String(value));
  const projectSelect = (change,value=filters.project) => select('Filter by project',[['','All projects'],...blocks.map(block=>[block.id,block.name])],value,change);
  const navigate = (next, project) => {
    const previousProject = filters.project, previousStatus = filters.status;
    if (next==='needs') filters.project = filters.status = '';
    else if (next!==page || project!==undefined || next==='now') filters.status = '';
    if (project!==undefined && next!=='projects'&&next!=='project') filters.project = project;
    if (filters.project!==previousProject || filters.status!==previousStatus) {signature = undefined;saveGrid();}
    ui.navigate(next,project);
  };
  function drawRail(needs, full) {
    rail.inert = full;
    const key = JSON.stringify([page,projectId,needs,blocks.map(({id,name,mark,archived})=>[id,name,mark,archived]),ui.archived()]);
    if (railSignature===key) return;
    railSignature = key;
    const focused = rail.contains(document.activeElement) && document.activeElement.dataset.deskFocus;
    rail.replaceChildren(
      h('nav',{'aria-label':'Dashboard'},views.map(([name,label,glyph])=>button(
        [h('span',null,label),name==='needs'&&page!=='now'?count(needs):null],()=>navigate(name),
        {className:'desk-nav',glyph,focus:name,'aria-current':page===name?'page':undefined})),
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
      [h('span',null,label,h('strong')),icon('next')],()=>{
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
      // Needs you says where to answer (#977).
      id==='needs'?h('div',{class:'now-answer-where'}):null,
      h('div',{class:'now-table-wrap'},queueTable(false,id==='running'?workColumns:columns),h('p',{class:'now-empty muted'})));
    return [title('Now',''),h('nav',{class:'desk-metrics','aria-label':'Now sections'},cards),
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
          saveGrid();arrange();draw();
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
  const sinceLabels = {delivered:['Delivered','done'],failed:['Failed','blocked'],decided:['Decided for you','attention']};
  function sinceItem(item) {
    const [label,tone] = sinceLabels[item.kind], name = [item.ticket,item.title].filter(Boolean).join(' ');
    // A decision opens its row in the Superagent action log; a delivery or a failure opens its goal.
    const target = item.kind==='decided' ? h('a',{class:'desk-link',href:'/superagent?decision='+encodeURIComponent(decisionKey(item.row)),'data-desk-focus':'since:'+decisionKey(item.row)},name)
      : button(name,()=>openSheet({detail:item.goal}),{className:'desk-link',focus:'since:'+item.goal});
    const note = item.kind==='decided' ? item.superagent+' as owner'+(item.text!==item.title?': '+item.text:'') : item.kind==='failed' ? item.text : '';
    return h('li',{class:'now-since-item '+tone,'data-since-kind':item.kind,onclick:event=>{if (!event.target.closest('button,a')) target.click();}},chip({label,tone}),
      h('span',{class:'now-since-project muted'},item.projectName??''),h('div',{class:'now-since-what'},target,note?h('span',{class:'now-since-note'},note):null),
      h('time',{dateTime:item.at,title:item.at,class:'muted'},clock(item.at)));
  }
  /** The timeline follows the page's filters; without one it says how much happened. */
  function refreshSince() {
    const filtering = !!(nowView.search.trim()||nowView.project||nowView.status);
    const feed = sinceLastLooked(snapshot,looked.since,looked.projects,8,filtering?item=>
      nowMatches(item,sinceLabels[item.kind][0],[item.ticket,item.title,item.projectName,item.text,item.superagent]):undefined);
    const section = content.querySelector('#now-since'), key = JSON.stringify([feed,filtering]);
    if (!section||section.dataset.key===key) return;
    section.dataset.key = key;
    const {counts} = feed;
    const tally = filtering ? feed.total+(feed.total===1?' matching event':' matching events')
      : [[counts.delivered,'delivered'],[counts.failed,'failed'],[counts.decided,'decided for you']]
        .filter(([value])=>value).map(([value,word])=>value+' '+word).join(' · ');
    setText(section.querySelector('.now-since-when'),
      (feed.first?'First look from this browser: the last 24 hours':'Since '+clock(feed.since))+(tally?' · '+tally:'')+'.');
    const empty = filtering ? 'No events match your filters.'
      : feed.first ? 'Nothing was delivered, failed or decided for you in the last 24 hours.' : 'Nothing new since you last looked.';
    section.toggleAttribute('data-empty',!feed.items.length);
    const list = section.querySelector('.now-since-list'), focused = list.contains(document.activeElement)&&document.activeElement.dataset.deskFocus;
    list.replaceChildren(...(feed.items.length?feed.items.map(sinceItem):[h('li',{class:'muted'},empty)]),
      feed.more?h('li',{class:'muted'},feed.more+' more in History and the Superagent action log.'):'');
    if (focused) restoreFocus(list,focused);
    loom.events.update();
  }
  /** Whether a row or an event passes Now's three filters: its project, the word its chip shows, and every word typed. */
  function nowMatches({project}, label, texts) {
    const text = [label,...texts].join(' ').toLocaleLowerCase();
    return (!nowView.project||project===nowView.project)&&(!nowView.status||label===nowView.status)&&
      nowView.search.toLocaleLowerCase().trim().split(/\s+/).every(word=>text.includes(word));
  }
  function currentBoard() {return board;}
  /** Now filters by the status its chips show, so Stuck and Paused rows can be picked out too. */
  function nowStatuses(board) {
    const events = sinceLastLooked(snapshot,looked.since,looked.projects).counts;
    const labels = new Set([...board.flatMap(({rows})=>rows.map(row=>row.chip.label)),...Object.keys(sinceLabels).filter(kind=>events[kind]).map(kind=>sinceLabels[kind][0])]);
    if (nowView.status) labels.add(nowView.status);
    return [['','All statuses'],...[...labels].sort().map(label=>[label,label])];
  }
  function refreshNow(board) {
    const matches = row => nowMatches(row,row.chip.label,[row.ticket,row.title,row.summary,row.projectName,row.status,row.role,row.who,row.currentStep,row.activity]);
    for (const [index,{id,label,rows:all}] of board.entries()) {
      const items = all.filter(matches), count = items.length, places = id==='needs'?answerPlaces(items):{rows:[]};
      const card=content.querySelector(`[data-desk-focus="metric:${label}"]`), section=content.querySelector('#now-'+id);
      const changed=card.querySelector('strong').textContent!==String(count);
      setText(card.querySelector('strong'),String(count));
      for (const part of [card,section]) part.toggleAttribute('data-empty',!count);
      if(changed)loom.counts[index].update();
      const table=section.querySelector('table'), body=table.tBodies[0];
      table.hidden=!items.length;
      const message=section.querySelector('.now-empty');
      message.hidden=!!items.length;
      if (id==='needs') {
        const where=section.querySelector('.now-answer-where'), {shared}=places, key=JSON.stringify(shared??null);
        if (where.dataset.key!==key) {where.dataset.key=key;where.replaceChildren(...shared?[answerWhere(h,shared.chats,shared.projects)]:[]);}
      }
      setText(message,{needs:'Nothing needs your attention.',running:'Nothing is running.',queued:'No tickets are queued.',
        delivered:'No deliveries in the last 24 hours.'}[id]);
      const current=new Map([...body.rows].map(node=>[node.dataset.deskRow,node]));
      const nodes=items.map((row,index)=>{
        const node=current.get(row.id)??createRow(row,true,id==='running'?workColumns:columns);
        updateRow(node,row,true,places.rows[index]);
        return node;
      });
      orderChildren(body,nodes,body.firstElementChild);
    }
  }
  function queueTable(sortable=true,shown=columns) {
    const headings=arranged(shown).map(([key,label])=>{
      const name=sortable||shown!==columns?label:({role:'Current step',updated:'Time'}[key]??label);
      const control=sortable?button([name,h('span',{'aria-hidden':'true'})],()=>{
        filters.descending = key===sortColumn() ? !filters.descending : key==='updated';
        filters.sort = key;saveGrid();refreshQueue('sort:'+key);
      },{className:'desk-sort',focus:'sort:'+key}):name;
      const heading=h('th',{scope:'col',role:'columnheader','aria-label':name,title:'Drag to move this column, or press Alt and an arrow key','data-sort':key,'data-column':key},control,resizeHandle(key,name));
      movable(heading,key);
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
  function resizeHandle(key, label) {
    const handle = h('span',{class:'desk-resize',role:'separator','aria-orientation':'vertical','aria-label':'Resize '+label+' column',
      'aria-valuemin':String(minColumn),tabIndex:0,title:'Drag to resize, double-click to reset','data-resize':key});
    const current = () => handle.parentElement.getBoundingClientRect().width;
    const announce = () => handle.setAttribute('aria-valuenow',String(Math.round(current())));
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
  function createGroup(block) {
    return h('tbody',{role:'rowgroup','data-project':block.id},h('tr',{class:'desk-group',role:'row'},h('th',{scope:'rowgroup',role:'rowheader',colSpan:columns.length},
      h('div',null,mark(block),h('strong'),h('span',{class:'muted'}),
        button('Project graph',()=>navigate('projects',block.id),{className:'desk-link',glyph:'graph',focus:'group:'+block.id})))));
  }
  function createRow(row,now=false,shown=columns) {
    // A reused node opens the row it shows now (node.row, set by updateRow), not the one it was created for.
    const ticket = button([h('span',{class:'desk-ticket-number'}),h('strong')],()=>openRow(node.row),
      {className:'desk-ticket',focus:'row:'+row.id});
    const node = h('tr',{role:'row','data-desk-row':row.id,class:row.sub?'desk-contributor':undefined,
      onclick:event=>{if (!event.target.closest('button,a')) {ticket.focus();ticket.click();}}},
      arranged(shown).map(([key,label])=>h('td',{role:'cell',class:'desk-cell-'+key,'data-column':key},
        now?null:h('span',{class:'desk-field-label','aria-hidden':'true'},label),
        h('div',{class:key==='activity'?'desk-cell-value desk-activity-cell':'desk-cell-value'},key==='ticket'?ticket:null))));
    node.row = row;
    // By name and not by place: the owner may have moved the columns.
    node.values = Object.fromEntries([...node.cells].map(cell=>[cell.dataset.column,cell.lastElementChild]));
    return node;
  }
  function updateRow(node, row, now=false, place=undefined) {
    node.row = row;
    const {ticket,project,status,role,activity,updated,spend} = node.values;
    const link = ticket.firstElementChild;
    setText(link.firstElementChild,row.ticket||(now||row.goal?.state==='planning'?'':'—'));
    if (link.firstElementChild.title!==(row.ticket??'')) link.firstElementChild.title = row.ticket??'';
    setText(link.lastElementChild,row.title);
    const tooltip=row.summary?row.title+'\n'+row.summary:row.title;
    if (link.title!==tooltip) link.title = tooltip;
    const landing=row.outcome?.handLandingNotice;
    const landingNote=ticket.querySelector('.desk-landing-note');
    if(landing&&!landingNote)ticket.append(h('p',{class:'muted desk-landing-note'},landing));
    else if(!landing)landingNote?.remove();
    const placeKey=place?.chats?JSON.stringify(place):'';
    if((ticket.dataset.answerPlace??'')!==placeKey){
      ticket.querySelector('.desk-answer-place')?.remove();
      ticket.dataset.answerPlace=placeKey;
      if(placeKey)ticket.append(h('div',{class:'muted desk-answer-place'},answerWhere(h,place.chats,place.projects,true)));
    }
    const answer=row.sub?undefined:(row.outcome??row.goal)?.superagentAnswer;
    if(ticket.dataset.superagentAnswer!==String(answer?.id??'')){
      ticket.querySelector('.superagent-attribution')?.remove();
      ticket.dataset.superagentAnswer=String(answer?.id??'');
      if(answer)ticket.append(superagentDecisionLink(h,answer));
    }
    setText(project,row.projectName??row.project??'');
    if (project.title!==project.textContent) project.title = project.textContent;
    const runningStep=row.bucket==='running'?row.currentStep:undefined;
    const statusKey = JSON.stringify([row.chip.tone,row.chip.label,runningStep]);
    if (status.dataset.chip!==statusKey) {
      status.dataset.chip = statusKey;
      const mobileLabel=runningStep&&(row.chip.label==='Stuck'?'Stuck · '+runningStep:runningStep);
      status.replaceChildren(mobileLabel?h('span',{class:'desk-chip '+row.chip.tone,title:[mobileLabel,statusHint(row.chip.label)].filter(Boolean).join(' · ')},
        h('i',{'aria-hidden':'true'}),h('span',{class:'now-status-chip'},row.chip.label),h('span',{class:'now-step-chip'},mobileLabel)):chip(row.chip));
    }
    const step=now?row.who??row.currentStep:undefined;
    const roleKey = JSON.stringify([row.role,row.since,step]);
    if (role.dataset.role!==roleKey) {
      role.dataset.role = roleKey;
      role.title = step??row.role;
      role.replaceChildren(role.title||'—',!now&&row.since?ui.live(row.since,' · '):'');
    }
    const activityKey = JSON.stringify([row.active,row.activity]);
    if (activity.dataset.activity!==activityKey) {
      activity.dataset.activity = activityKey;
      activity.title = row.activity||'';
      activity.replaceChildren(...(row.active&&row.activity?[h('i',{'aria-hidden':'true'})]:[]),row.activity||'—');
    }
    if (spend) {
      setText(spend,row.spend);
      if (spend.title!==row.spendTitle) spend.title = row.spendTitle;
    }
    if (now&&row.since) {
      if(updated.dataset.stepStartedAt!==row.since){
        updated.dataset.stepStartedAt=row.since;
        const time=h('time',{dateTime:row.since,title:'Time in this step'});
        time.append(ui.live(row.since,'','',true));
        updated.replaceChildren(time);
      }
    } else {
      delete updated.dataset.stepStartedAt;
      if (row.updated) {
        const time = updated.firstElementChild??h('time');
        if (!time.isConnected) updated.replaceChildren(time);
        time.dateTime = row.updated;
        time.title = clock(row.updated)+' · '+row.updated;
        setText(time,ago(row.updated));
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
    const projects = blocks.map(block=>block.id), options = {...filters,sort};
    const groups = queueGroups(rows,projects,{...options,status:''});
    const visible = filters.status ? queueGroups(rows,projects,options) : groups;
    const keys = new Map(blocks.map(block=>[block.id,block]));
    const bodies = new Map([...table.tBodies].map(body=>[body.dataset.project,body]));
    const currentRows = new Map([...table.querySelectorAll('[data-desk-row]')].map(node=>[node.dataset.deskRow,node]));
    const shown = visible.map(({id,rows:items})=>{
      const block = keys.get(id), body = bodies.get(id)??createGroup(block);
      if (body.getAttribute('aria-label')!==block.name) body.setAttribute('aria-label',block.name);
      const header = body.firstElementChild;
      setText(header.querySelector('.desk-mark'),block.mark);
      setText(header.querySelector('strong'),block.name);
      setText(header.querySelector('.muted'),items.length+(items.length===1?' entry':' entries'));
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
    const activeFilters = [
      ['Search',filters.search.trim()],
      ['Project',filters.project && content.querySelector('[data-desk-focus="Filter by project"]').selectedOptions[0]?.text],
      ['Status',filters.status && content.querySelector('[data-desk-focus="Filter by status"]')?.selectedOptions[0]?.text],
    ].filter(([,value])=>value).map(([label,value])=>label+': '+value);
    const chips = content.querySelector('.desk-filter-chips');
    if (JSON.stringify([...chips.children].map(node=>node.textContent))!==JSON.stringify(activeFilters))
      chips.replaceChildren(...activeFilters.map(text=>h('span',{class:'desk-filter-chip',title:text},text)));
    content.querySelector('.desk-sort-select').value = sortValue();
    if (focus || (focused && document.activeElement!==focused)) restoreFocus(mount,focus??focused.dataset.deskFocus);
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
    const [label,description] = {history:['History','Finished runs and earlier attempts across your projects.'],
      drafts:['Drafts','Planning conversations saved for later.']}[page];
    const search = h('input',{type:'search',placeholder:'Search tickets…','aria-label':'Search tickets',value:filters.search,
      'data-desk-focus':'search',oninput:event=>{filters.search=event.currentTarget.value;saveGrid();refreshQueue();}});
    const sortOptions = columns.flatMap(([key,name])=>[[key+':false',name+' ↑'],[key+':true',name+' ↓']]);
    const sort = select('Sort tickets',sortOptions,sortValue(),value=>{
      const [key,descending] = value.split(':');
      filters.sort = key;
      filters.descending = descending==='true';saveGrid();refreshQueue();
    });
    sort.className = 'desk-sort-select';
    const toggle = button('',event=>{
      const control = event.currentTarget;
      control.setAttribute('aria-expanded',String(control.getAttribute('aria-expanded')==='false'));
    },{className:'desk-filter-toggle secondary',glyph:'search',focus:'filter-toggle',
      'aria-label':'Search and filter tickets','aria-expanded':'false','aria-controls':'desk-filter-fields'});
    return [title(label,description),
      h('section',{class:'desk-queue','aria-label':'Ticket queue'},h('div',{class:'desk-filters'},
        toggle,h('div',{class:'desk-filter-chips'}),
        h('div',{id:'desk-filter-fields',class:'desk-filter-fields'},
          h('label',{class:'desk-search'},icon('search'),search,h('kbd',{'aria-hidden':'true'},'/')),
          projectSelect(value=>{filters.project=value;saveGrid();refreshQueue();}),
          page==='drafts'?null:select('Filter by status',queueStatuses(),filters.status,value=>{filters.status=value;saveGrid();refreshQueue();}),
          sort),
        h('span',{class:'desk-queue-total muted','aria-live':'polite'})),
      h('div',{class:'desk-table-wrap'},queueTable())),
      h('p',{class:'desk-queue-foot'},h('span',null,'Snapshot ',h('time',null,clock(snapshot.at))),h('span',{class:'desk-shortcuts'},h('kbd',null,'J'),h('kbd',null,'K'),' Move ',h('kbd',null,'Enter'),' Open'))];
  }
  function attentionData() {
    const cases = blocks.flatMap(block=>block.attention.map(entry=>({...entry,block})));
    const decisions = blocks.flatMap(block=>block.running.flatMap(goal=>goal.outcomes.filter(outcome=>outcome.decided)
      .map(outcome=>({block,goal,outcome}))));
    return {cases,decisions};
  }
  function needsPage({cases,decisions:applied}) {
    const cards = cases.map(card=>{
      const {block,goal,outcome} = card;
      const value = outcome?outcomeStatus(outcome,card):goalStatus(goal,card);
      return h('article',{class:'desk-case','data-goal':goal.id,'data-outcome':outcome?.key,'data-need-key':card.key},
        h('header',null,mark(block),h('span',null,block.name),
          !value.wholeGoalHold?h('span',{class:'desk-ticket-number'},card.trackerLabel):null,chip(value)),
        h('div',{class:'desk-case-title'},h('h3',null,card.title),
          button(value.wholeGoalHold?'View goal':'View ticket',()=>openSheet(ownerTarget(card)),{className:'desk-link',glyph:'next',focus:'need:'+card.key})),
        superagentDecisionLink(h,(outcome??goal).superagentAnswer),needBlock(card));
    });
    const decisions = applied.map(({block,goal,outcome})=>
      h('article',{class:'desk-case'},mark(block),button([...new Set([ticketLabel(outcome),outcome.title])].join(' '),
        ()=>openSheet({detail:goal.id,ticket:outcome.key}),{className:'desk-link',focus:'decision:'+goal.id+'/'+outcome.key}),
      decidedLine({goal,outcome,decided:outcome.decided})));
    return [title('Needs you','Answer these in your superagent chat so work can continue.'),
      h('div',{class:'desk-attention'},h('section',{'aria-label':'Action required'},h('header',{class:'desk-section-heading'},h('h2',null,'Action required ',count(cards.length))),
      cards.length?cards:empty('Nothing needs you right now.')),
      h('aside',{'aria-label':'Applied decisions'},h('h2',null,'Applied decisions'),decisions.length?decisions:h('p',{class:'muted'},'No active decisions.')))];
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
        h('a',{class:'desk-link',href:'/project?'+new URLSearchParams({project:block.id})},'Project details'))),
      h('nav',{class:'desk-project-tabs','aria-label':'Projects','data-scroll-key':'project-tabs'},blocks.map(item=>button(
        [mark(item),h('span',null,item.name,h('small',null,(item.idle?'idle · ':'')+plural(item.tickets,'ticket')))],()=>navigate('projects',item.id),
        {className:'desk-project-tab',focus:'tab:'+item.id,title:item.line,'aria-current':item.id===block.id?'page':undefined})),archivedLink()),
      block.details?h('p',{class:'desk-project-summary muted'},block.details):null,
      // Project details lists them; the map needs the screen (#1086). A project whose folder is gone still says so here.
      block.missing?h('p',{class:'desk-setup-notes',role:'status'},block.warnings):
      block.warnings.length?h('p',{class:'desk-setup-notes'},h('a',{class:'desk-link',href:'/project?'+new URLSearchParams({project:block.id})},plural(block.warnings.length,'setup note'))):null].filter(Boolean);
  }
  function showProjects(block, queue, full) {
    graph ??= projectGraphPanel({...ui,
      foot:()=>getComputedStyle(rail).position==='fixed' ? rail.offsetHeight : innerWidth<1024 ? 0 : 14+Math.ceil(document.getElementById('state').getBoundingClientRect().height)});
    if (graph.root.parentNode!==content) content.replaceChildren(h('header',{class:'desk-projects-head'}),graph.root);
    replaceKeepingScroll(content.firstElementChild,projectsHead(block));
    graph.update({project:block,graph:projectGraph(snapshot,block.id,queue),note:queue?.note,full});
    selectInGraph();
  }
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
    if(!block)return [title('Project','',h('a',{href:'/projects',class:'desk-link'},'Projects')),empty('Project is unavailable.')];
    return [
      title(block.name,'',h('a',{href:'/usage?'+new URLSearchParams({project:block.id}),class:'desk-link'},'Usage'),h('a',{href:'/projects?'+new URLSearchParams({project:block.id}),class:'desk-link'},'Project graph')),
      ...projectPage(h,{details,snapshot,id:block.id,days,now:Date.now(),selection,selectMetric:ui.selectMetric,openTicket:openSheet,
        rulesState:rulesState(hashParams()),selectRules:ui.selectRules,
        windowControl:select('Stats window',[['7','7 days'],['30','30 days']],String(days),ui.statsWindow)}),
    ];
  }
  function render(view, next, nextBlocks) {
    const samePage = root.dataset.view===next;
    document.addEventListener('keydown',queueKeys);
    snapshot = view;page = next;blocks = nextBlocks;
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
    const nowProjects=scopedProject?[scopedProject]:blocks;
    board=page==='now'?nowBoard(snapshot,nowProjects,new Map(nowProjects.map(({id})=>[id,trackerQueue(id)])),Date.now()):undefined;
    looked=page==='now'?{since:ui.lookedSince(),projects:nowProjects}:undefined;
    const feed=looked?sinceLastLooked(snapshot,looked.since,looked.projects):undefined;
    const needs = blocks.reduce((sum,block)=>sum+block.needsCount,0);
    const full = hashParams().get('full')==='1'&&page==='projects';
    drawRail(needs,full);
    if(page!=='now'){loom?.dispose();loom=undefined;}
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
    const key = JSON.stringify(page==='projects'
      ? [page,block,blocks.map(({id,name,line,tickets})=>[id,name,line,tickets]),queue,full]
      : page==='project'?[page,projectId,block?.name,details,days,metric,rulesState(hashParams()),snapshot.at,Math.floor(Date.now()/60_000)]
      : attention ? [page,options,
        attention.cases.map(({goal,outcome,block,...card})=>[card.key,card,goal.id,goal.title,goal.project,goal.revision,goal.reason,goal.recheck,
          goal.actions,outcome?.key]),
        attention.decisions.map(({goal,outcome})=>[goal.id,goal.revision,outcome.key,outcome.title,ticketLabel(outcome),outcome.decisions,outcome.decided])]
        : board?[page,board,feed]:[page,blocks,filters]);
    if (key===signature) {
      if (page==='projects') selectInGraph();
      return;
    }
    signature = key;
    root.dataset.view = page;
    const focused = content.contains(document.activeElement) ? document.activeElement : null;
    const focus = focused?.dataset.deskFocus;
    const selection = focused?.selectionStart!=null ? [focused.selectionStart,focused.selectionEnd,focused.selectionDirection] : undefined;
    if (page==='history') rows = blocks.flatMap(block=>block.history.flatMap(goal=>[queueRow(goal),...(goal.earlier??[]).map(item=>queueRow(item))]));
    else if (page==='drafts') rows = blocks.flatMap(block=>block.drafts.map(goal=>queueRow(goal)));
    if (samePage && content.querySelector('.desk-table-wrap')) {
      const search = content.querySelector('.desk-search input');
      if (search.value!==filters.search) search.value = filters.search;
      updateOptions('Filter by project',[['','All projects'],...blocks.map(block=>[block.id,block.name])],filters.project);
      updateOptions('Filter by status',queueStatuses(),filters.status);
      setText(content.querySelector('.desk-queue-foot time'),clock(snapshot.at));
      refreshQueue();
      return;
    }
    if(board&&samePage){
      updateOptions('Filter by project',[['','All projects'],...blocks.map(block=>[block.id,block.name])],nowView.project);
      updateOptions('Filter by status',nowStatuses(board),nowView.status);
    }
    if (page==='projects'&&block) showProjects(block,queue,full);
    else if(!board||!samePage){
      const section = board?nowPage(board):page==='projects'?[title('Projects',''),archivedLink(),empty('No projects are registered yet.')]
        :page==='project'?projectDetailsPage(block,details,days,metric):attention?needsPage(attention):tablePage();
      replaceKeepingScroll(content,section.filter(Boolean));
    }
    if(board){refreshNow(board);refreshSince();}
    if (content.querySelector('.desk-table-wrap')) refreshQueue();
    if (focus) restoreFocus(content,focus,selection);
  }
  function queueKeys(event) {
    if (root.hidden||!document.getElementById('sheet').hidden||document.querySelector('dialog[open]')||event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||
        event.target.closest?.('input,textarea,select,[contenteditable]')||!content.querySelector('.desk-table')) return;
    const key = event.key.toLowerCase();
    if (key==='/') {
      if(page==='now')return;
      event.preventDefault();
      const toggle = content.querySelector('.desk-filter-toggle');
      if (toggle.getClientRects().length && toggle.getAttribute('aria-expanded')==='false') toggle.click();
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
    unmount(signedOut) {
      usage?.dispose(); usage=undefined;
      loom?.dispose(); loom=undefined;
      pipelineLoom?.dispose(); pipelineLoom=undefined;
      document.removeEventListener('keydown',queueKeys);
      rail.replaceChildren();content.replaceChildren();
      signature = railSignature = undefined;
      delete root.dataset.view;
      page = blocks = snapshot = board = looked = undefined;rows = [];
      if (signedOut) {
        graph?.clear();
        filters.search = filters.project = filters.status = '';
        filters.sort = undefined;filters.descending = true;nowView.search = nowView.project = nowView.status = '';saveGrid();
        selected = detailKey = undefined;detailTab = 'pipeline';
      }
    },
    initialProject(id) {if (id) filters.project=id;},
    contractCheck(goal,ticket,name) {
      const coverage=projectSetup?.value?.contractCoverage;
      if(coverage?.goal!==goal)return;
      const proof=coverage.invariants?.find(item=>item.id===name)?.proof;
      if(proof?.kind==='check'&&(proof.run.outcome??null)===ticket)return proof;
    },
    selectDetail(goal,outcome) {
      const key = goal.id+'/'+(outcome?.key??'');
      if (detailKey!==key||nextTab) {detailKey=key;detailTab=nextTab??'pipeline';nextTab=undefined;}
      return detailTab;
    },
    detail(goal,outcome,presentation) {
      pipelineLoom?.dispose();
      const sheet = ticketDetail(ui,{goal,outcome,...presentation,usageTab,tab:detailTab,setTab(value) {detailTab=value;ui.render();}});
      const lanes = sheet.querySelector('.desk-lanes');
      pipelineLoom = lanes?createLoom({inSheet:true}):undefined;
      pipelineLoom?.pipeline(lanes,[...lanes.querySelectorAll('.desk-step')]);
      return sheet;
    },
    queuedTicket(id) {return board?.find(section=>section.id==='queued')?.rows.find(row=>row.id===id&&row.url);},
    queuedDetail(row) {
      return h('article',{id:'desk-detail',class:'desk-detail'},h('header',{class:'desk-detail-heading'},h('div',null,
        h('div',{class:'desk-detail-meta'},h('span',{class:'desk-ticket-number'},row.ticket),chip(row.chip)),
        h('h2',null,row.title),row.summary?h('p',{class:'muted desk-ticket-summary'},row.summary):null,
        external('Open '+row.ticket+' in tracker',row.url,'link desk-tracker-link'))));
    },
    focusedRow() {return [...content.querySelectorAll('.desk-ticket')].find(button=>button.closest('tr').dataset.deskRow===selected);},
  };
}

function ticketDetail(ui,{goal,outcome,scoped,cases,card,checkProof,usageTab,tab,setTab}) {
  const {h,external,openSheet,needBlock,activityBlock,decidedLine,decisionDetail,requestTickets,splitLine,helpFor,
    reviewList,story,stepAnchor,acceptanceList,invariantList,checkResultsBlock,finishedWorkerBlock,findingsBlock,memoryUsageLine,guardObservationLine,conversation,withEarlier,commitLink,live} = ui;
  const item = outcome??(goal.outcomes.length===1 ? goal.outcomes[0] : goal);
  const statusItem = ticketStatusItem(goal,outcome);
  const value = statusItem===goal?goalStatus(goal,card):outcomeStatus(statusItem,card);
  const owner = 'desk:'+goal.id+'/'+(outcome?.key??'');
  const pipeline = (goal.outcomes.length===1 ? goal.pipeline : item.pipeline)??[];
  const flow = pipelineLanes({...statusItem,pipeline,rulingSteps:item.rulingSteps},card);
  const evidenceSteps = flow.flatMap(group=>group.steps).filter(step=>step.verdict||step.findings?.length);
  const reviewAnchors = new Set(item.reviews?.map(review=>review.anchor).filter(Boolean));
  const current = flow.flatMap(group=>group.steps).findLast(step=>step.current);
  const currentText = value.currentText;
  const button = (text,click,attrs={}) => h('button',{type:'button',class:'desk-link',onclick:click,...attrs},text);
  const open = (other,ticket) => openSheet({detail:other.id,ticket:ticket?.key});
  const links = entry => h('div',{class:'desk-detail-links'},entry);
  // The meta line names a tracker label only: the heading below already shows the title.
  const label = item===goal?'':trackerLabelOf(item)??'';
  const inlineDecisions = new Set(flow.flatMap(group=>group.steps.flatMap(step=>(step.decisions??[]).map(decision=>decision.id))));
  const decisions = (item.decided?[item.decided]:item.decisions??[])
    .filter(decision=>tab!=='pipeline'||!inlineDecisions.has(decision.id));
  const decisionBlock = decision => decision.id===item.decided?.id
    ? decidedLine({goal,outcome:item,decided:decision})
    : ui.kept(owner+':decision:'+decision.id,null,h('summary',null,decision.title),decisionDetail(decision));
  const dependencies = (item.dependsOn??[]).map(key=>goal.outcomes.find(ticket=>ticket.key===key)).filter(Boolean);
  const context = (heading, ...children) => ui.kept(owner+':context:'+heading,{class:'desk-context-section',open:true},
    h('summary',null,heading),...children);
  const recent = activityBlock(item) ?? (item!==goal && goal.outcomes.length===1 ? activityBlock(goal) : null);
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
  const temporal = external('Temporal workflow ↗',item.temporal??goal.temporal,'secondary desk-workflow');
  const tracker = value.wholeGoalHold?[]:trackerLinks(goal,outcome??(goal.outcomes.length===1?item:undefined));
  const workers = goal.workers??[];
  const permission = goal.active&&permissions[goal.permission];
  const requests = !outcome&&!value.wholeGoalHold&&goal.outcomes.length>1 ? requestTickets(goal,
    h('ul',null,goal.outcomes.map(ticket=>{
      const state = outcomeStatus(ticket,outcomeCase(goal,ticket,cases));
      return h('li',null,
        button(trackerLabelOf(ticket)?[h('span',{class:'desk-ticket-number'},trackerLabelOf(ticket)),ticket.title?' '+ticket.title:'']:ticketLabel(ticket),()=>open(goal,ticket)),
        h('span',{class:'desk-chip '+state.tone,'data-phase':phaseOf(ticket),title:statusHint(state.label)},state.label),
        h('span',{class:'order'},ticket.after?.length?'after '+ticket.after.join(' and '):'runs first'),
        h('p',{class:'muted'},state.currentText));
    }))) : null;
  return h('article',{id:'desk-detail',class:'desk-detail','aria-label':item.title??goal.title},
    h('header',{class:'desk-detail-heading'},h('div',null,
      h('div',{class:'desk-detail-meta'},label?h('span',{class:'desk-ticket-number'},label):null,
        h('span',{class:'desk-chip '+value.tone,title:statusHint(value.label)},h('i',{'aria-hidden':'true'}),value.label),
        current?.at&&current.marker==='running'?live(current.at):null,
        permission?h('span',{class:'mode '+goal.permission,title:permission[1]},permission[0]):null),
      h('h2',null,scoped.title),
      goal.state==='planning'&&tracker.length?links(tracker.map(link=>external(`${link.text} ${link.title}`,link.url,'link desk-tracker-link'))):null,
      h('p',{class:'desk-current'},currentText),
      item.next&&!cases.length&&item.state!=='delivered'?h('p',{class:'muted desk-next'},item.next):null,
      guardObservationLine(item.observedGuardDenials),
      outcome&&goal.outcomes.length>1
        ? h('p',{class:'in-request'},'In goal: ',h('strong',null,goal.title),' ',button('Open the whole goal',()=>open(goal)))
        : !outcome&&goal.outcomes.length>1
          ? h('div',{class:'desk-request-progress'},goal.split?splitLine(goal):h('p',{class:'muted'},splitProgress(goal)))
          : null),
    temporal?h('div',{class:'desk-run-controls'},temporal):null),
    superagentDecisionLink(h,(outcome??goal).superagentAnswer),
    h('div',{class:'desk-detail-body'},
      h('div',{class:'desk-detail-main'},h('div',{class:'desk-detail-tabs',role:'tablist','aria-label':'Ticket detail',
        onkeydown:event=>{
          const index = tabs.findIndex(([key])=>key===tab);
          const next = {ArrowLeft:(index+tabs.length-1)%tabs.length,ArrowRight:(index+1)%tabs.length,Home:0,End:tabs.length-1}[event.key];
          if (next!==undefined) {event.preventDefault();showTab(tabs[next][0]);}
        }},tabs.map(([key,name])=>button(name,()=>showTab(key),{id:'desk-tab-'+key,'data-detail-tab':key,'data-keep':'tab:'+key,role:'tab',
          'aria-selected':String(tab===key),'aria-controls':'desk-ticket-panel',tabIndex:tab===key?0:-1}))),
      cases.length ? h('section',{class:'desk-ticket-owner','aria-label':'Owner action'},cases.map(entry=>needBlock(entry,true))) : null,
      h('div',{id:'desk-ticket-panel',role:'tabpanel','aria-labelledby':'desk-tab-'+tab,tabIndex:0},
        tab==='pipeline' ? h('div',{class:'desk-lanes','aria-label':'Pipeline'},flow.map(group=>h('section',{class:'desk-lane'},
          group.label?h('h3',null,group.label):null,h('ol',null,group.steps.map(step=>{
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
                step.name==='Planning'&&goal.conversation?.length?button('What was asked and agreed',()=>{
                  showTab('evidence',false);
                  queueMicrotask(()=>{
                    const talk = document.querySelector('#desk-detail .talk');
                    if (talk) {talk.open = true;talk.querySelector('summary')?.focus();}
                  });
                }):null,
                h('span',{class:'visually-hidden'},' ('+state+')'),
                step.runUrl?external('CI run',step.runUrl,'desk-link'):null,
                step.hosted?external(step.hosted.runner+' session',step.hosted.url,'desk-link')??h('span',{class:'muted'},step.hosted.runner):null,
                step.currentStatus?h('span',{class:'desk-step-current'},step.currentStatus):null,
                time?h('span',{class:'desk-step-time'},!step.end&&(step.marker==='running'||step.current)?live(step.at):time):null),
              step.reason ? ui.kept(owner+':lane:'+step.id+':'+step.name,{class:'desk-rejection'},h('summary',null,step.reason),
                h('div',null,[...new Set(details)].map(text=>h('p',null,text)))) : step.note&&!step.triage?h('p',{class:'muted'},step.note):null,
              step.earlierCiRuns?.length ? h('details',null,h('summary',null,'Earlier CI attempts'),
                h('ul',null,step.earlierCiRuns.map(run=>h('li',null,external(run.note,run.url,'desk-link'))))) : null,
              triage && (triage.reason||triage.direction||keptAcceptance?.length) ? ui.kept(owner+':lane:'+step.id+':triage',{class:'desk-triage'},
                h('summary',null,triageSummary),triage.reason?h('p',null,triage.reason):null,
                keptAcceptance?.length?h('div',null,h('p',null,h('strong',null,'Acceptance to keep')),
                  h('ul',{'aria-label':'Acceptance to keep'},keptAcceptance.map(criterion=>h('li',null,criterion)))):null,
                triage.direction?h('p',null,triage.direction):null)
                : triageSummary ? h('p',{class:'muted'},triageSummary) : null,
              step.decisions?.map(decisionBlock),
              step.checkRuns?.length ? h('div',{class:'desk-check-runs'},
                [['candidate','Candidate'],['integration','Integration']].map(([phase,label])=>{
                  const runs = step.checkRuns.filter(run=>run.phase===phase);
                  return runs.length ? h('div',null,h('strong',null,label),h('ul',{'aria-label':label},runs.map(run=>h('li',null,
                    run.name+' · '+run.result+(Number.isFinite(run.runMs)?' in '+checkSeconds(run.runMs/1000):''))))) : null;
                })) : null));
          }))))) : null,
        tab==='events' ? eventHistory(ui,{...item,pipeline}) : null,
        tab==='usage' ? usageTab.show(goal,outcome) : null,
        tab==='evidence' ? h('div',{class:'desk-evidence'},
          value.headlineText?h('p',{class:'desk-evidence-result '+value.tone},value.headlineText):null,
          item.next&&item.state!=='delivered'?h('p',null,h('strong',null,'Next: '),item.next):null,
          reviewList({...item,pipeline:evidenceSteps},owner),
          item.reviews?.length?story(evidenceSteps.filter(step=>!reviewAnchors.has(step.id)),owner):null,
          acceptanceList(item.checklist,item.reviewedAt),invariantList(item.invariants,item.reviewedAt,owner,item.invariantsOutOfScope),
          item.verdict?h('p',null,item.verdict):null,
          memoryUsageLine(item.codebaseMemoryUsage,item.codebaseMemoryUsageByRole),
          conversation(goal),!goal.active?withEarlier(goal).earlier?.map(earlier=>button('Earlier run · '+earlier.title,()=>open(earlier))):null,
          links([...tracker.map(link=>external('Open '+link.text+' ↗',link.url,'link desk-tracker-link')),commitLink(item.commit)]),
          !item.pipeline?.some(step=>step.verdict||step.findings?.length)&&!item.checklist?.length&&!goal.conversation?.length?h('p',{class:'muted'},'No review evidence recorded yet.'):null) : null),
      requests),
      h('aside',{class:'desk-context','aria-label':'Ticket context'},
        h('h3',{class:'desk-context-heading'},'Context'),
        h('a',{class:'desk-link',href:'/usage?'+new URLSearchParams({project:goal.project,goal:goal.id,...(outcome?{ticket:outcome.key}:{})})},'Usage report'),
        context('Worker output',finishedWorkerBlock(item)??recent??h('p',{class:'muted'},'No worker output recorded.'),
          item.team?.map(member=>h('p',{class:'desk-team-line'},h('strong',null,member.name),member.tail?' · '+member.tail.text:null)),
          workers.length?h('ul',{class:'desk-models','aria-label':'Live worker models'},workers.map(worker=>h('li',null,
            (worker.name??worker.role)+' · '+worker.model+' ('+worker.cli+(worker.reasoning?', '+worker.reasoning:'')+')'))):null),
        context('Spend',spendBlock(h,goal,item===goal||!outcome&&goal.outcomes.length>1?undefined:item)),
        context('Findings',findingsBlock(item,true)),
        item.caseList?.length?context('Closed case list',h('ul',{'aria-label':'Closed case list'},
          item.caseList.map(item=>h('li',null,h('code',null,item.id),' · '+item.text)))):null,
        context('Check results',checkProof?contractCheckRecord(h,checkProof):null,checkResultsBlock(item,!checkProof)),
        decisions.length?context('Decisions',decisions.map(decisionBlock)):
          inlineDecisions.size?null:context('Decisions',h('p',{class:'muted'},'No decisions recorded.')),
        context('Dependencies',dependencies.length?h('ul',null,dependencies.map(ticket=>h('li',null,
          button([...new Set([ticketLabel(ticket),ticket.title])].join(' '),()=>open(goal,ticket)))))
          : h('p',{class:'muted'},item.after?.length?item.after.join(', '):'No prerequisites.')))));
}

/** Recorded agent spend: the ticket and each repair round, or the goal and each ticket; dollars are estimated (#619). */
function spendBlock(h, goal, ticket) {
  const line = (label, spend) => h('li',null,h('span',{class:'muted'},label+' · '),spendText(spend));
  if (ticket) return ticket.spend ? h('ul',{class:'desk-spend','aria-label':'Spend'},line('This ticket',ticket.spend.spend),
    ...ticket.spend.repairs.map(({round,spend})=>line('Repair '+round,spend))) : h('p',{class:'muted'},'No spend recorded for this ticket.');
  const tickets = goal.outcomes.filter(item=>item.spend);
  return goal.spend ? h('ul',{class:'desk-spend','aria-label':'Spend'},line('Whole goal',goal.spend),
    ...tickets.map(item=>line(ticketLabel(item),item.spend.spend))) : h('p',{class:'muted'},'No spend recorded for this goal.');
}

function eventHistory({h},item) {
  const events = [...(item.pipeline??[]).filter(step=>step.state!=='todo'&&step.at&&!item.rulingSteps?.some(ruling=>ruling.name===step.name&&ruling.at===step.at)),
    ...item.rulingSteps??[]].flatMap(step=>[
      step.at?{at:step.at,label:step.name,text:step.end&&step.end!==step.at?'Started':step.note??step.verdict?.summary}:null,
      step.end&&step.end!==step.at?{at:step.end,label:step.name,text:step.stopReason??step.verdict?.summary??step.note??'Finished'}:null,
    ]).filter(Boolean).sort((a,b)=>a.at.localeCompare(b.at));
  return events.length ? h('ol',{class:'desk-events'},events.map(event=>h('li',null,
    h('time',{dateTime:event.at,title:event.at},clock(event.at)),h('div',null,h('strong',null,event.label),event.text?h('p',null,event.text):null))))
    : h('p',{class:'muted'},'No timed events recorded yet.');
}
