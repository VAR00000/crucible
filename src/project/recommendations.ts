import {affectedCheckCli,parseAffectedCheck} from '../checks/affected-checks.ts';
import {followScripts} from '../checks/check-scripts.ts';
import {environmentCheckCli,type EnvironmentCheckSpec} from '../checks/environments.ts';
import {leanCli} from '../checks/lean.ts';
import type {QualitySuggestion} from '../checks/quality-suggestions.ts';
import type {Project} from './project.ts';

/**
 * What Crucible can do that a project does not use, for the Recommendations page and `crucible setup status`. Read-only: the owner
 * switches a feature on through the superagent, so each entry holds the sentence to send.
 */
export interface ProjectFacts {
  /** The settings of crucible.json as written. */
  config:{appEvidence?:unknown;environments?:unknown;review?:unknown;deliveryBranches?:unknown;reviewers?:unknown;tracker?:unknown;codebaseMemory?:unknown;bootstrap?:unknown;setup?:{declined?:unknown}}|undefined;
  checks:Project['checks'];
  ciChecks:NonNullable<Project['ciChecks']>;
  suggestions:readonly QualitySuggestion[];
  /** Tracked and new files, relative to the repository. */
  files:readonly string[];
  /** Text of one of them, to see which tools a script runs. */
  read?:(file:string)=>string|undefined;
  tracker:string;
  /** Limits in force, the global defaults included. */
  budgets:{goal?:unknown;projectDay?:unknown;machineDay?:unknown};
  hostedDevelopers:boolean;
  invariants:boolean;
  /** The repository has enough files for a Codebase Memory index. */
  indexed:boolean;
  /** Decision records in docs/adr. */
  decisions:boolean;
  /** What the Developer and the Verifier run on. */
  models:Partial<Record<'developer'|'verifier',{backend:string;model:string}>>;
  /** Superagents and the phone belong to the installation. A part that could not be read is left out, and the page with it. */
  installation?:Partial<Installation>;
}
export interface Installation {
  /** A superagent gets this project's questions. */
  superagent:boolean;
  /** One listens to this project only. */
  ownSuperagent:boolean;
  /** One may act as the owner here. */
  owner:boolean;
  /** For a superagent that listens to this project, as with the schedules. */
  waking:boolean;
  schedules:boolean;
  council:boolean;
  /** Undefined until the owner chose. */
  reopen:'on'|'off'|undefined;
  /** A device gets notifications, and the dashboard has an address that a phone can open. */
  phone:boolean;
  /** Windows only. */
  tray:boolean;
  /** Something could not be read. */
  unread:true;
}
type CheckGroup='code'|'app'|'ai';
interface Feature {
  id:string;
  name:string;
  /** What the owner gets. */
  gives:string;
  /** For a kind of check: its group in the list of all checks, and what it does, as a sentence that starts with the doing. */
  check?:readonly [group:CheckGroup,does:string];
  /** What it costs or needs first. */
  needs:string;
  /** The sentence for the superagent. */
  ask:string;
  /** The guide in docs/, with its heading. */
  guide:string;
  /** The version that brought it, for features younger than most installations. */
  since?:string;
  /** It is set up once for the whole installation. */
  everywhere?:true;
  /** Undefined when nobody can tell, or when it can't apply: then the page leaves it out. */
  used:(facts:ProjectFacts)=>boolean|undefined;
  /** Why this project in particular would gain from it, or undefined when nothing in the repository says so. */
  fits?:(facts:ProjectFacts)=>string|undefined;
  /** A setting that already says no. */
  declined?:(facts:ProjectFacts)=>boolean;
  /** What was not found, when the project has nothing that this could look at. The page shows these words. */
  missing?:(facts:ProjectFacts)=>string|undefined;
  /** Settings of crucible.json and kinds of check that this feature is about, so that a new one is never forgotten here. */
  covers:readonly string[];
}

