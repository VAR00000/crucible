import './platform/local-app-data.ts';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync,lstatSync,readdirSync,readFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {peerMayMintSession,peerRefusal} from './dashboard/dashboard-peer.ts';
import {normalizedCostState,readCostLedger,readBudgetFile} from './checks/cost-budget.ts';
import {globalFile} from './checks/planning-budget.ts';
import {resolveUsageReport,usageHistoryStart,type UsageReportSettings} from './checks/usage-report.ts';
import {prepareUsage,ticketUsage,usageAnalysis,usageQuery,usageReport,type UsageRow} from './dashboard/dashboard-usage.ts';
import {DashboardData} from './dashboard/dashboard-data.ts';
import {readProjectTrackerQueue} from './dashboard/dashboard-tracker.ts';
import {troubleRecorder,type PageExtras} from './dashboard/dashboard-troubles.ts';
import {readDashboardProject} from './dashboard/dashboard-project.ts';
import type {DashboardView,GoalView,OutcomeView} from './dashboard/dashboard-model.ts';
import {codeIdentity,factoryRoot,recordDashboard,type DashboardPreviewReady} from './dashboard-launch.ts';
import {dashboardLogger,errorStack} from './platform/dashboard-log.ts';
import {installationStateTask,readInstallation,samePath} from './platform/installation-profile.ts';
import {defaultStateDirectory} from './platform/state-home.ts';
import {WorkerSupervisor} from './runtime/worker-supervision.ts';
import {watchObservation,type WatchObservation} from './superagent/watch-events.ts';
import {readSuperagentLog,readSuperagentSnapshot,watchBusy,WatchQueue} from './superagent/watch-queue.ts';
import {WatchDelivery} from './superagent/watch-delivery.ts';
import {ChatReopener} from './superagent/chat-reopen.ts';
import {pageLog,findLogRow,windowLog} from './superagent/superagent-log-page.ts';
import {withSuperagentDashboard} from './dashboard/dashboard-superagent.ts';
import {nativeOwnerTokens,reportOutput} from './platform/report-output.ts';
import {readPackageVersion,readReleaseHistory,recordStartedRelease} from './platform/release.ts';
import {dailyReleaseNotice} from './install/public-releases.ts';
import {DashboardSessions,dashboardRequestConfig,dashboardCredentials,dashboardNotificationsFile,dashboardOrigins,dashboardPreview,
  fromLoopback,localSignInAllowed,ownerCookie,ownerKey,ownerLink,ownerOrigin,previewDashboardConfig,requestOrigin,sessionCookie,tailscaleOwner} from './platform/dashboard-auth.ts';
import {NotificationInputError,OwnerNotifications} from './superagent/owner-notifications.ts';
import {withStallNotices} from './dashboard/dashboard-stall-view.ts';
import {unissuedPlanningTurns} from './work/unissued-planning-turns.ts';

const assets = join(factoryRoot,'tools','dashboard');
// The page's own display rules, so that Usage gives a ticket the same status as every other page. The built package has no copy beside this file.
const {pageLines,queueRow} = await import(pathToFileURL(join(assets,'view.js')).href) as typeof import('../tools/dashboard/view.js');
const statusWord = (goal:GoalView,outcome:OutcomeView):string => queueRow(goal,outcome).status;
const files = new Map<string,[string,string]>([
  ['/',[join(assets,'index.html'),'text/html; charset=utf-8']],
  // The Projects page is the same page; the script draws it for this path.
  ['/usage',[join(assets,'index.html'),'text/html; charset=utf-8']],
  ['/usage-charts.js',[join(assets,'usage-charts.js'),'text/javascript; charset=utf-8']],
  ['/usage.js',[join(assets,'usage.js'),'text/javascript; charset=utf-8']],
  ['/knowledge',[join(assets,'knowledge.html'),'text/html; charset=utf-8']],
  ['/knowledge.js',[join(assets,'knowledge.js'),'text/javascript; charset=utf-8']],
  ['/knowledge.css',[join(assets,'knowledge.css'),'text/css; charset=utf-8']],
  ['/projects',[join(assets,'index.html'),'text/html; charset=utf-8']],
  ['/project',[join(assets,'index.html'),'text/html; charset=utf-8']],
  ['/whats-new',[join(assets,'index.html'),'text/html; charset=utf-8']],
  ['/superagent',[join(assets,'index.html'),'text/html; charset=utf-8']],
  ['/superagent-view.js',[join(assets,'superagent-view.js'),'text/javascript; charset=utf-8']],
  ['/dashboard.js',[join(assets,'dashboard.js'),'text/javascript; charset=utf-8']],
  ['/notifications.js',[join(assets,'notifications.js'),'text/javascript; charset=utf-8']],
  ['/service-worker.js',[join(assets,'service-worker.js'),'text/javascript; charset=utf-8']],
  ['/boot.js',[join(assets,'boot.js'),'text/javascript; charset=utf-8']],
  ['/view.js',[join(assets,'view.js'),'text/javascript; charset=utf-8']],
  ['/dashboard.css',[join(assets,'dashboard.css'),'text/css; charset=utf-8']],
  ['/desktop.css',[join(assets,'desktop.css'),'text/css; charset=utf-8']],
  ['/desktop.js',[join(assets,'desktop.js'),'text/javascript; charset=utf-8']],
  ['/loading.js',[join(assets,'loading.js'),'text/javascript; charset=utf-8']],
  ['/kinds.js',[join(assets,'kinds.js'),'text/javascript; charset=utf-8']],
  ['/loom.js',[join(assets,'loom.js'),'text/javascript; charset=utf-8']],
  ['/project-graph.js',[join(assets,'project-graph.js'),'text/javascript; charset=utf-8']],
  ['/project-view.js',[join(assets,'project-view.js'),'text/javascript; charset=utf-8']],
  ['/rules-view.js',[join(assets,'rules-view.js'),'text/javascript; charset=utf-8']],
  ['/manifest.webmanifest',[join(assets,'manifest.webmanifest'),'application/manifest+json; charset=utf-8']],
  ...['favicon-16.png','favicon-32.png','apple-touch-icon.png','mark.png','icon-192.png','icon-512.png']
    .map(name=>['/'+name,[join(assets,'icons',name),'image/png']] as [string,[string,string]]),
  ['/favicon.ico',[join(assets,'icons','favicon.ico'),'image/x-icon']],
  // The fonts of the page; their licences stand beside the files.
  ['/fonts/lora-400.ttf',[join(assets,'fonts','lora-400.ttf'),'font/ttf']],
  ['/fonts/inter.woff2',[join(assets,'fonts','inter.woff2'),'font/woff2']],
  // The iOS launch images (apple-touch-startup-image), generated by tools/dashboard/icons/splash.ts.
  ...(()=>{try {return readdirSync(join(assets,'icons','splash'));} catch {return [];}})().filter(name=>/^splash-\d+x\d+-dark\.png$/.test(name))
    .map(name=>['/splash/'+name,[join(assets,'icons','splash',name),'image/png']] as [string,[string,string]]),
]);
/** The page's one inline style block, allowed by its hash and nothing else. */
const option = (name:string) => {const index = process.argv.indexOf(name);return index>=0 ? process.argv[index+1] : undefined;};
/** `--fixture <file>` serves a canned snapshot and records actions beside it, for browser tests and screenshots. */
const fixture = option('--fixture');
const state = resolve(option('--state') ?? defaultStateDirectory());
/** HF_DASHBOARD_PREVIEW=1 serves a copy without sending actions to the Factory. */
const preview = dashboardPreview();
const output=reportOutput(state,{copiedState:preview});
const log = preview ? (event:string,fields:object)=>console.error(reportOutput().json({event,...fields})) :
  dashboardLogger(fixture?dirname(resolve(fixture)):state);
