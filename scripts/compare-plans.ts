// Plans one big request several times with two revisions of Crucible and compares what the tickets ask for.
// A planning instruction can be correct and still make every ticket demand more; only a comparison shows that.
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {ticketDemand,type TicketDemand} from '../src/work/ticket-demand.ts';

export const planningPrompt='prompts/roles/planning.md';
export const comparisonRecord='scripts/plan-comparison/record.json';
const requestFile='scripts/plan-comparison/request.md';
const project={url:'https://github.com/acornjs/acorn',tag:'8.19.2'};
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const usage='Usage: npm run plans:compare -- <old-revision> [<new-revision>] [--runs <n>] [--model <claude-model>] [--effort <level>] [--keep <directory>]\n'+
  '   or: npm run plans:compare -- --accept "<why the difference is wanted>"';

/** The demands of all tickets of a plan together. */
export interface PlanSize extends TicketDemand {tickets:number;notes:number}
export interface Measure {name:keyof PlanSize;old:number;new:number;change:number;probability:number;differs:boolean}
export interface Comparison {old:string;new:string;planningPrompt:string;model:string;effort:string;runs:[number,number];at:string;
  measures:Measure[];differs:string[];accepted?:string}

/** Line endings differ per checkout, so they never count as a change. */
export const promptHash=(text:string):string=>createHash('sha256').update(text.replaceAll('\r\n','\n')).digest('hex');

/** What a planner's answer asks for, or undefined when it holds no plan. */
export function planSize(answer:string):PlanSize|undefined{
  const from=answer.indexOf('{'),to=answer.lastIndexOf('}');
  if(from<0||to<from)return undefined;
  let reply:any;
  try{reply=JSON.parse(answer.slice(from,to+1));}catch{return undefined;}
  const briefs:any[]=Array.isArray(reply.plan)&&reply.plan.length?reply.plan:reply.brief?[reply.brief]:[];
  if(!reply.ready||!briefs.length)return undefined;
  const size:PlanSize={tickets:briefs.length,criteria:0,acceptance:0,ticketText:0,notes:String(reply.notes??'').length};
  for(const item of briefs){
    const demand=ticketDemand(Array.isArray(item.acceptance)?item.acceptance.map(String):[],String(item.ticket?.body??''));
    size.criteria+=demand.criteria;size.acceptance+=demand.acceptance;size.ticketText+=demand.ticketText;
  }
  return size;
}

const mean=(values:number[]):number=>values.reduce((sum,value)=>sum+value,0)/values.length;

/** Chance of a mean difference at least this large when both groups come from the same planner (permutation test). */
export function chance(old:number[],next:number[]):number{
  const all=[...old,...next],observed=Math.abs(mean(next)-mean(old))-1e-9,total=all.reduce((sum,value)=>sum+value,0);
  let hits=0,seen=0;
  const visit=(start:number,left:number,sum:number):void=>{
    if(!left){
      seen++;
      if(Math.abs((total-sum)/next.length-sum/old.length)>=observed)hits++;
      return;
    }
    for(let index=start;index<=all.length-left;index++)visit(index+1,left-1,sum+all[index]!);
  };
  visit(0,old.length,0);
  return hits/seen;
}

/** A measure differs when its mean moved by 15% or more and chance explains that in fewer than 1 of 20 cases. The notes only explain. */
export function comparePlans(old:PlanSize[],next:PlanSize[]):Measure[]{
  return (['tickets','criteria','acceptance','ticketText','notes'] as const).map(name=>{
    const before=old.map(size=>size[name]),after=next.map(size=>size[name]),from=mean(before),to=mean(after);
    const change=from?to/from-1:to?1:0,probability=chance(before,after);
    return {name,old:from,new:to,change,probability,differs:name!=='notes'&&Math.abs(change)>=0.15&&probability<0.05};
  });
}

/** Why a release must wait for a comparison of this planning prompt, or undefined when it need not. */
export function comparisonProblem(prompt:string|undefined,record:string|undefined):string|undefined{
  if(prompt===undefined)return undefined;
  const fix='Run npm run plans:compare -- <revision of the last stable release> and commit '+comparisonRecord+'.';
  let last:Comparison|undefined;
  try{last=record===undefined?undefined:JSON.parse(record);}catch{return comparisonRecord+' is not valid JSON. '+fix;}
  if(last?.planningPrompt!==promptHash(prompt))return planningPrompt+' changed since big plans were last compared. '+fix;
  if(last.differs.length&&!last.accepted?.trim())
    return 'The last comparison of big plans found a difference in '+last.differs.join(', ')+
      '. Repair the planning instructions, or record why it is wanted with npm run plans:compare -- --accept "<reason>".';
  return undefined;
}

const git=(cwd:string,...args:string[]):string=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();

// Runs inside the compared revision, so the planner reads exactly what that revision sends it.
const promptWriter=`
const [tree,repo,state,request,output]=process.argv.slice(1);
const {join}=await import('node:path'),{pathToFileURL}=await import('node:url'),{readFileSync,writeFileSync}=await import('node:fs');
const load=file=>import(pathToFileURL(join(tree,'src',file)).href);
const {captureInstructions}=await load('contracts/engineering-skills.ts'),{FactoryStore}=await load('store.ts'),{backendIntakeCommand}=await load('agents/backend-command.ts');
const store=new FactoryStore(join(state,'factory.sqlite'));
try{
  const project={id:'acorn',repo,target:'main',checks:[]};store.registerProject(project);
  const intake=store.createIntake('acorn',readFileSync(request,'utf8'));
  writeFileSync(output,backendIntakeCommand(undefined,{})({...intake,instructions:captureInstructions(state)},project,undefined,undefined,store).stdin);
}finally{store.close();}
`;