const suggested=(facts:ProjectFacts,kind:QualitySuggestion['kind'])=>facts.suggestions.some(item=>item.kind===kind);
const hasFile=(facts:ProjectFacts,pattern:RegExp)=>facts.files.some(file=>pattern.test(file));
const linter=/\b(?:lint|eslint|biome|oxlint|clippy|golangci-lint|ruff|flake8|pylint|checkstyle|rubocop)\b|\bgo\b.{0,80}\bvet\b|\bdotnet\b.{0,80}\bformat\b/i;
const interfaceFound='This project has a user interface.';
const base=(path:string)=>path.replace(/^.*[\\/]/,'');
/** The option before a value that is code, or that says what not to run. */
const valueToSkip=/^--?(?:eval|e|print|p|k|g|grep|(?:ignore|exclude|skip|deselect)(?:-(?:pattern|path|dir|file|glob)s?)?|\w*ignore\w*patterns?)$/i;
const starters=/^(?:npx|bunx|uvx|pnpx)(?:\.cmd|\.exe)?$/i,startWords=['dlx','exec','run','x'];
/** What names a tool without running it: an install, a list or a report. */
const installs=/^(?:\S+ ){1,3}(?:install|show-report|show-trace|codegen)\b|^(?:npm|pnpm|yarn|bun|uv|poetry|pdm|cargo|gem|composer|dotnet)(?:\.cmd|\.exe)? (?:add|i|remove|uninstall|ls|list(?! package)|view|info|why|explain|outdated)\b/i;
const interpreter=/^(?:node|deno|bun|python[\d.]*|py|ruby|php|perl|tsx|ts-node|(?:ba|z|da)?sh|cmd|pwsh|powershell)(?:\.exe)?$/i;
/** The program and subcommands of a command: no options, no paths of tests, nothing that is skipped or given as code. */
function commandWords({executable,args}:{executable:string;args:readonly string[]}):string{
  if(args.some(arg=>/^--(?:version|help)$/.test(arg)))return '';
  const words=[base(executable)];
  // After npx, pnpm dlx or go run comes a program, which may have a scope or a host in its name.
  let starts=starters.test(words[0]!);
  args.forEach((arg,index)=>{
    if(arg==='--vulnerable')words.push(arg);
    if(/^-/.test(arg)||/^not\s/.test(arg)||index>0&&valueToSkip.test(args[index-1]!))return;
    if(starts){words.push(arg);starts=false;return;}
    starts=startWords.includes(arg)&&(arg!=='run'||/^(?:go|pipx|uv|poetry|pdm|deno)(?:\.exe)?$/i.test(words[0]!));
    // Another path counts only for the script that the command starts, such as scripts/lint.sh or node_modules/eslint/bin/eslint.js.
    const file=base(arg);
    if((file!==arg||/\.[a-z]\w*$/i.test(file))&&(words.length>1||!interpreter.test(words[0]!)&&file===arg)||/\.(?:test|spec)\./i.test(file))return;
    words.push(file);
  });
  const text=words.join(' ');
  // Installing a tool does not run it.
  return installs.test(text)?'':text;
}
function checkCommands({executable,args}:Project['checks'][number]){
  if(args[0]===environmentCheckCli)return [(JSON.parse(args[1]!) as EnvironmentCheckSpec).command];
  if(args[0]!==affectedCheckCli)return [{executable,args}];
  const {components,default:fallback=[]}=parseAffectedCheck(JSON.parse(args[1]!));
  return [...components,...fallback];
}
type Texts={runs:string[];names:string[];incomplete:boolean};
const followed=new WeakMap<ProjectFacts,Texts>();
function checkTexts(facts:ProjectFacts){
  let texts=followed.get(facts);
  if(!texts){
    // An invariant's ID in front of a check's name, such as AUDIT-001, says nothing about the tool.
    const said=facts.checks.map(({name})=>name.replace(/^[A-Z][A-Z\d]*-\d+\b/,''));
    const {commands,texts:names,incomplete}=followScripts(facts.checks.flatMap(checkCommands),{files:facts.files,read:facts.read??(()=>undefined)});
    texts={runs:[...said,...commands.map(commandWords)],names,incomplete};
    followed.set(facts,texts);
  }
  return texts;
}
/** Whether a check runs such a tool, also inside a script. Undefined when nobody can tell: a program that a check starts names it, or could not be read. */
function runs(facts:ProjectFacts,pattern:RegExp){
  const {runs,names,incomplete}=checkTexts(facts);
  return runs.some(text=>pattern.test(text))||(incomplete||names.some(text=>pattern.test(text))?undefined:false);
}
/** Whether to offer a linter: not when a check runs one, or may. */
export const lintMissing=(facts:Pick<ProjectFacts,'checks'|'files'|'read'>)=>runs(facts as ProjectFacts,linter)===false;
const hasInterface=(facts:ProjectFacts)=>suggested(facts,'app evidence')||facts.checks.some(check=>check.appEvidence);
const typed=/(?:^|\/)tsconfig[^/]*\.json$|\.(?:pyi?|ipynb|[cm]?ts|tsx)$/i;
/** Copilot offers models of several providers, so the CLI alone does not tell who made the model. */
export const modelMaker=({backend,model}:{backend:string;model:string})=>/claude|opus|sonnet|haiku|fable/i.test(model)?'anthropic':
  /gemini/i.test(model)?'google':/^(?:gpt|o\d|codex)/i.test(model)?'openai':/^grok/i.test(model)?'xai':/^mai-/i.test(model)?'microsoft':/^kimi/i.test(model)?'moonshot':
  backend==='claude'?'anthropic':backend==='codex'?'openai':undefined;