let listenerUsable = false, stopReason:string|undefined;
function processError(event:string,error:unknown) {
  log(event,{stack:errorStack(error)});
  if (!listenerUsable) {
    stopReason ??= event;
    process.exitCode = 1;
  }
}
process.on('uncaughtException',error=>processError('uncaughtException',error));
process.on('unhandledRejection',error=>processError('unhandledRejection',error));
process.once('exit',code=>log('stop',{reason:stopReason??(code===0?'event loop drained':'process exit'),code}));
const port = Number(option('--port') ?? (preview?0:8240));
if (!Number.isInteger(port)||port<0||port>65535) throw Error('Dashboard port must be between 0 and 65535');
if (!fixture && !existsSync(join(state,'factory.sqlite'))) throw Error('Select an existing Crucible state with --state');
const temporalUi = new URL(process.env.HERDR_TEMPORAL_UI ?? 'http://localhost:8233');
if (!['http:','https:'].includes(temporalUi.protocol)) throw Error('Temporal UI must use HTTP or HTTPS');
const identity = codeIdentity();
const credentialState=fixture?resolve(fixture):state;
const keyDirectory=preview?undefined:dashboardCredentials(credentialState,fixture?dirname(credentialState):undefined);
const instance=option('--launch-id')??randomUUID();
if(!/^[a-f0-9-]{36}$/.test(instance))throw Error('Invalid dashboard launch identity.');
const previewKey=preview?randomBytes(32).toString('base64url'):undefined;
const sessions = new DashboardSessions(previewKey??ownerKey(keyDirectory!),instance,keyDirectory);
const data = fixture ? undefined : new DashboardData(state,temporalUi.href,identity);
const workerSupervisor = !fixture && !preview ? new WorkerSupervisor() : undefined;
const previewAccess = preview ? previewDashboardConfig() : {origins:[],tailscaleUsers:[]};
const previewOrigin=preview?option('--origin')?.replace(/\/$/,''):undefined;
if(previewOrigin!==undefined&&!dashboardOrigins(process.env.LOCALAPPDATA).includes(previewOrigin))
  throw Error('Choose an origin listed under dashboard.origins in config.json.');
