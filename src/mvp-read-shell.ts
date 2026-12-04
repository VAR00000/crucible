import {spawnSync} from 'node:child_process';
import {lstatSync} from 'node:fs';
import {resolve} from 'node:path';
import {checkReadGlob,ReadScopeError,type ReadScope} from './mvp-read-scope.ts';
import {installedGit} from './windows-long-paths.ts';

const shellTools=new Set(['bash','powershell','pwsh','powershell_command','exec_command','shell_command','shell']);
export const isShellTool=(name:string)=>shellTools.has(name);
const commandKeys=['command','cmd','script','code'];
const numeric=/^\d+$/;
const unexpected=(what:string)=>{throw new ReadScopeError(undefined,what);};

/** Resolve the shell tool's base directory before considering any command or delegated helper. */
export function shellReadInput(scope:ReadScope,args:Record<string,unknown>,allowWorkdir:boolean,nativeCwd:string){
 const keys=commandKeys.filter(key=>Object.hasOwn(args,key));
 const command=keys.length===1?args[keys[0]!]:undefined;
 if(typeof command!=='string'||!command.trim())return unexpected('a single shell command');
 for(const [key,value] of Object.entries(args)){
  if(keys.includes(key)||key==='workdir'&&allowWorkdir&&typeof value==='string')continue;
  if(key==='description'&&typeof value==='string'||['timeout','timeout_ms','yield_time_ms','max_output_tokens'].includes(key)&&typeof value==='number'
   ||['async','login','tty','run_in_background'].includes(key)&&value===false||key==='sandbox_permissions'&&value==='use_default'
   ||key==='mode'&&value==='sync')continue;
  unexpected('a supported shell argument instead of '+JSON.stringify(key));
 }
 const workdir=args.workdir as string|undefined;
 const realCwd=workdir===undefined?scope.workspace:scope.target(scope.assignedCwd,workdir,'workdir');
 const cwd=workdir===undefined?nativeCwd:resolve(scope.assignedCwd,workdir);
 return {command:command.trim(),cwd,realCwd};
}

type Token={value:string;quoted:boolean;comma?:true};
type Segment={tokens:Token[];piped:boolean};
const shellToken=/'[^']*'|"[^"]*"|&&|\|\||[;|,]|[0-9]+,[0-9]+p(?=\s|$)|[^\s'"&,;|]+/g;
const operator=/^(?:&&|\|\||;|\|)$/;

