import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {readSetupStatus} from '../src/install/setup-status.ts';
import {installSuperagent,removeSuperagent,replaceSuperagentSkill,refreshInstalledSuperagentSkills} from '../src/superagent/superagent-install.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import type {GoalResult,GoalState,OutcomeState} from '../src/dashboard/dashboard-model.ts';
import {superagentPermissions} from '../src/superagent/superagent-queue.ts';
import {remoteWriterKinds,watchKinds} from '../src/superagent/watch-events.ts';
import {goalStatus,outcomeStatus,PHASES} from '../tools/dashboard/view.js';
const limits={pickupMs:10_000,handlingMs:60_000,leaseMs:5_000,listeningMs:12_000};

const root=fileURLToPath(new URL('../',import.meta.url));
const names=['crucible','crucible-setup','crucible-intake','crucible-holds','crucible-operate','crucible-cloud','crucible-explore'];
const namesWithWatcher=['crucible-superagent',...names];

function assertAgentOwnedInstructions(directories:string[]){
  const pending=directories.flatMap(directory=>readdirSync(directory,{recursive:true,withFileTypes:true})
    .filter(entry=>entry.isFile()).map(entry=>join(entry.parentPath,entry.name)));
  const seen=new Set<string>();
  const action=String.raw`(?:run|execute|type|paste|edit|modify|update|commit|set|restore|use)`;
  const owner=String.raw`(?:the (?:owner|human|person|user)|them)`;
  const handoff=new RegExp([
    String.raw`\b(?:ask|tell|have|instruct) ${owner} (?:to )?${action}\b`,
    String.raw`\b${owner} (?:can|could|must|should|needs? to|has to|will) ${action}\b`,
    String.raw`\b${owner} (?:runs?|executes?|edits?|commits?|delegates?)\b`,
    String.raw`\byou (?:can|must|should|need to) ${action} \x60`,
    String.raw`\b(?:give|send|show) ${owner}[^.]*(?:\x60crucible |\bgrant command\b)`,
  ].join('|'),'gi');
  const findings:string[]=[];
  for(const file of pending){
    if(seen.has(file))continue;
    seen.add(file);
    const source=readFileSync(file,'utf8');
    for(const [match] of source.replace(/\s+/g,' ').matchAll(handoff))
      findings.push(`${relative(dirname(directories[0]!),file)}: ${match}`);
    for(const [,target] of source.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)){
      if(/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target!))continue;
      const linked=resolve(dirname(file),target!);
      if(statSync(linked).isFile())pending.push(linked);
    }
  }
  assert.deepEqual(findings,[]);
}