/** Undefined for an MCP server whose name does not say what it does. */
const browserTool=(environments:unknown)=>{
  const tools=(Array.isArray(environments)?environments:[]).flatMap(({tools})=>Array.isArray(tools)?tools as {name?:unknown;kind?:unknown}[]:[]).filter(({kind})=>kind==='mcp');
  return tools.some(({name})=>/playwright|browser|chrome|puppeteer|selenium/i.test(String(name)))||(tools.length?undefined:false);
};

/** Setup stages that ask about the same thing under an older name. */
export const declineAliases:Readonly<Record<string,string>>={invariants:'architecture','hosted-developers':'remoteWriters',superagent:'chat','owner-authority':'owner'};

/** Whether the owner turned a feature down, under its own ID or the stage's. */
export const declinedFeature=(declined:unknown,id:string)=>Array.isArray(declined)&&(declined.includes(id)||id in declineAliases&&declined.includes(declineAliases[id]));

/** In the order they are worth it for most projects. */
export const features:readonly Feature[]=[
  {id:'checks',name:'Tests before delivery',check:['code','Runs your tests on every change and delivers nothing that fails them.'],gives:'Runs your tests on every change and delivers nothing that fails them.',
    needs:'A command that runs your tests.',ask:'Set up the checks for this project.',guide:'CHECKS.md',covers:['checks','test'],
    used:({checks,ciChecks})=>checks.length+ciChecks.length>0,fits:()=>'This project has no check yet, so only the Verifier reviews the work.'},
  {id:'invariants',name:'Architecture invariants',check:['code','Has the Verifier compare every change with the rules that your code must always follow.'],gives:'Has the Verifier compare every change with the rules that your code must always follow, one by one.',
    needs:'You approve each invariant before it counts.',ask:'Propose the first invariants for this project.',guide:'WRITING-INVARIANTS.md',covers:['architecture'],
    used:({invariants})=>invariants,fits:()=>'This project has no invariants yet.'},
  {id:'budgets',name:'Spending limits',gives:'Pauses the work when a request or a day has used as much as you allow, until you raise the limit.',
    needs:'Two numbers, in dollars or tokens. Dollars are an estimate.',ask:'Recommend spending limits for this project.',
    guide:'SETTINGS.md#set-a-spending-limit-and-see-that-it-works',covers:['costBudgets'],
    used:({budgets})=>!!(budgets.goal||budgets.projectDay||budgets.machineDay),fits:()=>'This project has no spending limit yet.'},
  {id:'lint',name:'Lint',check:['code','Reads the code to find common mistakes and uneven style.'],gives:'Finds common mistakes and uneven style in seconds, before the Verifier looks.',
    needs:'The first run can report old findings that have to be fixed or allowed.',ask:'Set up lint as a check for this project.',guide:'CHECKS.md#2-add-tests-and-lint',covers:[],
    used:facts=>runs(facts,linter),
    fits:facts=>{const tool=facts.suggestions.find(item=>item.kind==='lint');return tool&&`${tool.tool} fits this project${tool.installed?' and is already there':''}.`;}},
  {id:'coverage',name:'Test coverage',check:['code','Measures how much of your code the tests run, and can stop a change that lowers it.'],gives:'Measures how much of your code the tests run, and can stop a change that lowers it.',
    needs:'A coverage report from your test tool. The tests take a little longer.',ask:'Set up coverage with a baseline for this project.',guide:'CHECKS.md#3-add-coverage',covers:['coverage'],
    used:({checks})=>checks.some(check=>check.coverage),
    fits:facts=>{const tool=facts.suggestions.find(item=>item.kind==='coverage');return tool&&`${tool.tool} fits this project${tool.installed?' and is already there':''}.`;}},
  {id:'type-check',name:'Type check',check:['code','Makes sure that a value has the right type, such as a number where a number belongs.'],gives:'Finds values of the wrong type before the tests run.',
    needs:'Types in the code. The first run can report old findings.',ask:'Set up a type check for this project.',guide:'CHECKS.md#2-add-tests-and-lint',covers:[],
    used:facts=>runs(facts,/\b(?:tsc|vue-tsc|mypy|pyright|typecheck|type-check|type check)\b/i),missing:facts=>hasFile(facts,typed)?undefined:'No TypeScript or Python found',
    fits:facts=>hasFile(facts,/(?:^|\/)tsconfig[^/]*\.json$/)?'This project has a TypeScript configuration.':undefined},
  {id:'end-to-end',name:'End-to-end tests',check:['app','Uses the app like a real person, for example to sign in, and stops the change if a step fails.'],gives:'Tests the whole app the way a person uses it, for example to sign in and place an order.',
    needs:'A script that starts the app, and more time for each change.',ask:'Add an end-to-end test for our most important user flow.',guide:'CHECKS.md#beyond-the-basics',covers:[],
    used:facts=>runs(facts,/\b(?:e2e|end[ -]to[ -]end|playwright|cypress|selenium|journeys?)\b/i),fits:facts=>hasInterface(facts)?interfaceFound:undefined},
  {id:'audit',name:'Dependency and secret scan',check:['code','Runs a scanner that finds packages with known security holes, or passwords in the code.'],gives:'Stops a change that adds a package with a known security hole, or a password in the code.',
    needs:'A scanner such as npm audit, pip-audit or gitleaks. Most need the network.',ask:'Set up a dependency audit and a secret scan for this project.',guide:'CHECKS.md#beyond-the-basics',covers:[],
    used:facts=>runs(facts,/\b(?:audit|gitleaks|trufflehog|osv-scanner|govulncheck|trivy|snyk|secretlint)\b|--vulnerable\b/i),
    fits:facts=>hasFile(facts,/(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|poetry\.lock|uv\.lock|requirements[^/]*\.txt|go\.sum|Cargo\.lock|packages\.lock\.json)$/)?'This project uses packages from others.':undefined},
  {id:'evals',name:'Tests of your app’s AI features (evals)',check:['ai','Gives your app’s model fixed questions and stops the change if too few answers are good.'],gives:'Gives the model in your app fixed questions, and stops a change if too few answers are good.',
    needs:'An app that uses a model, a set of examples with the right answers, and paid model calls on each run.',ask:'Set up tests for the AI features of this app.',guide:'SETTINGS.md#quality-gates-tests-lint-coverage-and-mutation',covers:[],
    used:facts=>runs(facts,/\bevals?\b/i)},
  {id:'mutation',name:'Mutation testing',check:['code','Plants small bugs in the changed code to see whether your tests notice.'],gives:'Plants small bugs in the code that a ticket changed. If your tests miss one, the ticket goes back.',
    needs:'Patience, because it is slow. Use it for core logic such as money or permissions. A ticket sets it up. Tried for JavaScript, TypeScript, C#, Python and Rust; another language needs its own tool.',
    ask:'Set up mutation testing for our core logic.',guide:'CHECKS.md#beyond-the-basics',covers:['mutation'],
    used:({checks})=>checks.some(check=>check.mutation),
    fits:({checks})=>checks.some(check=>check.coverage)?'You measure coverage. This shows whether the covering tests would notice a bug.':undefined},
  {id:'property-tests',name:'Property tests',check:['code','Tries hundreds of random inputs to find one that breaks a rule of yours.'],since:'1.7.0',gives:'Tries hundreds of random inputs against one of your rules, instead of a few examples.',
    needs:'A rule with many possible inputs, such as amounts, permissions or states.',ask:'Which of our rules would gain from a property test?',guide:'PROPERTY-TESTS.md',covers:['property'],
    used:({checks})=>checks.some(check=>check.property),
    fits:facts=>facts.invariants&&suggested(facts,'property tests')?'You have recorded invariants that a test could try with random inputs.':undefined},
  {id:'app-evidence',name:'Running-app check',check:['app','Takes screenshots of the running app, and the Verifier looks at them.'],since:'1.5.0',gives:'Shows the Verifier screenshots of your running app. A pull request can show them too.',
    needs:'A script that starts the app, which a ticket writes.',ask:'Set up the running-app check for this project.',guide:'REFERENCE.md#running-app-check',covers:['appEvidence'],
    used:({checks})=>checks.some(check=>check.appEvidence),fits:facts=>suggested(facts,'app evidence')?interfaceFound:undefined,
    declined:({config})=>!!config?.appEvidence&&typeof config.appEvidence==='object'&&(config.appEvidence as {when?:unknown}).when==='off'},
  {id:'exploring',name:'Exploring your app',check:['app','Lets your superagent use the app like a person to look for bugs. It does this when you ask, not on every change.'],since:'1.5.0',gives:'Lets your superagent use the app like a person. It plans a fix for each bug that it can repeat.',
    needs:'A browser tool for your agent, and three to ten user journeys, which it can draft.',ask:'Draft the user journeys of this app, then explore it.',
    guide:'ENVIRONMENTS.md#4-let-the-superagent-explore-the-app-optional',covers:[],
    used:({files,config})=>files.includes('docs/journeys.md')&&browserTool(config?.environments),fits:facts=>hasInterface(facts)?interfaceFound:undefined},
  {id:'hosted-ci',name:'Hosted CI',check:['code','Waits until your own pipeline on GitHub or Azure DevOps has passed.'],gives:'Delivers a change only after your own pipeline on GitHub Actions or Azure Pipelines has passed.',
    needs:'The pipeline’s own minutes, and an access token unless the GitHub repository is public.',ask:'Make delivery wait for our hosted pipeline.',guide:'HOSTED-CI.md',covers:['ci'],
    used:({ciChecks})=>ciChecks.length>0,
    fits:facts=>hasFile(facts,/^\.github\/workflows\/[^/]+\.ya?ml$|(?:^|\/)azure-pipelines[^/]*\.ya?ml$/i)?'This project already has a pipeline.':undefined},
  {id:'tracker',name:'Issue tracker',gives:'Starts work from a GitHub issue or an Azure DevOps work item, and shows there how far it is.',
    needs:'The gh or az command, signed in.',ask:'Connect this project to our issue tracker.',guide:'INTEGRATIONS.md#ticket-trackers',covers:['tracker'],
    used:({tracker})=>tracker!=='none',declined:({config})=>(config?.tracker as {type?:unknown}|undefined)?.type==='none'},
  {id:'decisions',name:'Decision records',gives:'Tells the agents why something was built the way it is, so that they don’t undo it.',
    needs:'A short file in docs/adr for each big decision. Your agent drafts it.',ask:'Record the big decisions behind this project.',guide:'HOW-IT-WORKS.md#what-steers-the-agents',covers:[],
    used:({decisions})=>decisions},
  {id:'review-guide',name:'Review guide',gives:'Tells the Verifier in a short REVIEW.md what broke before and where to look.',
    needs:'One page that you keep current.',ask:'Draft a REVIEW.md for this project.',guide:'HOW-IT-WORKS.md#what-steers-the-agents',covers:[],
    used:({files})=>files.includes('REVIEW.md')},
  {id:'second-verifier',name:'More than one Verifier',gives:'Lets up to three Verifiers review the first attempt separately, and combines what they find.',
    needs:'More tokens on each ticket.',ask:'Use two Verifiers for the first review in this project.',guide:'SETTINGS.md#roles-models-and-personas',covers:['review'],
    used:({config})=>Number((config?.review as {firstPassVerifiers?:unknown}|undefined)?.firstPassVerifiers)>1},
  {id:'mixed-models',name:'A reviewer from another provider',gives:'Lets one provider’s model write the code and another provider’s model review it.',
    needs:'Copilot, which offers models from several providers, or a second agent CLI that is signed in.',ask:'Which other provider could review the work in this project?',
    guide:'SETTINGS.md#roles-models-and-personas',covers:['backend'],
    used:({models:{developer,verifier}})=>{
      const [writes,judges]=[developer,verifier].map(model=>model&&modelMaker(model));
      return writes&&judges?writes!==judges:undefined;
    }},
  {id:'lean',name:'Lean 4 proofs',check:['code','Proves a critical rule on a model, and tests whether your code does the same as the model.'],since:'1.6.1',gives:'Proves a critical rule and compares your real code with the proven model on every ticket.',
    needs:'Lean 4 on this computer, and a rule that can be stated exactly.',ask:'Which of our rules is worth a Lean 4 proof?',guide:'LEAN.md',covers:['lean'],
    used:({checks})=>checks.some(check=>check.args[0]===leanCli)},
  {id:'environments',name:'Real environments',check:['app','Lets agents run checks against your test or staging system.'],gives:'Lets agents run checks against your test or staging system and look into problems there.',
    needs:'A signed-in tool for that system. You choose what agents may do there.',ask:'Connect our staging environment to this project.',guide:'ENVIRONMENTS.md',covers:['environments'],
    used:({config})=>Array.isArray(config?.environments)&&config.environments.length>0},
  {id:'hosted-developers',name:'Hosted Developers',gives:'Runs Developers in Claude cloud, Codex cloud or Copilot, so that your computer has less to do.',
    needs:'An account with the provider, the gh command, a superagent chat that stays open, and a private GitHub repository. An Azure DevOps project uses one for the exchange.',ask:'Let Developers of this project work in the cloud.',guide:'HOSTED-DEVELOPERS.md',covers:['remoteWriters'],
    used:({hostedDevelopers})=>hostedDevelopers},
  {id:'feature-branches',name:'Feature branch delivery',gives:'Collects several requests on one branch, for a single pull request.',
    needs:'The branch names you allow, such as feature/*.',ask:'Allow delivery to feature branches in this project.',guide:'OPERATING.md#deliver-follow-ups-to-one-pull-request',covers:['deliveryBranches'],
    used:({config})=>Array.isArray(config?.deliveryBranches)&&config.deliveryBranches.length>0},
  {id:'reviewers',name:'Automatic review requests',gives:'Asks your reviewers by itself, once a pull request of a delivery is open.',
    needs:'The names of the people or the team that review here.',ask:'Ask our reviewers for every pull request of this project.',guide:'OPERATING.md#ask-for-a-pull-request',covers:['reviewers'],
    used:({config})=>Array.isArray(config?.reviewers)&&config.reviewers.length>0},
  {id:'codebase-memory',name:'Codebase Memory',gives:'Gives the agents an index, so that they find functions and their callers in a larger repository.',
    needs:'Some disk space, and time to build the index.',ask:'Turn Codebase Memory on for this project.',guide:'INTEGRATIONS.md#codebase-memory-mcp',covers:['codebaseMemory'],
    used:({config,indexed})=>config?.codebaseMemory!==false&&(indexed||undefined),declined:({config})=>config?.codebaseMemory===false},
  {id:'superagent',name:'A superagent for this project',gives:'Starts the work from your own agent chat, follows it and brings you what only you can decide.',
    needs:'Claude Code, Codex or Copilot CLI, with one chat that stays open.',ask:'Connect this chat as the superagent of this project.',guide:'SUPERAGENT.md#superagents',covers:[],
    used:({installation})=>installation?.superagent,fits:()=>'This project has no superagent yet.'},
  {id:'own-superagent',name:'A superagent of its own',gives:'Gives this project a chat of its own, with its own permissions and notebook.',
    needs:'One more chat to keep open.',ask:'Should this project have its own superagent?',guide:'SUPERAGENT.md#one-overall-superagent-or-one-per-project',covers:[],
    used:({installation})=>installation?.superagent===false?undefined:installation?.ownSuperagent},
  {id:'owner-authority',name:'A superagent that acts for you',gives:'Lets your superagent do what you ask for in the chat, also what only you as the owner may do.',
    needs:'Your trust: it can then do in this project what you can. All of it is logged, and you can take it back.',ask:'Explain owner authority and how I give it to you.',guide:'SUPERAGENT.md#what-it-is-allowed-to-do',covers:[],
    used:({installation})=>installation?.owner},
  {id:'phone',name:'Phone app and notifications',everywhere:true,gives:'Shows the dashboard on your phone and sends you a message when something needs you.',
    needs:'An HTTPS address for the dashboard, for example with Tailscale, and notifications switched on there.',ask:'Help me set up the dashboard on my phone.',guide:'PHONE.md',covers:[],
    used:({installation})=>installation?.phone},
  {id:'waking',name:'Automatic waking',gives:'Starts your superagent when something happens and no chat is open, for example at night.',
    needs:'Tokens for each wake. You set how many per hour and day.',ask:'Set up automatic waking, with limits.',guide:'SUPERAGENT.md#how-events-reach-it',covers:[],
    used:({installation})=>installation?.waking},
  {id:'schedules',name:'Scheduled work',gives:'Gives your superagent regular work, such as a health check every morning.',
    needs:'A superagent that is reachable at that time.',ask:'Check the health of Crucible every morning.',guide:'SCHEDULING.md',covers:[],
    used:({installation})=>installation?.schedules},
  {id:'reopen',name:'Chats that open again',everywhere:true,gives:'Opens your superagent chats again when you start Herdr after a restart.',
    needs:'Herdr, the terminal app that Crucible works with.',ask:'Open my superagent chats again whenever I start Herdr.',guide:'SUPERAGENT.md#how-events-reach-it',covers:[],
    used:({installation})=>installation&&'reopen' in installation?installation.reopen==='on':undefined,declined:({installation})=>installation?.reopen==='off'},
  {id:'council',name:'Council (experimental)',everywhere:true,gives:'Lets Codex, Copilot or both join a discussion in your Claude Code chat.',
    needs:'A Claude Code chat started with --verbose, Codex or Copilot signed in, and tokens for each guest.',ask:'Explain Council and help me turn it on.',guide:'SUPERAGENT.md#experimental-council',covers:[],
    used:({installation})=>installation?.council},
  {id:'tray',name:'Icon next to the clock',everywhere:true,gives:'Shows in Windows whether the dashboard runs. A click opens it.',
    needs:'Nothing else.',ask:'Turn on the tray icon.',guide:'REFERENCE.md#dashboard-tray-icon',covers:[],
    used:({installation})=>installation?.tray},
];

