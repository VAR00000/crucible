import './require-harness.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {affectedCheckCli} from '../src/checks/affected-checks.ts';
import {leanCli} from '../src/checks/lean.ts';
import {checkKinds,parseProjectChecks,projectSettings,type Project} from '../src/project/project.ts';
import {features,projectRecommendations,tuning,type ProjectFacts} from '../src/project/recommendations.ts';

const check=(name:string,extra:object={})=>({name,kind:'test',executable:'npm',args:['run',name],...extra}) as Project['checks'][number];
const claude=(model:string)=>({backend:'claude',model});
const facts=(change:Partial<ProjectFacts>={}):ProjectFacts=>({config:{},checks:[check('test')],ciChecks:[],suggestions:[],files:['src/index.js'],tracker:'github',budgets:{},
  hostedDevelopers:false,invariants:false,indexed:true,decisions:false,models:{developer:claude('sonnet'),verifier:claude('opus')},...change});
const ids=(list:readonly {id:string}[])=>list.map(({id})=>id);

test('every setting and check kind is a feature to recommend or named as tuning, so a new one is never forgotten',()=>{
  const covered=features.flatMap(({covers})=>covers);
  assert.deepEqual([...projectSettings,...checkKinds].filter(key=>!covered.includes(key)&&!tuning.includes(key)),[],
    'add the new setting or check kind to a feature in src/project/recommendations.ts, or to tuning when nobody would look for it');
  assert.deepEqual(covered.filter(key=>tuning.includes(key)),[]);
  assert.equal(new Set(ids(features)).size,features.length);
});

