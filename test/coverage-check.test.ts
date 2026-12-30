import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {evaluateCoverage,findCoverageReport,parseCoverageReport} from '../src/checks/coverage-check.ts';
import type {Invocation} from '../src/agents/herdr.ts';
import {loadProject,parseProjectChecks} from '../src/project/project.ts';
import {suggestQualityChecks} from '../src/checks/quality-suggestions.ts';
import {coverlet} from './coverlet-report.ts';
const policyModule:string='../src/temporal/policy.mjs';
const {preparePolicy}=await import(policyModule) as {preparePolicy:(...args:unknown[])=>Promise<{checks?:Invocation[];finding?:string}>};

const lcov=(lines:[string,number[],number[]][])=>lines.map(([file,hits,branches])=>['SF:'+file,
  ...hits.map((count,index)=>`DA:${index+1},${count}`),
  ...branches.map((taken,index)=>`BRDA:1,0,${index},${taken===-1?'-':taken}`),'end_of_record'].join('\n')).join('\n')+'\n';

function scratch(t:TestContext,prefix:string){
  const root=mkdtempSync(join(tmpdir(),prefix));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}

function repository(t:TestContext){
  const repo=scratch(t,'hf-coverage-repo-');
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args],
    {cwd:repo,encoding:'utf8',windowsHide:true}).trim();
  git('init','-q','-b','main');
  return {repo,git};
}

test('LCOV, Cobertura and Go reports give line and branch counts per file',()=>{
  const fromLcov=parseCoverageReport(lcov([['src/a.js',[1,0,3],[1,0,-1]],['src/b.js',[0],[]]]));
  assert.equal(fromLcov.format,'lcov');
  assert.deepEqual(fromLcov.files,[
    {path:'src/a.js',lines:{covered:2,total:3},branches:{covered:1,total:3}},
    {path:'src/b.js',lines:{covered:0,total:1},branches:{covered:0,total:0}}]);
  const cobertura=`<?xml version="1.0"?><coverage line-rate="0.5"><sources><source>/nowhere</source></sources><packages><package><classes>
    <class name="A" filename="pkg/a.py"><methods><method><lines><line number="1" hits="1"/></lines></method></methods>
      <lines><line number="1" hits="1"/><line number="2" hits="0" branch="true" condition-coverage="50% (1/2)"/></lines></class>
    <class name="A2" filename="pkg/a.py"><lines><line number="2" hits="3"/><line number="3" hits="0"/></lines></class>
  </classes></package></packages></coverage>`;
  assert.deepEqual(parseCoverageReport(cobertura),{format:'cobertura',files:[
    {path:'pkg/a.py',lines:{covered:2,total:3},branches:{covered:1,total:2}}]});
  const go='mode: set\nexample.com/m/pkg/a.go:3.1,5.2 2 1\nexample.com/m/pkg/a.go:6.1,7.2 3 0\nexample.com/m/pkg/a.go:6.1,7.2 3 1\n';
  assert.deepEqual(parseCoverageReport(go),{format:'go',files:[
    {path:'example.com/m/pkg/a.go',lines:{covered:5,total:5},branches:{covered:0,total:0}}]});
  // A file repeated in merged LCOV counts once.
  assert.deepEqual(parseCoverageReport(lcov([['src/a.js',[1,0],[]],['src/a.js',[0,1],[]]])).files,
    [{path:'src/a.js',lines:{covered:2,total:2},branches:{covered:0,total:0}}]);
  assert.throws(()=>parseCoverageReport('{"total":{}}'),/not LCOV, Cobertura XML or a Go cover profile/);
});

