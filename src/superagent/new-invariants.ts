import {join} from 'node:path';
import {repositoryGit} from '../checks/affected-checks.ts';
import {committedRules,invariantTitle} from '../checks/architecture.ts';
import {leanCli} from '../checks/lean.ts';
import {checkProves} from '../dashboard/dashboard-rules.ts';
import {projectFileNames} from '../guard/project-file-gate.ts';
import {installedGit} from '../platform/windows-long-paths.ts';
import {loadProject,type Project} from '../project/project.ts';
import type {FactoryStore,Intake} from '../store.ts';
import {delivered} from '../work/delivered-subjects.ts';

export interface NewInvariant {id:string;file:string;title:string}

/** How far back earlier deliveries are looked for, and how many of them are read. */
const HISTORY=5_000,EARLIER=20;

/** Every commit that a request put on its branch. */
const commitsOf=(store:FactoryStore,intake:Intake)=>{
  const settled=new Map(store.tickets(intake.id).map(({outcome,settlement})=>[outcome,settlement]));
  return delivered(store,intake).flatMap(({outcome,commit})=>{
    const {deliveredCommits}=(settled.get(outcome)??{}) as {deliveredCommits?:string[]};
    return [commit,...deliveredCommits??[]];
  }).map(commit=>commit.toLowerCase());
};
/** A request that was cancelled or failed after some of its tickets gets no delivery message, so nobody heard of what came before it. */
const endedDelivered=(store:FactoryStore,intake:Intake)=>store.tickets(intake.id).every(({settlement})=>settlement?.outcome==='Delivered'&&!settlement.pending);

/**
 * The invariants that came in with this delivery or by hand since the one before it, and that no property test or Lean proof backs. Only
 * somebody who reads them can tell which would gain from a property test, so this names them all and the superagent judges. One that
 * keeps its ID or its title is not new. Undefined when there are none, or when the repository can't tell.
 */
export function newInvariants(store:FactoryStore,intake:Intake):NewInvariant[]|undefined{
  try{
    const own=commitsOf(store,intake);
    if(!own.length)return undefined;
    const project=intake.temporalProject??store.project(intake.project),git=repositoryGit(project.repo,installedGit(project.repo));
    const branch=project.delivery?.branch??project.target;
    const history=git(['rev-list','--topo-order','-n',String(HISTORY),`refs/heads/${branch}`]).split('\n').filter(Boolean);
    const placesOf=(commits:string[])=>commits.map(commit=>history.findIndex(hash=>hash.startsWith(commit))).filter(place=>place>=0);
    const places=placesOf(own);
    if(!places.length)return undefined;
    const tip=history[Math.min(...places)]!,first=Math.max(...places);
    // All the earlier deliveries count, not only the nearest: a merged branch stands beside what the target had already.
    const earlier=[...new Set(store.intakes(intake.project).filter(item=>item.id!==intake.id&&endedDelivered(store,item))
      .flatMap(item=>placesOf(commitsOf(store,item))))].filter(place=>place>first).sort((a,b)=>a-b).slice(0,EARLIER).map(place=>history[place]!);
    // Without an earlier delivery the invariants of an older project would all be new, so only this delivery's own count.
    const before=earlier.length?earlier:[git(['rev-parse','--verify','--quiet',history[first]+'^1']).trim()];
    const read=(commit:string)=>{
      const {invariants,moduleError}=committedRules(project.repo,commit);
      if(moduleError)throw Error(moduleError);
      return invariants;
    };
    const title=(item:{id?:string;rule:string})=>invariantTitle(item).title;
    const known=new Set(before.flatMap(read).flatMap(item=>[...item.id?[item.id]:[],title(item)])),checks=checksAt(project,git,tip);
    const found=read(tip).filter(item=>!(item.id&&known.has(item.id))&&!known.has(title(item))&&
      !checks.some(check=>(check.property||check.args[0]===leanCli)&&checkProves(check.name,item)));
    return found.length?found.map(item=>({id:item.id??`Invariant ${item.index}`,file:item.source??'ARCHITECTURE.md',title:title(item).replaceAll('**','')})):undefined;
  }catch{return undefined;}
}

/** The checks as the delivery left them: a property test that it added counts before the owner approved it. */
function checksAt(project:Project,git:(args:string[])=>string,commit:string):Project['checks']{
  for(const name of projectFileNames(project)){
    try{return loadProject(join(project.repo,name),git(['show',`${commit}:${name}`])).checks;}catch{/* Not there, or it does not load. */}
  }
  return project.checks;
}
