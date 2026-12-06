import {activitySummary,ago,clock,goalStatus,liveRows,outcomeCase,outcomeStatus,ownerCases,phaseOf,primaryOwnerCase,pipelineLanes,pipelineMarkers as markers,projectTickets,queueGroups,stepDuration,ticketLabel,ticketStatusItem,trackerLinks,working} from './view.js';
import {superagentDecisionLink} from './superagent-view.js';

const views = [['now','Now','pulse'],['needs','Needs you','inbox'],['projects','Projects','graph'],['history','History','history'],['drafts','Drafts','draft']];
const columns = [['ticket','Ticket'],['status','Status'],['role','Current role'],['activity','Latest activity'],['updated','Updated']];
const icons = {
  pulse:'M2 12h4l3-7 4 14 3-7h6', inbox:'M4 5h16l2 9v5H2v-5l2-9ZM2 14h6l2 2h4l2-2h6',
  graph:'M2 9h5v6H2zM17 2h5v6h-5zM17 16h5v6h-5zM7 12h5m5-7h-5v14h5',
  history:'M4 9a9 9 0 1 1-1 6M4 4v5h5m3-2v5l3 2', draft:'M5 3h10l4 4v14H5zM14 3v5h5M8 12h8m-8 4h6',
  plus:'M12 5v14M5 12h14', search:'M15.5 10a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0Zm-1.6 3.9L20 20',
  next:'m9 6 6 6-6 6', check:'m5 12 4 4L19 6', wait:'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-8-5v5l3 2',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns,'svg'), path = document.createElementNS(ns,'path');
  for (const [key,value] of Object.entries({width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
    'stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(key,value);
  path.setAttribute('d',icons[name]);svg.append(path);
  return svg;
}

function rowOf(goal, outcome, live) {
  const item = outcome ?? goal;
  const card = goal.draft ? undefined : outcome ? outcomeCase(goal,outcome) : primaryOwnerCase(ownerCases(goal));
  const chip = live?.value ?? (outcome?outcomeStatus(outcome,card):goalStatus(goal,card));
  const ticket = live?.ticket ?? ticketLabel(outcome);
  const tail = live?.tail ?? item.tail;
  const activity = tail ? tail.role+' '+activitySummary(tail,live?.role) : chip.headlineText ?? goalStatus(goal).headlineText ?? chip.stepStatus;
  return {id:goal.id+'/'+(outcome?.key??'')+(live?.sub?'/'+live.title:''),goal,outcome,chip,ticket,
    project:goal.project,projectName:goal.projectName,title:live?.title??(outcome ? outcome.title||ticket : goal.title),status:chip.rowStatus,
    role:live?.role??'',activity,updated:live?.tail?.at??item.tail?.at??goal.endedAt??item.since??goal.since??goal.startedAt,
    active:outcome ? working(outcome) : goal.state==='planning'||!!live?.tail,
    waiting:card?.attention ? card.answered : outcome ? ['external-wait','waits-for-ticket','not-started','paused'].includes(phaseOf(outcome)) : goal.state==='waiting',
    ...(live?.sub?{sub:true}:{})};
}

export function desktopDashboard(root, ui) {
  const {h,empty,external,needBlock,ownerTarget,decidedLine,projectMenu,accentOf,archivedLink,openSheet,graphPanel,hashParams,replaceKeepingScroll,disposeGraphs} = ui;
  const rail = root.querySelector('.desk-rail'), content = root.querySelector('.desk-content');
  const filters = {search:'',project:'',status:'',sort:'updated',descending:true};
  let page, blocks, snapshot, selected, signature, railSignature, rows = [], projectId = '', hideDelivered;
  let detailKey, detailTab = 'pipeline';
  const button = (text,click,{className='secondary',glyph,focus,...attrs}={}) => h('button',
    {type:'button',class:className,onclick:click,'data-desk-focus':focus,...attrs},glyph?icon(glyph):null,text);
  const start = project => button('Start work',()=>openSheet({start:project??filters.project}),{className:'primary',glyph:'plus',focus:'start'});
  const mark = block => h('span',{class:'desk-mark',style:'--project:'+accentOf(block.id),'aria-hidden':'true'},block.mark);
  const chip = value => h('span',{class:'desk-chip '+value.tone},h('i',{'aria-hidden':'true'}),value.label);
  const target = row => ({detail:row.goal.id,ticket:row.outcome?.key});
  const openRow = row => {selected=row.id;openSheet(target(row));};
  const title = (name, description, ...actions) => h('header',{class:'desk-heading'},h('div',null,h('h1',null,name),description?h('p',null,description):null),
    h('div',{class:'desk-heading-actions'},actions));
  const select = (name, options, value, change) => h('select',{'aria-label':name,onchange:event=>change(event.currentTarget.value),
    'data-desk-focus':name},options.map(([id,text])=>h('option',{value:id,selected:id===value},text)));
  const count = value => h('span',{class:'desk-count'},String(value));
  const projectSelect = change => select('Filter by project',[['','All projects'],...blocks.map(block=>[block.id,block.name])],filters.project,change);
  const navigate = (next, project, status='') => {
    if (next!==page || project!==undefined) filters.status = status;
    if (project!==undefined && next!=='projects') filters.project = project;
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
        [h('span',null,label),name==='needs'?count(needs):null],()=>navigate(name),
        {className:'desk-nav',glyph,focus:name,'aria-current':page===name?'page':undefined}))),
      h('nav',{class:'desk-project-nav','aria-label':'Project list'},h('h2',null,'Project list'),
        blocks.map(block=>button([mark(block),h('span',null,block.name),block.archived?h('small',null,'Archived'):null],
          ()=>navigate('projects',block.id),{className:'desk-nav desk-project-link',focus:'project:'+block.id,
            'aria-current':page==='projects'&&projectId===block.id?'page':undefined})),
        archivedLink()));
    if (focused) restoreFocus(rail,focused);
  }
  function restoreFocus(scope, key, selection) {
    const next = scope.querySelector(`[data-desk-focus="${CSS.escape(key)}"]`);
    next?.focus({preventScroll:true});
    if (selection?.[0]!=null) next?.setSelectionRange(...selection);
  }
  function metricValues(needs) {
    const active = rows.filter(row=>row.active&&!row.sub).length;
    const waiting = rows.filter(row=>row.waiting&&!row.sub).length;
    const delivered = blocks.reduce((sum,block)=>sum+projectTickets(snapshot,block.id).tickets.filter(entry=>phaseOf(entry.outcome)==='delivered').length,0);
    return [['pulse','Running',active,'live','now','@running'],['inbox','Needs you',needs,'attention','needs',''],
      ['wait','Waiting',waiting,'quiet','now','@waiting'],['check','Delivered',delivered,'done','history','Delivered']];
  }
  function metrics(needs) {
    return h('div',{class:'desk-metrics'},metricValues(needs).map(([glyph,label,total,tone,next,status])=>button(
      [icon(glyph),h('span',null,label,h('strong',null,String(total))),icon('next')],()=>{
        filters.status = status;filters.project = '';filters.search = '';navigate(next,undefined,status);
      },{className:'desk-metric '+tone,focus:'metric:'+label})));
  }
  function queueTable() {
    return h('table',{class:'desk-table','aria-label':'Tickets'},h('colgroup',null,columns.map(([key])=>h('col',{class:'desk-col-'+key}))),
      h('thead',null,h('tr',null,columns.map(([key,label])=>h('th',{scope:'col','data-sort':key},
        button([label,h('span',{'aria-hidden':'true'})],()=>{
          filters.descending = key===filters.sort ? !filters.descending : key==='updated';
          filters.sort = key;refreshQueue('sort:'+key);
        },{className:'desk-sort',focus:'sort:'+key}))))));
  }
  function createGroup(block) {
    return h('tbody',{'data-project':block.id},h('tr',{class:'desk-group'},h('th',{scope:'rowgroup',colSpan:5},
      h('div',null,mark(block),h('strong'),h('span',{class:'muted'}),
        button('Project graph',()=>navigate('projects',block.id),{className:'desk-link',glyph:'graph',focus:'group:'+block.id})))));
  }
  function createRow(row) {
    return h('tr',{'data-desk-row':row.id,class:row.sub?'desk-contributor':undefined,
      onclick:event=>{if (!event.target.closest('button,a')) {event.currentTarget.querySelector('button').focus();openRow(row);}}},
      h('td',null,button([h('span',{class:'desk-ticket-number'}),h('strong')],()=>openRow(row),
        {className:'desk-ticket',focus:'row:'+row.id})),
      h('td'),h('td'),h('td',{class:'desk-activity-cell'}),h('td'));
  }
  function updateRow(node, row) {
    const [ticket,status,role,activity,updated] = node.cells;
    const link = ticket.firstElementChild;
    setText(link.firstElementChild,row.ticket||'—');
    setText(link.lastElementChild,row.title);
    if (link.title!==row.title) link.title = row.title;
    const answer=row.sub?undefined:(row.outcome??row.goal).superagentAnswer;
    if(ticket.dataset.superagentAnswer!==String(answer?.id??'')){
      ticket.querySelector('.superagent-attribution')?.remove();
      ticket.dataset.superagentAnswer=String(answer?.id??'');
      if(answer)ticket.append(superagentDecisionLink(h,answer));
    }
    const statusKey = row.chip.tone+'|'+row.chip.label;
    if (status.dataset.chip!==statusKey) {
      status.dataset.chip = statusKey;
      status.replaceChildren(chip(row.chip));
    }
    if (role.title!==row.role) role.title = row.role;
    setText(role,row.role||'—');
    const activityKey = JSON.stringify([row.active,row.activity]);
    if (activity.dataset.activity!==activityKey) {
      activity.dataset.activity = activityKey;
      activity.title = row.activity||'';
      activity.replaceChildren(...(row.active&&row.activity?[h('i',{'aria-hidden':'true'})]:[]),row.activity||'—');
    }
    if (row.updated) {
      const time = updated.firstElementChild??h('time');
      if (!time.isConnected) updated.replaceChildren(time);
      if (time.dateTime!==row.updated) {
        time.dateTime = row.updated;time.title = clock(row.updated)+' · '+row.updated;
      }
      setText(time,ago(row.updated));
    } else setText(updated,'—');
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
    const filtered = filters.status==='@running' ? rows.filter(row=>row.active) : filters.status==='@waiting' ? rows.filter(row=>row.waiting) : rows;
    const groups = queueGroups(filtered,blocks.map(block=>block.id),{...filters,status:filters.status.startsWith('@')?'':filters.status});
    const keys = new Map(blocks.map(block=>[block.id,block]));
    const bodies = new Map([...table.tBodies].map(body=>[body.dataset.project,body]));
    const currentRows = new Map([...table.querySelectorAll('[data-desk-row]')].map(node=>[node.dataset.deskRow,node]));
    const shown = groups.map(({id,rows:items})=>{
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
      const sorted = cell.dataset.sort===filters.sort;
      if (sorted) cell.setAttribute('aria-sort',filters.descending?'descending':'ascending');
      else cell.removeAttribute('aria-sort');
      setText(cell.querySelector('button span'),sorted?(filters.descending?'↓':'↑'):'↕');
    }
    const total = groups.reduce((sum,group)=>sum+group.rows.length,0);
    const message = mount.querySelector('.empty');
    if (total) message?.remove();
    else {
      const text = rows.length?'No tickets match your filters.':'There are no tickets here yet.';
      if (message) setText(message.firstElementChild,text);
      else mount.append(empty(text));
    }
    setText(content.querySelector('.desk-queue-total'),total+(total===1?' entry':' entries'));
    if (focus || (focused && document.activeElement!==focused)) restoreFocus(mount,focus??focused.dataset.deskFocus);
  }
  function queueStatuses() {
    const statuses = [...new Set(rows.map(row=>row.status))].sort().map(word=>[word,word]);
    if (page==='now') statuses.unshift(['@running','Active worker'],['@waiting','All waiting work']);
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
  function tablePage(needs) {
    const [label,description] = {now:['Now','Running and waiting tickets across your projects.'],
      history:['History','Finished runs and earlier attempts across your projects.'],drafts:['Drafts','Planning conversations saved for later.']}[page];
    const search = h('input',{type:'search',placeholder:'Search tickets…','aria-label':'Search tickets',value:filters.search,
      'data-desk-focus':'search',oninput:event=>{filters.search=event.currentTarget.value;refreshQueue();}});
    return [title(label,description,start()),page==='now'?metrics(needs):null,
      h('section',{class:'desk-queue','aria-label':'Ticket queue'},h('div',{class:'desk-filters'},
        h('label',{class:'desk-search'},icon('search'),search,h('kbd',{'aria-hidden':'true'},'/')),
        projectSelect(value=>{filters.project=value;refreshQueue();}),
        page==='drafts'?null:select('Filter by status',queueStatuses(),filters.status,value=>{filters.status=value;refreshQueue();}),
        h('span',{class:'desk-queue-total muted','aria-live':'polite'})),
      h('div',{class:'desk-table-wrap'},queueTable())),
      h('p',{class:'desk-queue-foot'},h('span',null,'Snapshot ',h('time',null,clock(snapshot.at))),h('span',{class:'desk-shortcuts'},h('kbd',null,'J'),h('kbd',null,'K'),' Move ',h('kbd',null,'Enter'),' Open'))];
  }
  function attentionData() {
    const scope = blocks.filter(block=>!filters.project||block.id===filters.project);
    const cases = scope.flatMap(block=>block.attention.map(entry=>({...entry,block})));
    const decisions = scope.flatMap(block=>block.running.flatMap(goal=>goal.outcomes.filter(outcome=>outcome.decided)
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
    return [title('Needs you','Resolve questions and holds so work can continue.',start()),
      h('div',{class:'desk-attention'},h('section',{'aria-label':'Action required'},h('header',{class:'desk-section-heading'},h('h2',null,'Action required ',count(cards.length)),
        projectSelect(value=>{filters.project=value;ui.render();restoreFocus(content,'Filter by project');})),
      cards.length?cards:empty('Nothing needs you right now.')),
      h('aside',{'aria-label':'Applied decisions'},h('h2',null,'Applied decisions'),decisions.length?decisions:h('p',{class:'muted'},'No active decisions.')))];
  }
  function projectsPage(block) {
    if (!block) return [title('Projects','',start()),empty('No projects are registered yet.')];
    const {tickets,requests} = projectTickets(snapshot,block.id);
    const shown = hideDelivered ? tickets.filter(entry=>phaseOf(entry.outcome)!=='delivered') : tickets;
    const params = hashParams(), chosen = params.get('detail')+'~'+(params.get('ticket')??'');
    return [title('Projects','Explore the tickets and dependencies in each project.',start(block.id)),
      h('section',{class:'desk-project-summary'},mark(block),h('div',null,h('h2',null,block.name),h('p',null,block.line),
        block.details?h('p',null,block.details):null),
        select('Project',blocks.map(item=>[item.id,item.name]),block.id,id=>navigate('projects',id)),
        projectMenu(block,()=>navigate('projects',block.id))),
      h('section',{class:'desk-graph-section','aria-label':'Project dependency graph'},
        h('header',{class:'desk-section-heading'},h('h2',null,'Dependency graph'),
          h('label',{class:'desk-graph-toggle'},h('input',{type:'checkbox',checked:hideDelivered,'data-desk-focus':'hide-delivered',
            onchange:event=>{ui.hideDelivered(event.currentTarget.checked);restoreFocus(content,'hide-delivered');}}),' Hide delivered')),
        shown.length ? graphPanel(block,shown,false,chosen,requests,true) : empty(tickets.length?'Every ticket of this project is delivered.':'This project has no tickets yet.'))];
  }
  function render(view, next, nextBlocks) {
    const samePage = root.dataset.view===next;
    document.addEventListener('keydown',queueKeys);
    snapshot = view;page = next;blocks = nextBlocks;
    if (!blocks.some(block=>block.id===filters.project)) filters.project = '';
    const block = blocks.find(block=>block.id===ui.query().get('project')) ?? blocks[0];
    projectId = block?.id??'';
    const needs = blocks.reduce((sum,block)=>sum+block.needsCount,0);
    hideDelivered = ui.query().get('delivered')==='hide';
    const full = hashParams().get('full')==='1'&&page==='projects';
    drawRail(needs,full);
    const attention = page==='needs'?attentionData():undefined;
    const options = blocks.map(({id,name,mark})=>[id,name,mark]);
    const key = JSON.stringify(page==='projects'
      ? [page,block,blocks.map(({id,name})=>[id,name]),hideDelivered,full,innerWidth,innerHeight]
      : attention ? [page,options,filters.project,
        attention.cases.map(({goal,outcome,block,...card})=>[card.key,card,goal.id,goal.title,goal.project,goal.revision,goal.reason,goal.recheck,
          goal.actions,outcome?.key]),
        attention.decisions.map(({goal,outcome})=>[goal.id,goal.revision,outcome.key,outcome.title,ticketLabel(outcome),outcome.decisions,outcome.decided])]
        : [page,blocks,filters]);
    if (key===signature) {
      const params = hashParams();
      content.querySelector('.desk-graph')?.selectDetail(params.get('detail')+'~'+(params.get('ticket')??''));
      return;
    }
    signature = key;
    root.dataset.view = page;
    const focused = content.contains(document.activeElement) ? document.activeElement : null;
    const focus = focused?.dataset.deskFocus, selection = focus==='search' ? [focused.selectionStart,focused.selectionEnd] : undefined;
    if (page==='now') rows = blocks.flatMap(block=>block.running.flatMap(goal=>{
      const live = liveRows(goal);
      const shown = new Set(live.map(row=>row.outcome?.key));
      if (goal.outcomes.length<2) {
        const queued = goal.outcomes.find(outcome=>outcome.state==='queued');
        return queued?[rowOf(goal,queued)]:live.map(row=>rowOf(goal,row.outcome,row));
      }
      return [rowOf(goal),...live.filter(row=>row.outcome).map(row=>rowOf(goal,row.outcome,row)),
        ...goal.outcomes.filter(outcome=>!shown.has(outcome.key)&&['queued','held'].includes(outcome.state)).map(outcome=>rowOf(goal,outcome))];
    }));
    else if (page==='history') rows = blocks.flatMap(block=>block.history.flatMap(goal=>[rowOf(goal),...(goal.earlier??[]).map(item=>rowOf(item))]));
    else if (page==='drafts') rows = blocks.flatMap(block=>block.drafts.map(goal=>rowOf(goal)));
    if (samePage && content.querySelector('.desk-table-wrap')) {
      for (const [,label,total] of page==='now'?metricValues(needs):[])
        setText(content.querySelector(`[data-desk-focus="metric:${label}"] strong`),String(total));
      updateOptions('Filter by project',[['','All projects'],...blocks.map(block=>[block.id,block.name])],filters.project);
      updateOptions('Filter by status',queueStatuses(),filters.status);
      setText(content.querySelector('.desk-queue-foot time'),clock(snapshot.at));
      refreshQueue();
      return;
    }
    const section = page==='projects'?projectsPage(block):attention?needsPage(attention):tablePage(needs);
    disposeGraphs(content);
    replaceKeepingScroll(content,section.filter(Boolean));
    if (content.querySelector('.desk-table-wrap')) refreshQueue();
    if (focus) restoreFocus(content,focus,selection);
  }
  function queueKeys(event) {
    if (root.hidden||!document.getElementById('sheet').hidden||event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||
        event.target.closest?.('input,textarea,select,[contenteditable]')||!content.querySelector('.desk-table')) return;
    const key = event.key.toLowerCase();
    if (key==='/') {event.preventDefault();content.querySelector('.desk-search input').focus();return;}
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
      document.removeEventListener('keydown',queueKeys);
      disposeGraphs(content);
      rail.replaceChildren();content.replaceChildren();
      signature = railSignature = undefined;
      delete root.dataset.view;
      page = blocks = snapshot = undefined;rows = [];
      if (signedOut) {
        filters.search = filters.project = filters.status = '';
        filters.sort = 'updated';filters.descending = true;
        selected = detailKey = undefined;detailTab = 'pipeline';
      }
    },
    invalidate() {signature=undefined;},
    initialProject(id) {filters.project=id??'';},
    get detailTab() {return detailTab;},
    detail(goal,outcome,presentation) {
      const key = goal.id+'/'+(outcome?.key??'');
      if (detailKey!==key) {detailKey=key;detailTab='pipeline';}
      return ticketDetail(ui,{goal,outcome,...presentation,tab:detailTab,setTab(value) {detailTab=value;ui.render();}});
    },
    focusedRow() {return [...content.querySelectorAll('.desk-ticket')].find(button=>button.closest('tr').dataset.deskRow===selected);},
  };
}

function ticketDetail(ui,{goal,outcome,scoped,cases,card,tab,setTab}) {
  const {h,external,openSheet,controls,note,needBlock,activityBlock,decidedLine,decisionDetail,
    reviewList,acceptanceList,invariantList,checkResultsBlock,finishedWorkerBlock,findingsBlock,memoryUsageLine,guardObservationLine,conversation,withEarlier,commitLink,live} = ui;
  const item = outcome??(goal.outcomes.length===1 ? goal.outcomes[0] : goal);
  const statusItem = ticketStatusItem(goal,outcome);
  const value = statusItem===goal?goalStatus(goal,card):outcomeStatus(statusItem,card);
  const owner = 'desk:'+goal.id+'/'+(outcome?.key??'');
  const pipeline = (goal.outcomes.length===1 ? goal.pipeline : item.pipeline)??[];
  const flow = pipelineLanes({...statusItem,pipeline,rulingSteps:item.rulingSteps},card);
  const current = flow.flatMap(group=>group.steps).find(step=>step.current);
  const currentText = value.currentText;
  const button = (text,click,attrs={}) => h('button',{type:'button',class:'desk-link',onclick:click,...attrs},text);
  const open = (other,ticket) => openSheet({detail:other.id,ticket:ticket?.key});
  const links = entry => h('div',{class:'desk-detail-links'},entry);
  const label = outcome ? ticketLabel(outcome) : '';
  const decisions = item.decisions??[];
  const dependencies = (item.dependsOn??[]).map(key=>goal.outcomes.find(ticket=>ticket.key===key)).filter(Boolean);
  const context = (heading, ...children) => h('section',{class:'desk-context-section'},h('h3',null,heading),...children);
  const recent = activityBlock(item) ?? (item!==goal && goal.outcomes.length===1 ? activityBlock(goal) : null);
  const tabs = [['pipeline','Pipeline'],['events','Event history'],['evidence','Evidence']];
  const showTab = (next, focus=true) => {
    setTab(next);
    if (focus) queueMicrotask(()=>document.querySelector(`#desk-detail [data-detail-tab="${next}"]`)?.focus());
  };
  const control = controls(scoped,true,cases);
  const temporal = external('Temporal workflow ↗',item.temporal??goal.temporal,'secondary desk-workflow');
  const tracker = value.wholeGoalHold?[]:trackerLinks(goal,outcome);
  const workers = goal.workers??[];
  return h('article',{id:'desk-detail',class:'desk-detail','aria-label':item.title??goal.title},
    h('header',{class:'desk-detail-heading'},h('div',null,
      h('div',{class:'desk-detail-meta'},h('span',{class:'desk-ticket-number'},label),
        h('span',{class:'desk-chip '+value.tone},h('i',{'aria-hidden':'true'}),value.label),
        current?.at&&current.marker==='running'?live(current.at):null),
      h('h2',null,scoped.title),
      h('p',{class:'desk-current'},currentText),
      guardObservationLine(item.observedGuardDenials),
      outcome&&goal.outcomes.length>1 ? button('Open the whole request',()=>open(goal)) : null),
    control||temporal?h('div',{class:'desk-run-controls'},control,temporal):null),
    superagentDecisionLink(h,(outcome??goal).superagentAnswer),note(scoped),
    h('div',{class:'desk-detail-body'},
      h('div',{class:'desk-detail-main'},h('div',{class:'desk-detail-tabs',role:'tablist','aria-label':'Ticket detail',
        onkeydown:event=>{
          const index = tabs.findIndex(([key])=>key===tab);
          const next = {ArrowLeft:(index+2)%3,ArrowRight:(index+1)%3,Home:0,End:2}[event.key];
          if (next!==undefined) {event.preventDefault();showTab(tabs[next][0]);}
        }},tabs.map(([key,name])=>button(name,()=>showTab(key),{id:'desk-tab-'+key,'data-detail-tab':key,role:'tab',
          'aria-selected':String(tab===key),'aria-controls':'desk-ticket-panel',tabIndex:tab===key?0:-1}))),
      cases.length ? h('section',{class:'desk-ticket-owner','aria-label':'Owner action'},cases.map(entry=>needBlock(entry,true))) : null,
      h('div',{id:'desk-ticket-panel',role:'tabpanel','aria-labelledby':'desk-tab-'+tab,tabIndex:0},
        tab==='pipeline' ? h('div',{class:'desk-lanes','aria-label':'Pipeline'},flow.map(group=>h('section',{class:'desk-lane'},
          group.label?h('h3',null,group.label):null,h('ol',null,group.steps.map(step=>{
            const [mark,state] = markers[step.marker];
            const time = stepDuration(step);
            const details = [step.verdict?.summary,...step.verdict?.points??[],...step.findings??[],step.note].filter(Boolean);
            return h('li',{class:'desk-step'+(step.connected?' connected':''),'data-marker':step.marker,'aria-current':step.current?'step':undefined},
              h('span',{class:'desk-marker','aria-hidden':'true'},mark),
              h('div',{class:'desk-step-content'},h('div',{class:'desk-step-line'},h('strong',null,step.name),h('span',{class:'visually-hidden'},' ('+state+')'),
                step.runUrl?external('CI run',step.runUrl,'desk-link'):null,
                step.currentStatus?h('span',{class:'desk-step-current'},step.currentStatus):null,
                time?h('span',{class:'desk-step-time'},step.marker==='running'?live(step.at):time):null),
              step.reason ? ui.kept(owner+':lane:'+step.id+':'+step.name,{class:'desk-rejection'},h('summary',null,step.reason),
                h('div',null,[...new Set(details)].map(text=>h('p',null,text)))) : step.note?h('p',{class:'muted'},step.note):null));
          }))))) : null,
        tab==='events' ? eventHistory(ui,{...item,pipeline}) : null,
        tab==='evidence' ? h('div',{class:'desk-evidence'},
          reviewList(item,owner),acceptanceList(item.checklist,item.reviewedAt),invariantList(item.invariants,item.reviewedAt,owner),
          item.verdict?h('p',null,item.verdict):null,
          memoryUsageLine(item.codebaseMemoryUsage),
          conversation(goal),!goal.active?withEarlier(goal).earlier?.map(earlier=>button('Earlier run · '+earlier.title,()=>open(earlier))):null,
          links([...tracker.map(link=>external('Open '+link.text+' ↗',link.url)),commitLink(item.commit)]),
          !item.pipeline?.some(step=>step.verdict||step.findings?.length)&&!item.checklist?.length&&!goal.conversation?.length?h('p',{class:'muted'},'No review evidence recorded yet.'):null) : null),
      !outcome&&!value.wholeGoalHold&&goal.outcomes.length>1?h('section',{class:'desk-request-tickets'},h('h3',null,'Tickets in this request'),
        h('ul',null,goal.outcomes.map(ticket=>h('li',null,
          button([h('span',{class:'desk-ticket-number'},ticketLabel(ticket)),ticket.ticket?' '+ticket.title:''],()=>open(goal,ticket)),
          h('span',{class:'muted'},outcomeStatus(ticket,outcomeCase(goal,ticket,cases)).label))))):null),
      h('aside',{class:'desk-context','aria-label':'Ticket context'},
        h('h3',{class:'desk-context-heading'},'Context'),
        context('Worker output',finishedWorkerBlock(item)??recent??h('p',{class:'muted'},'No worker output recorded.'),
          item.team?.map(member=>h('p',{class:'desk-team-line'},h('strong',null,member.name),member.tail?' · '+member.tail.text:null)),
          workers.length?h('ul',{class:'desk-models','aria-label':'Live worker models'},workers.map(worker=>h('li',null,
            (worker.name??worker.role)+' · '+worker.model+' ('+worker.cli+(worker.reasoning?', '+worker.reasoning:'')+')'))):null),
        context('Findings',findingsBlock(item,true)),
        context('Check results',checkResultsBlock(item,true)),
        context('Decisions',item.decided?decidedLine({goal,outcome:item,decided:item.decided}):
          decisions.length?decisions.map(decision=>ui.kept(owner+':decision:'+decision.id,null,h('summary',null,decision.title),decisionDetail(decision)))
          : h('p',{class:'muted'},'No decisions recorded.')),
        context('Dependencies',dependencies.length?h('ul',null,dependencies.map(ticket=>h('li',null,
          button([...new Set([ticketLabel(ticket),ticket.title])].join(' '),()=>open(goal,ticket)))))
          : h('p',{class:'muted'},item.after?.length?item.after.join(', '):'No prerequisites.')))));
}

function eventHistory({h},item) {
  const events = [...(item.pipeline??[]).filter(step=>step.state!=='todo'&&step.at&&!item.rulingSteps?.some(ruling=>ruling.name===step.name&&ruling.at===step.at)),
    ...item.rulingSteps??[]].flatMap(step=>[
      step.at?{at:step.at,label:step.name,text:step.end&&step.end!==step.at?'Started':step.note??step.verdict?.summary}:null,
      step.end&&step.end!==step.at?{at:step.end,label:step.name,text:step.verdict?.summary??step.note??'Finished'}:null,
    ]).filter(Boolean).sort((a,b)=>a.at.localeCompare(b.at));
  return events.length ? h('ol',{class:'desk-events'},events.map(event=>h('li',null,
    h('time',{dateTime:event.at,title:event.at},clock(event.at)),h('div',null,h('strong',null,event.label),event.text?h('p',null,event.text):null))))
    : h('p',{class:'muted'},'No timed events recorded yet.');
}
