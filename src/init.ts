import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {hasProjectCode,projectSetupConfiguration,projectSetupFindings,projectSetupFiles,type ProjectSetupFinding} from './project/project-setup-findings.ts';
import {describeBackendConfiguration,parseBackendLayer} from './agents/backend-config.ts';
import {LEGACY_PROJECT_FILE,loadProject,parseParallelism,PROJECT_FILE} from './project/project.ts';
import type {CheckCommand} from './project/project.ts';
import {commandFailure} from './checks/command-failure.ts';
import {projectCheckWarnings} from './checks/project-check-warnings.ts';
import {ConfigurationFileError,ConfigurationRuleError,configurationFileProblem,parseConfigurationJson} from './platform/configuration-file-error.ts';
import {assertNotFactoryRepository} from './platform/self-target.ts';
import {projectGitEnvironment} from './platform/project-git-environment.ts';
import {suggestQualityChecks,type QualitySuggestion} from './checks/quality-suggestions.ts';
import {createAzureRepository,parseAzureRepository,type AzureRepositoryName} from './project/azure-repository.ts';
import {inferChecks} from './project/startup.ts';
import {parseTrackerConfig,trackerFromRemote} from './project/tracker.ts';
import {describeTrackerScope,trackerScopeCommand} from './project/tracker-scope.ts';
import {inferAzureScope} from './project/tracker-scope-inference.ts';
import {resolvePermissions} from './guard/permissions.ts';
import {factoryHome,globalConfigFile} from './platform/state-home.ts';
import {samePath} from './platform/path-identity.ts';
import {registeredProjects} from './dashboard/dashboard-project.ts';
import {assertProjectFolder,freeProjectId,suggestedProjectId} from './state/project-identity.ts';
import type {ProjectDefaults} from './platform/installation-profile.ts';

export interface InitOptions {
  state?:string;
  directory: string;
  id?: string;
  /** `name=command line` entries; they replace inference. */
  checks?: string[];
  backend?: {cli?: string; model?: string; reasoning?: string};
  github?: {repository?: string; visibility?: 'private' | 'public'};
  /** Creates the repository in this Azure DevOps project; it has the project's visibility. */
  azure?: AzureRepositoryName;
  force?: boolean;
  yes?: boolean;
  dryRun?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Written as permissions.yolo; workers run with full access and no approval prompts when true. */
  yolo?: boolean;
  defaults?: ProjectDefaults;
  approveChecks?: (finding:ProjectSetupFinding)=>Promise<boolean>;
  /** Shows a step that can take a while (the Azure DevOps scope inference reads the tracker over the network). */
  progress?: (line:string)=>void;
}

interface InitPlan {target:string;commitFiles:string[];permissions:{yolo:boolean};initializeGit:boolean;github?:InitOptions['github'];azure?:InitOptions['azure']}
export interface InitResult {repo: string; file: string; changed: boolean; bootstrap: boolean; messages: string[]; findings:ProjectSetupFinding[];plan?:InitPlan;
  /** Opt-in lint and coverage for the detected stack; nothing is saved without the owner's yes. */
  suggestions?:QualitySuggestion[]}

export const missingIdentity = 'Git has no identity to commit with; set one with git config --global user.name "Your Name" and git config --global user.email "you@example.com", then run init again.';

const configFile = PROJECT_FILE;
type CheckEntry = Omit<CheckCommand, 'kind'>;

/** Splits a command line the way a user types it: whitespace separates, double quotes group (`""` inside quotes is a quote). */
function splitCommandLine(line: string): string[] {
  const words: string[] = [];
  let word = '', quoted = false, started = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (char === '"') {
      if (quoted && line[index + 1] === '"') { word += '"'; index++; continue; }
      quoted = !quoted; started = true;
    } else if (!quoted && /\s/.test(char)) {
      if (started) words.push(word);
      word = ''; started = false;
    } else { word += char; started = true; }
  }
  if (quoted) throw Error('Unbalanced quote in check command: ' + line);
  if (started) words.push(word);
  return words;
}