test('coverage minimums fail closed and the changed files are reported beside the totals',t=>{
  const repo=scratch(t,'hf-coverage-min-');
  mkdirSync(join(repo,'coverage'));
  writeFileSync(join(repo,'coverage','lcov.info'),lcov([[join(repo,'src','a.js'),[1,1,1,0],[1,0]],['src/b.js',[0,0,0,0],[]]]));
  const passed=evaluateCoverage(repo,{report:'coverage/lcov.info',minLines:30},['src/a.js']);
  assert.equal(passed.failure,undefined);
  assert.deepEqual(passed.summary!.total.lines,{covered:3,total:8,percent:37.5});
  assert.deepEqual(passed.summary!.changed.files.map(file=>file.path),['src/a.js']);
  assert.deepEqual(passed.summary!.changed.lines,{covered:3,total:4,percent:75});
  assert.match(passed.summary!.note!,/^Coverage: lines 37\.5% \(3\/8\), branches 50% \(1\/2\); changed files \(1\)/);
  // A changed root file does not pick up a nested file of the same name.
  assert.deepEqual(evaluateCoverage(repo,{report:'coverage/lcov.info'},['a.js']).summary!.changed.files,[]);
  const failed=evaluateCoverage(repo,{report:'coverage/lcov.info',minLines:40,minBranches:60},[]);
  assert.match(failed.failure!,/lines coverage 37\.5% is below the minimum 40%/);
  assert.match(failed.failure!,/branches coverage 50% is below the minimum 60%/);
  assert.match(evaluateCoverage(repo,{report:'coverage/missing.info'},[]).failure!,/did not write a fresh report at coverage\/missing\.info/);
  // A report left from an earlier run does not count for this one.
  const old=new Date(Date.now()-60_000);
  utimesSync(join(repo,'coverage','lcov.info'),old,old);
  assert.match(evaluateCoverage(repo,{report:'coverage/lcov.info'},[],{since:Date.now()-10_000}).failure!,/did not write/);
  writeFileSync(join(repo,'go.out'),'mode: set\nexample.com/m/a.go:1.1,2.2 1 1\n');
  assert.match(evaluateCoverage(repo,{report:'go.out',minBranches:10},[]).failure!,/no branches data/);
});

test('a coverage report path may name directories by wildcard',t=>{
  const repo=scratch(t,'hf-coverage-glob-');
  for(const run of ['run-a','run-b'])mkdirSync(join(repo,'TestResults','c',run),{recursive:true});
  writeFileSync(join(repo,'TestResults','c','run-a','coverage.cobertura.xml'),'<coverage/>');
  const old=new Date(Date.now()-60_000);
  utimesSync(join(repo,'TestResults','c','run-a','coverage.cobertura.xml'),old,old);
  writeFileSync(join(repo,'TestResults','c','run-b','coverage.cobertura.xml'),'<coverage/>');
  assert.equal(findCoverageReport(repo,'TestResults/c/*/coverage.cobertura.xml'),join(repo,'TestResults','c','run-b','coverage.cobertura.xml'));
  assert.equal(findCoverageReport(repo,'TestResults/**/coverage.*.xml'),join(repo,'TestResults','c','run-b','coverage.cobertura.xml'));
});

test('the ratchet reads its baseline from the target branch, so a candidate cannot lower it',t=>{
  const {repo,git}=repository(t);
  writeFileSync(join(repo,'coverage-baseline.json'),JSON.stringify({lines:80}));
  git('add','-A');git('commit','-qm','baseline');
  const base=git('rev-parse','HEAD');
  writeFileSync(join(repo,'coverage-baseline.json'),JSON.stringify({lines:10}));
  writeFileSync(join(repo,'lcov.info'),lcov([['src/a.js',[1,1,1,0],[]]]));
  const spec={report:'lcov.info',baseline:'coverage-baseline.json'};
  const ratchet=evaluateCoverage(repo,spec,[],{base});
  assert.match(ratchet.failure!,/lines coverage 75% is more than 0\.5 points below the baseline 80% in coverage-baseline\.json on the target branch/);
  // Without a base, as in setup, the workspace file is the baseline.
  assert.equal(evaluateCoverage(repo,spec,[]).failure,undefined);
  writeFileSync(join(repo,'coverage-baseline.json'),JSON.stringify({lines:75.4}));
  assert.equal(evaluateCoverage(repo,spec,[]).failure,undefined);
  // A target without a baseline yet passes and says what to commit.
  const missing=evaluateCoverage(repo,{...spec,baseline:'none.json'},[],{base});
  assert.equal(missing.failure,undefined);
  assert.deepEqual(missing.summary!.baseline,{missing:`none.json on the target branch (${base.slice(0,12)})`});
  assert.match(missing.summary!.note!,/No baseline at none\.json on the target branch .* yet; commit \{"lines":75,"branches":null\} there/);
  writeFileSync(join(repo,'broken.json'),'not json');
  assert.match(evaluateCoverage(repo,{...spec,baseline:'broken.json'},[]).failure!,/^The coverage baseline broken\.json is not JSON\./);
});