const previewSince = new Date().toISOString();
// HF_DASHBOARD_ROUTE_STATE names the live state whose Temporal route the copy's repositories record; status is read, never changed.
if (preview && data && process.env.HF_DASHBOARD_ROUTE_STATE) data.routeState = resolve(process.env.HF_DASHBOARD_ROUTE_STATE);
let snapshotJson:string|undefined;
let publishedProjects:DashboardView['projects']=[];
let refreshedAt:string|undefined;
let latestView:DashboardView|undefined;
let usageRead:ReturnType<typeof readUsage>|undefined;
/** Which release was active when, for runs from before their version was recorded. Unreadable, they stay unknown. */
function versionHistory(){
  try{return readReleaseHistory(process.env.CRUCIBLE_DEFAULT_STATE??state);}catch{return [];}
}
/** This installation's recorded use joined with the latest snapshot. A fixture never opens the host account's ledger. */
function readUsage(settings:UsageReportSettings,goal?:string){
  if(fixture){
    const {usage,...view}=JSON.parse(readFileSync(fixture,'utf8')) as DashboardView&{usage?:{rows?:UsageRow[];machine?:{tokens:number;partial:boolean}}};
    if(usage&&!usage.rows)throw Error('The fixture has no readable usage.');
    return {prepared:prepareUsage((usage?.rows??[]).filter(row=>goal===undefined||row.goal===goal),view,Date.parse(view.at)||Date.now(),statusWord),machine:usage?.machine};
  }
  const view=latestView,prices=readBudgetFile(globalFile(),'global').prices;
  if(!view)throw Error('The first snapshot is not ready.');
  return readCostLedger(state,ledger=>{
    const rows:UsageRow[]=[],scope={goal,since:usageHistoryStart(settings)};
    for(let after:number|undefined=0;after!==undefined;){
      const page=ledger.usagePage(normalizedCostState(state),prices,after,undefined,scope);
      for(const row of page.rows)rows.push(row);
      after=page.next;
    }
    const today=goal===undefined?ledger.machineSpend(prices):undefined;
    return {prepared:prepareUsage(rows,view,Date.now(),statusWord,versionHistory()),machine:today&&{tokens:today.tokens,partial:!!(today.unknown||today.inFlight)}};
  })??{prepared:prepareUsage([],view,Date.now(),statusWord),machine:undefined};
}
let body = '',bodyStatus = '{}';
/**
 * The snapshot in the pieces that change apart from each other. An open page names the ones it has and gets the others: finished requests
 * are nearly all of it and change only when one more ends, while the heartbeat is new every time.
 */
const parts={core:{text:'',tag:'',paused:false},history:{text:'',tag:'',paused:false}};
let partCount=0,liveJson:string|undefined;
/** The page marks the chats in its copy while Crucible is paused, so every piece is sent again when a pause begins or ends. */
function setPart(name:keyof typeof parts,text:string,paused:boolean){
  if(parts[name].text!==text||parts[name].paused!==paused)parts[name]={text,paused,tag:instance.slice(0,8)+'-'+(++partCount)};
}
let refreshing:Promise<void>|undefined;
let refreshingWatcher=false;
let refreshingDetails=false;
const demandWindow=10_000;
let demandedUntil=0;
const hasDemand=()=>Date.now()<demandedUntil;
let lastRestartAt:string|null = null;
let watcher:{queue:WatchQueue;delivery:WatchDelivery;reopener:ChatReopener}|undefined;
let openStalls:ReturnType<WatchQueue['openStalls']>=[];
let serialized:{view:DashboardView;inputs:unknown;core:string;superagent?:string}|undefined;
let notifications:OwnerNotifications|undefined;
const notificationPumps=new Set<Promise<void>>();
let watcherStopping=false;
let watcherOverflow=false;
let detectorDue=false;
let releasePending=!!workerSupervisor;
const maxPendingObservations=32;
const pendingObservations:WatchObservation[]=[];

function watcherWarning() {
  try {return watcher?.queue.hookWarning;}catch {return undefined;}
}

const notificationStore=()=>notifications??=new OwnerNotifications(keyDirectory!);
const notifiedDevices=()=>notifications||lstatSync(dashboardNotificationsFile(keyDirectory!),{throwIfNoEntry:false})?notificationStore().deviceCount():0;
/** The title the dashboard shows for a goal, so its phone push can name it (#955). */
const goalTitle=(goal:string)=>{
  const view=latestView;
  return view&&[...view.needsYou,...view.running,...view.history,...view.drafts].find(item=>item.id===goal)?.title||undefined;
};
function advanceNotifications(queue:WatchQueue){
  if(watcherStopping||!keyDirectory)return;
  const failed=()=>{log('notification-error',{detail:'Phone notification delivery could not advance.'});};
  try{
    if(!notifications&&!lstatSync(dashboardNotificationsFile(keyDirectory),{throwIfNoEntry:false}))return;
    const store=notificationStore();
    store.observe(queue,goalTitle);
    if(!store.canDeliver)return;
    const pump=store.deliver().then(({sent,failed,queued})=>{
      if(queued&&(sent||failed))setImmediate(()=>advanceNotifications(queue));
    },failed).finally(()=>{notificationPumps.delete(pump);});
    notificationPumps.add(pump);
  }catch{failed();}
}

function advanceWatch(view?:DashboardView,problem?:string) {
  if(!workerSupervisor||watcherStopping)return;
  if(!view&&!problem)detectorDue=true;
  const failed=(error:unknown)=>{
    if(!watchBusy(error))log('watcher-error',{detail:'The durable watcher could not advance its queue.'});
  };
  try {
    if(view||problem){
      // A chat whose session cannot be found is one warning for the chat, not an escalation for each event it missed.
      const chatLines=view&&watcher?watcher.queue.chatUnreachableLines():[];
      const observed=chatLines.length&&view?{...view,banners:[...view.banners,...chatLines]}:view;
      const observation=watchObservation(observed&&data?.sampledAt?{...observed,at:data.sampledAt}:observed,problem,data?.stallObservations);
      if(pendingObservations.length===maxPendingObservations){
        pendingObservations.shift();
        watcherOverflow=true;
      }
      pendingObservations.push(observation);
    }
    if(!watcher){const queue=new WatchQueue(state);watcher={queue,delivery:new WatchDelivery(queue),reopener:new ChatReopener(queue,state)};}
    if(detectorDue){
      watcher.queue.reportDetector();
      detectorDue=false;
    }
    for(let count=0;pendingObservations.length&&count<16;count++) {
      watcher.queue.observe(pendingObservations[0]!);
      pendingObservations.shift();
    }
    if(!pendingObservations.length)watcherOverflow=false;
    watcher.queue.tickSuperagent();
    watcher.queue.syncLog();
    // Right before the messages go out, so that each of them is written after the updates it names.
    watcher.queue.noteUpdates();
    void watcher.delivery.pump().catch(failed);
    void watcher.reopener.look().catch(error=>{if(!watcherStopping)log('chat-reopen-error',{stack:errorStack(error)});});
    advanceNotifications(watcher.queue);
  } catch(error) {failed(error);}
}