export function parseCheckOption(value: string): CheckEntry {
  const separator = value.indexOf('=');
  const name = value.slice(0, separator).trim(), words = separator > 0 ? splitCommandLine(value.slice(separator + 1)) : [];
  if (!name || !words.length || !words[0]) throw Error(`--check expects "name=command line", got: ${value}`);
  return {name, executable: words[0], args: words.slice(1)};
}

export function githubCreateArgs(id: string, github: NonNullable<InitOptions['github']>): string[] {
  return ['repo', 'create', github.repository ?? id, github.visibility === 'public' ? '--public' : '--private',
    '--source', '.', '--remote', 'origin', '--push'];
}

function formatCheck(check:CheckEntry):string {
  return [check.executable,...check.args].map(arg=>/\s/.test(arg)||!arg?`"${arg}"`:arg).join(' ');
}

function agentsGuide(checks: CheckEntry[],existingCode:boolean): string {
  const commands = checks.length
    ? checks.map(check => `- ${check.name}: \`${formatCheck(check)}\``)
    : [existingCode?'- Declare this project’s commands under `checks` in crucible.json.':
      '- Declared under `checks` in crucible.json once the project has its first code.'];
  return ['For Crucible workers (Developer, Verifier). A chat superagent does not implement; it hands requests to Crucible.', '', 'Run these checks from the repository root; all must pass before a change is done:', ...commands, '',
    'Add or update tests for every behaviour change, and observe a failing test before the fix.',
    'Keep the check commands in crucible.json in step with how the project is really built and tested.', ''].join('\n');
}

const pathKey = (path: string) => {
  const real = realpathSync.native(path);
  return process.platform === 'win32' ? real.toLowerCase() : real;
};

function existingId(file: string | undefined): string | undefined {
  try { const id: unknown = file && JSON.parse(readFileSync(file, 'utf8')).id; return typeof id === 'string' && id ? id : undefined; }
  catch { return undefined; /* --force rewrites a damaged file. */ }
}

function azureRepositoryName(url: string): string | undefined {
  try { return parseAzureRepository(url).repository; } catch { return; }
}