test('the top-level coverage object becomes a check that receives the changed paths',async t=>{
  const {repo,git}=repository(t);
  const file=join(repo,'crucible.json');
  const config=(value:object)=>writeFileSync(file,JSON.stringify({id:'fresh',repo:'.',target:'main',
    checks:[{name:'tests',executable:'node',args:['--version']}],...value}));
  const coverage={executable:'npx',args:['c8','--reporter=lcovonly','npm','test'],report:'coverage/lcov.info',minLines:70,baseline:'coverage-baseline.json'};
  config({coverage});
  git('add','-A');git('commit','-qm','init');
  const base=git('rev-parse','HEAD');
  const project=loadProject(file);
  writeFileSync(join(repo,'tool.js'),'');
  writeFileSync(join(repo,'other.js'),'');
  git('add','-A');git('commit','-qm','coverage');
  const policy=await preparePolicy({id:'author',directory:join(repo,'..','artifacts-'+Date.now()),cwd:repo},git('rev-parse','HEAD'),base,project);
  assert.equal(policy.finding,undefined);
  const check=policy.checks!.at(-1)!;
  assert.deepEqual([check.checkName,check.executable,check.args],['coverage','npx',coverage.args]);
  assert.deepEqual(check.coverage,{report:'coverage/lcov.info',minLines:70,baseline:'coverage-baseline.json',files:['other.js','tool.js']});
  for(const invalid of [{...coverage,report:'../outside.info'},{...coverage,report:'C:/abs.info'},{...coverage,minLines:101},{...coverage,extra:true},
    {executable:'npx',args:[]}])
    assert.throws(()=>parseProjectChecks({checks:[{name:'t',executable:'x',args:[]}],coverage:invalid}),/coverage needs an executable/);
});

test('the invocation worker fails a coverage check below its minimum and retains the summary',async t=>{
  const root=scratch(t,'hf-coverage-worker-');
  const worker=fileURLToPath(new URL('../src/invocation-worker.ts',import.meta.url));
  const report=lcov([['src/a.js',[1,0],[]]]);
  const run=async (id:string,minLines:number)=>{
    const directory=join(root,id);mkdirSync(directory);
    const invocation:Invocation={id,directory,cwd:root,executable:process.execPath,timeoutMs:15_000,
      args:['-e','require("node:fs").writeFileSync("lcov.info",process.argv[1])',report],
      coverage:{report:'lcov.info',minLines,files:['src/a.js']}};
    writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
    await promisify(execFile)(process.execPath,[worker,join(directory,'invocation.json')],
      {timeout:20_000}).catch(()=>undefined);
    return {result:JSON.parse(readFileSync(join(directory,'result.json'),'utf8')),
      summary:JSON.parse(readFileSync(join(directory,'coverage.json'),'utf8'))};
  };
  const passed=await run('passes',50);
  assert.equal(passed.result.exitCode,0);
  assert.deepEqual(passed.summary.changed.lines,{covered:1,total:2,percent:50});
  const failed=await run('fails',60);
  assert.equal(failed.result.exitCode,1);
  assert.match(failed.result.failure,/lines coverage 50% is below the minimum 60%/);
});