test('install and refresh ship the short skills and every router target',t=>{
  const home=mkdtempSync(join(tmpdir(),'hf-skill-family-')),state=join(home,'state');
  const env={USERPROFILE:home,LOCALAPPDATA:home},queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(home,{recursive:true,force:true});});
  const installed=installSuperagent(queue,state,root,{name:'listener',tool:'codex',...limits},env);
  const skills=dirname(installed.skill);
  const read=(name:string)=>readFileSync(join(skills,name,'SKILL.md'),'utf8');
  assert.ok(installed.skills);
  assert.deepEqual(installed.skills,namesWithWatcher.map(name=>join(skills,name)));
  assertAgentOwnedInstructions(installed.skills);
  for(const name of namesWithWatcher){
    const text=read(name);
    assert.match(text,new RegExp('^name: '+name+'$','m'));
    assert.ok(text.trimEnd().split(/\r?\n/).length<=60,name);
  }
  const router=read('crucible'),targets=[...router.matchAll(/\]\((\.\.\/[^)]+\/SKILL\.md)\)/g)].map(match=>match[1]!);
  assert.deepEqual([...new Set(targets)].sort(),names.slice(1).map(name=>'../'+name+'/SKILL.md').sort());
  for(const target of targets)assert.ok(existsSync(resolve(skills,'crucible',target)),target);
  assert.match(router,/read .*SKILL\.md.*before/i);
  assert.match(router,/\|[^\n]*hosted or cloud Developers[^\n]*\.\.\/crucible-cloud\/SKILL\.md/);
  const cloud=read('crucible-cloud');
  assert.match(cloud,/source repository/i);
  assert.match(cloud,/source revision[^\n]*run branch/i);
  assert.match(cloud,/outcome branch[^\n]*run branch/i);
  assert.match(cloud,/brief[^\n]*prompt/i);
  for(const command of [
    'crucible remote-run brief <request-id> --as <name>',
    'crucible remote-run started <request-id> --session <id> [--url <url>] --as <name>',
    'crucible remote-run finished <request-id> --commit <sha> --as <name>',
    'crucible remote-run failed <request-id> --reason <text> --as <name>',
  ])assert.ok(cloud.includes(command),command);

  const setup=read('crucible-setup');
  assert.match(setup,/## Walkthrough/);
  assert.deepEqual([...setup.matchAll(/^\d\. \*\*(.*?)\*\*/gm)].map(match=>match[1]),
    ['Repository','Checks','Architecture and invariants','Tracker','Models','Budgets','Superagent connection','Hosted Developers']);
  assert.match(setup,/run every command yourself/i);
  assert.match(setup,/stage approval covers the commit/i);
  assert.match(setup,/Crucible setup: <stage>/);
  assert.match(setup,/first request/i);
  assert.match(setup,/--dry-run --json/);
  assert.match(setup,/containsCode: false.*bootstrap/);
  assert.match(setup,/budgets\.recommendation/);
  assert.match(setup,/--grant start/);
  assert.match(setup,/unused.*offer to remove/);
  assert.match(setup,/only the state directory named by setup status/);
  assert.match(setup,/"Tickets stay local\." or "No spending cap\.", not "Tracker: declined"/);
  assert.match(read('crucible-intake'),/intake\.workflow/);
  assert.match(read('crucible-intake'),/always.*--as <identity>/i);
  // #865: after submitting, the agent reports and stops; Crucible messages the chat, `crucible status` is the one check.
  assert.match(read('crucible'),/After you submit a request[^.]*stop\. Crucible messages this chat[^.]*do not poll the intake, worker terminals, Herdr Core or Temporal/);
  assert.match(read('crucible'),/A question about now or about a request is the order to look\.\*\* Run `crucible status --as <name>`/);
  assert.match(read('crucible-intake'),/turn failed \(the reply starts with `The planning turn failed:` and the command exits non-zero\), retry the intake named by `Planning turn retained as intake <id>`/);
  assert.match(read('crucible-operate'),/never kill Crucible processes by hand/);
  assert.match(readFileSync(join(skills,'crucible-superagent','references','commands.md'),'utf8'),/crucible update --dry-run/);
  const defects=readFileSync(join(skills,'crucible-superagent','references','crucible-bugs.md'),'utf8');
  assert.ok(defects.includes('https://github.com/VAR00000/crucible/issues'));
  assert.match(defects,/owner explicitly asks[^.]*`gh issue create --repo VAR00000\/crucible`[^.]*neutral draft/i);

  const setupFile=join(skills,'crucible-setup','SKILL.md');
  writeFileSync(setupFile,'Custom setup');
  assert.throws(()=>installSuperagent(queue,state,root,{name:'second',tool:'codex',...limits},env),/--keep-skill/);
  const refreshed=replaceSuperagentSkill(root,'codex',env);
  assert.deepEqual(refreshed.skills,installed.skills);
  assert.equal(refreshed.backups.length,1);
  assert.equal(read('crucible-setup'),setup);
  removeSuperagent(queue,state,'listener',env);
  for(const name of namesWithWatcher)assert.equal(existsSync(join(skills,name)),false,name);
});