/** Makes a directory ready for the Factory: a Git repository with a commit, crucible.json and, if missing, AGENTS.md. */
export async function initRepository(options: InitOptions): Promise<InitResult> {
  const env = options.env ?? process.env, repo = resolve(options.directory);
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync('git', ['-c', 'user.useConfigOnly=true', ...args], {cwd, env:{...projectGitEnvironment(env), LC_ALL:'C'}, encoding: 'utf8', windowsHide: true});
    if (result.error) throw result.error;
    return {ok: result.status === 0, raw: result.stdout??'', out: (result.stdout ?? '').trim(), err: (result.stderr ?? '').trim()};
  };
  const must = (cwd: string, ...args: string[]) => {
    const result = git(cwd, ...args);
    if (!result.ok) throw Error(`git ${args.join(' ')} failed: ${result.err}`);
    return result.out;
  };
  assertNotFactoryRepository(repo,undefined,true,options.state);
  if (options.backend) parseBackendLayer({default: options.backend}, 'project');
  const explicit = options.checks?.map(parseCheckOption);

  const top = existsSync(repo) ? git(repo, 'rev-parse', '--show-toplevel') : undefined;
  if (top?.ok && pathKey(top.out) !== pathKey(repo)) throw Error(`${repo} is inside the Git repository ${top.out}; run init at that repository's root or in a directory outside it.`);
  const file = join(repo, configFile), legacy = join(repo, LEGACY_PROJECT_FILE), messages: string[] = [];
  const existing = [file, legacy].find(path => existsSync(path));
  const projects = options.state ? registeredProjects(options.state) : [];
  if (existing && !options.force) {
    const config=JSON.parse(readFileSync(existing,'utf8'));
    const project=projectSetupConfiguration(existing,config);
    assertNotFactoryRepository(project.repo,undefined,false,options.state);
    assertProjectFolder(projects.find(item=>item.id===config.id),{id:config.id,repo:project.repo});
    const findings=projectSetupFindings(project,await projectSetupFiles(project.repo,env));
    const plan=options.dryRun?{target:config.target,commitFiles:[],initializeGit:false,
      permissions:{yolo:config.permissions?.yolo??options.yolo??true}}:undefined;
    return {repo, file: existing, changed: false, bootstrap: config.bootstrap===true, findings,plan,
      messages: [`Already initialized: ${existing} exists; nothing changed (use --force to rewrite it${existing === legacy ? ` as ${configFile}` : ''}).`,
        ...findings.map(finding=>finding.line)]};
  }
  if(!options.dryRun){
    let probe = repo;
    while (!existsSync(probe)) probe = dirname(probe);
    for (const role of ['AUTHOR', 'COMMITTER']) {
      const identity = git(probe, 'var', `GIT_${role}_IDENT`);
      if (identity.ok) continue;
      // Git's own text on a missing identity only repeats this advice.
      const missing = /identity unknown|useConfigOnly|empty ident|auto-detect/i.test(identity.err);
      throw Error(missing ? missingIdentity : commandFailure('Git could not say who commits here.', {error: identity.err}));
    }
  }
  const target = top?.ok ? git(repo, 'symbolic-ref', '--quiet', '--short', 'HEAD') : {ok:true,out:'main',err:''};
  // Cause left out: a detached HEAD is the only thing that `--quiet` keeps to itself.
  if (!target.ok && !target.err) throw Error('HEAD is detached; check out the branch Crucible should deliver to, then run init again.');
  if (!target.ok) throw Error(commandFailure('The current branch could not be read.', {error: target.err}));
  const origin = top?.ok ? git(repo, 'remote', 'get-url', 'origin') : undefined;
  const remoteTracker = trackerFromRemote(origin?.ok ? origin.out : undefined);
  // --github creates a repository. An origin that already names that GitHub repository is used as it is (#864).
  let createGithub = !!options.github;
  if (options.github && origin?.ok) {
    const existing = remoteTracker.type === 'github' ? remoteTracker.repo : undefined;
    const wanted = options.github.repository;
    if (!existing || wanted && wanted.toLowerCase() !== existing.toLowerCase())
      throw Error(`origin already points at ${origin.out}. Omit --github to keep that remote as the tracker, `+
        'or remove origin before init creates a new GitHub repository.');
    createGithub = false;
    messages.push(`origin already points at the GitHub repository ${existing}; init created no repository.`);
  }
  // --azure-devops does the same in an Azure DevOps project.
  let createAzure = options.azure;
  if (createAzure && origin?.ok) {
    const sameProject = remoteTracker.type === 'azure-devops' && remoteTracker.project.toLowerCase() === createAzure.project.toLowerCase() &&
      remoteTracker.organization.toLowerCase() === 'https://dev.azure.com/' + createAzure.organization.toLowerCase();
    if (!sameProject || createAzure.repository && createAzure.repository.toLowerCase() !== azureRepositoryName(origin.out)?.toLowerCase())
      throw Error(`origin already points at ${origin.out}. Omit --azure-devops to keep that remote as the tracker, `+
        'or remove origin before init creates a new Azure DevOps repository.');
    createAzure = undefined;
    messages.push('origin already points at a repository of this Azure DevOps project; init created no repository.');
  }
  let tracker = createAzure ? {type: 'azure-devops' as const, organization: 'https://dev.azure.com/' + createAzure.organization, project: createAzure.project} :
    options.azure ? remoteTracker : createGithub ? {type: 'github' as const} : options.github ? remoteTracker :
    options.defaults?.tracker ?? remoteTracker;
  // #79: a shared Azure DevOps project is never the queue. Bind its scope from the work items linked to this repository, best effort.
  if (!options.dryRun && tracker.type === 'azure-devops' && !tracker.scope && !tracker.areaPath && top?.ok) {
    const inferred = await inferAzureScope(tracker, repo, env, {progress: options.progress});
    if (inferred.ok) {
      tracker = {...tracker, scope: inferred.value};
      messages.push('The tracker queue lists '+describeTrackerScope(inferred.value)+'. Confirm it in setup status, or change it with '+trackerScopeCommand+'.');
    } else messages.push('The tracker queue has no scope yet, so it lists only the work items Crucible files or binds ('+inferred.reason+
      '). Set one with '+trackerScopeCommand+'.');
  }
  const listing=existsSync(repo)?await projectSetupFiles(repo,env,!!top?.ok):{files:[]};
  const existingCode=listing.files===undefined||hasProjectCode(listing.files);
  let checks: CheckEntry[] = explicit ?? [];
  const findings=projectSetupFindings({repo,checks,tracker},listing);
  if (!explicit && listing.files && existingCode) {
    let suggested:CheckEntry[]=[];
    try { suggested = inferChecks(repo, listing.files,{portable:true}).checks.map(({kind:_kind,runOnContribution:_contribution,...entry})=>entry); }
    catch {/* Unknown check commands remain unset for the owner to supply. */}
    if(suggested.length){
      let finding=findings.find(item=>item.kind==='checks');
      if(!finding){
        finding={kind:'checks',line:'No check commands are configured in crucible.json.'};
        findings.push(finding);
      }
      finding.line+=' Suggested checks: '+suggested.map(formatCheck).join(', ')+'.';
      if(!options.dryRun&&!options.yes&&await options.approveChecks?.(finding))checks=suggested;
    }
  }
  const suggestions=listing.files&&existingCode?suggestQualityChecks(repo,listing.files):[];
  // The ID stays with the project when its file is rewritten. The folder's name only suggests one, and another folder may have used it (#1045).
  const kept = options.id ?? existingId(existing) ?? projects.find(project=>samePath(project.repo,repo)&&project.target===target.out&&project.targetSource!=='checkout')?.id;
  const suggested = suggestedProjectId(repo);
  const id = kept ?? freeProjectId(suggested,projects);
  assertProjectFolder(projects.find(project=>project.id===id),{id,repo});
  if (!kept && id !== suggested) messages.push(`The project ID is ${id}, because ${suggested} already belongs to ${projects.find(project=>project.id===suggested)?.repo}. Choose another with --id.`);
  const bootstrap = !checks.length;
  const config = {id, repo: '.', target: target.out, checks, ...(bootstrap ? {bootstrap: true} : {}),
    ...(tracker.type !== 'none' || options.defaults ? {tracker} : {}), intake: {workflow: 'suggest'},
    ...(options.defaults ? {parallelism: options.defaults.parallelism, review: options.defaults.review,
      codebaseMemory: options.defaults.codebaseMemory} : {}),
    ...(options.backend ? {backend: {default: options.backend}} : {}),
    ...(options.yolo !== undefined ? {permissions: {yolo: options.yolo}} : {})};
  const contents=JSON.stringify(config,null,2)+'\n';
  const newGuide=!existsSync(join(repo,'AGENTS.md'));
  const trackedLegacy=existsSync(legacy)&&git(repo,'ls-files','--error-unmatch','--',LEGACY_PROJECT_FILE).ok;
  const written=[configFile,...(trackedLegacy?[LEGACY_PROJECT_FILE]:[]),...(newGuide?['AGENTS.md']:[])];
  if(options.dryRun){
    const previous=top?.ok?git(repo,'show','HEAD:'+configFile):undefined;
    const commitFiles=written.filter(path=>path!==configFile||!previous?.ok||previous.raw!==contents);
    const plan={target:target.out,commitFiles,permissions:{yolo:options.yolo??true},initializeGit:!top?.ok,
      ...(options.github&&createGithub?{github:options.github}:{}),...(createAzure?{azure:{...createAzure,repository:createAzure.repository??id}}:{})};
    return {repo,file,changed:false,bootstrap,messages,findings,plan,suggestions};
  }
  mkdirSync(repo, {recursive: true});
  if (!top?.ok) { must(repo, 'init', '-q', '-b', 'main'); messages.push(`Created a Git repository in ${repo} on branch main.`); }
  writeFileSync(file,contents);
  // A rewrite replaces the file of a repository set up before the rename.
  if(existsSync(legacy))rmSync(legacy);
  if(newGuide)writeFileSync(join(repo,'AGENTS.md'),agentsGuide(checks,existingCode));

  must(repo, 'add', '--', ...written);
  if (git(repo, 'diff', '--cached', '--quiet', '--', ...written).ok) messages.push('Configuration unchanged; no commit made.');
  else {
    must(repo, 'commit', '-q', '-m', 'Crucible setup: Repository', '--only', '--', ...written);
    messages.push(`Committed ${written.join(' and ')} on ${target.out}.`);
  }
  if (bootstrap) messages.push('Bootstrap: no checks yet. The setup ticket declares the project checks in crucible.json before feature work starts.');
  messages.push(...projectCheckWarnings(file,config));

  if (options.github && createGithub) {
    const gh = spawnSync('gh', githubCreateArgs(config.id, options.github),
      {cwd: repo, env: projectGitEnvironment(env), encoding: 'utf8', windowsHide: true});
    if (gh.error || gh.status !== 0) throw Error(`gh repo create failed: ${gh.error?.message ?? (gh.stderr || gh.stdout).trim()}`);
    messages.push(`Created the GitHub repository ${options.github.repository ?? config.id} (${options.github.visibility ?? 'private'}) and pushed ${target.out}.`);
  }
  if (createAzure) {
    const wanted = {...createAzure, repository: createAzure.repository ?? config.id};
    const {url, created} = await createAzureRepository(wanted, repo, projectGitEnvironment(env));
    must(repo, 'remote', 'add', 'origin', url);
    const pushed = git(repo, 'push', '-u', 'origin', target.out);
    const name = `${wanted.organization}/${wanted.project}/${wanted.repository}`;
    if (!pushed.ok) throw Error(`${created ? 'Created' : 'Found'} the Azure DevOps repository ${name} and set it as origin, but the push failed: ${pushed.err}. `+
      `Sign in to Git for Azure DevOps, then run git push -u origin ${target.out}.`);
    messages.push(created ? `Created the Azure DevOps repository ${name} and pushed ${target.out}.` :
      `Pushed ${target.out} to the Azure DevOps repository ${name}, which was still empty.`);
  }
  messages.push(...findings.map(finding=>finding.line));
  messages.push(...qualitySuggestionLines(suggestions));
  return {repo, file, changed: true, bootstrap, messages, findings, suggestions};
}