test('setup suggests lint and coverage per stack and proposes tools the repository lacks',t=>{
  const repo=scratch(t,'hf-quality-suggestions-');
  const write=(file:string,text:string)=>{mkdirSync(join(repo,file,'..'),{recursive:true});writeFileSync(join(repo,file),text);};
  const summary=(files:string[])=>suggestQualityChecks(repo,files).map(item=>[item.kind,item.tool,item.installed,
    [...(item.check??item.coverage)?.args??[]].join(' ')]);
  write('package.json',JSON.stringify({scripts:{test:'node --test'},devDependencies:{c8:'1'}}));
  write('biome.json','{}');
  assert.deepEqual(summary(['package.json','biome.json']),[
    ['lint','Biome',true,'biome lint'],['coverage','c8',true,'c8 --reporter=lcovonly npm test'],
    ['property tests','fast-check',false,'']]);
  write('package.json',JSON.stringify({scripts:{test:'node --test',lint:'eslint .'}}));
  const bare=suggestQualityChecks(repo,['package.json']);
  assert.deepEqual(bare.map(item=>[item.kind,item.tool,item.installed]),[['lint','npm run lint',true],['coverage','c8',false],['property tests','fast-check',false]]);
  assert.match(bare[2]!.install!,/"back REFUND-001 with a property test"\. The ticket adds fast-check.*--property -- <command>/);
  write('package.json',JSON.stringify({scripts:{test:'node --test'},devDependencies:{'fast-check':'4'}}));
  const own=suggestQualityChecks(repo,['package.json']).at(-1)!;
  assert.equal(own.installed,true);
  assert.match(own.install!,/^The project already has fast-check\. Declare its property tests as checks of their own/);
  write('package.json',JSON.stringify({scripts:{lint:'eslint .'}}));
  assert.deepEqual(summary(['package.json']).map(item=>item[0]),['lint'],'Without tests');
  assert.match(bare[1]!.install!,/Add c8 as a dev dependency/);
  write('pyproject.toml','[project]\ndependencies=[]\n[tool.ruff]\nline-length=100\n[project.optional-dependencies]\ndev=["pytest-cov>=5"]\n');
  assert.deepEqual(summary(['pyproject.toml','tests/test_a.py']),[
    ['lint','Ruff',true,'-m ruff check .'],['coverage','pytest-cov',true,'-m pytest --cov --cov-report=xml:coverage.xml'],['property tests','Hypothesis',false,'']]);
  write('setup.cfg','[flake8]\nmax-line-length=100\n');
  assert.deepEqual(summary(['setup.cfg','tests/test_a.py']).map(item=>item.slice(0,3)),[['lint','flake8',true],['coverage','pytest-cov',false],['property tests','Hypothesis',false]]);
  write('go.mod','module example.com/m\n');
  assert.deepEqual(summary(['go.mod']),[['lint','go vet',true,'vet ./...'],['coverage','go test -cover',true,'test -coverprofile=coverage.out ./...'],['property tests','rapid',false,'']]);
  write('go.mod','module example.com/m\nrequire pgregory.net/rapid v1.2.0\n');
  assert.equal(suggestQualityChecks(repo,['go.mod']).at(-1)!.installed,true);
  write('go.mod','module example.com/m\nrequire (\n\tpgregory.net/rapid v1.2.0\n)\n');
  assert.equal(suggestQualityChecks(repo,['go.mod']).at(-1)!.installed,true);
  write('go.mod','module example.com/m\nrequire example.com/pgregory.net/rapid v1.2.0\n');
  assert.equal(suggestQualityChecks(repo,['go.mod']).at(-1)!.installed,false);
  assert.deepEqual(summary(['Cargo.toml']).map(item=>item.slice(0,2)),[['lint','cargo clippy'],['property tests','proptest']]);
  write('App.Tests/App.Tests.csproj','<Project><ItemGroup><PackageReference Include="xunit" /><PackageReference Include="coverlet.collector" /></ItemGroup></Project>');
  write('App/App.csproj','<Project></Project>');
  assert.deepEqual(summary(['App.sln','App/App.csproj','App.Tests/App.Tests.csproj']),[
    ['lint','dotnet format',true,'format App.sln --verify-no-changes'],
    ['coverage','coverlet',true,'test App.Tests/App.Tests.csproj --nologo --collect XPlat Code Coverage --results-directory TestResults/crucible-coverage'],
    ['property tests','FsCheck',false,'']]);
  assert.deepEqual(suggestQualityChecks(repo,['README.md']),[]);
});

