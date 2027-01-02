import {spawnSync} from 'node:child_process';
import {existsSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {isAbsolute,join,posix,relative,resolve,win32} from 'node:path';
import type {CoverageSpec} from '../contracts/invocation.ts';
export type {CoverageSpec} from '../contracts/invocation.ts';

interface Count {covered:number;total:number}
interface FileCoverage {path:string;lines:Count;branches:Count}
type Metric='lines'|'branches';
const metrics:Metric[]=['lines','branches'];
/** A drop of more than this many percentage points below the baseline fails the ratchet, as in Crucible's own CI. */
export const ratchetTolerance=0.5;
const maxReportBytes=64*1024*1024;
const maxBaselineBytes=4*1024*1024;

const percent=({covered,total}:Count)=>total?Math.floor(covered*10000/total)/100:null;
const add=(left:Count,right:Count):Count=>({covered:left.covered+right.covered,total:left.total+right.total});
const zero=():Count=>({covered:0,total:0});
const portable=(path:string)=>path.replace(/\\/g,'/');

/** Reads LCOV, Cobertura XML or a Go cover profile. Paths stay as the report names them. */
export function parseCoverageReport(text:string,cwd='.'):{format:'lcov'|'cobertura'|'go';files:FileCoverage[];branchesValid?:number}{
  // .NET tools write a UTF-8 byte order mark, which would hide the first record of a line-oriented report.
  text=text.replace(/^\uFEFF/,'');
  if(/^\s*mode:\s*(?:set|count|atomic)\s*$/m.test(text.split(/\r?\n/,1)[0]??''))return {format:'go',files:goProfile(text)};
  if(/<coverage\b/.test(text)){
    // The summary's own branch count lets the check tell "no branches" from "branches the reader could not count" (#73).
    const declared=Number(attribute(/<coverage\b[^>]*/.exec(text)![0],'branches-valid'));
    return {format:'cobertura',files:cobertura(text,cwd),...(declared>0?{branchesValid:declared}:{})};
  }
  if(/^SF:/m.test(text))return {format:'lcov',files:lcov(text)};
  throw Error('The coverage report is not LCOV, Cobertura XML or a Go cover profile.');
}

function lcov(text:string):FileCoverage[]{
  // Merged or concatenated reports repeat a file; its records combine.
  const files=new Map<string,{lines:Map<number,boolean>;branches:Map<string,boolean>}>();
  let current:{lines:Map<number,boolean>;branches:Map<string,boolean>}|undefined;
  for(const line of text.split(/\r?\n/)){
    if(line.startsWith('SF:')){
      const path=line.slice(3).trim();
      current=files.get(path)??{lines:new Map(),branches:new Map()};
      files.set(path,current);
    }
    else if(!current)continue;
    else if(line.startsWith('DA:')){
      const [number,hits]=line.slice(3).split(',');
      current.lines.set(Number(number),(current.lines.get(Number(number))??false)||Number(hits)>0);
    }else if(line.startsWith('BRDA:')){
      const [number,block,branch,taken]=line.slice(5).split(',');
      const key=number+','+block+','+branch;
      current.branches.set(key,(current.branches.get(key)??false)||taken!=='-'&&Number(taken)>0);
    }else if(line.trim()==='end_of_record')current=undefined;
  }
  return [...files].map(([path,file])=>({path,lines:count(file.lines),branches:count(file.branches)}));
}

function count(map:Map<unknown,boolean>):Count{
  return {covered:[...map.values()].filter(Boolean).length,total:map.size};
}

/** An XML attribute value, in double or single quotes with any spacing around the equals sign. */
const attribute=(tag:string,name:string)=>{
  const match=new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return match?.[1]??match?.[2];
};
const xmlText=(value:string)=>value.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');

function cobertura(text:string,cwd:string):FileCoverage[]{
  const sources=[...text.matchAll(/<source>([^<]*)<\/source>/g)].map(match=>xmlText(match[1]!.trim())).filter(Boolean)
    .map(source=>resolve(cwd,source));
  const files=new Map<string,{lines:Map<number,boolean>;branches:Map<string,boolean>}>();
  // A class without members is self-closing; it must not swallow the next class's lines.
  for(const match of text.matchAll(/<class\b([^>]*?)(?:\/>|>([\s\S]*?)<\/class>)/g)){
    const filename=attribute(match[1]!,'filename');
    if(filename===undefined)continue;
    const name=xmlText(filename);
    const source=sources.find(root=>existsSync(join(root,name)));
    const path=isAbsolute(name)||win32.isAbsolute(name)||!source?name:join(source,name);
    const file=files.get(path)??{lines:new Map(),branches:new Map()};
    files.set(path,file);
    // Method elements repeat the class's lines; only the class's own lines block counts.
    const lines=/<lines>([\s\S]*?)<\/lines>\s*$/.exec((match[2]??'').replace(/<methods>[\s\S]*?<\/methods>/g,''))?.[1]??'';
    for(const line of lines.matchAll(/<line\b([^>]*?)\/?>/g)){
      const number=Number(attribute(line[1]!,'number')),hits=Number(attribute(line[1]!,'hits'));
      file.lines.set(number,(file.lines.get(number)??false)||hits>0);
      const condition=/\(\s*(\d+)\s*\/\s*(\d+)\s*\)/.exec(attribute(line[1]!,'condition-coverage')??'');
      // Coverlet writes `True` and `False`; other tools write lower case.
      if(attribute(line[1]!,'branch')?.trim().toLowerCase()==='true'&&condition){
        const [covered,total]=[Number(condition[1]),Number(condition[2])];
        for(let index=0;index<total;index++){
          const key=number+':'+index;
          file.branches.set(key,(file.branches.get(key)??false)||index<covered);
        }
      }
    }
  }
  return [...files].map(([path,file])=>({path,lines:count(file.lines),branches:count(file.branches)}));
}

/** Go reports statements, not lines; they count as lines here. Go has no branch coverage. */
function goProfile(text:string):FileCoverage[]{
  const blocks=new Map<string,{path:string;statements:number;hit:boolean}>();
  for(const line of text.split(/\r?\n/).slice(1)){
    const match=/^(.+):(\d+\.\d+,\d+\.\d+) (\d+) (\d+)$/.exec(line.trim());
    if(!match)continue;
    const key=match[1]+':'+match[2],previous=blocks.get(key);
    blocks.set(key,{path:match[1]!,statements:Number(match[3]),hit:(previous?.hit??false)||Number(match[4])>0});
  }
  const files=new Map<string,Count>();
  for(const block of blocks.values()){
    const file=files.get(block.path)??zero();
    files.set(block.path,add(file,{covered:block.hit?block.statements:0,total:block.statements}));
  }
  return [...files].map(([path,lines])=>({path,lines,branches:zero()}));
}

/** Expands `*` and `**` path segments; the newest match written at or after `since` wins. */
export function findCoverageReport(cwd:string,report:string,since=0):string|undefined{
  const parts=portable(report).split('/').filter(part=>part&&part!=='.');
  const found:string[]=[];
  const walk=(directory:string,index:number)=>{
    if(index===parts.length){found.push(directory);return;}
    const part=parts[index]!;
    if(!part.includes('*')){
      const next=join(directory,part);
      if(existsSync(next))walk(next,index+1);
      return;
    }
    let entries:import('node:fs').Dirent[];
    try{entries=readdirSync(directory,{withFileTypes:true});}catch{return;}
    if(part==='**')walk(directory,index+1);
    const pattern=new RegExp('^'+part.split('*').map(text=>text.replace(/[.+?^${}()|[\]\\]/g,'\\$&')).join('.*')+'$',
      process.platform==='win32'?'i':'');
    for(const entry of entries){
      if(part==='**'){if(entry.isDirectory())walk(join(directory,entry.name),index);}
      else if(pattern.test(entry.name))walk(join(directory,entry.name),index+1);
    }
  };
  walk(resolve(cwd),0);
  return found.map(path=>({path,stat:statSync(path,{throwIfNoEntry:false})}))
    .filter(item=>item.stat?.isFile()&&item.stat.mtimeMs>=since)
    .sort((left,right)=>right.stat!.mtimeMs-left.stat!.mtimeMs)[0]?.path;
}

/** The repository-relative path of a report entry, or the entry as written when it lies outside the checkout. */
function repositoryPath(cwd:string,path:string):string{
  if(!isAbsolute(path)&&!win32.isAbsolute(path))return portable(path).replace(/^\.\//,'');
  const inside=portable(relative(resolve(cwd),resolve(path)));
  return inside.startsWith('../')||isAbsolute(inside)?portable(path):inside;
}

function matches(reported:string,changed:string,format:string){
  const [left,right]=process.platform==='win32'?[reported.toLowerCase(),changed.toLowerCase()]:[reported,changed];
  // Go names files by import path, which ends with the repository path.
  return left===right||format==='go'&&left.endsWith('/'+right);
}

type Baseline={source:string;lines?:number;branches?:number};

function readBaseline(cwd:string,path:string,base?:string):Baseline|{missing:string}{
  let text:string|undefined,source:string;
  if(base){
    source=`${path} on the target branch (${base.slice(0,12)})`;
    const git=(...args:string[])=>{
      const result=spawnSync('git',args,{cwd,encoding:'utf8',windowsHide:true,maxBuffer:maxBaselineBytes});
      if((result.error as NodeJS.ErrnoException|undefined)?.code==='ENOBUFS')throw Error(`The coverage baseline ${source} exceeds ${maxBaselineBytes/1024/1024} MiB.`);
      if(result.error||result.status!==0)
        throw Error(`Git could not read the coverage baseline ${source}: ${result.error?.message??(result.stderr.trim()||`exit ${result.status}`)}`);
      return result.stdout;
    };
    // Only a commit that is readable and doesn't have the file skips the comparison. `git show` fails alike for a missing file and a broken repository.
    const name=posix.normalize(portable(path));
    if(git('--literal-pathspecs','ls-tree','-z','--full-tree',base,'--',name))text=git('show',`${base}:${name}`);
  }else{
    source=path;
    const file=join(cwd,path);
    try{text=readFileSync(file,'utf8');}
    catch(error){
      if((error as NodeJS.ErrnoException).code!=='ENOENT')throw Error(`The coverage baseline ${source} cannot be read: ${(error as Error).message}`);
    }
  }
  if(text===undefined)return {missing:source};
  let value:unknown;
  try{value=JSON.parse(text);}catch{throw Error(`The coverage baseline ${source} is not JSON.`);}
  const baseline=value as Record<string,unknown>;
  if(!baseline||typeof baseline!=='object'||Array.isArray(baseline)||
    metrics.some(metric=>baseline[metric]!==undefined&&(typeof baseline[metric]!=='number'||!Number.isFinite(baseline[metric]))))
    throw Error(`The coverage baseline ${source} must be a JSON object with numeric lines and branches percentages.`);
  return {source,...(typeof baseline.lines==='number'?{lines:baseline.lines}:{}),
    ...(typeof baseline.branches==='number'?{branches:baseline.branches}:{})};
}

export interface CoverageSummary {
  report:string;format:string;
  total:Record<Metric,Count&{percent:number|null}>;
  changed:{files:{path:string;lines:Count;branches:Count}[];lines:Count&{percent:number|null};branches:Count&{percent:number|null}};
  minimums:{lines?:number;branches?:number};
  baseline?:Baseline|{missing:string};
  /** One line with the measurement, and what to commit when the target branch has no baseline yet. */
  note?:string;
}

/**
 * Measures a finished coverage run: totals, the changed files' share, and the configured minimums and baseline.
 * With a base commit the baseline is read from the target branch, so a candidate cannot lower its own bar.
 */
export function evaluateCoverage(cwd:string,spec:CoverageSpec,changedFiles:string[],{base,since=0}:{base?:string;since?:number}={}):
  {summary?:CoverageSummary;failure?:string}{
  let path:string|undefined;
  try{path=findCoverageReport(cwd,spec.report,since);}
  catch(error){return {failure:`Could not look for the coverage report ${spec.report}: ${error instanceof Error?error.message:String(error)}`};}
  if(!path)return {failure:`The coverage command did not write a fresh report at ${spec.report}.`};
  let baseline:CoverageSummary['baseline'];
  try{baseline=spec.baseline===undefined?undefined:readBaseline(cwd,spec.baseline,base);}
  catch(error){return {failure:error instanceof Error?error.message:String(error)};}
  try{
    if(statSync(path).size>maxReportBytes)return {failure:`The coverage report ${spec.report} exceeds 64 MiB.`};
    const {format,files,branchesValid}=parseCoverageReport(readFileSync(path,'utf8'),cwd);
    const located=files.map(file=>({...file,path:repositoryPath(cwd,file.path)}));
    const total=located.reduce((sum,file)=>({lines:add(sum.lines,file.lines),branches:add(sum.branches,file.branches)}),{lines:zero(),branches:zero()});
    if(!total.lines.total)return {failure:`The coverage report ${spec.report} counts no lines.`};
    const changed=located.filter(file=>changedFiles.some(changedFile=>matches(file.path,changedFile,format)));
    const changedTotal=changed.reduce((sum,file)=>({lines:add(sum.lines,file.lines),branches:add(sum.branches,file.branches)}),{lines:zero(),branches:zero()});
    const withPercent=(value:Count)=>({...value,percent:percent(value)});
    const summary:CoverageSummary={report:portable(relative(resolve(cwd),path)),format,
      total:{lines:withPercent(total.lines),branches:withPercent(total.branches)},
      changed:{files:changed.map(({path,lines,branches})=>({path,lines,branches})),
        lines:withPercent(changedTotal.lines),branches:withPercent(changedTotal.branches)},
      minimums:{...(spec.minLines!==undefined?{lines:spec.minLines}:{}),...(spec.minBranches!==undefined?{branches:spec.minBranches}:{})},
      ...(baseline?{baseline}:{})};
    summary.note=coverageLine(summary)+(!total.branches.total&&branchesValid?` The report declares ${branchesValid} valid branches (branches-valid) but no branch lines could be read from it.`:'');
    const failures=metrics.flatMap(metric=>{
      const actual=summary.total[metric].percent,minimum=summary.minimums[metric];
      const expected=baseline&&'source' in baseline?baseline[metric]:undefined;
      if((minimum!==undefined||expected!==undefined)&&actual===null)
        return [metric==='branches'&&branchesValid?`The report declares ${branchesValid} valid branches (branches-valid) but no branch lines could be read from it. `+
          'Its branch lines need branch="true" or "True" and a condition-coverage such as "50% (1/2)".':`The report has no ${metric} data to compare.`];
      return [
        ...(minimum!==undefined&&actual!<minimum?[`${metric} coverage ${actual}% is below the minimum ${minimum}%.`]:[]),
        ...(expected!==undefined&&actual!<expected-ratchetTolerance
          ?[`${metric} coverage ${actual}% is more than ${ratchetTolerance} points below the baseline ${expected}% in ${(baseline as Baseline).source}.`]:[]),
      ];
    });
    return {summary,...(failures.length?{failure:failures.join('\n')+'\n'+summary.note}:{})};
  }catch(error){return {failure:`Could not read the coverage report ${spec.report}: ${error instanceof Error?error.message:String(error)}`};}
}

/** One line for logs and findings. */
export function coverageLine(summary:CoverageSummary):string{
  const show=(value:Count&{percent:number|null})=>value.percent===null?'none':`${value.percent}% (${value.covered}/${value.total})`;
  return `Coverage: lines ${show(summary.total.lines)}, branches ${show(summary.total.branches)}; `+
    `changed files (${summary.changed.files.length}): lines ${show(summary.changed.lines)}, branches ${show(summary.changed.branches)}.`+
    (summary.baseline&&'missing' in summary.baseline?` No baseline at ${summary.baseline.missing} yet; commit `+
      JSON.stringify(Object.fromEntries(metrics.flatMap(metric=>summary.total[metric].percent===null?[]:[[metric,summary.total[metric].percent]])))+' there to start the ratchet.':'');
}