/** Names each suggestion with its command, and what a setup ticket adds for a tool the repository lacks. */
function qualitySuggestionLines(suggestions:QualitySuggestion[]):string[]{
  const commands=suggestions.flatMap(suggestion=>{
    const command=suggestion.check??suggestion.coverage;
    return command?[suggestion.kind+' with '+suggestion.tool+' ('+[command.executable,...command.args].join(' ')+
      (suggestion.coverage?', report '+suggestion.coverage.report:'')+')'+(suggestion.installed?'':', not installed yet: '+suggestion.install)]:[];
  });
  return [
    ...(commands.length?['Optional lint and coverage checks: '+commands.join('; ')+
      '. Add them with crucible setup checks add lint and crucible setup coverage, or ask Crucible to install a missing tool.']:[]),
    ...suggestions.filter(suggestion=>suggestion.kind==='property tests').map(suggestion=>'Optional property tests: they try a rule on hundreds of '+
      'random inputs, and each one is a check with its own result. '+suggestion.install),
    ...(suggestions.some(suggestion=>suggestion.kind==='app evidence')?['Optional running-app check: for each ticket that changes what users see, '+
      'Crucible starts the app and saves screenshots for the Verifier. A pull request you ask for can show them too. Ask Crucible to set it up.']:[]),
  ];
}

