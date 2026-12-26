import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {azurePipelinesCi} from '../src/checks/azure-pipelines-ci.ts';
import {parseCiCheck,type CiCheck} from '../src/checks/ci-check.ts';
import {hostedCi} from '../src/checks/hosted-ci.ts';
import type {CiRunQuery} from '../src/checks/remote-ci.ts';

// Shapes and texts are those of a real organization, read on 2026-12-25.
const repository='acme/My%20shop/web',branch='crucible/ci/one',candidate='b'.repeat(40);
const secret='fixture-azure-pat';
const query:CiRunQuery={repository,workflow:'build/ci.yml',branch,candidate};
const signal=new AbortController().signal;
const build={id:42,status:'completed',result:'failed',reason:'individualCI',sourceBranch:'refs/heads/'+branch,sourceVersion:candidate,
  startTime:'2026-12-25T13:17:28.0639304Z',definition:{id:7},validationResults:[]};
const job={id:'job-1',type:'Job',name:'Unit tests',identifier:'tests.__default',state:'completed',result:'failed',log:null,issues:[]};
const step=(name:string,task:string|null,order:number,result='failed')=>({id:'step-'+order,parentId:'job-1',type:'Task',name,order,
  state:'completed',result,task:task&&{name:task},log:{id:order},issues:[{type:'error',message:'Exited with code 1.'}]});

function service({builds=[build] as object[],records=[] as object[],log='old noise\nAssertionError: got x\n',yaml='/build/ci.yml',paths=[] as string[]}={}) {
  const fetcher=async (input:string|URL|Request,init?:RequestInit)=>{
    const url=new URL(String(input)),path=url.pathname.replace('/acme/My%20shop/_apis/build','');
    paths.push(path);
    assert.equal(url.origin,'https://dev.azure.com');
    assert.equal(init?.redirect,'manual');
    assert.equal(new Headers(init?.headers).get('authorization'),'Basic '+Buffer.from(':'+secret).toString('base64'));
    if(path==='/builds'){
      assert.equal(url.searchParams.get('branchName'),'refs/heads/'+branch);
      return Response.json({count:builds.length,value:builds});
    }
    if(path==='/builds/42')return Response.json(builds[0]);
    if(path==='/definitions/7')return Response.json({id:7,process:{yamlFilename:yaml,type:2}});
    if(path==='/builds/42/timeline')return Response.json({records});
    if(/^\/builds\/42\/logs\/\d+$/.test(path))return new Headers(init?.headers).get('accept')==='text/plain'?new Response(log):
      Response.json({count:2,value:log.split('\n')});
    return Response.json({message:'The requested build could not be found.'},{status:404});
  };
  return azurePipelinesCi(fetcher as typeof fetch,{AZURE_DEVOPS_EXT_PAT:secret});
}

test('an Azure push address names its repository and no other service takes it',()=>{
  const ci=hostedCi();
  for(const url of ['https://dev.azure.com/acme/My%20shop/_git/web',`https://${'acme'}@dev.azure.com/acme/My%20shop/_git/web`,
    ['git','ssh.dev.azure.com:v3/acme/My%20shop/web'].join('@'),'https://acme.visualstudio.com/My%20shop/_git/web',
    'https://acme.visualstudio.com/DefaultCollection/My%20shop/_git/web'])assert.equal(ci.repository(url,'azure-pipelines'),repository,url);
  assert.equal(ci.repository('https://dev.azure.com/acme/_git/web','azure-pipelines'),'acme/web/web');
  assert.equal(ci.repository(`https://acme:${secret}@dev.azure.com/acme/shop/_git/web`,'azure-pipelines'),undefined);
  assert.equal(ci.repository('https://github.com/acme/web.git','azure-pipelines'),undefined);
  assert.equal(ci.repository('https://dev.azure.com/acme/shop/_git/web','github-actions'),undefined);
  assert.equal(ci.repository('https://github.com/acme/web.git'),'acme/web');
});

