import {posix} from 'node:path';
import {parentPort,workerData} from 'node:worker_threads';
import {repositoryGit,pathTypesAt,readAffectedPaths} from '../checks/affected-checks.ts';
import {committedRules,scopeInvariants} from '../checks/architecture.ts';
import {knowledge,type Graph} from '../checks/knowledge.ts';
import {installedGit} from '../platform/windows-long-paths.ts';

/** A plan writes paths the way people do: `./src/billing`, `src\\billing\\` or `src/billing/**`. */
const planPath=(path:string)=>posix.normalize(path.trim().replaceAll('\\','/').replace(/[^/]*\*.*$/,'')).replace(/^\/+/,'')||'./';

function graphAt(repo:string,target:string,revision?:string,base?:string,planned?:string[]):Graph {
  const git=repositoryGit(repo,installedGit(repo));
  const resolve=(ref:string)=>git(['rev-parse','--verify','--end-of-options',ref+'^{commit}']).trim();
  const tip=resolve(target);
  function historical(ref:string){
    if(!/^[a-f0-9]{7,64}$/i.test(ref))throw Error('Use a commit ID.');
    const sha=resolve(ref);
    git(['merge-base','--is-ancestor',sha,tip]);
    return sha;
  }
  const graph=knowledge(repo,revision?historical(revision):tip);
  if(!base&&!planned)return graph;
  const before=base?knowledge(repo,historical(base)):graph;
  const rules=committedRules(repo,before.commit).invariants;
  function mark(paths:string[],field:'affected'|'planned'){
    const types=(files:string[])=>pathTypesAt(repo,before.commit,files);
    let folders:string[]=[];
    if(field==='planned'){
      const read=paths.map(planPath).filter(path=>path!=='..'&&!path.startsWith('../')),kinds=types(read.map(path=>path.replace(/\/$/,'')));
      paths=read.map(path=>!path.endsWith('/')&&(path==='.'||kinds.get(path)==='tree')?path+'/':path);
      folders=paths.filter(path=>path.endsWith('/'));
    }
    const within=(path:string)=>folders.some(folder=>folder==='./'||path.startsWith(folder));
    const impacted=new Set(scopeInvariants(rules,paths,types).applies.map(rule=>rule.id??'Invariant '+rule.index));
    // A planned folder also reaches the rules about something inside it.
    for(const rule of rules)if(rule.scope?.some(within))impacted.add(rule.id??'Invariant '+rule.index);
    for(const node of graph.nodes)if(impacted.has(node.id)||(field==='planned'&&(paths.includes(node.path)||within(node.path))))node[field]=true;
  }
  if(planned?.length)graph.plannedPaths=planned;
  if(!base){
    if(planned?.length)mark(planned,'planned');
    return graph;
  }
  graph.base=before.commit;
  graph.changedPaths=readAffectedPaths(repo,before.commit,graph.commit);
  const previous=new Map(before.nodes.map(n=>[n.id,n]));
  for(const node of graph.nodes){
    const original=previous.get(node.id);
    if(!original)node.change='added';
    else if(JSON.stringify(original)!==JSON.stringify(node))node.change='changed';
    previous.delete(node.id);
  }
  for(const node of previous.values())graph.nodes.push({...node,change:'removed'});
  if(planned?.length)mark(planned,'planned');
  mark(graph.changedPaths,'affected');
  const key=(e:Graph['edges'][number])=>JSON.stringify([e.from,e.kind,e.to]);
  const old=new Map(before.edges.map(e=>[key(e),e]));
  for(const e of graph.edges)if(!old.delete(key(e)))e.change='added';
  for(const e of old.values())graph.edges.push({...e,change:'removed'});
  return graph;
}
if(parentPort)parentPort.postMessage(graphAt(workerData.repo,workerData.target,workerData.revision,workerData.base,workerData.paths));