// #975: the explore skill ships to every backend with its router route, intake journeys and scheduled-reminder route.
test('every backend installs the explore skill and the router, intake and reminder routes to it',t=>{
  for(const tool of ['claude','codex','copilot'] as const){
    const home=mkdtempSync(join(tmpdir(),'hf-skill-explore-')),state=join(home,'state');
    const env={USERPROFILE:home,LOCALAPPDATA:home},queue=new WatchQueue(state,{autoOwnerWake:false});
    t.after(()=>{queue.close();rmSync(home,{recursive:true,force:true});});
    const installed=installSuperagent(queue,state,root,{name:'explorer',tool,...limits},env);
    const skills=dirname(installed.skill),read=(name:string)=>readFileSync(join(skills,name,'SKILL.md'),'utf8');
    const explore=read('crucible-explore');
    assert.match(explore,/docs\/journeys\.md/,tool);
    assert.match(explore,/crucible env check <profile> --as <name>/,tool);
    assert.match(explore,/Retry every suspected bug once from a fresh page\. Only a bug that happens again counts/,tool);
    assert.match(explore,/plan without starting/,tool);
    assert.match(explore,/`read-only`, browser tool `read`[^\n]*never submit/,tool);
    assert.match(explore,/`ask-first` \| nothing/,tool);
    assert.match(explore,/leave its hold for the owner and never start it yourself/,tool);
    assert.match(explore,/crucible schedule add explore-weekly --name <name>/,tool);
    assert.match(read('crucible'),/\|[^\n]*explore[^\n]*\.\.\/crucible-explore\/SKILL\.md/i,tool);
    assert.match(read('crucible-intake'),/docs\/journeys\.md/,tool);
    assert.match(readFileSync(join(skills,'crucible-superagent','references','watchers.md'),'utf8'),/`scheduled`[^\n]*crucible-explore/,tool);
  }
});