function tokenize(script:string):Segment[]{
 // This grammar is shared by Windows PowerShell and the native Bash tools. Avoid expansions
 // and metacharacters whose interpretation can change between the guard and either shell.
 if(/[><\x60$%!^#\r\n\x00-\x08\x0b\x0c\x0e-\x1f\u2018-\u201f]/.test(script))
  return unexpected('literal shell arguments without expansion, redirection or multiline scripts');
 const segments:Segment[]=[];
 let segment:Segment={tokens:[],piped:false},end=0,previousDelimiter=true;
 for(const match of script.matchAll(shellToken)){
  const raw=match[0],offset=match.index!,quoted=/^["']/.test(raw);
  const delimiter=operator.test(raw)||raw===',';
  if(script.slice(end,offset).trim()||offset===end&&!delimiter&&!previousDelimiter)
   return unexpected('separate shell arguments with balanced quotes');
  end=offset+raw.length;previousDelimiter=delimiter;
  if(operator.test(raw)){
   if(!segment.tokens.length)return unexpected('a known command on each side of a shell operator');
   segments.push(segment);segment={tokens:[],piped:raw==='|'};continue;
  }
  const value=quoted?raw.slice(1,-1):raw;
  if(!quoted&&/[(){}\u2013-\u2015]/.test(value)||raw.startsWith('"')&&/\\(?:$|[\\"])/.test(value))
   return unexpected('literal shell arguments with unambiguous quoting');
  segment.tokens.push({value,quoted,...(raw===','?{comma:true as const}:{})});
 }
 if(script.slice(end).trim()||!segment.tokens.length)return unexpected('a complete shell command');
 segments.push(segment);
 return segments;
}

function checkPaths(scope:ReadScope,cwd:string,paths:Token[],kind?:'literal'|'tree'|'git-path',literal=false,ignoreGitMetadata=false){
 for(const token of paths){
  if(token.comma||token.value==='-'||/^[~-]/.test(token.value)||!literal&&/[\[\]{}]/.test(token.value))
   throw new ReadScopeError(token.value,'must be a literal shell path without expansion or ambiguous operands');
  scope.target(cwd,token.value,kind,ignoreGitMetadata);
 }
}

function powershellRead(scope:ReadScope,cwd:string,name:string,tokens:Token[]){
 const commands:Record<string,string[]>={
  'get-content':['-totalcount','-tail','-raw'],
  'get-childitem':['-name','-file','-directory','-force','-recurse','-depth'],
  'get-item':['-force'],
  'test-path':[],
  'select-string':['-pattern','-casesensitive','-simplematch','-list'],
 };
 let literal=false,recursive=false,wantsPath=false,pattern=false,hadPathOption=false;
 const paths:Token[]=[];
 for(let index=0;index<tokens.length;index++){
  const token=tokens[index]!,option=token.value.toLowerCase();
  if(token.comma){
   if(wantsPath||!paths.length)return unexpected('a literal path on both sides of each comma');
   wantsPath=true;continue;
  }
  if(!token.quoted&&option.startsWith('-')){
   if(wantsPath)return unexpected('a literal path after the path option or comma');
   if(option==='-path'||option==='-literalpath'){
    if(hadPathOption||paths.length)return unexpected('a single PowerShell path parameter');
    hadPathOption=true;literal=option==='-literalpath';wantsPath=true;continue;
   }
   if(!commands[name]!.includes(option))return unexpected('a supported '+name+' option instead of '+JSON.stringify(token.value));
   if(option==='-recurse'||option==='-depth')recursive=true;
   if(['-totalcount','-tail','-depth'].includes(option)&&!numeric.test(tokens[++index]?.value??''))
    return unexpected('a numeric value for '+option);
   if(option==='-pattern'){
    const value=tokens[++index];
    if(!value||value.comma||!value.quoted&&/^-/.test(value.value)||pattern)
     return unexpected('one literal Select-String pattern');
    pattern=true;
   }
   continue;
  }
  if(name==='select-string'&&!pattern&&!wantsPath&&!paths.length){pattern=true;continue;}
  if(paths.length&&!wantsPath)return unexpected('comma-separated PowerShell paths');
  paths.push(token);wantsPath=false;
 }
 if(wantsPath||!paths.length&&name!=='get-childitem'||name==='select-string'&&!pattern)
  return unexpected('explicit PowerShell paths and required arguments');
 checkPaths(scope,cwd,paths.length?paths:[{value:'.',quoted:false}],recursive?'tree':'literal',literal);
}

export interface GitReadBinding {branch:string;base?:string}

const objectId=/^[a-f0-9]{7,64}$/i;
const fullObjectId=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const rangeSeparator=/\.{2,3}/;
const revisionPart=/^([^~^]+)((?:[~^]\d*)*)$/;
const gitDisplay=new Set(['--no-ext-diff','--no-textconv','--stat','--name-only','--name-status','--numstat','--summary','--check',
 '--oneline','--no-decorate','--ignore-submodules=none','--no-renames']);
const gitRedirects=['GIT_DIR','GIT_COMMON_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY',
 'GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE','GIT_GRAFT_FILE','GIT_SHALLOW_FILE','GIT_REPLACE_REF_BASE'];

function revisionArgument(value:string,binding?:GitReadBinding){
 const terms=value.split(rangeSeparator);
 return terms.length<=2&&terms.every(term=>{
  const ref=revisionPart.exec(term)?.[1];
  return ref!==undefined&&(ref==='HEAD'||objectId.test(ref)||!!binding&&(ref===binding.branch||ref===`refs/heads/${binding.branch}`));
 });
}

function checkGitHistory(scope:ReadScope,cwd:string,revisions:string[],binding:GitReadBinding|undefined,noReplace:boolean){
 if(revisions.length&&!binding)return unexpected('a captured Git branch for history reads');
 const executable=installedGit(cwd),options={cwd,encoding:'utf8' as const,windowsHide:true,timeout:2500,maxBuffer:64*1024,
  env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'}};
 const git=(args:string[],input?:string)=>spawnSync(executable,['--no-replace-objects',...args],{...options,input});
 const layout=git(['rev-parse','--path-format=absolute','--show-toplevel','--git-path','objects/info/alternates','--git-path','info/grafts']);
 const [root,alternates,grafts]=layout.stdout?.trim().split(/\r?\n/)??[];
 if(layout.status!==0||!root||!alternates||!grafts||scope.target(cwd,root,'workdir')!==scope.workspace)
  return unexpected('Git history in the assigned worktree');
 if([alternates,grafts].some(path=>lstatSync(path,{throwIfNoEntry:false})))
  return unexpected('Git history without alternate object stores or grafts');
 if(!noReplace){
  const replacements=git(['for-each-ref','--count=1','refs/replace/']);
  if(replacements.status!==0||replacements.stdout.trim())return unexpected('Git history with replacement objects disabled');
 }
 if(!revisions.length||!binding)return;
 const anchors=[`refs/heads/${binding.branch}`];
 if(binding.base&&fullObjectId.test(binding.base))anchors.push(binding.base);
 const requested=[...new Set(revisions.flatMap(argument=>argument.split(rangeSeparator)
  .flatMap(term=>[term.split(/[~^]/,1)[0]!,term])))];
 const terms=[...new Set([...anchors,...requested])];
 // Query the exact object type. Peeling an annotated tag would also admit its unrelated tag text.
 const objects=git(['cat-file','--batch-check=%(objectname) %(objecttype)'],terms.join('\n')+'\n');
 const rows=objects.stdout?.trimEnd().split(/\r?\n/)??[];
 if(objects.status!==0||objects.stderr||rows.length!==terms.length)return unexpected('Git revisions the guard can resolve unambiguously');
 const commits=new Map(terms.flatMap((term,index)=>{
  const [hash,type]=rows[index]!.split(' ');
  return hash&&type==='commit'&&fullObjectId.test(hash)?[[term,hash] as const]:[];
 }));
 const tips=anchors.flatMap(anchor=>commits.get(anchor)??[]),checked=new Set<string>();
 for(const revision of requested){
  const hash=commits.get(revision);
  if(!hash||!checked.has(hash)&&!tips.some(tip=>hash===tip||git(['merge-base','--is-ancestor',hash,tip]).status===0))
   throw new ReadScopeError(revision,'must name a commit reachable from the assigned Git branch or base');
  checked.add(hash);
 }
}

function gitCommand(scope:ReadScope,cwd:string,tokens:Token[],canWrite:boolean,binding?:GitReadBinding):'read'|'write'{
 if(gitRedirects.some(name=>process.env[name]))return unexpected('Git without repository, index or object store overrides');
 if(tokens[0]?.value==='-C'){
  const location=tokens[1];
  if(!location)return unexpected('an explicit Git working directory');
  if(scope.target(cwd,location.value,'workdir')!==scope.workspace)
   throw new ReadScopeError(location.value,'must be the assigned worktree for git -C');
  cwd=resolve(cwd,location.value);
  tokens=tokens.slice(2);
 }
 if(tokens[0]?.value==='--no-pager')tokens=tokens.slice(1);
 const noReplace=tokens[0]?.value==='--no-replace-objects';
 if(noReplace)tokens=tokens.slice(1);
 const operation=tokens.shift()?.value;
 const values=tokens.map(token=>token.value);
 const separator=values.indexOf('--');
 const flags=separator===-1?values:values.slice(0,separator);
 const paths=separator===-1?[]:tokens.slice(separator+1);
 const revision=(value:string)=>revisionArgument(value,binding);
 if(scope.target(cwd,'.','workdir')!==scope.workspace)
  throw new ReadScopeError(cwd,'must be the assigned worktree for Git commands');
 if(canWrite&&operation==='add'){
  const files=separator===-1?tokens:paths;
  if(!files.length||separator>0)return unexpected('literal Git add targets');
  checkPaths(scope,cwd,files,'git-path');
  return 'write';
 }
 if(canWrite&&operation==='commit'&&values.length===2&&values[0]==='-m'&&tokens[1]!.quoted)return 'write';
 if(operation==='rev-parse'&&separator===-1&&flags.length&&flags.every(value=>['--short','--abbrev-ref','--show-toplevel'].includes(value)||revision(value))){
  const terms=flags.filter(revision);
  if(terms.length)checkGitHistory(scope,cwd,terms,binding,noReplace);
  return 'read';
 }
 if(operation==='status'&&flags.every(value=>/^(?:-s|-b|-sb|--short|--porcelain|--branch)$/.test(value))){
  checkPaths(scope,cwd,paths,'git-path');return 'read';
 }
 if(operation==='ls-files'&&flags.every(value=>['-z','--cached','--stage','--others','--exclude-standard'].includes(value))){
  checkPaths(scope,cwd,paths,'git-path');return 'read';
 }
 const blame=operation==='blame'&&separator!==-1&&paths.length===1&&flags.every(value=>/^-L\d+,\d+$/.test(value)||revision(value));
 const display=(operation==='diff'||operation==='show'||operation==='log')&&
  (operation==='log'||flags.includes('--no-ext-diff')&&flags.includes('--no-textconv'))&&
  flags.every(value=>gitDisplay.has(value)||revision(value)||/^(?:-\d+|--max-count=\d+|--(?:format|pretty)=[^\s]+)$/.test(value));
 if(blame||display){
  checkPaths(scope,cwd,paths,'git-path');
  const terms=flags.filter(revision);
  checkGitHistory(scope,cwd,terms.length||operation==='diff'?terms:['HEAD'],binding,noReplace);
  return 'read';
 }
 return unexpected('a supported Git operation and literal path arguments');
}

const readers:Record<string,{flags?:RegExp;numbers?:string[];patterns?:number;stdin?:boolean;max?:number;tree?:boolean}>={
 cat:{flags:/^(?:-n|--number)$/},type:{},
 head:{flags:/^-\d+$/,numbers:['-n','--lines','-c','--bytes'],stdin:true},
 tail:{flags:/^-\d+$/,numbers:['-n','--lines','-c','--bytes'],stdin:true},
 wc:{flags:/^-[clmw]+$/,stdin:true},ls:{flags:/^-[al]+$/},dir:{},
 sort:{flags:/^-[nru]+$/,stdin:true},uniq:{flags:/^-[cdu]+$/,stdin:true,max:1},
 grep:{flags:/^(?:-[nriFlcHE]+|--line-number|--recursive|--ignore-case|--fixed-strings)$/,patterns:1,stdin:true},
 sed:{flags:/^-n$/,patterns:1,stdin:true},
 rg:{flags:/^(?:-[niFlcS]+|--files|--line-number|--ignore-case|--fixed-strings|--files-with-matches|--hidden|--no-ignore|--no-heading|--heading|--count|--smart-case|--no-config)$/,
  numbers:['-m','--max-count','-A','-B','-C','--after-context','--before-context','--context'],patterns:1,tree:true},
};

function fileReader(scope:ReadScope,cwd:string,name:string,tokens:Token[],piped:boolean){
 const spec=readers[name]!,paths:Token[]=[];
 let patterns=spec.patterns??0,positional=false,recursive=spec.tree===true,noConfig=false,noIgnore=false,includesHidden=false,hasGlob=false;
 for(let index=0;index<tokens.length;index++){
  const token=tokens[index]!,value=token.value;
  if(!positional&&value==='--'&&!token.quoted){positional=true;continue;}
  if(!positional&&value.startsWith('-')){
   if(token.quoted)return unexpected('unquoted static options and literal operands');
   if(spec.flags?.test(value)){
    if(name==='rg'&&value==='--files')patterns=0;
    if(name==='rg'&&value==='--no-config')noConfig=true;
    if(value==='--no-ignore')noIgnore=true;
    if(value==='--hidden')includesHidden=true;
    if(name==='grep'&&(value==='--recursive'||/^-[a-zA-Z]*r/.test(value)))recursive=true;
    continue;
   }
   if(spec.numbers?.includes(value)&&numeric.test(tokens[index+1]?.value??'')){index++;continue;}
   if(name==='rg'&&['-g','--glob','--iglob','-t','--type','-T','--type-not'].includes(value)){
    const filter=tokens[++index];
    if(!filter||filter.comma||filter.value.startsWith('-')||!filter.quoted&&/[\[\]*?{}]/.test(filter.value))
     return unexpected('a quoted ripgrep filter');
    if(['-g','--glob','--iglob'].includes(value)){checkReadGlob(filter.value);hasGlob=true;}
    else if(!/^[\w-]+$/.test(filter.value)||filter.value.startsWith('-'))return unexpected('a named ripgrep file type');
    continue;
   }
   return unexpected('a supported '+name+' option instead of '+JSON.stringify(value));
  }
  positional=true;
  if(patterns){
   if(token.comma||!token.quoted&&/[\[\]*?~]/.test(value)||
    name==='sed'&&(tokens[0]?.value!=='-n'||!/^\d+(?:,\d+)?p$/.test(value)))
    return unexpected('a literal '+name+' pattern');
   patterns--;continue;
  }
  paths.push(token);
 }
 if(patterns||spec.max!==undefined&&paths.length>spec.max)
  return unexpected('the supported '+name+' argument shape');
 if(name==='rg'&&!noConfig&&process.env.RIPGREP_CONFIG_PATH)
  return unexpected('rg --no-config when ripgrep has an external configuration');
 if(piped){
  if(spec.stdin&&!paths.length&&!recursive)return;
  return unexpected('a known pipeline reader that takes input only from the preceding command');
 }
 if(!paths.length&&(name==='ls'||name==='dir'||name==='rg'||name==='grep'&&recursive))
  paths.push({value:'.',quoted:false});
 if(!paths.length)return unexpected('explicit read paths or a known pipeline source');
 // Ripgrep ignore files and command-line globs can explicitly include hidden directories.
 const ignoreGitMetadata=name==='rg'&&noIgnore&&!includesHidden&&!hasGlob;
 checkPaths(scope,cwd,paths,recursive?'tree':'literal',false,ignoreGitMetadata);
}

export function checkShellRead(scope:ReadScope,cwd:string,script:string,powershell:boolean,canWrite:boolean,git?:GitReadBinding):'read'|'write'{
 const segments=tokenize(script);
 let write=false;
 for(const {tokens,piped} of segments){
  const command=tokens.shift()!,name=command.value;
  const cmdlet=/^(?:get-content|get-childitem|get-item|test-path|select-string)$/i.test(name);
  if(command.quoted||!powershell&&!cmdlet&&tokens.some(token=>!token.quoted&&token.value.includes('\\')))
   return unexpected('an allow-listed command and unambiguous quoting for Windows paths');
  if(Object.hasOwn(readers,name)){fileReader(scope,cwd,name,tokens,piped);continue;}
  if(piped)return unexpected('a known pipeline reader');
  if(cmdlet){powershellRead(scope,cwd,name.toLowerCase(),tokens);continue;}
  if(name==='git'){
   if(gitCommand(scope,cwd,tokens,canWrite&&segments.length===1,git)==='write')write=true;
   continue;
  }
  if(name==='cd'&&tokens.length===1){
   if(scope.target(cwd,tokens[0]!.value,'workdir')!==scope.target(cwd,'.','workdir')||resolve(cwd,tokens[0]!.value)!==cwd)
    throw new ReadScopeError(tokens[0]!.value,'would change the shell working directory. Supply a path to the read command');
   continue;
  }
  if(name==='pwd'&&!tokens.length||name==='echo'&&tokens.every(token=>!token.comma&&(token.quoted||!/[~*?[\]]/.test(token.value))))continue;
  return unexpected('an allow-listed read command. '+JSON.stringify(name)+' has no proven file targets');
 }
 return write?'write':'read';
}