const usage='Usage: crucible init [directory] [--id <id>] [--check "<name>=<command line>"]... [--backend-cli <cli>] [--model <model>] [--reasoning <effort>] [--github [owner/name]] [--private|--public] [--azure-devops <organization/project[/repository]>] [--no-yolo] [--force] [--yes] [--dry-run] [--json]';

export function parseInitArguments(args: string[]): InitOptions {
  const options: InitOptions = {directory: '.'};
  const backend: NonNullable<InitOptions['backend']> = {};
  let directory: string | undefined, visibility: 'private' | 'public' | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!, value = () => {
      const next = args[++index];
      if (next === undefined || next.startsWith('--')) throw Error(`${arg} needs a value. ${usage}`);
      return next;
    };
    if (arg === '--id') options.id = value();
    else if (arg === '--check') (options.checks ??= []).push(value());
    else if (arg === '--backend-cli') backend.cli = value();
    else if (arg === '--model') backend.model = value();
    else if (arg === '--reasoning') backend.reasoning = value();
    else if (arg === '--yes') options.yes = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--private' || arg === '--public') visibility = arg.slice(2) as 'private' | 'public';
    else if (arg === '--github') {
      const next = args[index + 1];
      options.github = next && !next.startsWith('--') && next.includes('/') ? {repository: args[++index]} : {};
    } else if (arg === '--azure-devops') options.azure = parseAzureRepository(value());
    else if (!arg.startsWith('--') && directory === undefined) directory = arg;
    else throw Error(`Unknown init argument ${arg}. ${usage}`);
  }
  if (visibility && !options.github) throw Error('--private and --public apply only with --github.');
  if (options.github && options.azure) throw Error('Use either --github or --azure-devops.');
  if (options.github && visibility) options.github.visibility = visibility;
  if (Object.keys(backend).length) options.backend = backend;
  return {...options, directory: directory ?? '.'};
}