test('the installed intake skill resolves every route method from the skills path in setup status',async t=>{
  const home=mkdtempSync(join(tmpdir(),'hf-skill-methods-')),state=join(home,'state'),empty=join(home,'empty');
  const env={USERPROFILE:home,LOCALAPPDATA:home},queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(home,{recursive:true,force:true});});
  mkdirSync(empty);
  t.mock.method(process,'cwd',()=>empty);
  const installed=installSuperagent(queue,state,root,{name:'listener',tool:'claude',...limits},env);
  const intake=readFileSync(join(dirname(installed.skill),'crucible-intake','SKILL.md'),'utf8');
  const {skills}=await readSetupStatus(state,undefined,{localAppData:home});
  assert.ok(isAbsolute(skills));
  assert.match(intake,/setup status[^.]*`skills`/i);
  const templates=[...intake.matchAll(/`<skills>\/([^`]+)`/g)].map(match=>match[1]!);
  const method=templates.find(template=>template.includes('<route>'));
  assert.ok(method,'The intake skill names the route method path.');
  const routes=[...intake.matchAll(/^\|[^|\n]+\| ([a-z-]+(?:, then [a-z-]+)?)/gm)].flatMap(match=>match[1]!.split(', then '))
    .filter(route=>/^[a-z][a-z-]*$/.test(route));
  assert.ok(routes.includes('grilling')&&routes.includes('architecture'),routes.join(', '));
  for(const route of routes){
    const path:string|undefined=route==='architecture'?templates.find(template=>template.includes('/architecture/')):method.replace('<route>',route);
    assert.ok(path,route);
    assert.ok(statSync(join(skills,...path.split('/'))).isFile(),route);
  }
});

test('Claude installs the routing rules without replacing personal memory',t=>{
  const home=mkdtempSync(join(tmpdir(),'hf-claude-rules-')),state=join(home,'state');
  const env={USERPROFILE:home,LOCALAPPDATA:home,CLAUDE_CONFIG_DIR:home};
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(home,{recursive:true,force:true});});
  const memory=join(home,'CLAUDE.md');
  writeFileSync(memory,'Personal instructions\n');
  const installed=installSuperagent(queue,state,root,{name:'listener',tool:'claude',...limits},env);
  const rules=readFileSync(memory,'utf8');
  assert.match(rules,/^Personal instructions/m);
  assert.match(rules,/never edit product code or tests/i);
  assert.match(rules,/intake/i);
  const router=readFileSync(join(dirname(installed.skill),'crucible','SKILL.md'),'utf8');
  const setup=readFileSync(join(dirname(installed.skill),'crucible-setup','SKILL.md'),'utf8');
  for(const skill of [router,setup]){
    const description=skill.split('\n').find(line=>line.startsWith('description:'))!;
    for(const trigger of ['start a new project','build me','add … to …','fix …'])assert.ok(description.includes(trigger),trigger);
  }
  // What waits comes first, before the rule on code and tests (portal fault 207).
  assert.match(router,/# Crucible\s+\*\*Match the owner's words first, before anything else\.\*\*[^\n]*It only lists: it answers, claims and changes no request\.[^\n]*\s+The superagent never edits product code or tests/);
  assert.match(router,/no command lines, flags or JSON keys/i);
  // The chat's own name is a label, never the identity, and connect finds the chat without it (#1043).
  assert.match(router,/Your identity is the superagent that Crucible connected to this chat, never the chat's own name\. `crucible superagent list` opens with "This chat is superagent …"/);
  assert.match(router,/never install, connect or switch to an identity because it matches the chat's name/);
  for(const skill of [router,setup])assert.doesNotMatch(skill,/superagent connect --session/);
  assert.match(setup,/readyWithDefaults/);
  assert.match(setup,/setup checks add/);
  assert.match(setup,/checks\.suggestions[\s\S]*setup coverage[\s\S]*installed: false[\s\S]*intake/);
  removeSuperagent(queue,state,'listener',env);
  assert.equal(readFileSync(memory,'utf8'),'Personal instructions\n');
});

test('Codex and Copilot get the same standing instructions as Claude Code, and an old Claude block is refreshed (#780)',t=>{
  const home=mkdtempSync(join(tmpdir(),'hf-cli-rules-')),state=join(home,'state');
  const env={USERPROFILE:home,LOCALAPPDATA:home,CODEX_HOME:join(home,'codex'),COPILOT_HOME:join(home,'copilot'),CLAUDE_CONFIG_DIR:join(home,'claude')};
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(home,{recursive:true,force:true});});
  const files={codex:join(home,'codex','AGENTS.md'),copilot:join(home,'copilot','copilot-instructions.md'),claude:join(home,'claude','CLAUDE.md')};
  mkdirSync(join(home,'copilot'),{recursive:true});
  writeFileSync(files.copilot,'Personal Copilot instructions\n');
  mkdirSync(join(home,'claude'),{recursive:true});
  const legacy='Mine\n\n<!-- Crucible superagent -->\nLoad the crucible router for project requests. Never edit product code or tests in a project repository. '+
    'Route changes through Crucible intake. Apply only approved setup changes to crucible.json, ARCHITECTURE.md and ADRs.\n<!-- End Crucible superagent -->\n';
  writeFileSync(files.claude,legacy);
  for(const tool of ['codex','copilot','claude'] as const){
    installSuperagent(queue,state,root,{name:tool+'-agent',tool,...limits},env);
    const rules=readFileSync(files[tool],'utf8');
    assert.match(rules,/never edit product code or tests/i,tool);
    assert.match(rules,/opening its pull request are not product changes: when the owner asks for that, do it yourself\. A request recorded in Crucible is the owner's order too/,tool);
    // Crucible's own workers on that CLI read the same file, so the block steps aside for them.
    assert.match(rules,/a session Crucible launched with a role or task assignment ignores them/,tool);
    assert.equal(rules.split('<!-- Crucible superagent -->').length,2,tool);
    // What waits for the owner comes first: "(a) Update the expected value" was taken as an order to edit (portal fault 207).
    assert.match(rules,/<!-- Crucible superagent -->\nWhen the owner writes[^\n]*first look at what waits for them[^\n]*`crucible superagent resume --as <name>`\. It only lists: it answers, claims and changes no request\./,tool);
    // Portal faults 95 and 411: a question is the order to look, never an occasion to offer it.
    assert.match(rules,/their question is the order to look: run `crucible status --as <name>`[^\n]*Never offer to look/,tool);
  }
  assert.match(readFileSync(files.copilot,'utf8'),/^Personal Copilot instructions/);
  assert.match(readFileSync(files.claude,'utf8'),/^Mine\n/);
  // An update refreshes the block of an earlier release in place, for each tool, and gives a file without one none.
  const current=readFileSync(files.codex,'utf8'),in154=current.replace(/ Pushing a delivered branch[^\n]*?do what it asks\./,''),before=in154.replace(/When the owner asks[^\n]*\n/,''),earlier=before.replace(/When the owner writes[^\n]*\n/,'');
  for(const old of [in154,before,earlier]){
    assert.notEqual(old,current);
    for(const file of Object.values(files))writeFileSync(file,readFileSync(file,'utf8').replace(current,()=>old));
    refreshInstalledSuperagentSkills(root,env,()=>undefined);
    for(const file of Object.values(files))assert.ok(readFileSync(file,'utf8').endsWith(current),file);
  }
  writeFileSync(files.codex,'Only mine\n');
  refreshInstalledSuperagentSkills(root,env,()=>undefined);
  assert.equal(readFileSync(files.codex,'utf8'),'Only mine\n');
  writeFileSync(files.codex,earlier);
  for(const tool of ['codex','copilot','claude'] as const)removeSuperagent(queue,state,tool+'-agent',env);
  assert.equal(existsSync(files.codex),false);
  assert.equal(readFileSync(files.copilot,'utf8'),'Personal Copilot instructions\n');
  assert.equal(readFileSync(files.claude,'utf8'),'Mine');
});

test('reinstalling the same scoped identity refreshes the skill and preserves its credential',t=>{
  const home=mkdtempSync(join(tmpdir(),'hf-skill-refresh-')),state=join(home,'state');
  const env={USERPROFILE:home,LOCALAPPDATA:home},queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(home,{recursive:true,force:true});});
  const input={name:'superagent',tool:'codex' as const,project:'sample',...limits};
  const first=installSuperagent(queue,state,root,input,env);
  const token=readFileSync(first.tokenFile,'utf8');
  queue.connectSuperagentChat({name:input.name},'fixture-chat');
  const refreshed=installSuperagent(queue,state,root,input,env);
  assert.equal(refreshed.tokenFile,first.tokenFile);
  assert.equal(readFileSync(refreshed.tokenFile,'utf8'),token);
  assert.equal(queue.superagents.registrations()[0]?.chat?.session,'fixture-chat');
  assert.throws(()=>installSuperagent(queue,state,root,{...input,project:'other'},env),/different tool or scope/);
});

test('intake routes keep glossary terms, give a refactor brief, link sources and never park approved work (#768)',()=>{
  const intake=readFileSync(join(root,'skills','superagent','crucible-intake','SKILL.md'),'utf8');
  const row=(route:string)=>intake.split(/\r?\n/).find(line=>line.startsWith('|')&&line.includes('| '+route))??'';
  assert.match(row('grill-with-docs'),/glossary|CONTEXT\.md/);
  assert.match(row('grill-with-docs'),/ADR/);
  assert.match(intake,/When both grilling rows fit, take grill-with-docs/);
  assert.match(row('improve-codebase-architecture'),/structure/i);
  assert.match(intake,/refactor brief[^.]*behaviour to preserve/);
  assert.match(intake,/link[^.]*primary source/i);
  assert.match(intake,/Submit approved independent work in the same turn/);
  assert.match(intake,/needs code that a running goal has not landed, record it in Crucible now[^.]*without starting[^.]*delegate the settled draft/);
  assert.match(intake,/Never keep approved work only in the chat/);
});

// #868: the superagent explains every dashboard and status word from its glossary instead of investigating.
test('the glossary defines every dashboard status, goal result, status value, event kind and superagent permission',()=>{
  const glossary=readFileSync(join(root,'skills','superagent','crucible-superagent','references','glossary.md'),'utf8');
  assert.match(readFileSync(join(root,'skills','superagent','crucible','SKILL.md'),'utf8'),
    /\[glossary\]\(\.\.\/crucible-superagent\/references\/glossary\.md\); don't investigate to answer a terminology question/);
  const section=(heading:string)=>{
    const start=glossary.indexOf('\n## '+heading+'\n');
    assert.ok(start>=0,heading);
    const end=glossary.indexOf('\n## ',start+1);
    return glossary.slice(start,end<0?undefined:end);
  };
  const tableRows=(text:string)=>[...text.matchAll(/^\| (.+?) \| (.+?) \|/gm)].slice(2).map(([,first,second]):[string,string]=>[first!,second!]);
  const rows=tableRows(section('Dashboard status words'));
  const labels=new Set(rows.flatMap(([label])=>label.split(' / ')));
  // Typed maps: a new GoalState, OutcomeState or GoalResult fails to compile until it is listed here and defined.
  const goalStates={planning:0,question:0,running:0,waiting:0,blocked:0,delivered:0,finished:0,stopped:0,unknown:0} satisfies Record<GoalState,0>;
  const outcomeStates={running:0,waiting:0,queued:0,held:0,blocked:0,delivered:0,stopped:0} satisfies Record<OutcomeState,0>;
  const results={delivered:0,completed:0,superseded:0,blocked:0,cancelled:0,terminated:0,failed:0,'timed-out':0} satisfies Record<GoalResult,0>;
  const known=new Set([...Object.keys(goalStates),...Object.keys(outcomeStates)]);
  const states=new Set<string>();
  for(const [label,cell] of rows)for(const state of cell.startsWith('(')?[]:cell.split(/, (?!.*\))/).map(value=>value.replace(/, \(.*$/,''))){
    assert.ok(known.has(state),label+': unknown state '+state);
    states.add(state);
  }
  for(const state of known)assert.ok(states.has(state),'state '+state);
  const shown=new Set<string>();
  // Every state and step the dashboard can hand the view, also ones its types don't name yet.
  const goalLabel=goalStatus as (item:object,card?:object)=>{label:string},outcomeLabel=outcomeStatus as (item:object)=>{label:string};
  for(const state of Object.keys(goalStates))shown.add(goalLabel({state,step:''}).label);
  for(const state of Object.keys(outcomeStates))shown.add(outcomeLabel({key:'t',state,step:''}).label);
  for(const [phase,{word}] of Object.entries(PHASES)){
    shown.add(word);
    shown.add(outcomeLabel({key:'t',state:'running',phase,step:''}).label);
  }
  for(const [item,card] of [
    [{state:'stopped',step:'Cancelled'}],[{state:'delivered',step:'Superseded'}],[{state:'stopped',step:'Report ready'}],
    [{state:'delivered',step:'Delivered (not verified)'}],[{state:'delivered',step:'Delivered (landed by hand)'}],
    [{state:'waiting',step:'Waiting for provider limit'}],[{state:'waiting',step:'Paused',paused:true}],[{state:'question',step:'',draft:true}],
    [{state:'question',step:'',actions:['start']}],[{state:'running',step:'',needsYou:true}],[{state:'waiting',step:'',asks:{}}],
    [{state:'queued',step:'',inProgressElsewhere:true}],[{state:'blocked',step:'Crucible fault',fault:true}],
    [{state:'running',step:'Reviewing ruling'}],[{state:'running',step:'Orchestrator triage'}],
    [{state:'waiting',step:''},{attention:true,answered:true,content:{kind:'question'}}],
    [{state:'waiting',step:''},{attention:true,content:{kind:'question'}}],
  ] as [object,object?][])shown.add(goalLabel(item,card).label);
  // Every literal a status appearance ({label,icon}) or a queue chip can show, ternary branches included, so a new
  // label in the view fails here even without a variant above. Literals that are compared against are not labels.
  const view=readFileSync(join(root,'tools','dashboard','view.js'),'utf8');
  const expressions=[...view.matchAll(/\{label:(.+?),icon:/g),...view.matchAll(/chip:[^{}]*\{[^}]*?label:(.+?),tone:/g)].map(match=>match[1]!);
  const literals=expressions.flatMap(expression=>[...expression.matchAll(/(===|\()?'([^']+)'/g)].filter(([,compared])=>!compared).map(([,,text])=>text!));
  // A word can also come from a table, such as RUN_ENDS[item.result]: every word of that table (or of the field read from it).
  const tabled=expressions.flatMap(expression=>[...expression.matchAll(/\b([A-Z][A-Z_]+)\[[^\]]*\](?:\.(\w+))?/g)]).flatMap(([,name,field])=>{
    const table=view.match(new RegExp('const '+name+' = \\{([\\s\\S]*?)\\};'));
    assert.ok(table,'table '+name);
    const words=[...table[1]!.matchAll(new RegExp((field??'')+":'([^']+)'",'g'))].map(match=>match[1]!);
    assert.ok(words.length,'words in table '+name);
    return words;
  });
  assert.ok(tabled.includes('Timed out'),'table words found: '+tabled.join(', '));
  literals.push(...tabled);
  assert.ok(literals.length>=25,'view labels found: '+literals.length);
  for(const label of literals)shown.add(label);
  for(const label of shown)assert.ok(labels.has(label),'label '+label);
  const firstColumn=(heading:string)=>new Set(tableRows(section(heading)).flatMap(([first])=>[...first.matchAll(/`([^`]+)`/g)].map(match=>match[1]!)));
  const events=firstColumn('Event kinds'),permissions=firstColumn('Superagent permissions');
  for(const kind of [...watchKinds,...remoteWriterKinds])assert.ok(events.has(kind),'event '+kind);
  for(const permission of superagentPermissions)assert.ok(permissions.has(permission),'permission '+permission);
  const status=section('Goal results and `crucible status`');
  // Temporal's execution statuses plus every status Crucible reports itself when there is no readable run.
  const reported=readFileSync(join(root,'src','work','temporal-assignment-status.ts'),'utf8');
  const statuses=[...reported.matchAll(/status: ?'([A-Z_]+)' as const/g)].map(match=>match[1]!);
  assert.ok(statuses.includes('START_NOT_ISSUED')&&statuses.includes('HISTORY_UNAVAILABLE'),statuses.join(', '));
  for(const word of [...Object.keys(results),'RUNNING','COMPLETED','CANCELLED','TERMINATED','FAILED','TIMED_OUT',...statuses])assert.ok(status.includes('`'+word+'`'),word);
  assert.match(status,/already delivered stay closed[^\n]*comment saying Crucible cancelled it and stays open/);
});

