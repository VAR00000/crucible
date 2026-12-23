import {existsSync,lstatSync,readFileSync} from 'node:fs';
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

/** A path below a build folder of the project or of one of its packages. */
function buildPath(cwd:string,path:string){
  const parts=path.split('/');
  return parts.some((part,at)=>/^(?:dist|build|out|target|\.next)$/i.test(part)&&(at===0||existsSync(join(cwd,...parts.slice(0,at),'package.json'))));
}

/** Whether a build script names this path, or a folder above it, as its output. Other scripts use such options for something else. */
function buildWrites(name:string,body:string,path:string){
  return /^(?:build|bundle|compile|prepare)(?![a-z])/.test(name)&&
    [...body.replaceAll('\\','/').matchAll(/\s(?:-o|--out(?:-?dir|-?file|put(?:-path)?)?)[=\s]+['"]?(?:\.\/)?([^\s'"]+)/gi)]
      .some(([,output])=>path===output||path.startsWith(output!.replace(/\/$/,'')+'/'));
}

/** Whether a script starts this file as a program, as "node dist/index.js" does: such a script needs the artefact and does not make it. */
function startsProgram(body:string,path:string){
  return body.replaceAll('\\','/').split(/&&|\|\||[;|&]/).some(command=>{
    const words=command.trim().split(/\s+/).map(word=>word.replace(/^['"]|['"]$/g,'').replace(/^\.\//,'')).filter(word=>!/^(?:cross-env|\w+=\S*)$/.test(word));
    const program=/^(?:node|bun|deno|tsx|nodemon)(?:\.exe)?$/i.test(words[0]??'')?words.slice(1).find((word,at,rest)=>!word.startsWith('-')&&word!=='run'&&!/^(?:-r|--require|--import|--loader|--env-file)$/.test(rest[at-1]??'')):words[0];
    return program===path;
  });
}

function missingBuildArtifacts(cwd:string,scripts:Map<string,string>,output:string|undefined){
  const workspace=cwd.replaceAll('\\','/')+'/';
  return (output??'').replaceAll('\\','/').replaceAll(workspace,'').split('\n').flatMap(line=>{
    if(!/cannot find (?:module|file)|enoent|no such file|missing|not found|does not exist/i.test(line))return [];
    const label=/\b(?:build (?:artefact|artifact|output)|generated (?:file|output))\b/i.exec(line);
    const paths=[...line.matchAll(/(?<![\w/:-])[\w@.-]+(?:\/[\w@.-]+)+/g)].map(match=>match[0]);
    const named=label&&/^\s*[:=]?\s*['"`]?([\w@.-]+(?:\/[\w@.-]+)*)/.exec(line.slice(label.index+label[0].length))?.[1];
    if(named&&!/^(?:is|was|not|does|missing)$/i.test(named))paths.unshift(named);
    return paths.map(path=>path.replace(/^\.\//,'').replace(/\.$/,''))
      .filter(path=>path&&!path.split('/').includes('..')&&(label||buildPath(cwd,path)||[...scripts].some(([name,body])=>buildWrites(name,body,path))));
  });
}

function requestedScripts(scripts:Map<string,string>,running:string|undefined,output:string|undefined):string[]{
  // npm echoes script bodies before running them. Only diagnostic lines can name an explicit prerequisite.
  return (output??'').replace(/^> .*$/gm,'').split('\n').flatMap(line=>
    [...line.matchAll(/\b(?:(?:npm(?:\.cmd|\.exe)?\s+)?run(?:-script)?\s+['"`]?([\w.:-]+)|([\w.:-]+)['"`]?\s+first\b)/gi)].map(match=>{
      const script=(match[1]??match[2])!;
      return scripts.has(script)?script:script.replace(/[.:]$/,'');
    })
      // "Run npm run format to fix them" is a repair, and "before you commit" is advice: neither is a step that is missing.
      .filter(script=>script!==running&&scripts.has(script)&&(conventionalBuilds.includes(script)||
        /\b(?:first|before|forg[eo]t|cannot find (?:module|file)|no such file|missing (?:file|module|build|output))\b|\w\.\w+['"`]? (?:was )?(?:not found|does not exist)\b/i.test(line)&&!/\b(?:commit|push)/i.test(line))));
}

export function checkBuildStepEvidence(check:Invocation,observed:Observation,output:string|undefined):BuildStepEvidence|undefined{
  if(check.checkWorkspace!=='clean'||observed.state!=='completed'||(observed.exitCode??0)<=0||observed.failure||observed.failureCode)
    return;
  const command=npmCheckCommand(check),running=command?.script;
  const scripts=packageScripts(check.cwd);
  const missingArtifacts=missingBuildArtifacts(check.cwd,scripts,output);
  // What the failing script runs itself is not missing: it ran, or it is what failed (#1129).
  const own=scriptDependencies(scripts,running?[running]:[]);
  const requested=[...scriptDependencies(scripts,requestedScripts(scripts,running,output),false)].filter(script=>!own.has(script));
  // Without a script or an artefact that the output misses, this is an ordinary failed check.
  if(!requested.length&&!missingArtifacts.length)return;
  // An explicit artefact can identify a project-specific producer.
  const named=[...scripts].filter(([name,body])=>name!=='test'&&missingArtifacts.some(path=>
    body.replaceAll('\\','/').includes(path)&&!startsProgram(body,path))).map(([name])=>name);
  const writers=[...scripts].filter(([name,body])=>missingArtifacts.some(path=>buildWrites(name,body,path))).map(([name])=>name);
  // The build that runs such a script comes first, and a script that only reads the artefact, such as "start", comes last.
  const builds=conventionalBuilds.filter(script=>!writers.length||[...scriptDependencies(scripts,[script])].some(name=>writers.includes(name)));
  const producers=requested.length?requested:[...new Set([...builds,...writers,...writers.length?[]:named])].filter(script=>scripts.has(script)&&script!==running);
  if(producers.some(script=>own.has(script)))return;
  if(!producers.length)return {scripts:[],missingArtifact:missingArtifacts[0]!};
  const invocations=[...scripts.keys()].map(script=>({script,includes:scriptDependencies(scripts,[script])}));
  const installDependencies=scriptDependencies(scripts,installLifecycle);
  // A script that does nothing but run others, such as "prepare", has nothing to add once those ran.
  const ran=(script:string,done:Set<string>,above:string[]=[]):boolean=>{
    const body=scripts.get(script)??'',calls=[...body.matchAll(npmScriptCall)].map(match=>match[2]!);
    return calls.length>0&&!above.includes(script)&&!scripts.has('pre'+script)&&!scripts.has('post'+script)&&
      !body.replace(npmScriptCall,'').replace(/[\s;&|]/g,'')&&calls.every(name=>done.has(name)||ran(name,done,[...above,script]));
  };
  return {scripts:producers.map(script=>({
    script,coveredBy:invocations.filter(entry=>entry.includes.has(script)||ran(script,entry.includes)).map(entry=>entry.script),
    installRuns:installDependencies.has(script),
  }))};
}
