import {DatabaseSync} from 'node:sqlite';
import {realpathSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {GitDelivery} from '../project/git.ts';
import {publicationOwnership} from './publication-ownership.mjs';
import {sweepClosedPublication} from './publication-sweep.mjs';
import {notifySlotChange} from './goal-admission.ts';
import {MachineLeases} from '../runtime/machine-leases.ts';
import {machineLeasesEnabled} from '../runtime/machine-lease-settings.ts';
import {leaseAdmissionBlocker,MINIMUM_PRESSURE_PAUSE} from '../runtime/parallelism.ts';

const slotSchema=`CREATE TABLE IF NOT EXISTS temporal_outcome_slots (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL UNIQUE,route TEXT NOT NULL,
  capacity INTEGER,granted INTEGER NOT NULL CHECK(granted IN (0,1)),attempt TEXT,
  workflowId TEXT NOT NULL CHECK(length(workflowId)>0),runId TEXT NOT NULL CHECK(length(runId)>0),
  address TEXT NOT NULL CHECK(length(address)>0),namespace TEXT NOT NULL CHECK(length(namespace)>0))`;

const livenessInterval=5_000;
const slotLiveness=new Map();
let cleanLivenessAt=0;

function observeSlot(databasePath,routeKey,execution,isLive){
  const now=Date.now();
  if(now>=cleanLivenessAt){
    for(const [key,entry] of slotLiveness)if(entry.expiresAt<=now)slotLiveness.delete(key);
    cleanLivenessAt=now+livenessInterval;
  }
  const key=JSON.stringify([databasePath,routeKey,execution.address,execution.namespace,execution.workflowId,execution.runId]);
  const cached=slotLiveness.get(key);
  if(cached&&cached.expiresAt>now)return cached.result;
  // Concurrent waiters share the lookup. Throttle failed lookups as well as successful ones.
  const entry={expiresAt:Infinity,result:undefined};
  entry.result=Promise.resolve().then(()=>isLive(execution)).catch(()=>true)
    .finally(()=>{entry.expiresAt=Date.now()+livenessInterval;});
  slotLiveness.set(key,entry);
  return entry.result;
}

async function slotDatabase(project){
  const common=realpathSync.native(await new GitDelivery().command(project.repo,'rev-parse','--path-format=absolute','--git-common-dir'));
  const database=new DatabaseSync(join(common,'herdr-factory-owner.sqlite'));
  try{
    database.exec(`PRAGMA busy_timeout=0;
      CREATE TABLE IF NOT EXISTS ownership (id INTEGER PRIMARY KEY CHECK(id=1),document TEXT NOT NULL);
      ${slotSchema}`);
    return database;
  }catch(error){database.close();throw error;}
}

const slotColumns=database=>new Map(database.prepare('PRAGMA table_info(temporal_outcome_slots)').all().map(column=>[column.name,column]));
const needsSlotMigration=columns=>['workflowId','runId','address','namespace'].some(name=>!columns.get(name)?.notnull);
const verifyRoute=(database,route)=>
  publicationOwnership(JSON.parse(database.prepare('SELECT document FROM ownership WHERE id=1').get()?.document??'null'),route);

function legacySlots(database){
  return database.prepare('SELECT * FROM temporal_outcome_slots ORDER BY sequence').all()
    .filter(slot=>!slot.workflowId||!slot.runId);
}

async function liveLegacyExecution(slot,waiter,observed){
  const {address,namespace}=waiter.execution;
  // A run UUID separates the workflow ID from the outcome key. Either can contain slashes and UUID-like segments.
  for(const match of slot.owner.matchAll(/\/(?=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/[\s\S])/gi)){
    const workflowId=slot.owner.slice(0,match.index),runId=match[1];
    if(!workflowId||(slot.workflowId&&slot.workflowId!==workflowId)||(slot.runId&&slot.runId!==runId))continue;
    const key=`${workflowId}/${runId}`;
    if(!observed.has(key))observed.set(key,await waiter.isLive({workflowId,runId,address,namespace}));
    if(observed.get(key))return {workflowId,runId};
  }
}

async function migrateSlotDatabase(database,project,route,routeKey,waiter){
  const columns=slotColumns(database);
  if(!needsSlotMigration(columns))return true;
  verifyRoute(database,route);
  const legacy=legacySlots(database);
  const observed=new Map(),live=new Map();
  // Forced activation can leave a goal open. Read back its exact run before changing its reservation.
  for(const slot of legacy){
    if(slot.route!==routeKey)continue;
    const execution=await liveLegacyExecution(slot,waiter,observed);
    if(execution)live.set(slot.sequence,execution);
  }
  waiter.signal?.throwIfAborted();
  database.exec('BEGIN IMMEDIATE');
  const current=slotColumns(database);
  if(!needsSlotMigration(current)){database.exec('COMMIT');return true;}
  verifyRoute(database,route);
  if(!isDeepStrictEqual(legacy,legacySlots(database)))return false;
  for(const name of ['attempt','workflowId','runId']){
    if(!current.has(name))database.exec(`ALTER TABLE temporal_outcome_slots ADD COLUMN ${name} TEXT`);
  }
  const bind=database.prepare('UPDATE temporal_outcome_slots SET workflowId=?,runId=? WHERE sequence=?');
  for(const [sequence,{workflowId,runId}] of live)bind.run(workflowId,runId,sequence);
  database.exec(`ALTER TABLE temporal_outcome_slots RENAME TO temporal_outcome_slots_legacy;
    ${slotSchema}`);
  database.prepare(`INSERT INTO temporal_outcome_slots(sequence,owner,route,capacity,granted,attempt,workflowId,runId,address,namespace)
    SELECT sequence,owner,route,capacity,granted,attempt,workflowId,runId,?,? FROM temporal_outcome_slots_legacy
    WHERE length(workflowId)>0 AND length(runId)>0`).run(waiter.execution.address,waiter.execution.namespace);
  database.exec(`UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM sqlite_sequence WHERE name='temporal_outcome_slots_legacy'),0))
      WHERE name='temporal_outcome_slots';
    DROP TABLE temporal_outcome_slots_legacy;
    COMMIT`);
  if(legacy.length)console.info(`Source slot migration removed ${legacy.length-live.size} legacy source slots from ${project.repo}`);
  notifySlotChange();
  return true;
}

async function reapClosedSlots(database,route,routeKey,waiter){
  const databasePath=database.location();
  const {address,namespace}=waiter.execution;
  const executions=database.prepare(`SELECT DISTINCT workflowId,runId,address,namespace FROM temporal_outcome_slots
    WHERE address=? AND namespace=?`).all(address,namespace);
  const observed=await Promise.all(executions.map(execution=>observeSlot(databasePath,routeKey,execution,waiter.isLive)));
  const closed=executions.filter((_,index)=>observed[index]===false);
  if(!closed.length)return false;
  waiter.signal?.throwIfAborted();
  database.exec('BEGIN IMMEDIATE');
  verifyRoute(database,route);
  // An exact run stays closed even if one of its rows changed state during the lookup.
  const remove=database.prepare('DELETE FROM temporal_outcome_slots WHERE workflowId=? AND runId=? AND address=? AND namespace=?');
  let removed=0;
  for(const {workflowId,runId} of closed)removed+=remove.run(workflowId,runId,address,namespace).changes;
  database.exec('COMMIT');
  if(removed)notifySlotChange();
  return closed.some(({workflowId,runId})=>workflowId===waiter.execution.workflowId&&runId===waiter.execution.runId);
}

// The Workflow run keeps its queue position and grant through retries.
// Only the newest Activity attempt can clean up its reservation on cancellation.
// `admission(granted,queued)` returns the machine's current limit on granted slots, read before the transaction
// because it may ask the granted tickets whether they wait for the owner; it bounds the slot beside the configured capacity.
export async function acquireSourceSlot(project,route,owner,admission,waiter){
  const {workflowId,runId,address,namespace}=waiter?.execution??{};
  if(typeof workflowId!=='string'||!workflowId||typeof runId!=='string'||!runId)throw Error('Source slot needs its Temporal run');
  if(typeof address!=='string'||!address||typeof namespace!=='string'||!namespace)throw Error('Source slot needs its Temporal binding');
  const leasesEnabled=machineLeasesEnabled();
  let database;
  try{
    database=await slotDatabase(project);
    await sweepClosedPublication(database,waiter.client,route?.state,waiter.signal);
    const capacity=project.concurrency??null,routeKey=JSON.stringify(route??null);
    if(!await migrateSlotDatabase(database,project,route,routeKey,waiter))return false;
    if(await reapClosedSlots(database,route,routeKey,waiter))return false;
    let dynamic=Infinity,resumeLimit,held=0,stepDown,report;
    if(admission){
      const granted=database.prepare('SELECT owner,workflowId,runId,address,namespace FROM temporal_outcome_slots WHERE granted=1').all();
      if(!granted.some(slot=>slot.owner===owner)){
        const queued=database.prepare('SELECT COUNT(*) queued FROM temporal_outcome_slots WHERE granted=0 AND owner<>?').get(owner).queued+1;
        const admitted=await admission(granted,queued);
        if(typeof admitted==='number')dynamic=admitted;else{({limit:dynamic,resumeLimit,held,stepDown,report}=admitted);}
      }
    }
    waiter.signal?.throwIfAborted();
    database.exec('BEGIN IMMEDIATE');
    verifyRoute(database,route);
    if(leasesEnabled&&!slotColumns(database).has('pausedAt'))database.exec('ALTER TABLE temporal_outcome_slots ADD COLUMN pausedAt TEXT');
    database.prepare(`INSERT INTO temporal_outcome_slots(owner,route,capacity,granted,workflowId,runId,address,namespace) VALUES (?,?,?,0,?,?,?,?)
      ON CONFLICT(owner) DO NOTHING`).run(owner,routeKey,capacity,workflowId,runId,address,namespace);
    const retained=database.prepare('SELECT * FROM temporal_outcome_slots WHERE owner=?').get(owner);
    if(retained.route!==routeKey||retained.capacity!==capacity)throw Error('Source slot ownership changed');
    if(retained.workflowId!==workflowId||retained.runId!==runId||retained.address!==address||retained.namespace!==namespace)
      throw Error('Source slot workflow execution changed');
    if(waiter.attempt){
      if(retained.attempt>waiter.attempt)return false;
      if(retained.attempt!==waiter.attempt)
        database.prepare('UPDATE temporal_outcome_slots SET attempt=? WHERE owner=?').run(waiter.attempt,owner);
    }
    if(retained.granted){database.exec('COMMIT');return true;}
    const active=database.prepare('SELECT COUNT(*) used,MIN(capacity) capacity FROM temporal_outcome_slots WHERE granted=1').get();
    if(!leasesEnabled){
      const limit=Math.min((capacity??Infinity)+held,(active.capacity??Infinity)+held,dynamic);
      const next=database.prepare('SELECT owner FROM temporal_outcome_slots WHERE granted=0 ORDER BY sequence LIMIT 1').get();
      const granted=next.owner===owner&&active.used<limit;
      if(granted)database.prepare(retained.pausedAt
        ?'UPDATE temporal_outcome_slots SET granted=1,pausedAt=NULL WHERE owner=?'
        :'UPDATE temporal_outcome_slots SET granted=1 WHERE owner=?').run(owner);
      database.exec('COMMIT');
      return granted;
    }
    if(stepDown==='pause'&&active.used>held)database.prepare(`UPDATE temporal_outcome_slots SET pausedAt=? WHERE sequence=(
      SELECT MAX(sequence) FROM temporal_outcome_slots WHERE granted=0
      AND NOT EXISTS (SELECT 1 FROM temporal_outcome_slots WHERE pausedAt IS NOT NULL))`).run(new Date().toISOString());
    const next=database.prepare(stepDown==='resume'
      ? 'SELECT owner,pausedAt FROM temporal_outcome_slots WHERE granted=0 ORDER BY pausedAt IS NULL,sequence LIMIT 1'
      : 'SELECT owner,pausedAt FROM temporal_outcome_slots WHERE granted=0 AND pausedAt IS NULL ORDER BY sequence LIMIT 1').get();
    const limit=Math.min((capacity??Infinity)+held,(active.capacity??Infinity)+held,next?.pausedAt?resumeLimit??dynamic:dynamic);
    const ready=next?.owner===owner&&active.used<limit&&
      (!next.pausedAt||Date.now()-Date.parse(next.pausedAt)>=MINIMUM_PRESSURE_PAUSE);
    const commit=granted=>{
      if(granted)database.prepare('UPDATE temporal_outcome_slots SET granted=1,pausedAt=NULL WHERE owner=?').run(owner);
      const paused=report?database.prepare('SELECT owner,pausedAt AS at FROM temporal_outcome_slots WHERE pausedAt IS NOT NULL ORDER BY sequence').all():[];
      database.exec('COMMIT');
      return {granted,paused};
    };
    const decision=(ready?new MachineLeases().atAdmission(load=>commit(!leaseAdmissionBlocker(load))):undefined)??commit(false);
    report?.(decision.paused);
    return decision.granted;
  }catch(error){if(error.errcode===5)return false;throw error;}
  finally{if(database?.isTransaction)database.exec('ROLLBACK');database?.close();}
}

export async function releaseSourceSlot(project,route,owner,attempt){
  const database=await slotDatabase(project);
  try{
    const routeKey=JSON.stringify(route??null);
    // A fenced cancellation can arrive before the first acquisition finishes migrating the table.
    if(attempt!==undefined&&!slotColumns(database).has('attempt'))return;
    const removed=attempt===undefined
      ?database.prepare('DELETE FROM temporal_outcome_slots WHERE owner=? AND route=?').run(owner,routeKey)
      :database.prepare('DELETE FROM temporal_outcome_slots WHERE owner=? AND route=? AND attempt=?').run(owner,routeKey,attempt);
    if(removed.changes)notifySlotChange();
  }
  finally{database.close();}
}