test('every guide exists at its heading',()=>{
  for(const {id,guide} of features){
    const [file,anchor]=guide.split('#') as [string,string?],text=readFileSync(join(import.meta.dirname,'..','docs',file),'utf8');
    const headings=[...text.matchAll(/^#{1,6} +(.+)$/gm)].map(([,heading])=>heading!.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu,'').replaceAll(' ','-'));
    if(anchor)assert.ok(headings.includes(anchor),`${id}: ${guide}`);
  }
});

test('a project gets what it does not use, with a reason where its repository gives one',()=>{
  const {worth,possible,declined,used}=projectRecommendations(facts({files:['.github/workflows/ci.yml'],
    suggestions:[{kind:'coverage',tool:'c8',installed:true},{kind:'app evidence',tool:'capture script',installed:false}]}));
  assert.deepEqual(ids(worth),['invariants','budgets','coverage','end-to-end','app-evidence','exploring','hosted-ci']);
  assert.equal(worth.find(({id})=>id==='coverage')!.why,'c8 fits this project and is already there.');
  assert.ok(possible.some(({id})=>id==='mutation')&&possible.every(({why})=>why===undefined));
  assert.deepEqual(ids(used),['checks','tracker','codebase-memory']);
  assert.deepEqual(declined,[]);
});

test('coverage makes mutation testing worth a look, and what is set up is never offered',()=>{
  const covered=projectRecommendations(facts({checks:[check('test'),check('coverage',{coverage:{report:'lcov.info'}})]}));
  assert.ok(ids(covered.worth).includes('mutation'));
  const all=projectRecommendations(facts({
    config:{environments:[{tools:[{name:'playwright',kind:'mcp',access:'read'}]}],review:{firstPassVerifiers:2},deliveryBranches:['feature/*']},budgets:{goal:{usd:20}},hostedDevelopers:true,invariants:true,decisions:true,models:{developer:claude('sonnet'),verifier:{backend:'codex',model:'gpt-6.3-astra'}},
    installation:{superagent:true,ownSuperagent:true,owner:true,waking:true,schedules:true,council:true,reopen:'on',phone:true,tray:true},
    files:['REVIEW.md','docs/journeys.md'],ciChecks:[{}] as unknown as ProjectFacts['ciChecks'],
    checks:[check('lint'),check('type check'),check('e2e'),check('npm audit'),check('evals'),check('coverage',{coverage:{report:'x'}}),check('mutation',{mutation:{maxSurvivors:0}}),check('p',{property:true}),check('app evidence',{appEvidence:{when:'all',maxImages:1}}),check('proof',{args:[leanCli]})]}));
  assert.deepEqual([ids(all.worth),ids(all.possible),ids(all.declined)],[[],[],[]]);
  assert.equal(all.used.length,features.length);
});

test('a no is remembered, under the older keys and settings too, and a new project is not told to add checks',()=>{
  const {worth,possible,declined}=projectRecommendations(facts({checks:[],tracker:'none',
    config:{bootstrap:true,appEvidence:{when:'off'},tracker:{type:'none'},setup:{declined:['budgets','remoteWriters','architecture','mutation']}}}));
  assert.deepEqual(ids(declined),['invariants','budgets','mutation','app-evidence','tracker','hosted-developers']);
  assert.ok(![...worth,...possible].some(({id})=>id==='checks'||ids(declined).includes(id)));
});

test('common linters count as lint, whatever the check is called',()=>{
  const lints=(extra:object)=>ids(projectRecommendations(facts({checks:[check('style',extra)]})).used).includes('lint');
  for(const extra of [{executable:'go',args:['vet','./...']},{executable:'cargo',args:['clippy']},{executable:'dotnet',args:['format','--verify-no-changes']},{executable:'python',args:['-m','ruff','check','.']}])
    assert.ok(lints(extra),JSON.stringify(extra));
  assert.ok(!lints({executable:'npm',args:['test']}));
});

test('the page knows every feature in docs/FEATURES.md, so a new one is never forgotten',()=>{
  // Undefined: it works without anybody switching it on, or it is no choice of a project.
  const known:Record<string,string|undefined>={'Superagent':'superagent','Permissions':'owner-authority','Change of course':undefined,'One superagent or several':'own-superagent',
    'Events, waking and reminders':'waking','Guided setup':undefined,'Exploring your app':'exploring','Council':'council','Questions before work':undefined,'Tickets that fit together':undefined,
    'New projects':undefined,'Architecture invariants':'invariants','Issue trackers':'tracker','Separate worktrees':undefined,'Test-first development':undefined,'Independent review':'second-verifier',
    'Automatic repair':undefined,'Any mix of models':'mixed-models','Joint merges':undefined,'Security review':undefined,'No gaming the checks':undefined,'Your review guide':'review-guide',
    'Codebase Memory':'codebase-memory','Hosted Developers':'hosted-developers','Your own checks':'checks','Property tests':'property-tests','Lean 4 proofs':'lean','Hosted CI':'hosted-ci',
    'Real environments':'environments','Running-app check':'app-evidence','Final review':undefined,'Dashboard':undefined,'Needs you':undefined,'Project map':undefined,'Knowledge graph':undefined,
    'Recommendations':undefined,'Usage report':undefined,'Phone app and notifications':'phone','Agents in Herdr':'reopen','Project invariants':undefined,'Survives restarts':undefined,
    'Budgets and capacity':'budgets','Feature branch delivery':'feature-branches','Stable and canary releases':undefined,'Health check':undefined,'Standard Windows accounts':undefined};
  const listed=[...readFileSync(join(import.meta.dirname,'..','docs','FEATURES.md'),'utf8').matchAll(/^- \*\*\[([^\]]+)\]/gm)].map(([,name])=>name!);
  assert.deepEqual(listed.filter(name=>!(name in known)),[],'add the new feature to src/project/recommendations.ts when it is optional, and name it here');
  assert.deepEqual(Object.keys(known).filter(name=>!listed.includes(name)),[]);
  assert.deepEqual(Object.values(known).filter(id=>id&&!ids(features).includes(id)),[]);
});

test('what the installation uses is offered only when it could be read',()=>{
  const listed=(installation?:ProjectFacts['installation'])=>{const {worth,possible,declined,used}=projectRecommendations(facts({installation}));return {worth:ids(worth),possible:ids(possible),declined:ids(declined),used:ids(used)};};
  const parts=['superagent','own-superagent','owner-authority','phone','waking','schedules','reopen','council'];
  const unread=listed();
  assert.deepEqual(Object.values(unread).flat().filter(id=>parts.includes(id)),[]);
  const fresh=listed({superagent:false,ownSuperagent:false,owner:false,waking:false,schedules:false,council:false,reopen:undefined,phone:false});
  assert.ok(fresh.worth.includes('superagent'));
  assert.deepEqual(parts.filter(id=>fresh.possible.includes(id)),['owner-authority','phone','waking','schedules','reopen','council'],'a first superagent comes before a second');
  assert.ok(listed({superagent:true,reopen:'off'}).declined.includes('reopen'));
});

test('another provider is about who made the two models, not about the CLI',()=>{
  const mixed=(developer:{backend:string;model:string},verifier:{backend:string;model:string})=>ids(projectRecommendations(facts({models:{developer,verifier}})).used).includes('mixed-models');
  assert.ok(mixed({backend:'copilot',model:'claude-sonnet-5.6'},{backend:'copilot',model:'gpt-6.2-astra'}));
  assert.ok(!mixed({backend:'copilot',model:'claude-sonnet-5.6'},claude('opus')));
  for(const pair of [['grok-4-5','grok-4-7'],['mai-code-2','mai-code-2-flash'],['auto','gpt-6.2-sol']])assert.ok(!mixed({backend:'copilot',model:pair[0]!},{backend:'copilot',model:pair[1]!}),pair.join());
  assert.ok(!mixed({backend:'codex',model:'gpt-6.2-sol'},{backend:'copilot',model:'gpt-6.2-astra'}));
});

test('journeys without a browser tool are not exploring yet',()=>{
  const exploring=(environments:unknown)=>ids(projectRecommendations(facts({files:['docs/journeys.md'],config:{environments}})).used).includes('exploring');
  assert.ok(!exploring(undefined));
  assert.ok(!exploring([{tools:[{name:'az',kind:'cli',access:'read'}]}]));
  assert.ok(!exploring([{tools:[{name:'postgres',kind:'mcp',access:'read'}]}]));
  assert.ok(exploring([{tools:[{name:'playwright',kind:'mcp',access:'write'}]}]));
});

test('a tool counts only when the command runs it',()=>{
  const quality=['lint','type-check','end-to-end','audit','evals'];
  const used=(executable:string,...args:string[])=>ids(projectRecommendations(facts({files:['tsconfig.json'],checks:[check('build',{executable,args})]})).used).filter(id=>quality.includes(id));
  const affected=(...args:string[])=>[affectedCheckCli,JSON.stringify({components:[{paths:['src/'],executable:'npm',args}],sharedPaths:['eslint.config.js','test/e2e/']})];
  for(const [executable,...args] of [['npm','ci','--no-audit','--no-fund'],['next','build','--no-lint'],['node','--eval','1'],['node','--test','test/audit.test.js'],
    ['jest','--testPathIgnorePatterns','e2e'],['bash','-c','npm ci --no-audit && npm test'],['cmd','/c','npm ci --no-audit && npm test'],['pytest','-k','not e2e'],['pytest','--ignore','e2e'],['node',...affected('test')]] as [string,...string[]][])assert.deepEqual(used(executable,...args),[],args.join(' '));
  for(const [id,executable,...args] of [['lint','npx','--yes','eslint','.'],['lint','node','node_modules/eslint/bin/eslint.js','.'],['lint','./scripts/lint.sh'],['lint','npx','--ignore-scripts','eslint','.'],['lint','pnpm','dlx','@biomejs/biome','check','.'],['lint','npx','--yes','@biomejs/biome','ci','.'],
    ['lint','go','run','github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2','run'],['audit','go','run','golang.org/x/vuln/cmd/govulncheck@latest','./...'],['lint','sh','-c','npx eslint src/ && npm test'],['lint','python','-m','ruff','check','.'],['type-check','poetry','run','mypy','src'],
    ['lint','node',...affected('run','lint')],
    ['audit','npm','audit','--omit=dev'],['audit','dotnet','list','package','--vulnerable'],['type-check','npx','tsc','--noEmit'],['end-to-end','npx','playwright','test'],['evals','npm','run','eval']] as [string,string,...string[]][])
    assert.deepEqual(used(executable,...args),[id],[executable,...args].join(' '));
});

test('a small repository has no Codebase Memory to speak of, and an unread part is said',()=>{
  const {possible,used}=projectRecommendations(facts({indexed:false}));
  assert.ok(![...ids(possible),...ids(used)].includes('codebase-memory'));
  assert.equal(projectRecommendations(facts({installation:{unread:true}})).incomplete,true);
});

test('an environment check counts by the command it wraps, and an invariant’s ID says nothing about a tool',()=>{
  const {checks}=parseProjectChecks({environments:[{name:'preview',purpose:'Try it.',level:'read-only',tools:[],probe:{executable:'curl',args:['http://localhost']}}],
    checks:[{name:'AUDIT-001 property test',kind:'property',executable:'node',args:['--test','p.js']},{name:'smoke',kind:'test',environment:'preview',executable:'npx',args:['playwright','test']}]});
  const used=ids(projectRecommendations(facts({checks})).used);
  assert.ok(used.includes('end-to-end')&&!used.includes('audit'));
});

test('every kind of check is listed, with its state',()=>{
  const {checks}=projectRecommendations(facts({config:{setup:{declined:['mutation']}},checks:[check('test'),check('lint')],files:['main.go']}));
  assert.deepEqual(Object.fromEntries(checks.map(({id,state})=>[id,state])),{checks:'used',invariants:'worth',exploring:'possible',lint:'used','type-check':'other',coverage:'possible',mutation:'declined','property-tests':'possible',
    'end-to-end':'possible','app-evidence':'possible',audit:'possible',evals:'possible',lean:'possible','hosted-ci':'possible',environments:'possible'});
  // A tool with a name that says nothing may be a browser: then nobody claims that exploring is unused or does not apply.
  const told=projectRecommendations(facts({files:['docs/journeys.md','src/App.tsx'],config:{environments:[{tools:[{kind:'mcp',name:'ui'}]}]}})).checks;
  assert.equal(told.find(({id})=>id==='exploring')?.state,'unknown');
  const fresh=(declined:string[],list:ReturnType<typeof check>[])=>projectRecommendations(facts({checks:list,config:{bootstrap:true,setup:{declined}}})).checks[0]!.state;
  assert.deepEqual([fresh([],[]),fresh(['checks'],[]),fresh([],[check('test')])],['possible','declined','used']);
});