test('an Azure Pipelines check takes a YAML path or a pipeline ID, and an export needs the path',()=>{
  const check:CiCheck={kind:'ci',name:'Build',provider:'azure-pipelines',remote:'origin',branchPrefix:'crucible/ci',workflow:'build/ci.yml'};
  assert.deepEqual(parseCiCheck(check),check);
  assert.equal(parseCiCheck({...check,workflow:'.azuredevops/ci.yaml'}).workflow,'.azuredevops/ci.yaml');
  assert.equal(parseCiCheck({...check,workflow:'12'}).workflow,'12');
  for(const workflow of ['../ci.yml','/ci.yml','a//ci.yml','ci.json'])assert.throws(()=>parseCiCheck({...check,workflow}),/Invalid CI check/);
  assert.throws(()=>parseCiCheck({...check,provider:'github-actions'}),/Invalid CI check/,'GitHub workflows have no folder');
  const publication={repository:'acme/public/web',base:'main',author:'CI <ci@example.invalid>'};
  assert.equal(parseCiCheck({...check,remote:undefined,export:publication}).export?.repository,'acme/public/web');
  assert.throws(()=>parseCiCheck({...check,remote:undefined,workflow:'12',export:publication}),/names its workflow by the YAML file/);
  assert.throws(()=>parseCiCheck({...check,remote:undefined,export:{...publication,repository:'acme/web'}}),/organization\/project\/repository/);
});

test('Azure Pipelines matches the exact push run of the configured pipeline',async()=>{
  const others=[{...build,sourceVersion:'a'.repeat(40)},{...build,reason:'pullRequest'},{...build,sourceBranch:'refs/heads/main'}];
  const passed={...build,result:'succeeded'};
  const found=await service({builds:[...others,passed]}).inspect(query,undefined,signal);
  assert.deepEqual(found,{status:'passed',conclusion:'success',run:{id:42,attempt:1,
    url:'https://dev.azure.com/acme/My%20shop/_build/results?buildId=42',
    github:{status:'completed',conclusion:'success',startedAt:build.startTime}}});
  assert.equal((await service({builds:[{...build,result:'partiallySucceeded'}]}).inspect(query,undefined,signal)).status,'passed',
    'a failure that the pipeline allows passes, as on GitHub');
  assert.equal((await service({builds:others}).inspect(query,undefined,signal)).status,'pending');
  assert.equal((await service({builds:[passed],yaml:'other.yml'}).inspect(query,undefined,signal)).status,'pending');
  assert.equal((await service({builds:[passed]}).inspect({...query,workflow:'7'},undefined,signal)).status,'passed');
  assert.equal((await service({builds:[passed]}).inspect({...query,workflow:'8'},undefined,signal)).status,'pending');
  const known={id:42,attempt:1,url:'recorded'},moved={...passed,sourceVersion:'a'.repeat(40)};
  assert.equal((await service({builds:[passed]}).inspect(query,known,signal)).status,'passed');
  assert.equal((await service({builds:[moved]}).inspect(query,known,signal)).status,'unavailable');
});

test('Azure Pipelines tells a queued run from a running one',async()=>{
  for(const [status,github,queued] of [['notStarted','queued',true],['postponed','queued',true],['inProgress','in_progress',undefined],
    ['cancelling','in_progress',undefined]] as const){
    const found=await service({builds:[{...build,status,result:undefined,startTime:undefined}]}).inspect(query,undefined,signal);
    assert.equal(found.status,'pending');
    assert.deepEqual([found.run?.github,'queued' in found?found.queued:undefined],[{status:github},queued]);
  }
});

test('a failed Azure run returns its failed jobs, steps and masked log tails',async()=>{
  const log='old noise\n'.repeat(3800)+`\nAuthorization: Basic ${Buffer.from(':'+secret).toString('base64')}\npassword=unmasked-fixture\n${secret}\nAssertionError: got x\n`;
  const records=[{type:'Stage',id:'s',name:'__default',result:'failed'},job,step('Run tests','CmdLine',3),step('Install','Bash',2,'succeeded'),
    step('Report','CmdLine',4,'skipped'),{...job,id:'job-2',name:'Lint',result:'succeeded'}];
  const paths:string[]=[];
  const found=await service({records,log,paths}).inspect(query,undefined,signal);
  assert.equal(found.status,'failed');
  if(found.status!=='failed')return;
  assert.equal(found.conclusion,'failure');
  assert.deepEqual(found.jobs?.map(({name,steps})=>({name,steps})),[{name:'Unit tests',steps:['Run tests']}]);
  assert.match(found.jobs?.[0]?.tail??'',/^AssertionError: got x$/m);
  assert.ok((found.jobs?.[0]?.tail?.length??0)<=1400);
  assert.doesNotMatch(JSON.stringify(found),/fixture-azure-credential|unmasked-fixture|Zml4dHVyZS/);
  assert.ok(paths.includes('/builds/42/logs/3'));
});

