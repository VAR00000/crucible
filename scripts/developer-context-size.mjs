#!/usr/bin/env node
// Offline per-part size of the Developer's fixed launch context for a one-file goal (#913).
// Builds the real launch input through the Factory's own code path (copilotCommand, the one assembler all three
// backends use for the role prompt, methods and assignment) on a throwaway fixture project, and adds the parts the
// worker plugin and hooks contribute. Tokens are estimated as characters / 4; a live run supplies the true count.
//   node scripts/developer-context-size.mjs [--json] [--workspace <dir>]
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const estimateTokens=chars=>Math.ceil(chars/4);

function fixtureWorkspace(){
  const repo=mkdtempSync(join(tmpdir(),'developer-context-'));
  const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:repo,stdio:'pipe'});
  git('init','-q','-b','main');
  writeFileSync(join(repo,'calc.js'),'export const add=(a,b)=>a+b;\n');
  writeFileSync(join(repo,'calc.test.js'),"import {add} from './calc.js';\nif(add(1,2)!==3)throw Error('add');\n");
  writeFileSync(join(repo,'package.json'),JSON.stringify({name:'calc',type:'module',scripts:{test:'node calc.test.js'}}));
  writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'calc',repo:'.',target:'main',checks:[{name:'test',executable:'npm',args:['test']}]}));
  git('add','-A');git('commit','-q','-m','fixture');
  return repo;
}

// Split the launch input at the markers copilotCommand writes between its sections.
export function splitLaunchInput(stdin){
  const cut=(text,marker,from=0)=>{const at=text.indexOf(marker,from);if(at<0)throw Error(`Launch input lacks "${marker}"`);return at;};
  const methods=cut(stdin,'Pinned engineering skills:'),catalog=cut(stdin,'Bundled references',methods),
    sts=cut(stdin,'Pinned Stop That Shit skill:',catalog),adapt=cut(stdin,'# Developer methods and architecture',sts),
    wrapper=cut(stdin,'Source snapshots are reference evidence',adapt),assignment=cut(stdin,'\n\nAssignment:\n',wrapper),
    tail=cut(stdin,'\n\nBefore returning the role',assignment);
  const task=JSON.parse(stdin.slice(assignment+'\n\nAssignment:\n'.length,tail));
  const json=value=>value===undefined?0:JSON.stringify(value,null,2).length;
  const parts={
    'role contract (developer.md)':methods,
    'embedded methods (implement, tdd)':catalog-methods,
    'bundled reference catalog':sts-catalog,
    'Stop That Shit pointer':adapt-sts,
    'developer adaptations + delegation':wrapper-adapt,
    'assignment framing text':assignment-wrapper+(stdin.length-tail),
    'assignment: contributionInterface':json(task.contributionInterface),
    'assignment: architecture invariants':json(task.architecture),
    'assignment: checks + checkScheduler':json(task.checks)+json(task.checkScheduler),
    'assignment: executionAuthority':json(task.executionAuthority),
  };
  const named=Object.entries(parts).slice(6).reduce((sum,[,size])=>sum+size,0);
  parts['assignment: brief, controls and other fields']=tail-assignment-'\n\nAssignment:\n'.length-named;
  return parts;
}

// What the Claude plugin lists every turn: one name and description line per installed skill.
function skillListing(plugin){
  const root=join(plugin,'skills');if(!existsSync(root))return {count:0,chars:0};
  let chars=0,count=0;
  for(const name of readdirSync(root)){
    const text=readFileSync(join(root,name,'SKILL.md'),'utf8');
    const description=/^description:\s*(.*)$/m.exec(text)?.[1]?.replace(/^"|"$/g,'')??'';
    chars+=name.length+description.length+4;count++;
  }
  return {count,chars};
}

export async function measureDeveloperContext({workspace}={}){
  const {copilotCommand}=await import('../src/agents/copilot.ts');
  const {captureInstructions}=await import('../src/contracts/engineering-skills.ts');
  const {loadProject}=await import('../src/project/project.ts');
  const {installNativeSkills}=await import('../src/contracts/engineering-skills.ts');
  const {indexedGraphNote}=await import('../src/memory/codebase-memory-hooks.ts');
  const scratch=mkdtempSync(join(tmpdir(),'developer-context-state-'));
  const repo=workspace??fixtureWorkspace();
  try{
    const project=loadProject(join(repo,'crucible.json'));
    const instructions=captureInstructions(scratch);
    const job={id:'job',project:project.id,phase:'Working',revision:1,generation:1,outcome:'Add subtract(a,b) to calc.js',
      acceptance:['subtract(5,3) returns 2'],dependencies:[],workspace:{path:repo,branch:'factory/job',base:'base'},instructions};
    const stdin=copilotCommand('developer',job,project).stdin;
    const parts=splitLaunchInput(stdin);
    const plugin=join(scratch,'plugin');mkdirSync(plugin,{recursive:true});
    installNativeSkills(plugin,instructions,'developer');
    const skills=skillListing(plugin);
    parts[`plugin skill listing (${skills.count} skills)`]=skills.chars;
    parts['SessionStart hook note']=indexedGraphNote('calc').length;
    const standing=['AGENTS.md','CLAUDE.md'].reduce((sum,name)=>sum+(existsSync(join(repo,name))?readFileSync(join(repo,name),'utf8').length:0),0);
    parts['project standing instructions (AGENTS.md/CLAUDE.md)']=standing;
    const total=Object.values(parts).reduce((sum,size)=>sum+size,0);
    return {parts,total,stdinChars:stdin.length,tokens:estimateTokens(total)};
  }finally{
    rmSync(scratch,{recursive:true,force:true});
    if(!workspace)rmSync(repo,{recursive:true,force:true});
  }
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  const args=process.argv.slice(2),workspace=args.includes('--workspace')?args[args.indexOf('--workspace')+1]:undefined;
  const result=await measureDeveloperContext({workspace});
  if(args.includes('--json'))console.log(JSON.stringify(result,null,2));
  else{
    const width=Math.max(...Object.keys(result.parts).map(name=>name.length));
    for(const [name,size] of Object.entries(result.parts))console.log(`${name.padEnd(width)}  ${String(size).padStart(7)} chars  ~${String(estimateTokens(size)).padStart(6)} tokens`);
    console.log(`${'TOTAL fixed context'.padEnd(width)}  ${String(result.total).padStart(7)} chars  ~${String(result.tokens).padStart(6)} tokens`);
    console.log('Not measurable offline: the provider harness system prompt, built-in tool definitions and the Codebase Memory MCP tool schemas.');
  }
}