const failUnissuedTurns=unissuedPlanningTurns(state);
const recordTroubles=troubleRecorder(state);
function settleUnissuedTurns(view:DashboardView){
  if(!workerSupervisor||watcherStopping)return;
  try{for(const goal of failUnissuedTurns(view.running))log('planning-turn-unissued',{goal});}
  catch(error){log('poll-error',{stack:errorStack(error)});}
}

function stopWatch() {
  if(watcherStopping)return;
  watcherStopping=true;
  const current=watcher;
  if(current)void current.delivery.stop().then(()=>current.queue.close()).catch(()=>log('watcher-error',{detail:'The watcher queue could not close.'}));
  if(notifications)void Promise.all(notificationPumps).then(()=>notifications?.close()).catch(()=>log('notification-error',{detail:'The notification store could not close.'}));
}

async function availableRelease(view:DashboardView):Promise<Pick<DashboardView,'releaseChannel'|'updateAvailable'>|undefined> {
  if (releasePending) return;
  try {
    const installation = readInstallation(factoryRoot);
    if (!installation && !view.release?.channel) return;
    const releaseChannel = view.release?.channel??installation?.channel??'stable';
    const notice = await dailyReleaseNotice(factoryRoot,view.release?.version??readPackageVersion(factoryRoot),
      releaseChannel,{enabled:installation?.checkForUpdates!==false,wait:false});
    return {releaseChannel,...(notice.status==='available'?{updateAvailable:notice.version}:{})};
  } catch { return; }
}

const overflowLine='Watcher queue unavailable. Oldest buffered observations were dropped.';
/** What serialize() puts on the page besides the view. */
function pageExtras():PageExtras {
  return {lines:[...watcherOverflow?[overflowLine]:[],...recentLocalSignIns()],
    ...watcher?{stalls:watcher.queue.openStalls(),registrations:watcher.queue.superagents.registrations(),
      notices:watcher.queue.superagents.selfApprovalNoticeFacts()}:{}};
}

async function serialize(view:DashboardView){
  if(fixture){
    const {history,...core}=view;
    setPart('history',output.json(history??[]),!!view.factoryPause);
    setPart('core',output.json({...core,banners:[...view.banners,...recentLocalSignIns()],at:view.at==='now'?new Date().toISOString():view.at,...view.superagent?{superagent:windowLog({...view.superagent,...view.superagent.reachCheckedAt==='now'?{reachCheckedAt:new Date().toISOString(),reachServedAt:new Date().toISOString()}:{}})}:{}}),!!view.factoryPause);
    return parts.core.text.slice(0,-1)+',"history":'+parts.history.text+'}';
  }
  const release=preview?undefined:await availableRelease(view);
  let superagent:DashboardView['superagent'];
  if(watcher||preview)try{
    if(watcher)openStalls=watcher.queue.openStalls();
    const ids=[...new Set([...view.running,...view.needsYou,...view.drafts,...view.history].map(goal=>goal.id))];
    // Only the newest rows of the action log ride along; the Superagent page asks /api/superagent-log for older ones (#926).
    superagent=windowLog(watcher?watcher.queue.superagents.snapshot(Date.now(),ids):
      readSuperagentSnapshot(state,ids,Date.now(),{copiedState:true}));
  }catch(error){if(!watchBusy(error))log('watcher-error',{detail:'The dashboard could not read superagent state.'});}
  const {detectorHeartbeat,reachCheckedAt,...agents}=superagent??{};
  const ownerTokens=nativeOwnerTokens(state,preview);
  const signInNotices=recentLocalSignIns();
  const inputs=[release,watcherOverflow,openStalls,agents,!!superagent,ownerTokens,signInNotices];
  if(serialized?.view!==view||!isDeepStrictEqual(serialized.inputs,inputs)){
    let decorated={...view,...release};
    if(preview)decorated={...decorated,banners:['Read-only preview of '+state+' (started '+previewSince+'): actions are not sent to Crucible.',...decorated.banners]};
    else if(watcherOverflow)decorated={...decorated,banners:[...decorated.banners,overflowLine]};
    if(signInNotices.length)decorated={...decorated,banners:[...decorated.banners,...signInNotices]};
    if(superagent)decorated=withSuperagentDashboard(decorated,superagent);
    const redact=reportOutput(state,{copiedState:preview,ownerTokens});
    const {superagent:metadata,history,...core}=withStallNotices(decorated,openStalls);
    setPart('history',redact.json(history),!!view.factoryPause);
    serialized={view,inputs,core:redact.json(core),...(metadata?{superagent:redact.json(agents)}:{})};
  }
  // The watcher heartbeat is live even when the dashboard and all other queue data are unchanged.
  liveJson=serialized.superagent&&'"detectorHeartbeat":'+JSON.stringify(detectorHeartbeat??null)+',"reachCheckedAt":'+JSON.stringify(reachCheckedAt??null);
  setPart('core',serialized.core.slice(0,-1)+(serialized.superagent?',"superagent":'+serialized.superagent:'')+'}',!!view.factoryPause);
  return serialized.core.slice(0,-1)+',"history":'+parts.history.text+
    (serialized.superagent?',"superagent":'+serialized.superagent.slice(0,-1)+','+liveJson+'}':'')+'}';
}