test('a run without an agent is no failure of the candidate',async()=>{
  const message='No hosted parallelism has been purchased or granted. Please set up billing or purchase parallel jobs.';
  const found=await service({records:[{...job,issues:[{type:'error',message}]}]}).inspect(query,undefined,signal);
  assert.equal(found.status,'unavailable');
  assert.ok(found.status==='unavailable'&&found.completed&&found.reason.includes(message));
});

test('a pipeline file that Azure refuses fails with the reason',async()=>{
  const message='/build/ci.yml (Line: 7, Col: 4): Unexpected value';
  const found=await service({builds:[{...build,validationResults:[{result:'error',message}]}]}).inspect(query,undefined,signal);
  assert.ok(found.status==='failed'&&found.reason===message);
});

test('an exceeded job limit fails, while a cancelled run waits for a new attempt',async()=>{
  const limit={...job,result:'canceled',issues:[{type:'error',message:'The job running on agent a ran longer than the maximum time of 1 minutes.'}]};
  const slow=await service({builds:[{...build,result:'canceled'}],records:[limit]}).inspect(query,undefined,signal);
  assert.ok(slow.status==='failed'&&slow.conclusion==='timed_out');
  const cancelled={builds:[{...build,result:'canceled'}],records:[{...job,result:'canceled'}]};
  const stopped=await service(cancelled).inspect(query,undefined,signal);
  assert.ok(stopped.status==='unavailable'&&stopped.completed&&!stopped.conclusion);
  const exported=await service(cancelled).inspect({...query,readWorkflow:async()=>''},undefined,signal);
  assert.ok(exported.status==='unavailable'&&exported.conclusion==='cancelled');
});

test('an Azure export retries a setup failure and never a failure of the project',async()=>{
  const exported={...query,readWorkflow:async()=>''};
  const setup=async (records:object[])=>{
    const found=await service({records}).inspect(exported,undefined,signal);
    assert.equal(found.status,'failed');
    return found.status==='failed'&&!!found.setupFailure;
  };
  assert.equal(await setup([job,step('Checkout web@one to s','Checkout',1)]),true);
  assert.equal(await setup([job,step('Initialize job',null,1)]),true);
  assert.equal(await setup([job,step('Use Node 24','UseNode',2)]),true);
  assert.equal(await setup([job,step('Run tests','CmdLine',3)]),false);
  assert.equal(await setup([job,step('dotnet test','DotNetCoreCLI',3)]),false);
  const second={...job,id:'job-2',name:'Build'};
  assert.equal(await setup([job,step('Use Node 24','UseNode',2),second,{...step('Build','CmdLine',5),parentId:'job-2'}]),false);
  const gate={...second,name:'ci',identifier:'ci.__default'};
  assert.equal(await setup([job,step('Use Node 24','UseNode',2),gate,{...step('Check the others','CmdLine',5),parentId:'job-2'}]),true);
});

test('Azure Pipelines names a missing sign-in and hides other answers',async()=>{
  const answer=(status:number,body='private body')=>azurePipelinesCi((async()=>new Response(status===302?null:body,{status,
    headers:status===302?{location:'https://sign-in.example.invalid/'}:{}})) as typeof fetch,{}).inspect(query,undefined,signal);
  for(const status of [203,302,401]){
    const found=await answer(status);
    assert.ok(found.status==='unavailable'&&/AZURE_DEVOPS_EXT_PAT/.test(found.reason));
  }
  const down=await answer(503);
  assert.deepEqual(down,{status:'unavailable',reason:"Azure Pipelines could not read the configured pipeline's run (HTTP 503)."});
  assert.doesNotMatch(JSON.stringify(await answer(200)),/private body/);
});

test('the stall watch sees whether an Azure run exists',async()=>{
  const activity=(builds:object[])=>service({builds}).runActivity(query,signal);
  assert.equal(await activity([build]),'active');
  assert.equal(await activity([]),'absent');
  assert.equal(await activity([{...build,sourceBranch:'refs/heads/main'}]),undefined);
});
