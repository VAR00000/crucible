import { execFileSync } from 'node:child_process';
import {commonDirectoryOnDisk} from '../platform/git-common-directory.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type Invocation } from '../contracts/invocation.ts';
import type { Intake, Job, TemporalAdmission } from '../store.ts';
import type { Project } from '../contracts/project-types.ts';
import { openReadOnlyDatabase } from '../platform/sqlite-read-only.ts';
import { migratedIdentity } from '../platform/state-home.ts';
import { installedGit } from '../platform/windows-long-paths.ts';

// How long a caller in its own process waits for the repository lock, blocking.
const ownershipWaitMs=5000;
/** Starts the blocker that a caller waits for: another request is between the two steps of routing this repository. */
export const routingHeld='another request is starting this project';
// Route reads share the rollback-journal database with dispatch and publication writes.
const ownershipReadOptions={readOnly:true,timeout:ownershipWaitMs} as const;

function canonicalPath(path: string): string {
  const resolved = realpathSync.native(path);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function commonDirectory(repo: string): string;
function commonDirectory(repo: string, allowUninitialized: true): string | undefined;
function commonDirectory(repo: string, allowUninitialized = false): string | undefined {
  const known = commonDirectoryOnDisk(repo);
  if (known) return canonicalPath(known);
  try {
    return canonicalPath(execFileSync(installedGit(repo), ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'], env: projectGitEnvironment(process.env,{LC_ALL:'C'}) }).trim());
  } catch (error) {
    const failure = error as { status?: number; stderr?: string };
    // Store-only intake may precede Git setup. Other lookup failures still block admission.
    const diagnostic=failure.stderr?.trim();
    if (allowUninitialized && failure.status === 128 && diagnostic && (
        diagnostic === 'fatal: not a git repository (or any of the parent directories): .git' ||
        /^fatal: not a git repository \(or any parent up to mount point [^\r\n]+\)\r?\nStopping at filesystem boundary \(GIT_DISCOVERY_ACROSS_FILESYSTEM not set\)\.$/.test(diagnostic))) {
      return undefined;
    }
    throw error;
  }
}

/** Whether two folders are one Git repository: the same folder, or two worktrees of it. */
export function sameRepository(a: string, b: string): boolean {
  try { return commonDirectory(a) === commonDirectory(b); } catch { return false; }
}

function repositoryRecords(database: DatabaseSync, common: string): { registered: boolean; jobs: Job[]; intakes: Intake[] } {
  const read = <T>(table: 'projects' | 'jobs' | 'intakes'): T[] =>
    database.prepare(`SELECT document FROM ${table} ORDER BY rowid`).all()
      .map(row => JSON.parse(String(row.document)) as T);
  // A saved folder that was deleted or is no longer a Git repository belongs to no repository.
  const savedCommon = (repo: string) => { try { return commonDirectory(repo, true); } catch { return undefined; } };
  const projects = new Set(read<Project>('projects')
    .filter(project => savedCommon(project.repo) === common).map(project => project.id));
  return {
    registered: projects.size > 0,
    jobs: read<Job>('jobs').filter(job => projects.has(job.project)),
    intakes: read<Intake>('intakes').filter(intake => projects.has(intake.project)),
  };
}

const terminalPhases = new Set(['Delivered', 'Completed', 'Contributed', 'Cancelled']);

export interface TemporalRoute {
  state: string;
  admission: 'temporal';
  attempt: string;
}

type TemporalStartClaim = Pick<TemporalAdmission, 'workflowId' | 'revision' | 'workflowType' | 'address' | 'namespace' | 'taskQueue' | 'fingerprint' | 'runId'> & { intake: string };

function temporalStartClaim(intake: string, admission: TemporalAdmission): TemporalStartClaim {
  const { workflowId, revision, workflowType, address, namespace, taskQueue, fingerprint } = admission;
  return { intake, workflowId, revision, workflowType, address, namespace, taskQueue, fingerprint };
}

export function temporalPublicationProcess(owner: Pick<Invocation, 'id' | 'directory'>, retry = 0) {
  const suffix = retry ? `-publication-${retry}` : '-publication';
  return { id: owner.id + suffix, directory: owner.directory + suffix };
}

export type UnlaunchedTemporalPublication = ReturnType<typeof temporalPublicationProcess> & { status: 'not-launched'; scope: string };
type PublicationReservationOwner = { pid: number; identity: string };
export type StoppedTemporalPublication = { status: 'stopped'; invocation: Invocation; reservationOwner: PublicationReservationOwner };

export function isPublicationReservationOwner(value: unknown): value is PublicationReservationOwner {
  return !!value && typeof value === 'object' && 'pid' in value && typeof value.pid === 'number' &&
    Number.isSafeInteger(value.pid) && value.pid > 0 && 'identity' in value && typeof value.identity === 'string' && !!value.identity;
}

export function isTemporalPublicationDirectoryAbsent(directory: string): boolean {
  try { lstatSync(directory); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
}

export class RepositoryOwnership {
  private readonly state: string;

  // A migrated state keeps the identity its ownership records, admission states and task queue were bound to.
  constructor(state: string) {
    const real = realpathSync.native(state), legacy = migratedIdentity(dirname(real));
    const identity = legacy ? join(legacy, basename(real)) : real;
    this.state = process.platform === 'win32' ? identity.toLowerCase() : identity;
  }

  /** Persist a fence for the inventoried Factory state without selecting an engine. */
  fenceDrainedRepository(repo: string, attempt: string): string[] {
    const common = commonDirectory(repo);
    const ownership = this.openOwnershipTransaction(repo,common);
    try {
      const document = this.fenceDocument(attempt);
      const current = ownership.prepare('SELECT document FROM ownership WHERE id=1').get()?.document;
      if (current === document) return [];
      const retained = current && JSON.parse(String(current));
      if (retained?.admission === 'fenced') {
        return [`${routingHeld}. Try again in a moment. If no request is starting, free the repository with: crucible release <project.json> --state "${dirname(retained.state)}"`];
      }
      const hasAbandoned = ownership.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='abandoned_cutovers'").get();
      if (hasAbandoned && ownership.prepare('SELECT 1 FROM abandoned_cutovers WHERE state=? AND attempt=?').get(this.state, attempt)) {
        return ['cutover attempt was abandoned; use a new attempt'];
      }
      const blockers = this.readDrainBlockers(common, ownership, undefined, true);
      if (blockers.length) return blockers;
      ownership.prepare('INSERT OR REPLACE INTO ownership VALUES (1, ?)').run(
        document,
      );
      ownership.exec('COMMIT');
      return [];
    } finally { ownership.close(); }
  }

  selectedTemporalRoute(repo: string): TemporalRoute | undefined {
    const common = commonDirectory(repo, true);
    if (!common) return;
    const file = join(common, 'herdr-factory-owner.sqlite');
    if (!existsSync(file)) return;
    using ownership = new DatabaseSync(file, ownershipReadOptions);
    return this.readTemporalRoute(ownership);
  }

  /** The routes of this state in the repository's Git directory, released ones too: they tell this repository from any other. */
  temporalRoutes(repo: string): Set<string> {
    const common = commonDirectory(repo, true), file = common && join(common, 'herdr-factory-owner.sqlite');
    if (!file || !existsSync(file)) return new Set();
    using ownership = new DatabaseSync(file, ownershipReadOptions);
    const released = ownership.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='released_routes'").get()
      ? ownership.prepare('SELECT attempt FROM released_routes WHERE state=?').all(this.state).map(row => String(row.attempt)) : [];
    return new Set([...released, this.readTemporalRoute(ownership)?.attempt ?? []].flat());
  }

  private readTemporalRoute(ownership:DatabaseSync):TemporalRoute|undefined{
    // A database first opened by the dispatch scheduler may predate the ownership table.
    if(!ownership.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ownership'").get())return;
    const row = ownership.prepare('SELECT document FROM ownership WHERE id=1').get();
    if (!row) return;
    const retained = JSON.parse(String(row.document));
    const route = retained.effect ? retained.route : retained;
    if (route?.admission === 'temporal' && route.state === this.state && typeof route.attempt === 'string') return route;
  }

  private readTemporalAdmissionControl(ownership:DatabaseSync,route:TemporalRoute){
    const table=ownership.prepare("SELECT 1 FROM sqlite_schema WHERE name='temporal_admission_control' AND type='table'").get();
    const row=table&&ownership.prepare('SELECT revision, held FROM temporal_admission_control WHERE state=? AND attempt=?')
      .get(route.state,route.attempt);
    return {attempt:route.attempt,revision:Number(row?.revision??0),held:row?.held===1};
  }

  temporalAdmissionControl(repo:string){
    using ownership=new DatabaseSync(join(commonDirectory(repo),'herdr-factory-owner.sqlite'),ownershipReadOptions);
    const route=this.readTemporalRoute(ownership);
    if(!route)throw Error('Temporal admission control needs the selected repository route');
    return this.readTemporalAdmissionControl(ownership,route);
  }

  setTemporalAdmissionControl(repo:string,attempt:string,expectedRevision:number,held:boolean){
    using ownership=this.openOwnershipTransaction(repo);
    const route=this.readTemporalRoute(ownership);
    if(!route||route.attempt!==attempt)throw Error('Temporal admission control needs the exact selected route attempt');
    const current=this.readTemporalAdmissionControl(ownership,route);
    if(current.revision!==expectedRevision)throw Error('Stale Temporal admission control revision');
    const next={attempt,revision:current.revision+1,held};
    ownership.prepare('INSERT OR REPLACE INTO temporal_admission_control(state,attempt,revision,held) VALUES(?,?,?,?)')
      .run(route.state,attempt,next.revision,held?1:0);
    ownership.exec('COMMIT');
    return next;
  }

  /** Fails at once when the repository lock is taken: starts run in the worker beside the holder, so callers use retryLocked. */
  reserveTemporalAdmission(repo:string,expected:TemporalRoute):DatabaseSync{
    const ownership=this.openOwnershipTransaction(repo,undefined,0);
    try{
      const route=this.readTemporalRoute(ownership);
      if(!route||route.attempt!==expected.attempt)throw Error('Temporal repository route changed during admission');
      if(this.readTemporalAdmissionControl(ownership,route).held)throw Error('New Temporal admission is held for this repository');
      return ownership;
    }catch(error){ownership.close();throw error;}
  }

  recordTemporalStart(ownership: DatabaseSync, route: TemporalRoute, intake: string, admission: TemporalAdmission): void {
    const unused = this.hasUnusedTemporalStartProof(ownership, route.attempt);
    if (unused) ownership.exec(`CREATE TABLE IF NOT EXISTS temporal_start_claims (
      state TEXT NOT NULL, attempt TEXT NOT NULL, workflow_id TEXT NOT NULL, document TEXT NOT NULL,
      PRIMARY KEY(state,attempt,workflow_id))`);
    if (!unused && (!this.hasStartClaimsTable(ownership) || !ownership.prepare(
      'SELECT 1 FROM temporal_start_claims WHERE state=? AND attempt=? LIMIT 1').get(route.state, route.attempt))) return;

    const { workflowId } = admission;
    const document = JSON.stringify(temporalStartClaim(intake, admission));
    const retained = ownership.prepare('SELECT document FROM temporal_start_claims WHERE state=? AND attempt=? AND workflow_id=?')
      .get(route.state, route.attempt, workflowId);
    if (retained && retained.document !== document) throw new Error('Temporal start does not match its retained repository claim');
    if (!retained) ownership.prepare('INSERT INTO temporal_start_claims(state,attempt,workflow_id,document) VALUES (?,?,?,?)')
      .run(route.state, route.attempt, workflowId, document);
    if (unused) ownership.prepare('DELETE FROM unused_temporal_routes WHERE state=? AND attempt=?').run(route.state, route.attempt);
  }

  acknowledgeTemporalStart(repo: string, expected: TemporalRoute, intake: string, admission: TemporalAdmission, runId: string, address?: string): void {
    using ownership = this.openOwnershipTransaction(repo, undefined, 0);
    const route = this.readTemporalRoute(ownership);
    if (!route || route.attempt !== expected.attempt) throw new Error('Temporal repository route changed during acknowledgement');
    if (!this.hasStartClaimsTable(ownership)) return;
    const claim = temporalStartClaim(intake, admission);
    const key = [route.state, route.attempt, claim.workflowId] as const;
    const row = ownership.prepare('SELECT document FROM temporal_start_claims WHERE state=? AND attempt=? AND workflow_id=?').get(...key);
    if (!row) return;
    const previous = JSON.parse(String(row.document)) as TemporalStartClaim;
    const acknowledged = JSON.stringify({ ...claim, address: claim.address ?? address, runId });
    if (previous.runId) {
      if (row.document !== acknowledged) throw new Error('Temporal acknowledgement does not match its retained repository claim');
      return;
    }
    if (admission.startIssued === false || row.document !== JSON.stringify(claim)) {
      throw new Error('Temporal acknowledgement does not match its retained repository claim');
    }
    ownership.prepare('UPDATE temporal_start_claims SET document=? WHERE state=? AND attempt=? AND workflow_id=?').run(acknowledged, ...key);
    ownership.exec('COMMIT');
  }

  private hasStartClaimsTable(ownership: DatabaseSync): boolean {
    return Boolean(ownership.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='temporal_start_claims'").get());
  }

  retiredTemporalClaimState(repo: string, intake: string, admission: TemporalAdmission): string | undefined {
    if (!admission.routeAttempt || !admission.runId || !admission.address || admission.startIssued !== true) return;
    const file = join(commonDirectory(repo), 'herdr-factory-owner.sqlite');
    if (!existsSync(file)) return;
    using ownership = new DatabaseSync(file, ownershipReadOptions);
    ownership.exec('BEGIN');
    if (this.matchesRetiredTemporalClaim(ownership, intake, admission)) return this.state;
  }

  private matchesRetiredTemporalClaim(ownership: DatabaseSync, intake: string, admission: TemporalAdmission): boolean {
    const { routeAttempt, runId } = admission;
    if (!routeAttempt || !runId || !admission.address || admission.startIssued !== true) return false;
    if (!ownership.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='abandoned_cutovers'").get() ||
      !ownership.prepare('SELECT 1 FROM abandoned_cutovers WHERE state=? AND attempt=?').get(this.state, routeAttempt) ||
      !this.hasStartClaimsTable(ownership)) return false;
    const row = ownership.prepare('SELECT document FROM temporal_start_claims WHERE state=? AND attempt=? AND workflow_id=?')
      .get(this.state, routeAttempt, admission.workflowId);
    return row?.document === JSON.stringify({ ...temporalStartClaim(intake, admission), runId });
  }

  private hasUnusedTemporalStartProof(ownership: DatabaseSync, attempt: string): boolean {
    return Boolean(ownership.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='unused_temporal_routes'").get() &&
      ownership.prepare('SELECT 1 FROM unused_temporal_routes WHERE state=? AND attempt=?').get(this.state, attempt));
  }

  /** Commit the route for an authorized, still-drained cutover attempt. */
  selectTemporalRoute(repo: string, attempt: string): string[] {
    const fenced = this.fenceDocument(attempt);
    const common = commonDirectory(repo);
    if (!existsSync(join(common, 'herdr-factory-owner.sqlite'))) return ['matching cutover fence is required'];
    const ownership = this.openOwnershipTransaction(repo,common);
    try {
      const selected = JSON.stringify({ state: this.state, admission: 'temporal', attempt });
      const current = ownership.prepare('SELECT document FROM ownership WHERE id=1').get()?.document;
      if (current === selected) return [];
      if (current !== fenced) return ['matching cutover fence is required'];
      const blockers = this.readDrainBlockers(common, ownership, undefined, true, true);
      if (blockers.length) return blockers;
      ownership.prepare('UPDATE ownership SET document=? WHERE id=1 AND document=?').run(selected, fenced);
      ownership.exec('CREATE TABLE IF NOT EXISTS unused_temporal_routes (state TEXT NOT NULL, attempt TEXT NOT NULL, PRIMARY KEY(state,attempt))');
      ownership.prepare('INSERT INTO unused_temporal_routes(state,attempt) VALUES (?,?)').run(this.state, attempt);
      ownership.exec('COMMIT');
      return [];
    } finally { ownership.close(); }
  }

  /** Release only the retained pre-selection attempt. */
  /** The Factory state (its factory.sqlite) that holds this repository's binding, if any. */
  boundState(repo: string): string | undefined {
    const common = commonDirectory(repo), file = join(common, 'herdr-factory-owner.sqlite');
    if (!existsSync(file)) return;
    const ownership = new DatabaseSync(file, ownershipReadOptions);
    try {
      const row = ownership.prepare("SELECT 1 FROM sqlite_schema WHERE name='ownership'").get()
        ? ownership.prepare('SELECT document FROM ownership WHERE id=1').get() : undefined;
      return row ? JSON.parse(String(row.document)).state : undefined;
    } finally { ownership.close(); }
  }

  boundHere(repo: string): boolean { return this.boundState(repo) === this.state; }

  /** Removes this state's binding of the repository; the caller has established that none of its work is running. */
  releaseBinding(repo: string): boolean {
    const ownership = this.openOwnershipTransaction(repo);
    try {
      const row = ownership.prepare('SELECT document FROM ownership WHERE id=1').get();
      const retained = row ? JSON.parse(String(row.document)) : undefined;
      if (!retained || retained.state !== this.state || retained.owner || retained.effect) return false;
      ownership.prepare('DELETE FROM ownership WHERE id=1').run();
      if (typeof retained.attempt === 'string') {
        ownership.exec('CREATE TABLE IF NOT EXISTS released_routes (state TEXT NOT NULL, attempt TEXT NOT NULL, PRIMARY KEY(state,attempt))');
        ownership.prepare('INSERT OR IGNORE INTO released_routes(state,attempt) VALUES (?,?)').run(this.state, retained.attempt);
      }
      ownership.exec('COMMIT');
      return true;
    } finally { if (ownership.isTransaction) ownership.exec('ROLLBACK'); ownership.close(); }
  }

  releaseRepositoryFence(repo: string, attempt: string): boolean {
    const fenced = this.fenceDocument(attempt);
    const common = commonDirectory(repo);
    if (!existsSync(join(common, 'herdr-factory-owner.sqlite'))) return false;
    const ownership = this.openOwnershipTransaction(repo, common);
    try {
      const released = ownership.prepare('DELETE FROM ownership WHERE id=1 AND document=?')
        .run(fenced).changes === 1;
      if (!released) return false;
      this.retireCutoverAttempt(ownership, attempt);
      ownership.exec('COMMIT');
      return true;
    } finally { ownership.close(); }
  }

  private retireCutoverAttempt(ownership: DatabaseSync, attempt: string): void {
    ownership.exec('CREATE TABLE IF NOT EXISTS abandoned_cutovers (state TEXT NOT NULL, attempt TEXT NOT NULL, PRIMARY KEY(state,attempt))');
    ownership.prepare('INSERT OR IGNORE INTO abandoned_cutovers(state,attempt) VALUES (?,?)').run(this.state, attempt);
  }

  private fenceDocument(attempt: string): string {
    if (!attempt.trim()) throw new Error('A cutover fence needs a stable attempt identity');
    return JSON.stringify({ state: this.state, admission: 'fenced', attempt });
  }

  private readDrainBlockers(common: string, ownership?: DatabaseSync, ownLease?: string, requireRegistration = false, retainNewIntake = false): string[] {
    const files = new Set([this.state]);
    if (ownership?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='admission_states'").get()) {
      for (const entry of ownership.prepare('SELECT path FROM admission_states ORDER BY path').all()) {
        files.add(String(entry.path));
      }
    }
    const blockers: string[] = [];
    for (const file of files) {
      if (!existsSync(file)) {
        blockers.push(`Crucible state unavailable: ${file}`);
        continue;
      }
      const state = openReadOnlyDatabase(file);
      try {
        state.exec('BEGIN');
        const { registered, jobs, intakes } = repositoryRecords(state, common);
        if (requireRegistration && file === this.state && !registered) {
          blockers.push('repository is not registered in this Crucible state');
        }
        blockers.push(...jobs.filter(job => !terminalPhases.has(job.phase) || job.invocation || job.control || job.coordinationRequest)
          .map(job => `job ${job.id} (${job.phase})`));
        for (const intake of intakes) {
          const input = intake.native?.input;
          const unassigned = !intake.job && !intake.jobs?.length;
          const pendingInput = input?.completed ? undefined : input;
          const allowPending = retainNewIntake && file === this.state && unassigned && pendingInput?.kind !== 'control';
          if (intake.invocation || intake.coordination || intake.native?.response ||
              (!allowPending && (intake.pending || pendingInput?.kind === 'control' || pendingInput?.kind === 'delegate'))) {
            blockers.push(`intake ${intake.id}`);
          }
        }
      } finally { state.close(); }
    }
    const row = ownership?.prepare('SELECT document FROM ownership WHERE id=1').get();
    if (row && row.document !== ownLease) {
      const retained = JSON.parse(String(row.document));
      if (retained.effect) blockers.push('unreconciled publication effect');
      else if (!retained.owner && retained.state !== this.state && typeof retained.state === 'string') {
        const owner = dirname(retained.state);
        blockers.push(`the repository is bound to the Crucible state ${owner}; when its work is finished, free it with: crucible release <project.json> --state "${owner}"`);
      } else if (retained.owner || retained.state !== this.state ||
        (retained.admission !== undefined && retained.admission !== 'fenced')) {
        blockers.push('repository ownership requires reconciliation');
      }
    }
    return blockers;
  }

  private openOwnershipTransaction(repo:string,common=commonDirectory(repo),waitMs=ownershipWaitMs): DatabaseSync {
    const database = new DatabaseSync(join(common, 'herdr-factory-owner.sqlite'));
    try {
      database.exec(`PRAGMA busy_timeout=${waitMs}; CREATE TABLE IF NOT EXISTS ownership (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL); CREATE TABLE IF NOT EXISTS admission_states (path TEXT PRIMARY KEY); BEGIN IMMEDIATE; PRAGMA busy_timeout=${ownershipWaitMs}`);
      database.exec('CREATE TABLE IF NOT EXISTS temporal_admission_control (state TEXT NOT NULL, attempt TEXT NOT NULL, revision INTEGER NOT NULL, held INTEGER NOT NULL CHECK(held IN (0,1)), PRIMARY KEY(state,attempt))');
      this.verifyCommonDirectory(repo,common);
      return database;
    } catch (error) {
      database.close();
      throw error;
    }
  }

  private verifyCommonDirectory(repo:string,common:string):void{
    if(commonDirectory(repo)!==common)throw Error('Git common directory changed during repository admission');
  }

  /** Hold the shared repository writer transaction until the Factory transaction settles. */
  reserveLegacyAdmission(repo: string): DatabaseSync | undefined {
    const common = commonDirectory(repo, true);
    if (!common) return;
    const database = this.openOwnershipTransaction(repo,common);
    try {
      const check = () => {
        const row = database.prepare('SELECT document FROM ownership WHERE id=1').get();
        if (row) this.assertLegacyAdmission(String(row.document));
      };
      check();
      if (database.prepare('INSERT OR IGNORE INTO admission_states VALUES (?)').run(this.state).changes) {
        // Record the state before a job can commit there. Recheck after releasing the first lock.
        database.exec('COMMIT; BEGIN IMMEDIATE');
        this.verifyCommonDirectory(repo,common);
        check();
      }
      return database;
    } catch (error) {
      database.close();
      throw error;
    }
  }

  private assertLegacyAdmission(document: string): void {
    const { admission, effect } = JSON.parse(document);
    if (admission !== undefined || effect) throw new Error('Legacy assignment admission is fenced by repository ownership');
  }
}