/** Settings that tune Crucible or describe the project. They are no feature to discover, so the page leaves them out. */
export const tuning:readonly string[]=['id','repo','target','bootstrap','maxRepairRounds','triage','holds','intake','planning','permissions','remoteWriterProtectedPaths',
  'parallelism','concurrency','timeouts','checkBudget','cleanChecks','cleanup','stall','setup','affected'];

type Offer=Pick<Feature,'id'|'name'|'gives'|'needs'|'ask'|'guide'|'since'|'everywhere'>&{why?:string};
export interface Recommendations {
  /** Unused, and the repository says why this project would gain from it. */
  worth:Offer[];
  /** Unused, and only the owner can tell. */
  possible:Offer[];
  /** The owner said no. */
  declined:Offer[];
  used:{id:string;name:string;gives:string}[];
  /** Every kind of check, used or not, so that the owner sees them side by side. `other`: this project has nothing for it to look at, and `missing` says what was not found. `unknown`: the settings don't tell. */
  checks:{id:string;name:string;group:CheckGroup;does:string;state:'used'|'worth'|'possible'|'declined'|'other'|'unknown';missing?:string}[];
  /** Something could not be read, so a feature may be missing. */
  incomplete?:true;
}

export function projectRecommendations(facts:ProjectFacts):Recommendations{
  const result:Recommendations={worth:[],possible:[],declined:[],used:[],checks:[],...(facts.installation?.unread?{incomplete:true}:{})};
  for(const feature of features){
    const {id,name,gives,needs,ask,guide,since,everywhere}=feature;
    const used=feature.used(facts);
    if(used){result.used.push({id,name,gives});continue;}
    const why=feature.fits?.(facts),offer={id,name,gives,needs,ask,guide,...(since?{since}:{}),...(everywhere?{everywhere}:{})};
    if(declinedFeature(facts.config?.setup?.declined,id)||feature.declined?.(facts))result.declined.push(offer);
    // The first ticket of a new project declares its checks.
    else if(used===undefined||feature.missing?.(facts)||id==='checks'&&facts.config?.bootstrap===true)continue;
    else if(why)result.worth.push({...offer,why});
    else result.possible.push(offer);
  }
  const has=(list:readonly {id:string}[],id:string)=>list.some(item=>item.id===id);
  for(const {id,name,check,missing} of features)if(check){
    const state=has(result.used,id)?'used':has(result.worth,id)?'worth':has(result.declined,id)?'declined':has(result.possible,id)||id==='checks'?'possible':undefined;
    const reason=state?undefined:missing?.(facts);
    result.checks.push({id,name,group:check[0],does:check[1],state:state??(reason?'other':'unknown'),...(reason?{missing:reason}:{})});
  }
  const order:CheckGroup[]=['code','app','ai'];
  result.checks.sort((a,b)=>order.indexOf(a.group)-order.indexOf(b.group));
  return result;
}