function update(watchTick=true):Promise<void> {
  if(watchTick)advanceWatch();
  if(refreshing!==undefined)return watchTick&&!refreshingWatcher?refreshing.then(()=>update()):refreshing;
  const details=!!fixture||!watchTick||hasDemand();
  refreshingWatcher=watchTick;
  refreshingDetails=details;
  refreshing = (async()=>{
    if(releasePending){
      try {releasePending=!recordStartedRelease(factoryRoot,state,line=>log('release-history',{message:line}));}
      catch(error) {releasePending=false;log('release-history',{stack:errorStack(error)});}
    }
    let problem:string|undefined;
    try {
      const value = fixture
        ? JSON.parse(readFileSync(fixture,'utf8'))
        : await data!.refresh(workerSupervisor,watcherWarning(),{readOnly:preview,copiedState:preview,
          watchStalls:watchTick&&!!workerSupervisor,mode:watchTick?(details?'both':'observe'):'publish'});
      if(watchTick){advanceWatch(value);settleUnissuedTurns(value);}
      // Read here, not only in serialize(): the troubles are kept also while nobody has the page open.
      if(!preview&&!fixture)try{recordTroubles(value,pageExtras(),Date.now(),()=>pageLines(value));}catch(error){if(!watchBusy(error))log('poll-error',{stack:errorStack(error)});}
      if(details){
        snapshotJson=await serialize(value);
        publishedProjects=value.projects;
        refreshedAt=new Date(Date.now()).toISOString();
      }
      latestView=value;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException|undefined)?.code;
      problem = fixture ? 'The fixture could not be read.' :
        code==='SQLITE_BUSY'||code==='SQLITE_LOCKED' ? 'The Crucible database is busy; showing the last snapshot.' :
        'The dashboard could not read Crucible state; showing the last snapshot.';
      log('poll-error',{stack:errorStack(error)});
    }
    if(details||problem){
      bodyStatus = reportOutput().json({problem,servedAt:new Date().toISOString(),refreshedAt});
      body = snapshotJson ? '{"snapshot":'+snapshotJson+','+bodyStatus.slice(1) : bodyStatus;
    }
    if(problem&&watchTick)advanceWatch(undefined,problem);
  })().catch(error=>{log('poll-error',{stack:errorStack(error)});}).finally(()=>{refreshing = undefined;});
  return refreshing;
}

/** Actions come only from this page: the addressed origin (loopback or a configured one), JSON, small. */
function sameOrigin(request:IncomingMessage,addressed:string) {
  const origin = request.headers.origin, site = request.headers['sec-fetch-site'];
  return origin===addressed && (site===undefined || site==='same-origin') && /^application\/json\b/.test(request.headers['content-type']??'');
}
async function readJson(request:IncomingMessage):Promise<Record<string,unknown>|undefined> {
  let size = 0;const chunks:Buffer[] = [];
  for await (const chunk of request) {size += (chunk as Buffer).length;if (size>64*1024) return;chunks.push(chunk as Buffer);}
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return value && typeof value.kind==='string' ? value : undefined;
  } catch {return;}
}

function failRequest(response:ServerResponse) {
  if (response.destroyed) return;
  if (!response.headersSent) response.writeHead(500,{'Content-Type':'application/json; charset=utf-8'}).end('{"problem":"The dashboard could not answer this request."}');
  else response.destroy();
}

const peerVerdicts=new WeakMap<object,Promise<Awaited<ReturnType<typeof peerMayMintSession>>>>();
/** The connection's peer, checked once and off the event loop: a socket's two ends do not change. A fixture dashboard (tests) skips the agent-ancestry guard only. */
function peerOfSocket(socket:IncomingMessage['socket']){
  let verdict=peerVerdicts.get(socket);
  if(!verdict){
    verdict=peerMayMintSession(socket,{lookup:process.env.HF_DASHBOARD_PEER_USER&&fixture?()=>({user:process.env.HF_DASHBOARD_PEER_USER as 'other',pid:process.pid}):undefined,
      guard:fixture?()=>undefined:undefined});
    peerVerdicts.set(socket,verdict);
  }
  return verdict;
}
/** A record, not a gate: sessions opened from the page without a link live in sessions.json, so the notice survives a restart and `crucible dashboard --revoke` clears it. */
const recentLocalSignIns=()=>sessions.recentLocalSessions().map(item=>
  `A browser on this machine signed in from the page at ${new Date(item.created).toISOString()} (process ${item.pid??'unknown'}, no link). If that was not you, run crucible dashboard --revoke.`);

