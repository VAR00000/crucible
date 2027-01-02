// A fresh tester uses the dashboard's demo as an owner does on a phone, and says what is confusing, too long, stale, doubled or contradictory.
// Tests compare the page with what its author expected; this finds what nobody expected. The tester is told nothing about the page or its changes.
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {extname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {pictureName,type PhoneSettings} from './phone.ts';

const root=fileURLToPath(new URL('../../',import.meta.url));
/** Who tests. Sonnet noted 110 points where Haiku at low effort noted 76, on one demo. */
const model='claude-sonnet-5-6',effort='medium';
const brief='scripts/portal-walk/fresh-tester.md',explore='skills/superagent/crucible-explore/SKILL.md';
export const tester='scripts/portal-walk/fresh-tester.ts',testerRecord='scripts/portal-walk/fresh-tester.json';
/** What the tester sees: the page, the demo, its example data and the modules that turn this data into what the page shows. */
export const testedPaths=['tools/dashboard','scripts/dashboard-demo','src/dashboard','src/contracts/release-version.ts','src/contracts/choices.ts','src/contracts/pull-request.ts','src/checks/cost-budget.ts','src/checks/lean.ts','src/checks/usage-report.ts',
  'src/project/recommendations.ts','src/state/planning-question.ts','src/superagent/superagent-log-page.ts','src/superagent/superagent-queue.ts','src/superagent/superagent-reach.ts','test/dashboard-demo-fixture.ts','test/dashboard-fixtures.ts','test/dashboard-rules-fixture.ts','test/planner-asks.ts','test/usage-fixture.ts'];

/** The tester notices what a superagent notices in the owner's own app: both read the same section of the explore skill. */
export function testerBrief():string{
  const notice=/\n## What to notice\r?\n([\s\S]*?)\r?\n## /.exec(readFileSync(join(root,explore),'utf8'))?.[1]?.trim();
  if(!notice)throw Error(explore+' has no section "What to notice" any more.');
  return readFileSync(join(root,brief),'utf8').replace('{what to notice}',()=>notice);
}

export interface Finding {title:string;where:string;saw:string;why:string;weight:'fix'|'small';answer?:string}
/** `input` holds what was read anew, `cached` what was read again from the cache. */
export interface Tokens {input:number;cached:number;output:number}
export interface Trial {page:string;at:string;model:string;effort:string;tokens:Tokens;findings:Finding[]}

/** One name for the tested files of a revision, from `git ls-tree -r <revision> -- <testedPaths>`. */
export const pageHash=(tree:string):string=>createHash('sha256').update(tree.replaceAll('\r\n','\n').trim()).digest('hex');

/** Why a release must wait for the fresh tester, or undefined when it need not. */
export function trialProblem(tree:string,record:string|undefined):string|undefined{
  if(!tree.trim())return undefined;
  let last:Trial|undefined;
  try{last=record===undefined?undefined:JSON.parse(record);}catch{return testerRecord+' is not valid JSON.';}
  const open=(last?.findings??[]).filter(item=>!item.answer?.trim());
  if(last?.page!==pageHash(tree))return 'The dashboard or its demo changed since a fresh tester last used it. Run npm run dashboard:try and commit '+testerRecord+'.';
  if(open.length)return `${open.length} finding(s) of the fresh tester have no answer in ${testerRecord}, the first: ${open[0]!.title}.`;
  return undefined;
}

/** The findings in the tester's last words, or undefined when it gave none. */
export function findingsOf(reply:string):Finding[]|undefined{
  const from=reply.indexOf('{'),to=reply.lastIndexOf('}');
  try{
    const {findings}=JSON.parse(reply.slice(from,to+1));
    if(!Array.isArray(findings))return undefined;
    return findings.map(item=>({title:String(item.title??''),where:String(item.where??''),saw:String(item.saw??''),why:String(item.why??''),weight:item.weight==='small'?'small':'fix'}));
  }catch{return undefined;}
}

/** The findings with those about one fault put together, as `reply` groups their numbers. A finding that the reply forgot stays by itself. */
export function joinedFindings(all:Finding[],reply:string):Finding[]{
  let groups:unknown[]=[];
  try{const given=JSON.parse(reply.slice(reply.indexOf('{'),reply.lastIndexOf('}')+1)).groups;if(Array.isArray(given))groups=given;}catch{/* Every finding stays by itself. */}
  const left=new Set(all.keys()),joined:Finding[]=[];
  for(const group of [...groups,...[...all.keys()].map(index=>[index])]){
    const members=(Array.isArray(group)?group:[]).filter(index=>left.delete(index)).map(index=>all[index]!);
    if(!members.length)continue;
    const both=(name:'where'|'saw')=>[...new Set(members.map(item=>item[name]))].join(' // ');
    joined.push({...members[0]!,where:both('where'),saw:both('saw'),weight:members.some(item=>item.weight==='fix')?'fix':'small'});
  }
  return joined;
}

const hour=3_600_000;
const visits=[
  {name:'first visit',after:0,device:'iPhone 15',say:'Open the page and go through all of it.'},
  {name:'four hours later',after:4*hour,device:'iPhone 15',say:'Four hours have passed. You had closed the page, and now you open it again on the same phone. '+
    'You want to know what happened meanwhile. Read every page again from its top to its end and take its sections one by one: what did it say before, what does it say now, and is that right after this time? Also open entries that you have not opened yet.'},
  {name:'next morning, phone on its side',after:20*hour,device:'iPhone 15 landscape',say:'It is the next morning. You open the page again, holding the phone on its side. '+
    'Read every page once more from its top to its end, and again take its sections one by one: what did it say before, what does it say now, and is that right?'},
];
const list=`When you are through, list everything on this visit that made you stop, the most annoying first, and leave nothing out. Put the same fault in several places into one finding. Leave out what you already listed on an earlier visit.
Answer with one JSON object and nothing else:
{"findings":[{"title":"the fault in a few words","where":"page, and what you opened","saw":"the exact words or what the picture shows","why":"why it stops you, in one sentence","weight":"fix (an owner would complain about it) or small"}]}`;

const types:Record<string,string>={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2','.ttf':'font/ttf','.webmanifest':'application/manifest+json'};
/** Serves the demo below a folder, as GitHub Pages does. */
async function serve(directory:string){
  const server=createServer((request,response)=>{
    const path=decodeURIComponent(new URL(request.url!,'http://demo').pathname),name=path.replace(/^\/crucible\//,'')||'index.html';
    const file=[join(directory,name),join(directory,name+'.html')].find(item=>resolve(item).startsWith(resolve(directory))&&existsSync(item)&&statSync(item).isFile());
    if(!file||!path.startsWith('/crucible/')){response.writeHead(404).end();return;}
    response.writeHead(200,{'Content-Type':types[extname(file)]??'application/octet-stream'}).end(readFileSync(file));
  });
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  return {address:`http://127.0.0.1:${(server.address() as AddressInfo).port}/crucible/`,close(){server.closeAllConnections();server.close();}};
}

interface Answer {result:string;session_id:string;total_cost_usd:number;modelUsage:Record<string,{inputTokens:number;cacheCreationInputTokens:number;cacheReadInputTokens:number;outputTokens:number}>}
/** The use of several sessions, from the last answer of each: a resumed session reports everything since its start. */
export function useOf(answers:Pick<Answer,'total_cost_usd'|'modelUsage'>[]):{cost:number;tokens:Tokens}{
  const tokens:Tokens={input:0,cached:0,output:0};
  for(const used of answers.flatMap(answer=>Object.values(answer.modelUsage))){
    tokens.input+=used.inputTokens+used.cacheCreationInputTokens;tokens.cached+=used.cacheReadInputTokens;tokens.output+=used.outputTokens;
  }
  return {cost:answers.reduce((sum,answer)=>sum+answer.total_cost_usd,0),tokens};
}

function ask(text:string,args:string[],cwd:string,log:string,stop?:AbortSignal):Promise<Answer>{
  const token=process.env.CRUCIBLE_TRIAL_OAUTH_TOKEN||process.env.CLAUDE_CODE_OAUTH_TOKEN;
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!['CLAUDECODE','CLAUDE_CODE_SESSION_ID','CLAUDE_CODE_ENTRYPOINT'].includes(name)));
  return new Promise((done,failed)=>{
    const child=spawn('claude',['-p','--output-format','stream-json','--verbose',...args],{cwd,windowsHide:true,signal:stop,shell:process.platform==='win32',stdio:['pipe','pipe','pipe'],
      env:{...env,...token?{CLAUDE_CODE_OAUTH_TOKEN:token}:{}}});
    let out='',error='';
    child.stdout.setEncoding('utf8').on('data',part=>{out+=part;});child.stderr.setEncoding('utf8').on('data',part=>{error+=part;});
    child.on('error',failed);child.stdin.on('error',()=>{});child.stdin.end(text);
    child.on('close',()=>{
      writeFileSync(log,out);
      if(stop?.aborted)return;
      const answer=out.trim().split('\n').map(line=>{try{return JSON.parse(line);}catch{return undefined;}}).findLast(line=>line?.type==='result');
      if(!answer||answer.is_error)failed(Error('The tester stopped. '+String(answer?.result||error||out.slice(-400)).trim().slice(0,400)));
      else done(answer);
    });
  });
}

async function tryDashboard(options:{out?:string;demo?:string;model:string;effort:string}){
  const out=resolve(options.out??mkdtempSync(join(tmpdir(),'crucible-fresh-tester-')));
  mkdirSync(out,{recursive:true});
  let demo=options.demo&&resolve(options.demo);
  const page=demo?'':committedPage();
  if(!demo){
    const {buildDemo}=await import('../dashboard-demo/build.ts');
    buildDemo(demo=join(out,'demo'));
  }
  const site=await serve(demo);
  const flags=['--model',options.model,'--effort',options.effort,'--strict-mcp-config','--setting-sources','','--tools',''];
  const stop=new AbortController();
  // Whoever stops this command stops the testers too.
  for(const signal of ['SIGINT','SIGTERM','SIGHUP'] as const)process.once(signal,()=>{stop.abort();process.exit(1);});
  const last:Answer[]=[];
  const use=async(tester:number):Promise<Finding[]>=>{
    const own=join(out,'tester-'+tester),album=join(own,'pictures'),findings:Finding[]=[];
    let session='';
    mkdirSync(album,{recursive:true});
    for(const [index,visit] of visits.entries()){
      const config=join(own,`visit-${index+1}.json`),log=join(own,`visit-${index+1}.jsonl`);
      const phone:PhoneSettings={address:site.address,device:visit.device,ahead:visit.after,profile:join(own,'profile'),pictures:album};
      writeFileSync(config,JSON.stringify({mcpServers:{phone:{command:process.execPath,args:[join(root,'scripts/portal-walk/phone.ts'),'--serve',JSON.stringify(phone)]}}}));
      console.log(`Tester ${tester}: ${visit.name}`);
      const answer=await ask((index?'':testerBrief()+'\n')+visit.say+'\n\n'+list,[...flags,'--mcp-config',config,'--allowedTools','mcp__phone',...session?['--resume',session]:[]],own,log,stop.signal);
      session=answer.session_id;last[tester]=answer;
      // A tester whose phone never worked has no findings either.
      const pictures=readdirSync(album).filter(name=>name.startsWith(pictureName(visit.after))).length;
      if(pictures<8)throw Error(`The tester saw only ${pictures} screens on its visit: `+log);
      const found=findingsOf(answer.result);
      if(!found)throw Error('The tester gave no list of findings: '+log);
      findings.push(...found);
    }
    return findings;
  };
  let findings:Finding[];
  try{
    // Two testers stop at different things, and one alone misses about half.
    const lists=await Promise.all([use(1),use(2)]);
    writeFileSync(join(out,'both-lists.json'),JSON.stringify(lists,null,2)+'\n');
    const all=lists.flat();
    const joined=await ask('Two people tried the same page, and these are their findings. Put the numbers of findings about the same fault into one group and every other number into a group of its own, '+
      'the most annoying fault first. Answer with one JSON object and nothing else: {"groups":[[3,41],[0],…]}.\n\n'+all.map((item,index)=>`${index}. ${item.title}\n${item.where}: ${item.saw}`).join('\n\n'),
      flags,out,join(out,'joined.jsonl'),stop.signal);
    last[0]=joined;
    findings=joinedFindings(all,joined.result);
  }finally{stop.abort();site.close();}
  for(const item of findings)console.log(`\n[${item.weight}] ${item.title}\n  ${item.where}: ${item.saw}\n  ${item.why}`);
  const {cost,tokens}=useOf(last);
  console.log(`\n${findings.length} findings. Tokens: ${tokens.input} read, ${tokens.cached} from the cache, ${tokens.output} written; about $${cost.toFixed(2)} at list prices. Everything the tester saw: ${out}`);
  writeFileSync(join(out,'findings.json'),JSON.stringify(findings,null,2)+'\n');
  if(options.demo||options.model!==model||options.effort!==effort)console.log('This was not the test before a release, so the record stays as it was.');
  else writeRecord({page,at:new Date().toISOString(),model:options.model,effort:options.effort,tokens,findings});
}

function committedPage():string{
  const git=(...args:string[])=>execFileSync('git',[...args,'--',...testedPaths],{cwd:root,encoding:'utf8'});
  if(git('status','--porcelain').trim())throw Error('Commit the dashboard first: the record names a committed page.');
  return pageHash(git('ls-tree','-r','HEAD'));
}
const writeRecord=(trial:Trial)=>writeFileSync(join(root,testerRecord),JSON.stringify(trial,null,2)+'\n');

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const {values}=parseArgs({options:{out:{type:'string'},demo:{type:'string'},repaired:{type:'boolean'},model:{type:'string',default:model},effort:{type:'string',default:effort}}});
    if(values.repaired){
      const trial:Trial=JSON.parse(readFileSync(join(root,testerRecord),'utf8')),open=trial.findings.filter(item=>!item.answer?.trim());
      if(open.length)throw Error('Answer these findings first:\n'+open.map(item=>'- '+item.title).join('\n'));
      writeRecord({...trial,page:committedPage()});
    }else await tryDashboard(values as {out?:string;demo?:string;model:string;effort:string});
  }catch(error){console.error(error instanceof Error?error.message:String(error));process.exitCode=1;}
}
