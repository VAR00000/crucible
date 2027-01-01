import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {accessSync,closeSync,constants,existsSync,openSync,readFileSync,readSync,realpathSync,statSync} from 'node:fs';
import {basename,delimiter,dirname,extname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import type {Invocation} from '../agents/herdr.ts';
import {defaultTemporalFixtureCli,resolveTemporalFixtureOverride} from '../platform/temporal-fixture-path.ts';
import {declaredTool,selectsDeclaredTool} from '../guard/workspace-tools.ts';
import {planAffectedCheck} from './affected-checks.ts';
import {pathDirectories} from '../platform/helper-executable.ts';

export const fixtureInspectionFailure='Could not inspect fixture check inputs:';
const npmLifecycleTimeoutSeconds=20;
class NpmLifecycleTimeout extends Error {}

const fixtureVersions={'Herdr Core':/^hc\s+\d+\.\d+\.\d+\S*(?:\s|$)/, Python:/^Python 3\.\d+\.\d+\S*(?:\s|$)/,
  'Temporal CLI':/^temporal version \d+\.\d+\.\d+\S*(?:\s|$)/, jscpd:/^jscpd \d+\.\d+\.\d+\S*(?:\s|$)/};
// Herdr's terminal presentation variables differ from its non-terminal exec
// probe. Checks that exercise terminal presentation require a fresh run.
// PWD is the launch directory Herdr sets: a clean check runs in a fresh checkout generation each
// attempt, and its logical location is compared separately, so the path itself is not environment.
// Herdr Core gives each terminal its own OSC7577_TOKEN, and every agent has its own worker marker.
const terminalVariables=new Set(['COLORTERM','CRUCIBLE_WORKER_INVOCATION','HC_SCOPE','HC_TERMINAL_ID','HC_TERMINAL_SOCKET','OSC7577_TOKEN','PWD','TERM','TERM_PROGRAM','TERM_PROGRAM_VERSION']);

const cmdBuiltins=new Set([
  'assoc','break','call','cd','chdir','cls','color','copy','date','del','dir','dpath',
  'echo','endlocal','erase','exit','for','ftype','goto','if','md','mkdir','mklink',
  'move','path','pause','popd','prompt','pushd','rd','rem','ren','rename','rmdir',
  'set','setlocal','shift','start','time','title','type','ver','verify','vol',
]);

const shBuiltins=new Set([
  '.','alias','bg','break','case','cd','command','continue','do','done','echo','elif','else','esac','eval','exec',
  'exit','export','false','fg','fi','for','getopts','hash','if','jobs','kill','local','printf','pwd','read','readonly',
  'return','set','shift','test','then','time','times','trap','true','type','ulimit','umask','unalias','unset','until',
  'wait','while',
]);

const nodeFileOptions=new Set([
  '-r','--require','--import','--loader','--experimental-loader','--env-file','--env-file-if-exists',
  '--build-snapshot-config','--config-file','--experimental-config-file','--experimental-sea-config','--openssl-config',
  '--snapshot-blob','--test-global-setup',
]);

// Node accepts separate values as well as --option=value. Skip these values
// when locating the script, including options that name generated reports.
const nodeValueOptions=new Set([
  '-C','--conditions','--allow-fs-read','--allow-fs-write',
  '--cpu-prof-dir','--cpu-prof-interval','--cpu-prof-name','--diagnostic-dir','--disable-proto',
  '--disable-warning','--dns-result-order','--heap-prof-dir',
  '--heap-prof-interval','--heap-prof-name','--heapsnapshot-near-heap-limit','--heapsnapshot-signal',
  '--icu-data-dir','--input-type','--inspect-port','--debug-port','--inspect-publish-uid',
  '--localstorage-file','--max-http-header-size','--max-old-space-size','--max-old-space-size-percentage',
  '--network-family-autoselection-attempt-timeout','--redirect-warnings','--report-directory',
  '--report-dir','--report-filename','--report-signal','--secure-heap','--secure-heap-min',
  '--test-concurrency','--test-coverage-branches','--test-coverage-exclude','--test-coverage-functions',
  '--test-coverage-include','--test-coverage-lines','--experimental-test-isolation','--test-isolation',
  '--test-name-pattern','--test-reporter','--test-reporter-destination','--test-rerun-failures',
  '--test-shard','--test-skip-pattern','--test-timeout','--title','--tls-cipher-list','--tls-keylog',
  '--trace-event-categories','--trace-event-file-pattern','--trace-require-module','--unhandled-rejections',
  '--use-largepages','--v8-pool-size','--watch-kill-signal','--watch-path',
]);

function nodeScriptIndex(args:readonly string[],onFileOption:(name:string|undefined)=>void):number {
  for(let index=0;index<args.length;index++){
    const arg=args[index]!;
    if(arg==='--')return index+1;
    if(arg==='-'||/^(?:-(?:e|p|pe|ep)|--(?:eval|print|run))(?:=|$)/.test(arg))return args.length;
    if(!arg.startsWith('-'))return index;
    const equals=arg.indexOf('=');
    const option=(equals<0?arg:arg.slice(0,equals)).replaceAll('_','-');
    if(option==='--experimental-default-config-file'){
      onFileOption(equals<0?undefined:arg.slice(equals+1));
    }else if(nodeFileOptions.has(option)){
      const input=equals>=0?arg.slice(equals+1):args[++index];
      onFileOption(input);
    }else if(arg.startsWith('-r')&&!arg.startsWith('--')){
      onFileOption(arg.slice(2));
    }else if(equals<0&&nodeValueOptions.has(option))index++;
  }
  return args.length;
}

export function checkEnvironment(env:NodeJS.ProcessEnv=process.env,overrides:Record<string,string|null>={}):string {
  // Only Windows folds environment names.
  const name=(key:string)=>process.platform==='win32'?key.toUpperCase():key;
  const values=new Map(Object.entries(env).map(([key,value])=>[name(key),value]));
  for(const [key,value] of Object.entries(overrides)){
    if(value===null)values.delete(name(key));
    else values.set(name(key),value);
  }
  for(const key of terminalVariables)values.delete(key);
  return createHash('sha256').update(JSON.stringify([
    process.execPath,process.version,process.platform,process.arch,[...values.entries()].sort(([a],[b])=>a.localeCompare(b)),
  ])).digest('hex');
}

/** npm run prepends the project's and its ancestors' dependency binaries. */
function npmLifecyclePath(cwd: string, npm: string): string {
  const paths: string[] = [];
  for (let directory = cwd;; directory = dirname(directory)) {
    paths.push(join(directory, 'node_modules', '.bin'));
    if (directory === dirname(directory)) break;
  }
  const npmRoot = dirname(dirname(npm));
  paths.push(join(npmRoot, 'node_modules', '@npmcli', 'run-script', 'lib', 'node-gyp-bin'), process.env.PATH ?? '');
  return paths.join(delimiter);
}

function npmLifecycle(cwd: string, node: string, npm: string, searchPath: string) {
  const windows = process.platform === 'win32';
  const { ComSpec, WINDIR } = process.env;
  if (windows && !WINDIR) return;
  try {
    // Use npm's effective configuration, including project, user and environment settings.
    const config = JSON.parse(execFileSync(node, [npm, 'config', 'list', '--json', '--long', '--logs-max=0', '--update-notifier=false'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: npmLifecycleTimeoutSeconds*1000,
    }));
    // npm omits redacted values from JSON, including paths containing UUIDs.
    // Only an explicit null means that npm falls back to ComSpec, or elsewhere to sh from the lifecycle PATH.
    const selected: unknown = config['script-shell'] === null ? (windows ? ComSpec : 'sh') : config['script-shell'];
    if (typeof selected !== 'string' || windows && !isAbsolute(selected)) return;
    const found = windows ? selected : posixShellTool(cwd, searchPath, selected);
    if (!found) return;
    const shell = realpathSync.native(found);
    const system = realpathSync.native(windows ? join(WINDIR!, 'System32', 'cmd.exe') : '/bin/sh');
    if (windows ? shell.toLowerCase() !== system.toLowerCase() : shell !== system) return;
    return { shell, defaultNodeOptions: config['node-options'] === null };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ETIMEDOUT')
      throw new NpmLifecycleTimeout(`Could not inspect within ${npmLifecycleTimeoutSeconds} s while reading npm configuration in '${cwd}'. Retry the check.`);
    // Unobservable npm configuration cannot establish the lifecycle.
  }
}

/** npm's Windows command shell searches the working directory, PATH and PATHEXT. */
export function windowsShellTool(cwd: string, searchPath: string, name: string): string | undefined {
  const { PATHEXT, NoDefaultCurrentDirectoryInExePath } = process.env;
  if (process.platform !== 'win32' || !PATHEXT) return;
  // When set (Claude Code and hardened shells set it), cmd.exe skips the working directory and searches PATH only.
  const directories = [...pathDirectories(searchPath)];
  if (NoDefaultCurrentDirectoryInExePath === undefined) directories.unshift(cwd);
  return resolveWindowsNpmTool(cwd,directories,name,path=>statSync(path,{throwIfNoEntry:false})?.isFile()===true);
}

/** The program POSIX sh starts for a name: the first executable file on PATH, where an empty entry is the working directory. */
export function posixShellTool(cwd: string, searchPath: string, name: string): string | undefined {
  for(const directory of name.includes('/')?['']:searchPath.split(delimiter)){
    const path=resolve(cwd,directory,name);
    try{
      accessSync(path,constants.X_OK);
      if(statSync(path).isFile())return path;
    }catch{/* sh moves on to the next entry. */}
  }
}

/** The program npm's command shell starts for a name. */
function lifecycleTool(cwd: string, searchPath: string, name: string): string | undefined {
  return process.platform==='win32'?windowsShellTool(cwd,searchPath,name):posixShellTool(cwd,searchPath,name);
}

/** Not a launcher script that could start some other program. */
function directExecutable(path: string): boolean {
  if(process.platform==='win32')return /\.exe$/i.test(path);
  const start=Buffer.alloc(4),file=openSync(path,'r');
  try{readSync(file,start);}finally{closeSync(file);}
  return start.toString('latin1')==='\x7fELF';
}

export function checkComparisonBase(binding:NonNullable<Invocation['checkAdmission']>):string{
  return binding.target?.delivery?.base??binding.base;
}

type CheckCommandInput=Pick<Invocation,'cwd'|'checkLogicalCwd'|'executable'|'args'|'checkAdmission'|'affectedCheck'>;
type CheckInputEvidence={
  digest?:string;
  ready:boolean;
  fixturePrerequisites:string[];
  inspectionFailure?:string;
};

/** Bind the executable, directly launched tools, and declared npm test inputs. */
export function checkInputFiles(spec:CheckCommandInput,onInspectionFailure?:(detail:string)=>void):string|undefined{
  const inputs=commandInputs(spec,false);
  if(inputs?.inspectionFailure)onInspectionFailure?.(inputs.inspectionFailure);
  return inputs?.digest;
}

/** Only the contained invocation worker passes admitted and probes tool launches. */
export function failedCheckInputs(spec:CheckCommandInput,admitted=false){
  return commandInputs(spec,true,admitted);
}

function commandInputs(spec:CheckCommandInput,trackMissing:boolean,admitted=false):CheckInputEvidence|undefined{
  // The declaration selects commands without describing all inputs they read.
  if(spec.affectedCheck&&!trackMissing)return;
  const file=(path:string)=>trackMissing
    ?statSync(path,{throwIfNoEntry:false})?.isFile()===true
    :existsSync(path)&&statSync(path).isFile();
  const executable=(cwd:string,name:string)=>{
    const names=process.platform==='win32'&&!extname(name)?[name,name+'.exe']:[name];
    const directories=/[\\/]/.test(name)?[cwd]:[cwd,...(process.env.PATH??'').split(delimiter).filter(Boolean)];
    return directories.flatMap(directory=>names.map(candidate=>resolve(directory,candidate))).find(file);
  };
  let reportInspectionFailure=false;
  try{
    const logicalPath=(path:string)=>{
      if(!spec.checkLogicalCwd)return path;
      const within=relative(spec.cwd,path);
      return isAbsolute(within)||within==='..'||within.startsWith('..'+sep)?path:resolve(spec.checkLogicalCwd,within);
    };
    const paths=new Set<string>();
    const fixturePaths=new Map<string,string>();
    const missing:string[]=[];
    const fixturePrerequisites:string[]=[];
    const failedFixtureLaunches:string[]=[];
    const bindFixture=(path:string|undefined,description:string):path is string=>{
      if(!path||!file(path)){
        fixturePrerequisites.push(description);
        return false;
      }
      const canonical=realpathSync.native(path);
      paths.add(canonical);
      fixturePaths.set(canonical,path);
      return true;
    };
    const probeFixture=(path:string,searchPath:string,tool:keyof typeof fixtureVersions,restore:string)=>{
      // Only admission runs tools, after the invocation worker has established containment.
      if(admitted){
        const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='path'));
        const version=spawnSync(path,['--version'],{cwd,env:{...env,PATH:searchPath},
          encoding:'utf8',maxBuffer:16*1024,windowsHide:true,timeout:5000});
        if(version.status!==0){
          const error=version.error as NodeJS.ErrnoException|undefined;
          failedFixtureLaunches.push(`${path} could not run --version (${error?.code??version.signal??`exit ${version.status}`}). ${restore}`);
        }else if(![version.stdout,version.stderr].some(output=>fixtureVersions[tool].test(output.trim())))
          failedFixtureLaunches.push(`${path} did not report a ${tool} version. ${restore}`);
      }
    };
    const requirePython=(python:string|undefined,description:string,searchPath:string)=>{
      if(!bindFixture(python,description))return;
      const directory=dirname(python);
      // CPython checks both the launch directory and its parent for a venv.
      // Keep the launch spelling here because a venv can use a symlink.
      const config=[join(directory,'pyvenv.cfg'),resolve(directory,'..','pyvenv.cfg')].find(file);
      if(config){
        paths.add(config);
        const home=/^home\s*=\s*(.+)$/m.exec(readFileSync(config,'utf8'))?.[1]?.trim();
        // Elsewhere the venv interpreter resolves to its base, which is already bound.
        if(home&&process.platform==='win32'){
          const basePython=resolve(cwd,home,'python.exe');
          if(!bindFixture(basePython,basePython))return;
        }
      }
      probeFixture(python,searchPath,'Python','Restore the Python installation or provision its venv with pyvenv.cfg and its base interpreter.');
    };
    let {cwd,executable:command,args}=spec;
    let childEnvironmentUnproven=/(?:^|\s)(?:-r\S*|--(?:require|import|loader|experimental-loader|experimental-config-file|env-file(?:-if-exists)?))(?:[=\s]|$)/.test(process.env.NODE_OPTIONS??'');
    for(;;){
      const binary=executable(cwd,command);
      if(!binary){
        if(!trackMissing)return;
        missing.push(command);
        break;
      }
      paths.add(binary);
      // Off Windows `npm` is a link to its Node script: bind what `node npm-cli.js` binds.
      const npmScript=process.platform==='win32'?'':realpathSync.native(binary);
      if(basename(npmScript)==='npm-cli.js'&&npmScript!==args[0]){
        command='node';args=[npmScript,...args];
        continue;
      }
      const installation=join(cwd,'node_modules','.package-lock.json');
      if(file(installation))paths.add(installation);
      // A tool's own operands may name reports it creates. Only an interpreter's
      // direct entry point has a known file-input role here.
      const program=basename(binary);
      const node=/^node(?:\.exe)?$/i.test(program);
      const interpreter=node||/^(python(?:\d+(?:\.\d+)?)?|dotnet)(?:\.exe)?$/i.test(program);
      const scriptIndex=node?nodeScriptIndex(args,name=>{
        childEnvironmentUnproven=true;
        if(name){
          const path=resolve(cwd,name);
          if(file(path))paths.add(path);
        }
      }):0;
      const first=args[scriptIndex];
      if(!interpreter||!first||!node&&first.startsWith('-'))break;
      const entry=resolve(cwd,first);
      if(!file(entry)){
        if(trackMissing&&node)missing.push(entry);
        break;
      }
      paths.add(entry);
      if(spec.affectedCheck&&/^affected-check-cli\.[jt]s$/.test(basename(entry))){
        const binding=spec.checkAdmission;
        // Let the launcher report an invalid selection as a project failure.
        const {commands}=planAffectedCheck(cwd,args[scriptIndex+1]??'',binding?checkComparisonBase(binding):undefined,binding?.candidate);
        for(const command of commands){
          const tool=executable(cwd,command.executable);
          if(tool)paths.add(tool);
          else fixturePrerequisites.push(`selected affected check executable ${JSON.stringify(command.executable)} (working directory ${logicalPath(cwd)})`);
        }
        break;
      }
      if(basename(entry)==='npm-cli.js'){
        const npmArgs=args.slice(scriptIndex+1);
        const separator=npmArgs.indexOf('--');
        const npmOptions=separator<0?npmArgs:npmArgs.slice(0,separator);
        const manifest=join(dirname(dirname(entry)),'package.json');
        if(file(manifest))paths.add(manifest);
        const projectManifest=join(cwd,'package.json');
        const [verb,target]=npmArgs;
        const testVerb=verb==='test'||verb==='t'||verb==='tst';
        const runVerb=verb==='run'||verb==='run-script'||verb==='rum'||verb==='urn';
        const script=testVerb?'test':runVerb?target:undefined;
        const suite=script==='test';
        const delivery=script==='test:delivery';
        const quality=script==='test:quality';
        const compilation=script==='build'||script==='check';
        const modeledScript=suite||delivery||quality||compilation;
        const project=file(projectManifest)?JSON.parse(readFileSync(projectManifest,'utf8')):undefined;
        const declarations:unknown=project?.herdrFactoryCheckInputs;
        const declaresTemporal=Array.isArray(declarations)&&declarations.some(input=>input?.environment==='TEMPORAL_CLI');
        const pythonQuality=project?.scripts?.['test:quality']==='python -m unittest discover -s test -p test_quality.py';
        const binding=spec.checkAdmission;
        reportInspectionFailure=!!binding&&((delivery||suite)&&declaresTemporal||(delivery||quality)&&pythonQuality);
        const fixtureCheck=reportInspectionFailure;
        const bindingProblem=(detail:string)=>fixtureCheck&&trackMissing?{
          digest:createHash('sha256').update(detail).digest('hex'),ready:false,
          fixturePrerequisites:[detail],
        }:undefined;
        const windows=process.platform==='win32';
        const shellProblem=windows?'npm script-shell or ComSpec. Configure the lifecycle to use Windows System32 cmd.exe.'
          :'npm script-shell. Configure the lifecycle to use /bin/sh.';
        const lifecyclePath=npmLifecyclePath(cwd,entry);
        const preloadProblem='Node preload configuration. Remove lifecycle node-options, NODE_OPTIONS or command preloads that can change fixture resolution.';
        // The independent config probe describes npm's default working directory and options.
        if(npmOptions.some(arg=>arg.startsWith('-')))
          return bindingProblem('npm lifecycle command options. Use the configured check command without npm configuration overrides.');
        let npmConfig:ReturnType<typeof npmLifecycle>;
        if(trackMissing&&script&&file(projectManifest)){
          const tool=npmScriptTool(projectManifest,script);
          if(tool){
            if(childEnvironmentUnproven)return bindingProblem(preloadProblem);
            npmConfig=npmLifecycle(cwd,binary,entry,lifecyclePath);
            if(!npmConfig)return bindingProblem(shellProblem);
            const selected=windows?windowsNpmTool(cwd,tool,file):posixShellTool(cwd,lifecyclePath,tool);
            if(selected)paths.add(selected);
            else missing.push(tool);
          }
        }
        const scriptArgs=npmArgs.slice(testVerb?1:2);
        const forwarded=scriptArgs[0]==='--'?scriptArgs.slice(1):scriptArgs;
        if(modeledScript&&project){
          if(['pre','post'].some(prefix=>project.scripts?.[prefix+script])){
            // Generic hooks keep the command opaque to passing receipts. Explicit
            // required files still govern when a fresh execution may start.
            if(trackMissing&&!fixtureCheck&&(suite||delivery)&&Array.isArray(declarations)){
              const operands=forwarded.map(arg=>arg.replaceAll('\\','/').replace(/^\.\//,''));
              const required=declarations.filter(input=>input?.required===true&&selectsDeclaredTool(input,delivery,operands));
              if(required.length){
                for(const input of required){
                  const path=declaredTool(cwd,input);
                  bindFixture(path,path??('environment variable '+input.environment));
                }
                const digest=createHash('sha256').update(JSON.stringify([required,fixturePrerequisites])).digest('hex');
                return {digest,ready:!fixturePrerequisites.length&&!missing.length,fixturePrerequisites};
              }
            }
            return bindingProblem(`npm lifecycle hooks for ${script}. Use the ordinary fixture check without pre/post hooks.`);
          }
          const testScript=delivery?'test:delivery':suite?'test':undefined;
          const usesNode=testScript&&/^node\s/.test(project.scripts?.[testScript]);
          if(testScript){
            if(childEnvironmentUnproven)return bindingProblem(preloadProblem);
            npmConfig??=npmLifecycle(cwd,binary,entry,lifecyclePath);
            if(!npmConfig)return bindingProblem(shellProblem);
            if(fixtureCheck&&!npmConfig.defaultNodeOptions)return bindingProblem(preloadProblem);
            paths.add(npmConfig.shell);
            if(usesNode){
              const selectedNode=lifecycleTool(cwd,lifecyclePath,'node');
              if(!selectedNode||!directExecutable(selectedNode))
                return bindingProblem((windows?'node.exe':'node')+' on the npm lifecycle PATH. Restore a direct Node executable.');
              paths.add(selectedNode);
            }
          }
          const combinedQuality=delivery&&forwarded.includes('--quality');
          const usesPython=(quality||combinedQuality)&&pythonQuality;
          if(usesPython&&(project.scripts?.['pretest:quality']||project.scripts?.['posttest:quality']))
            return bindingProblem('npm lifecycle hooks for test:quality. Use the ordinary quality check without pre/post hooks.');
          if(!testScript&&usesPython){
            if(childEnvironmentUnproven)return bindingProblem(preloadProblem);
            npmConfig??=npmLifecycle(cwd,binary,entry,lifecyclePath);
            if(!npmConfig)return bindingProblem(shellProblem);
            if(fixtureCheck&&!npmConfig.defaultNodeOptions)return bindingProblem(preloadProblem);
            paths.add(npmConfig.shell);
          }
          if(usesPython){
            const python=lifecycleTool(cwd,lifecyclePath,'python');
            const interpreter=(windows?'python.exe':'python')+' on the npm lifecycle PATH';
            if(python&&!directExecutable(python))
              return bindingProblem(`${interpreter}. Replace the selected launcher ${python} with a direct ${windows?'Windows ':''}Python executable.`);
            requirePython(python,interpreter,lifecyclePath);
          }
          const operands=forwarded.map(arg=>arg.replaceAll('\\','/').replace(/^\.\//,''));
          let checksTemporal=false;
          if(Array.isArray(declarations))for(const declared of declarations){
            if(!declared||typeof declared.path!=='string'||!declared.path||
              typeof declared.testPathPrefix!=='string'||!declared.testPathPrefix||
              !(delivery?declared.required!==true||declared.delivery===true:
                suite&&operands.some(operand=>operand.startsWith(declared.testPathPrefix))))continue;
            if(childEnvironmentUnproven&&declared.environment==='TEMPORAL_CLI')return bindingProblem(preloadProblem);
            if(declared.delivery===true&&declared.environment==='TEMPORAL_CLI'){
              checksTemporal=true;
            }else{
              const input=declaredTool(cwd,declared);
              if(declared.required===true)bindFixture(input,input??('environment variable '+declared.environment));
              else if(input&&file(input))paths.add(input);
            }
          }
          if(checksTemporal){
            const override=process.env.TEMPORAL_CLI;
            const input=override===undefined?defaultTemporalFixtureCli(cwd):resolveTemporalFixtureOverride(override,cwd,lifecyclePath);
            if(bindFixture(input,input??`TEMPORAL_CLI=${override} (use a directly launchable Temporal executable)`))
              probeFixture(input,lifecyclePath,'Temporal CLI','Restore the qualified Temporal executable or point TEMPORAL_CLI to it.');
          }
        }
      }
      const workspaceIndex=scriptIndex+1+Number(/^--(?:exclusive|shared)=[a-f0-9]{64}$/.test(args[scriptIndex+1]??''));
      const workspace=args[workspaceIndex],child=args[workspaceIndex+1];
      if(!/^serialized-check-cli\.[jt]s$/.test(basename(entry))||!workspace||!child)break;
      cwd=resolve(cwd,workspace);
      command=child;
      args=args.slice(workspaceIndex+2);
    }
    const hash=createHash('sha256');
    for(const path of paths){
      let contents:Buffer;
      try{contents=readFileSync(path);}
      catch(error){
        const fixture=fixturePaths.get(path);
        if(fixture&&fixture!==path)throw new Error(`${fixture}: ${String(error)}`);
        throw error;
      }
      hash.update(JSON.stringify([logicalPath(path),createHash('sha256').update(contents).digest('hex')]));
    }
    if(trackMissing)hash.update(JSON.stringify([...missing,...fixturePrerequisites]));
    else if(fixturePrerequisites.length)return;
    // For a launch error, compare the same file digest on recovery so unchanged
    // files cannot re-admit a failing tool outside the contained worker.
    fixturePrerequisites.push(...failedFixtureLaunches);
    return {digest:hash.digest('hex'),ready:missing.length===0&&fixturePrerequisites.length===0,fixturePrerequisites};
  }catch(error){
    if(reportInspectionFailure){
      const reason=error instanceof NpmLifecycleTimeout?error.message:`${String(error)}. Restore read access to the reported input and retry.`;
      const detail=`${fixtureInspectionFailure} ${reason}`;
      return {digest:undefined,ready:false,inspectionFailure:detail,
        fixturePrerequisites:[detail]};
    }
    // Unavailable file evidence cannot authorize reuse.
  }
}

function npmScriptTool(manifest:string,name:string):string|undefined{
  const command:unknown=JSON.parse(readFileSync(manifest,'utf8')).scripts?.[name];
  if(typeof command!=='string')return;
  const text=command.trim();
  // cmd.exe /s /c consumes the outer quote pair around a quoted command line.
  const windows=process.platform==='win32';
  const commandLine=windows&&text.startsWith('""')&&text.endsWith('"')?text.slice(1,-1):text;
  // Infer external launchers for simple commands. The command shell runs its built-ins itself.
  // A backslash escapes in sh, so only Windows reads it as part of a path.
  const match=(windows
    ?/^(?:"((?:[A-Za-z]:[\\/])?[\w.\\/ -]+)"|((?:[A-Za-z]:[\\/])?[\w.\\/-]+))(?:\s+[\w./:@=-]+)*$/
    :/^(?:"([\w./ -]+)"|([\w./-]+))(?:\s+[\w./:@=-]+)*$/).exec(commandLine);
  const tool=match?.[1]??match?.[2];
  return tool&&!(windows?cmdBuiltins.has(tool.toLowerCase()):shBuiltins.has(tool))?tool:undefined;
}

function windowsNpmTool(cwd:string,tool:string,file:(path:string)=>boolean):string|undefined{
  // An explicit path resolves from the package directory without a PATH search.
  if(/[\\/]/.test(tool))return resolveWindowsNpmTool(cwd,[cwd],tool,file);
  const directories=[cwd];
  for(let parent=cwd;;parent=dirname(parent)){
    directories.push(join(parent,'node_modules','.bin'));
    if(parent===dirname(parent))break;
  }
  directories.push(...(process.env.PATH??'').split(delimiter).filter(Boolean));
  return resolveWindowsNpmTool(cwd,directories,tool,file);
}

function resolveWindowsNpmTool(cwd:string,directories:string[],tool:string,file:(path:string)=>boolean):string|undefined{
  const extensions=extname(tool)?['']:(process.env.PATHEXT??'.COM;.EXE;.BAT;.CMD').split(delimiter).filter(Boolean);
  for(const directory of directories)for(const extension of extensions){
    const path=resolve(cwd,directory,tool+extension);
    if(file(path))return path;
  }
}