test('setup offers the running-app check only where the repository has a user interface',t=>{
  const repo=scratch(t,'hf-app-evidence-suggestion-');
  const kinds=(...files:string[])=>suggestQualityChecks(repo,files).map(item=>item.kind);
  for(const file of ['public/index.html','src/App.tsx','web/Home.vue','Pages/Index.razor','App/MainWindow.xaml'])
    assert.deepEqual(kinds(file),['app evidence'],file);
  // Generated documentation and plain code show users nothing.
  assert.deepEqual(kinds('docs/index.html','packages/a/docs/index.html','coverage/index.html','test/fixtures/index.html','site/about.html','src/server.ts'),[]);
  assert.deepEqual(kinds('go.mod','web/index.html'),['lint','coverage','property tests','app evidence']);
  const [offer]=suggestQualityChecks(repo,['src/App.tsx']);
  assert.equal(offer!.installed,false);
  assert.match(offer!.install!,/top-level appEvidence/);
});

const coverletFile={path:'src\\Calculator.cs',lines:{covered:5,total:6},branches:{covered:1,total:2}};

test('an unmodified coverlet report gives its line and branch totals (#73)',()=>{
  const parsed=parseCoverageReport(coverlet);
  assert.equal(parsed.format,'cobertura');
  assert.equal(parsed.files.length,1);
  assert.ok(parsed.files[0]!.path.endsWith('Calculator.cs'));
  assert.deepEqual({...parsed.files[0]!,path:'src\\Calculator.cs'},coverletFile);
  assert.equal(parsed.branchesValid,2);
});

test('Cobertura branch flags and attributes are read in any case, quote style and order',()=>{
  const lower=parseCoverageReport(coverlet.replaceAll('branch="True"','branch="true"').replaceAll('branch="False"','branch="false"'));
  assert.deepEqual(lower.files,parseCoverageReport(coverlet).files);
  const upper=parseCoverageReport(coverlet.replaceAll('branch="True"','branch="TRUE"'));
  assert.deepEqual(upper.files,lower.files);
  // Single quotes, spaces around the equals sign, a different attribute order and a self-closing empty class.
  const loose=`<coverage branches-valid='2'><packages><package><classes>
    <class name='Empty' filename='src/empty.py' line-rate='1' />
    <class line-rate='1' filename = 'src/a.py' name='A'><lines>
      <line condition-coverage='100% (2/2)' branch='True'  hits='1' number='4'/>
      <line  hits = '0'   number = '5' branch = 'False' />
    </lines></class></classes></package></packages></coverage>`;
  assert.deepEqual(parseCoverageReport(loose),{format:'cobertura',branchesValid:2,files:[
    {path:'src/empty.py',lines:{covered:0,total:0},branches:{covered:0,total:0}},
    {path:'src/a.py',lines:{covered:1,total:2},branches:{covered:2,total:2}}]});
  // A byte order mark does not hide the first record of an LCOV report.
  assert.deepEqual(parseCoverageReport('\uFEFF'+lcov([['src/a.js',[1],[1]]])).files,
    [{path:'src/a.js',lines:{covered:1,total:1},branches:{covered:1,total:1}}]);
});

test('the check names a report that declares branches but yields none instead of calling it no branch data (#73)',t=>{
  const repo=scratch(t,'hf-coverage-declared-');
  mkdirSync(join(repo,'coverage'));
  const unreadable=coverlet.replaceAll(/ branch="(True|False)"/g,' branch="maybe"');
  writeFileSync(join(repo,'coverage','cobertura.xml'),unreadable);
  const result=evaluateCoverage(repo,{report:'coverage/cobertura.xml',minBranches:40},[]);
  assert.match(result.failure??'',/declares 2 valid branches \(branches-valid\) but no branch lines could be read from it/);
  assert.doesNotMatch(result.failure??'',/has no branches data to compare/);
  writeFileSync(join(repo,'coverage','cobertura.xml'),coverlet);
  const read=evaluateCoverage(repo,{report:'coverage/cobertura.xml',minBranches:40},[]);
  assert.equal(read.failure,undefined);
  assert.equal(read.summary?.total.branches.percent,50);
  assert.equal(read.summary?.total.lines.percent,83.33);
  assert.equal(evaluateCoverage(repo,{report:'coverage/cobertura.xml',minBranches:60},[]).failure?.split('\n')[0],'branches coverage 50% is below the minimum 60%.');
});
