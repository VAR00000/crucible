import {lstatSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Invocation,Observation} from '../agents/herdr.ts';
import {npmCheckCommand,type BuildStepEvidence} from './project-check-step.ts';

const conventionalBuilds=['build','compile','prepare'];
const scriptName=/^[\w.:-]+$/;
const installLifecycle=['preinstall','install','postinstall','prepublish','preprepare','prepare','postprepare'];
const npmScriptCall=/(?:^|&&|;|\|\||\r?\n)\s*(?:&\s+)?npm(?:\.cmd|\.exe)?\s+run(?:-script)?\s+(['"]?)([\w.:-]+)\1(?=\s|$|[;&|])/gi;

function packageScripts(cwd:string):Map<string,string>{
  try{
    const file=join(cwd,'package.json');
    if(!lstatSync(file).isFile())return new Map();
    const scripts:unknown=JSON.parse(readFileSync(file,'utf8')).scripts;
    if(scripts&&typeof scripts==='object'&&!Array.isArray(scripts))
      return new Map(Object.entries(scripts).filter(([name,body])=>scriptName.test(name)&&typeof body==='string'&&body.trim()));
  }catch{/* A project without a readable manifest has no proven npm build step. */}
  return new Map();
}

function scriptDependencies(scripts:Map<string,string>,roots:string[],includeLifecycle=true):Set<string>{
  const visited=new Set<string>(),pending=[...roots];
  for(const script of pending){
    const body=scripts.get(script);
    if(visited.has(script)||!body)continue;
    visited.add(script);
    if(includeLifecycle)pending.push('pre'+script,'post'+script);
    for(const match of body.matchAll(npmScriptCall))pending.push(match[2]!);
  }
  return visited;
}

export function deniedNpmBuildStep(cwd:string,command:string,checks:Pick<Invocation,'executable'|'args'>[]):string|undefined{
  const [call]=command.matchAll(npmScriptCall);
  const script=call?.index===0?call[2]:undefined;
  if(!script)return;
  const scripts=packageScripts(cwd);
  if(!scripts.has(script))return;
  if(conventionalBuilds.includes(script)||checks.some(check=>{
    const root=npmCheckCommand(check)?.script;
    return root&&root!==script&&scriptDependencies(scripts,[root]).has(script);
  }))return script;
}

function missingBuildArtifacts(cwd:string,output:string|undefined){
  const workspace=cwd.replaceAll('\\','/')+'/';
  return (output??'').replaceAll('\\','/').replaceAll(workspace,'').split('\n').flatMap(line=>{
    if(!/cannot find (?:module|file)|enoent|no such file|missing|not found|does not exist/i.test(line))return [];
    const label=/\b(?:build (?:artefact|artifact|output)|generated (?:file|output))\b/i.exec(line);
    const paths=[...line.matchAll(/(?<![\w/:-])[\w@.-]+(?:\/[\w@.-]+)+/g)].map(match=>match[0]);
    const named=label&&/^\s*[:=]?\s*['"`]?([\w@.-]+(?:\/[\w@.-]+)*)/.exec(line.slice(label.index+label[0].length))?.[1];
    if(named&&!/^(?:is|was|not|does|missing)$/i.test(named))paths.unshift(named);
    return paths.map(path=>path.replace(/^\.\//,'').replace(/\.$/,''))
      .filter(path=>path&&!path.split('/').includes('..')&&(label||/^(?:dist|build|out|target|\.next)(?:\/|$)/i.test(path)));
  });
}

function requestedScripts(scripts:Map<string,string>,running:string|undefined,output:string|undefined):string[]{
  // npm echoes script bodies before running them. Only diagnostic lines can name an explicit prerequisite.
  const diagnostics=(output??'').replace(/^> .*$/gm,'');
  const requests=diagnostics.matchAll(/\b(?:(?:npm(?:\.cmd|\.exe)?\s+)?run(?:-script)?\s+['"`]?([\w.:-]+)|([\w.:-]+)['"`]?\s+first\b)/gi);
  return [...requests].map(match=>{
    const script=(match[1]??match[2])!;
    return scripts.has(script)?script:script.replace(/[.:]$/,'');
  })
    .filter(script=>script!==running&&scripts.has(script));
}

export function checkBuildStepEvidence(check:Invocation,observed:Observation,output:string|undefined):BuildStepEvidence|undefined{
  if(check.checkWorkspace!=='clean'||observed.state!=='completed'||(observed.exitCode??0)<=0||observed.failure||observed.failureCode)
    return;
  const command=npmCheckCommand(check),running=command?.script;
  const missingArtifacts=missingBuildArtifacts(check.cwd,output);
  const isBuildOrInstall=command?.install||running&&conventionalBuilds.includes(running);
  const scripts=packageScripts(check.cwd);
  const requested=requestedScripts(scripts,running,output);
  const dependencies=[...scriptDependencies(scripts,requested.length?requested:running?[running]:[],false)]
    .filter(script=>script!==running);
  if(isBuildOrInstall&&!missingArtifacts.length&&!dependencies.length)return;
  // An explicit artefact can identify a project-specific producer.
  const named=[...scripts].filter(([name,body])=>name!=='test'&&missingArtifacts.some(path=>body.replaceAll('\\','/').includes(path)))
    .map(([name])=>name);
  const candidates=[...new Set(dependencies.length?dependencies:[...named,...conventionalBuilds])]
    .filter(script=>scripts.has(script)&&script!==running);
  if(!candidates.length)return missingArtifacts[0]?{scripts:[],missingArtifact:missingArtifacts[0]}:undefined;
  const invocations=[...scripts.keys()].map(script=>({script,includes:scriptDependencies(scripts,[script])}));
  const installDependencies=scriptDependencies(scripts,installLifecycle);
  return {scripts:candidates.map(script=>({
    script,coveredBy:invocations.filter(entry=>entry.includes.has(script)).map(entry=>entry.script),
    installRuns:installDependencies.has(script),
  }))};
}