const dashboardPages=['/','/usage','/superagent','/projects','/project','/knowledge','/whats-new'];
async function handle(request:IncomingMessage,response:ServerResponse) {
  response.setHeader('Cache-Control','no-store');
  response.setHeader('X-Content-Type-Options','nosniff');
  response.setHeader('Referrer-Policy','no-referrer');
  response.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  const localOwnerOrigin=ownerOrigin(credentialState,listening),cookieName=ownerCookie(credentialState,listening);
  const own=dashboardRequestConfig(process.env.LOCALAPPDATA,request);
  if(!own){failRequest(response);return;}
  const config={origins:[...own.origins,...previewAccess.origins],tailscaleUsers:[...own.tailscaleUsers,...previewAccess.tailscaleUsers]};
  const addressed = requestOrigin(request,listening,config.origins,localOwnerOrigin);
  if (!addressed) {response.writeHead(403).end();return;}
  if (request.headers['sec-fetch-site']==='cross-site' && request.url?.startsWith('/api/')) {response.writeHead(403).end();return;}
  const json = (status:number,value:unknown) => response.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(output.json(value));
  const url = new URL(request.url??'/','http://dashboard');
  const secure=addressed.startsWith('https:');
  // Owner sessions are bound to the per-install origin, so a page opened at plain 127.0.0.1 or localhost is moved there (#53).
  // Only pages move: /api and the static files stay answerable on loopback for the tools that probe them.
  if ((request.method==='GET'||request.method==='HEAD') && dashboardPages.includes(url.pathname) && fromLoopback(request) &&
    [`127.0.0.1:${listening}`,`localhost:${listening}`,`[::1]:${listening}`].includes((request.headers.host??'').toLowerCase())) {
    response.writeHead(307,{Location:localOwnerOrigin+url.pathname+url.search}).end();
    return;
  }
  // A tailnet user on the allow-list arrives through Tailscale Serve with its login: the owner, no link needed.
  const tailscale = tailscaleOwner(request,addressed,config);
  const session = sessions.isOwner(request,cookieName,addressed,url.pathname.startsWith('/api/'));
  const owner = tailscale || session;
  // The sign-in link works on any page, so it lands where it was opened with its query kept (#41).
  if (request.method==='GET' && dashboardPages.includes(url.pathname) && url.searchParams.has('bootstrap')) {
    const token=url.searchParams.get('bootstrap')!;
    url.searchParams.delete('bootstrap');
    const exchanged=request.headers.origin===undefined||request.headers.origin===addressed ? sessions.exchange(token,addressed) : undefined;
    // A used or expired link lands on the signed-out page, which says how to get a new one.
    if (!exchanged) url.searchParams.set('signin','expired');
    response.writeHead(303,{Location:url.pathname+url.search+(exchanged?'#owner='+exchanged.proof:''),
      ...(exchanged?{'Set-Cookie':sessionCookie(cookieName,exchanged.credential,secure)}:{})}).end();
    return;
  }
  if (session) {
    const renewed = sessions.renew(request,cookieName,addressed);
    if (renewed) response.setHeader('Set-Cookie',sessionCookie(cookieName,renewed,secure));
  }
  const unlock = 'Open the dashboard with the link crucible dashboard prints to sign in.';
  // The page itself carries no data; every read goes through /api (the page changes nothing: owner actions go through the superagent) and needs the owner unless straight from loopback.
  // Loopback, Host and Origin do not say who is calling, so /api/local-signin alone reads the peer's OS account (asynchronously, once per connection) (#903).
  const localSignInPossible=()=>!preview&&localSignInAllowed(request,addressed,localOwnerOrigin);
  const signedOutBody=()=>({signedOut:true,problem:unlock,canonicalOrigin:localOwnerOrigin,localSignIn:localSignInPossible(),originConfigured:config.origins.includes(addressed),remote:!fromLoopback(request),tailscale:config.tailscaleUsers.length>0,
    tailscaleLogin:typeof request.headers['tailscale-user-login']==='string'});
  if (url.pathname.startsWith('/api/') && !owner && !fromLoopback(request)) {json(401,signedOutBody());return;}
  // Sign in from a browser on the Factory machine (#903). GET only hands out a nonce; POST needs the page's Origin, JSON and that nonce.
  if (url.pathname==='/api/local-signin') {
    const peer=localSignInPossible()?await peerOfSocket(request.socket):undefined;
    if (!peer?.ok) {
      if (peer) log('local-signin',{ok:false,refused:peer.reason});
      json(403,{ok:false,message:peer?peer.reason+' '+peerRefusal:'Signing in from the page works only in a browser on the machine that runs Crucible, at '+localOwnerOrigin+'. Run crucible dashboard instead.'});return;
    }
    if (request.method==='GET') {response.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({nonce:sessions.localNonce(addressed)}));return;}
    if (request.method!=='POST') {response.writeHead(405,{Allow:'GET, POST'}).end();return;}
    if (!sameOrigin(request,addressed)) {response.writeHead(403).end();return;}
    const body=await readJson(request);
    const exchanged=body?.kind==='local-signin'&&typeof body.nonce==='string'?sessions.exchangeLocal(body.nonce,addressed,peer.pid):undefined;
    log('local-signin',{ok:!!exchanged,...(exchanged?{pid:peer.pid}:{})});
    if (!exchanged) {json(409,{ok:false,message:'This sign-in expired or was already used. Try again.'});return;}
    response.setHeader('Set-Cookie',sessionCookie(cookieName,exchanged.credential,secure));
    // The page needs the proof as is, so this answer skips the credential redaction of json().
    response.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({ok:true,proof:exchanged.proof}));
    return;
  }
  if(url.pathname==='/api/notifications'){
    if(!owner){json(401,signedOutBody());return;}
    if(preview||(!secure&&addressed!==localOwnerOrigin)){json(403,{problem:preview?'Notification settings are unavailable in preview.':'Open the signed-in dashboard over HTTPS to manage notifications.'});return;}
    if(request.method!=='GET'&&request.method!=='POST'){response.writeHead(405,{Allow:'GET, POST'}).end();return;}
    if(request.method==='POST'&&!sameOrigin(request,addressed)){response.writeHead(403).end();return;}
    try{
      const store=notificationStore();
      let device:string|undefined;
      if(request.method==='POST'){
        const action=await readJson(request);
        if(action?.kind==='subscribe')device=store.subscribe(action.subscription,action.label);
        else if(action?.kind==='preferences')store.setKinds(action.id,action.kinds,action.privateText);
        else if(action?.kind==='remove')store.remove(action.id);
        else throw new NotificationInputError('Choose a notification settings action.');
      }
      json(200,{...store.settings(),...(device?{device}:{})});
    }catch(error){
      if(error instanceof NotificationInputError)json(400,{problem:error.message});
      else json(503,{problem:'Notification settings are unavailable. Check Owner notifications in crucible doctor.'});
    }
    return;
  }
  if (request.url==='/api/signout' && request.method==='POST') {
    if (!sameOrigin(request,addressed)) {response.writeHead(403).end();return;}
    const done = sessions.signOut(request,cookieName,addressed);
    response.setHeader('Set-Cookie',sessionCookie(cookieName,'',secure,0));
    json(done?200:401,{ok:done,message:done?'Signed out on this device.':'This device was not signed in.'});
    return;
  }
  if (request.method!=='GET' && request.method!=='HEAD') {response.writeHead(405,{Allow:'GET, HEAD'}).end();return;}
  if(url.pathname==='/api/usage'||url.pathname==='/api/usage/ticket'){
    if(request.method!=='GET'){response.writeHead(405,{Allow:'GET'}).end();return;}
    if(preview){json(200,{problem:'Usage history is unavailable in a copied installation.'});return;}
    try{
      const settings=resolveUsageReport(),params=url.searchParams,safe=(value:unknown)=>json(200,fixture?value:JSON.parse(reportOutput(state,{copiedState:preview,ownerTokens:nativeOwnerTokens(state,preview)}).json(value)));
      const goal=params.get('goal');
      if(url.pathname==='/api/usage/ticket'){
        if(!goal){json(400,{problem:'Name a goal.'});return;}
        safe(ticketUsage(readUsage(settings,goal).prepared,goal,params.get('ticket')??undefined));
        return;
      }
      // The ledger is read once for the choices the owner makes in quick succession.
      if(!usageRead||fixture||params.get('fresh')==='1'||Date.now()-usageRead.prepared.now>30_000)usageRead=readUsage(settings);
      const {prepared,machine}=usageRead,query=usageQuery(params,prepared.now);
      safe(params.get('export')==='1'?usageAnalysis(prepared,query,settings):{asOf:new Date(prepared.now).toISOString(),...usageReport(prepared,query,settings,machine)});
    }catch(error){
      log('usage-error',{stack:errorStack(error)});
      json(503,{problem:'Usage history is unavailable.'});
    }
    return;
  }
  if(url.pathname==='/api/knowledge'){
    if(request.method!=='GET'){response.writeHead(405,{Allow:'GET'}).end();return;}
    response.setHeader('Cache-Control','no-store');
    if(!owner){json(401,signedOutBody());return;}
    const project=url.searchParams.get('project');
    if(!project||!publishedProjects.some(item=>item.id===project)){json(404,{problem:'Project is unavailable.'});return;}
    try{
      const {dashboardKnowledge}=await import('./dashboard/dashboard-knowledge.ts');
      const graph=fixture?JSON.parse(readFileSync(fixture,'utf8')).knowledge?.[project]:
        await dashboardKnowledge(state,project,preview,latestView,{goal:url.searchParams.get('goal')||undefined,ticket:url.searchParams.get('ticket')||undefined,
          revision:url.searchParams.get('revision')||undefined,base:url.searchParams.get('base')||undefined});
      if(!graph)throw Error('Missing graph.');
      json(200,fixture?graph:JSON.parse(reportOutput(state,{copiedState:preview,ownerTokens:nativeOwnerTokens(state,preview)}).json(graph)));
    }catch(error){
      log('knowledge-error',{project,stack:errorStack(error)});
      json(503,{problem:'Knowledge is unavailable.'});
    }
    return;
  }
  if (url.pathname==='/api/project') {
    if(request.method!=='GET'){response.writeHead(405,{Allow:'GET'}).end();return;}
    response.setHeader('Cache-Control','no-store');
    const project=url.searchParams.get('project');
    if(!project||!publishedProjects.some(item=>item.id===project)){json(404,{problem:'Project is unavailable.'});return;}
    if(fixture){
      json(200,JSON.parse(readFileSync(fixture,'utf8')).projectDetails?.[project]??{problem:'Project setup is unavailable.'});
      return;
    }
    try{json(200,await readDashboardProject(state,project,{copiedState:preview,devices:notifiedDevices,...(latestView?{view:latestView}:{})}));}
    catch(error){
      log('project-error',{project,stack:errorStack(error)});
      json(200,{problem:'Project setup is unavailable.'});
    }
    return;
  }
  if (url.pathname==='/api/superagent-log') {
    if(request.method!=='GET'){response.writeHead(405,{Allow:'GET'}).end();return;}
    response.setHeader('Cache-Control','no-store');
    try{
      const rows=fixture?(JSON.parse(readFileSync(fixture,'utf8')).superagent?.log??[]):
        watcher?watcher.queue.superagents.log():readSuperagentLog(state,{copiedState:preview});
      const decision=url.searchParams.get('decision');
      const body=decision?{row:findLogRow(rows,decision)??null}:pageLog(rows,{filter:url.searchParams.get('filter'),before:url.searchParams.get('before'),limit:url.searchParams.get('limit')});
      json(200,fixture?body:JSON.parse(reportOutput(state,{copiedState:preview,ownerTokens:nativeOwnerTokens(state,preview)}).json(body)));
    }catch(error){
      if(!watchBusy(error))log('watcher-error',{detail:'The dashboard could not read the superagent action log.',stack:errorStack(error)});
      json(200,{problem:'The action log is unavailable.'});
    }
    return;
  }
  if (url.pathname==='/api/project-tracker') {
    if(request.method!=='GET'){response.writeHead(405,{Allow:'GET'}).end();return;}
    response.setHeader('Cache-Control','no-store');
    const project=url.searchParams.get('project');
    const visible=publishedProjects.some(item=>item.id===project);
    if(!project||!visible){json(404,{issues:[]});return;}
    json(200,fixture?{issues:[]}:await readProjectTrackerQueue(state,project,process.env,preview));
    return;
  }
  if (request.url==='/api/health') {json(200,{state,identity,pid:process.pid,root:factoryRoot,port:listening,instance,lastRestartAt,...(fixture?{fixture}:{})});return;}
  if (request.url==='/api/dashboard') {
    const returning=!hasDemand();
    demandedUntil=Date.now()+demandWindow;
    if(fixture)await update(false);
    else if(returning||!snapshotJson){
      if(refreshing&&!refreshingDetails)await refreshing;
      await update(false);
    }
    // The time of this response, per response: a snapshot served again after a failed refresh keeps its old reach answer, and the page
    // measures that answer's age against this stamp (#928). In a header, so the cached body and the page's change check are untouched.
    response.writeHead(snapshotJson?200:503,{'Content-Type':'application/json; charset=utf-8',...fixture?{}:{'X-Served-At':new Date().toISOString()}});
    const have=request.headers['x-have'],piece=({tag,text}:{tag:string;text:string})=>
      '{"tag":"'+tag+'"'+(String(have).split(',').includes(tag)?'':',"value":'+text)+'}';
    const text = have!==undefined&&parts.core.tag ? '{"parts":{"core":'+piece(parts.core)+',"history":'+piece(parts.history)+
      (liveJson?',"live":{'+liveJson+'}':'')+'},'+bodyStatus.slice(1) : body || JSON.stringify({problem:'Reading Crucible state…'});
    // Who the page is signed in as: a session it can sign out of, a Tailscale login, or a plain loopback read.
    const signedIn = session ? 'session' : tailscale ? 'tailscale' : owner ? 'owner' : 'loopback';
    response.end(request.method==='HEAD' ? undefined : '{"signedIn":"'+signedIn+'","canonicalOrigin":"'+localOwnerOrigin+'","originConfigured":'+config.origins.includes(addressed)+',"localSignIn":'+(!owner&&localSignInPossible())+','+(preview?'"notificationSettings":false,':'')+text.slice(1));
    return;
  }
  const file = files.get((request.url??'').replace(/\?.*$/,''));
  if (!file) {response.writeHead(404).end();return;}
  const content = readFileSync(file[0]!);
  // A font never changes under its name, so it is fetched once; every other file is read again.
  response.writeHead(200,{'Content-Type':file[1]!,...file[1]!.startsWith('font/')?{'Cache-Control':'max-age=31536000, immutable'}:{}}).end(request.method==='HEAD'?undefined:content);
}
// No request, however malformed, can take the dashboard down.
const server = createServer((request,response)=>{
  handle(request,response).catch(error=>{
    log('request-error',{method:request.method,path:request.url?.split('?')[0],stack:errorStack(error)});
    failRequest(response);
  });
});
let listening = port;
let poll:NodeJS.Timeout|undefined;
for (const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,()=>{
  stopReason = signal;
  clearInterval(poll);
  stopWatch();
  server.close();
});
server.on('close',()=>{listenerUsable=false;clearInterval(poll);stopWatch();data?.close();});
server.on('error',error=>processError('listener-error',error));
server.listen(port,'127.0.0.1',()=>{
  listenerUsable = true;
  listening = (server.address() as {port:number}).port;
  log('start',{build:identity,port:listening,pid:process.pid});
  if (!fixture && keyDirectory) {
    try {
      lastRestartAt = recordDashboard(keyDirectory,listening,identity,instance,state);
      if (lastRestartAt) log('restart',{port:listening,pid:process.pid,lastRestartAt});
      if (!process.env.NODE_TEST_CONTEXT && process.env.HERDR_FACTORY_DASHBOARD!=='off') {
        void (async()=>{
          const profile=readInstallation(factoryRoot);
          if (profile?.answers.Q15!==true || samePath(profile.state,state) || installationStateTask(profile,state)) return;
          const {createInstallerSystem}=await import('./install/installer-system.ts');
          const {dashboardTask}=await import('./dashboard/dashboard-task.ts');
          const task=dashboardTask(createInstallerSystem({}),profile,'install',state);
          if (task.status!=='correct') throw Error(`The dashboard task ${task.name} could not be recorded for ${state}.`);
        })().catch(error=>log('autostart-error',{stack:errorStack(error)}));
      }
    } catch (error) {log('record-error',{stack:errorStack(error)});}
  }
  if (!fixture) poll = setInterval(update,3000).unref();
  void update();
  console.log('Crucible dashboard http://127.0.0.1:'+listening+(fixture?' (fixture '+fixture+')':' for '+state));
  if(previewKey){
    const origin=previewOrigin??(process.send?undefined:previewAccess.origins[0])??ownerOrigin(credentialState,listening);
    const link=ownerLink(origin,previewKey,instance);
    if(process.send)process.send({port:listening,instance,link} satisfies DashboardPreviewReady);
    else console.log(link);
  }
});