/** `yolo` is the --yolo/--no-yolo flag; without one the project records the configured default (built-in on). */
export async function initCommand(args: string[], localAppData: string, yolo?: boolean, json=false, state?:string,
  interaction?:{ask?:(question:string)=>Promise<string>;print:(line:string)=>void}): Promise<void> {
  const file = globalConfigFile(localAppData);
  let defaults: ProjectDefaults | undefined;
  if (existsSync(file)) {
    try {
      const {projectDefaults} = parseConfigurationJson(file, readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (projectDefaults !== undefined) {
        const {review, codebaseMemory} = projectDefaults;
        if (typeof codebaseMemory !== 'boolean' || ![1, 2, 3].includes(review?.firstPassVerifiers))
          throw new ConfigurationRuleError('projectDefaults needs codebaseMemory true or false and review.firstPassVerifiers 1, 2 or 3');
        defaults = {parallelism: parseParallelism(projectDefaults.parallelism), review: {firstPassVerifiers: review.firstPassVerifiers},
          codebaseMemory, tracker: parseTrackerConfig(projectDefaults.tracker)};
      }
    } catch (error) { throw Error(`Invalid global project defaults in ${file}: ${error instanceof ConfigurationFileError ? configurationFileProblem(error, file) : (error as Error).message}. Repair the configuration or run crucible setup.`); }
  }
  const options=parseInitArguments(args),print=interaction?.print??console.log;
  state??=factoryHome(localAppData);
  const interactive=!json&&!options.yes&&!options.dryRun&&(interaction?!!interaction.ask:!!(process.stdin.isTTY&&process.stdout.isTTY));
  const input=interactive&&!interaction?createInterface({input:process.stdin,crlfDelay:Infinity}):undefined;
  const replies=input?.[Symbol.asyncIterator]();
  const ask=interactive?(interaction?.ask??(replies?async (question:string)=>{
    print(question);
    return (await replies.next()).value??'';
  }:undefined)):undefined;
  const approve=async (question:string)=>!!ask&&/^y(?:es)?$/i.test((await ask(question)).trim());
  let shown:ProjectSetupFinding|undefined;
  try{
    const result = await initRepository({...options, state, defaults, yolo: yolo ?? resolvePermissions(localAppData).yolo,
      progress: json ? undefined : print, approveChecks:ask?async finding=>{
        shown=finding;
        print(finding.line);
        return approve('Commit the inferred checks? [y/N]');
      }:undefined});
    if(result.plan){
      const {target,commitFiles,permissions,initializeGit,github,azure}=result.plan;
      if(json)print(JSON.stringify({repo:result.repo,file:result.file,changed:false,bootstrap:result.bootstrap,plan:result.plan,
        findings:result.findings,suggestions:result.suggestions??[]},null,2));
      else{
        if(initializeGit)print(`Initialize Git in ${result.repo} on ${target}.`);
        print(commitFiles.length?`Commit ${commitFiles.join(' and ')} on ${target}.`:'No commit is planned.');
        print(permissions.yolo?'Workers run without approval prompts.':'Workers run with approval prompts.');
        if(github)print(`Create a ${github.visibility??'private'} GitHub repository and push ${target}.`);
        if(azure)print(`Create the repository ${azure.repository} in the Azure DevOps project ${azure.organization}/${azure.project} and push ${target}.`);
      }
      return;
    }
    const project = loadProject(result.file,undefined,state,{allowEmptyChecks:true});
    const {warnings,...backend}=describeBackendConfiguration(localAppData,result.file);
    const summary={project: {file: result.file, id: project.id, target: project.target,
      checks: project.bootstrap ? 'bootstrap: declared by the setup ticket' : !project.checks.length ? 'no configured check commands' : [...project.checks.map(check => [check.executable, ...check.args].join(' ')),
        ...(project.ciChecks??[]).map(check=>`${check.name} (${check.provider==='azure-pipelines'?'Azure Pipelines':'GitHub Actions'} ${check.workflow} on ${check.export?.repository??check.remote})`)]},
      backend};
    const next=`describe a goal in your superagent chat, or run crucible intake "${result.file}" <message.txt>.`;
    const findings=result.findings;
    // A repository that came with its settings, such as a colleague's clone, still has to be registered on this computer.
    const joined=!result.changed,known=joined&&registeredProjects(state).some(item=>item.id===project.id);
    const lines=new Set(findings.map(finding=>finding.line));
    const messages=result.messages.filter(message=>!lines.has(message));
    const draftable=!!project.bootstrap||project.checks.length>0;
    if(joined&&!known&&draftable)messages.splice(0,1,`Registered project ${project.id} on this computer. Its settings came with the repository, so nothing was changed or committed.`+
      (resolvePermissions(localAppData,result.file).yolo?' Workers run without approval prompts here, as those settings say.':''));
    else if(!draftable)messages.push(`Project ${project.id} is not registered yet: ${result.file} names no checks. Add one with crucible setup checks add <name> -- <command>, then run crucible init again.`);
    if(draftable){
      const {registerSetupProject}=await import('./work/project-setup-drafts.ts');
      registerSetupProject(state,project);
    }
    if(json){
      print(JSON.stringify({...summary,changed:result.changed,registered:draftable,messages:messages.filter(message=>!warnings.includes(message)),warnings,findings,
        suggestions:result.suggestions??[],next},null,2));
      return;
    }
    for(const message of messages)print(message);
    for(const warning of warnings)if(!messages.includes(warning))print(warning);
    print(JSON.stringify(summary,null,2));
    for(const finding of findings){
      if(finding===shown)continue;
      print(finding.line);
      if(finding.kind==='files'||!draftable||!await approve('Ask the Orchestrator to draft this for your review? [y/N]'))continue;
      try{
        const {draftProjectSetup}=await import('./work/project-setup-drafts.ts');
        const draft=await draftProjectSetup(state,project,finding);
        print(`Draft saved to ${draft}. Review it, then apply and commit the parts you approve.`);
      }catch(error){print(`Could not draft ${finding.kind}. ${(error as Error).message}`);}
    }
    print('Next: '+next);
  }finally{input?.close();}
}