function planOnce(prompt:string,cwd:string,model:string,effort:string):Promise<string>{
  return new Promise((done,failed)=>{
    const child=spawn('claude',['-p','--model',model,'--effort',effort,'--output-format','json','--allowedTools',
      'Read Grep Glob Bash(git log:*) Bash(ls:*) Bash(wc:*) Bash(cat:*)'],{cwd,windowsHide:true,shell:process.platform==='win32',stdio:['pipe','pipe','pipe']});
    let out='',error='';
    child.stdout.setEncoding('utf8').on('data',text=>{out+=text;});child.stderr.setEncoding('utf8').on('data',text=>{error+=text;});
    child.on('error',failed);
    child.on('close',()=>{try{done(String(JSON.parse(out).result??''));}catch{failed(Error('claude gave no answer. '+(error||out).trim().slice(0,400)));}});
    child.stdin.on('error',()=>{});child.stdin.end(prompt);
  });
}

async function compare(args:string[]):Promise<void>{
  const revisions:string[]=[],settings:Record<string,string>={runs:'8',model:'claude-sonnet-5-6',effort:'medium'};
  while(args.length){
    const arg=args.shift()!;
    if(!arg.startsWith('--')){revisions.push(arg);continue;}
    const value=args.shift();
    if(!['runs','model','effort','keep'].includes(arg.slice(2))||!value)throw Error(usage);
    settings[arg.slice(2)]=value;
  }
  const runs=Number(settings.runs);
  if(!revisions.length||revisions.length>2||!Number.isInteger(runs)||runs<4||runs>10)throw Error(usage+'\n--runs takes 4 to 10.');
  const sides=[revisions[0]!,revisions[1]??'HEAD'].map(name=>({name,commit:git(root,'rev-parse','--verify',name+'^{commit}')}));
  if(!revisions[1]&&git(root,'status','--porcelain','--','src','prompts','skills'))throw Error('Commit your changes first: the comparison reads committed revisions.');
  const work=settings.keep?resolve(settings.keep):mkdtempSync(join(tmpdir(),'crucible-plans-')),trees:string[]=[];
  mkdirSync(work,{recursive:true});
  try{
    const repo=join(work,'project');
    if(!existsSync(repo))git(root,'clone','--quiet','--depth','1','--branch',project.tag,project.url,repo);
    const prompts=sides.map(({commit},index)=>{
      const tree=join(work,'tree-'+index),state=join(work,'state-'+index),output=join(work,'prompt-'+index+'.txt');
      git(root,'worktree','add','--quiet','--detach','--force',tree,commit);trees.push(tree);
      symlinkSync(join(root,'node_modules'),join(tree,'node_modules'),'junction');mkdirSync(state,{recursive:true});
      execFileSync(process.execPath,['--input-type=module','-e',promptWriter,tree,repo,state,join(root,requestFile),output],{cwd:tree,windowsHide:true,stdio:['ignore','ignore','inherit']});
      return readFileSync(output,'utf8');
    });
    const sizes:[PlanSize[],PlanSize[]]=[[],[]];
    const queue=Array.from({length:runs*2},(_,index)=>index%2);let failures=0,number=0;
    const worker=async():Promise<void>=>{
      for(let side=queue.shift();side!==undefined;side=queue.shift()){
        const answer=await planOnce(prompts[side]!,repo,settings.model!,settings.effort!).catch(error=>String(error)),size=planSize(answer);
        writeFileSync(join(work,'answer-'+side+'-'+(++number)+'.txt'),answer);
        if(size)sizes[side as 0|1].push(size);
        else if(++failures>runs)throw Error('Too many planning turns gave no plan. The last answer: '+answer.slice(0,400));
        else queue.push(side);
        console.log((side?'new':'old')+': '+(size?size.tickets+' tickets, '+size.criteria+' criteria, '+size.acceptance+' characters of acceptance':'no plan, trying again'));
      }
    };
    await Promise.all(Array.from({length:8},worker));
    const measures=comparePlans(...sizes),differs=measures.filter(item=>item.differs).map(item=>item.name);
    const record:Comparison={old:sides[0]!.commit,new:sides[1]!.commit,planningPrompt:promptHash(readFileSync(join(trees[1]!,planningPrompt),'utf8')),
      model:settings.model!,effort:settings.effort!,runs:[sizes[0].length,sizes[1].length],at:new Date().toISOString(),measures,differs};
    writeFileSync(join(root,comparisonRecord),JSON.stringify(record,null,2)+'\n');
    for(const item of measures)console.log(`${item.name.padEnd(11)} ${Math.round(item.old*10)/10} -> ${Math.round(item.new*10)/10} (${item.change>=0?'+':''}${Math.round(item.change*100)}%)${item.differs?'  DIFFERENT':''}`);
    console.log(differs.length?'The plans differ. Repair the planning instructions, or accept the difference with a reason.':'The plans ask for the same.');
    if(differs.length)process.exitCode=1;
  }finally{
    for(const tree of trees){rmSync(join(tree,'node_modules'),{force:true});git(root,'worktree','remove','--force',tree);}
    if(!settings.keep)rmSync(work,{recursive:true,force:true});
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const args=process.argv.slice(2);
  try{
    if(args[0]==='--accept'){
      const reason=args[1]?.trim(),file=join(root,comparisonRecord);
      if(!reason||args.length!==2||/[\r\n]/.test(reason))throw Error(usage);
      const record:Comparison=JSON.parse(readFileSync(file,'utf8'));
      if(!record.differs.length)throw Error('The last comparison found no difference to accept.');
      writeFileSync(file,JSON.stringify({...record,accepted:reason},null,2)+'\n');
    }else await compare(args);
  }catch(error){console.error(error instanceof Error?error.message:String(error));process.exitCode=1;}
}