// Public #77: an owner round reaches the owner in full and comes back as the owner's own decisions, one answer.
test('the holds and intake skills give an owner round to the owner in full and answer it only with their decisions',()=>{
  const read=(name:string)=>readFileSync(join(root,'skills/superagent',name,'SKILL.md'),'utf8');
  const holds=read('crucible-holds'),intake=read('crucible-intake');
  assert.match(holds,/^## Owner rounds$/m);
  assert.match(holds,/grilling, grill-with-docs, to-questionnaire or wayfinder/);
  assert.match(holds,/every question to the owner first and in full[^\n]*context, options, recommendation/);
  assert.match(holds,/Never condense the round/);
  assert.match(holds,/Owner authority does not let you answer a round alone/);
  assert.match(holds,/"ownerDecisions":\[\{"question":1,"decision":"<the owner's own words>"\}/);
  assert.match(intake,/round is the owner's: put every question to them in full in the chat, never condensed[^\n]*one answer[^\n]*crucible-holds\/SKILL\.md#owner-rounds/);
  // #77 review: no defer in place of the owner, the brief's numbers rule, and every way around the round is refused.
  assert.match(holds,/Never `superagent defer` or release the round instead of asking the owner/);
  assert.match(holds,/do not match the questions the round shows, number the decisions as the brief lists them and tell the owner/);
  assert.match(holds,/refuses[^\n]*`crucible intake <project\.json> <message\.txt> <intake-id>` and a fresh `crucible intake \.\.\. --as`/);
  assert.match(holds,/is Ask the Orchestrator, except while an \[owner round\]\(#owner-rounds\) is open/);
  // The parity rule names its one exception wherever it is stated.
  const exception=/owner round[^\n]*owner's own decision[^\n]*(?:relay|relays)[^\n]*never make|owner round[^\n]*owner's own decision[^\n]*relay those decisions, not decide them/;
  for(const file of ['docs/invariants/global.md','docs/REFERENCE.md'])assert.match(readFileSync(join(root,file),'utf8'),exception,file);
  assert.match(readFileSync(join(root,'skills/superagent/crucible-superagent/references/watchers.md'),'utf8'),/`Audience: owner`[^\n]*crucible-holds\/SKILL\.md#owner-rounds/);
});
