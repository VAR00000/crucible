import {posix} from 'node:path';

/**
 * What a check's command runs in the end. A check is often one script, such as `npm run check`, and the tools stand in there. Only reads:
 * nothing is run. The text comes from the repository, so every loop here has a limit and no expression backtracks.
 */
export interface Reader {
  /** Tracked and new files, relative to the repository, with slashes. */
  files:readonly string[];
  /** Text of one of them. Undefined when it could not be read. */
  read:(file:string)=>string|undefined;
}
export interface Command {executable:string;args:readonly string[]}
export interface Followed {
  /** Commands that surely run: the check's own and those in package.json scripts. */
  commands:Command[];
  /** Text of shell scripts, build files and programs that the checks start. What it names may run or not. */
  texts:string[];
  /** Something was too large, missing or unreadable, so a tool that was not found may still run. */
  incomplete:boolean;
}

const limits={commands:2000,depth:20,line:10_000,files:100,/** Characters of mentioned files and words looked at, all together. */work:2_000_000};
const base=(path:string)=>path.slice(Math.max(path.lastIndexOf('/'),path.lastIndexOf('\\'))+1);
const program=(path:string)=>base(path).replace(/\.(?:exe|cmd|bat)$/i,'').toLowerCase();
const within=(dir:string,file:string)=>posix.normalize(posix.join(dir,file.replaceAll('\\','/'))).replace(/(.)\/$/,'$1');
const named=(args:readonly string[])=>args.filter(arg=>!arg.startsWith('-'));
/** Words before the program, such as `CI=1` and `!`. */
const lead=/^(?:!|\{|exec|time|call|env|cross-env|[A-Za-z_]\w*=[^]*)$/;
/** Commands that name a tool or its folder without running it. */
const bystander=/^(?:echo|printf|cd|pushd|set|export|exit|test|command|which|where|type|hash|\[+|rm|rimraf|del|rd|rmdir|mkdir|cp|copy|mv|move|ls|dir|cat|touch|grep|git|wait-on)$/;
const packageManager=/^(?:npm|pnpm|yarn|bun)$/;
const buildFiles:readonly (readonly [RegExp,RegExp])[]=[
  [/^g?make$/,/^(?:gnu)?makefile$|\.mk$/i],[/^just$/,/^\.?justfile$|\.just$/i],[/^task$/,/^taskfile\.(?:dist\.)?ya?ml$/i],[/^composer$/,/^composer\.json$/],[/^deno$/,/^deno\.jsonc?$/],
  [/^tox$/,/^(?:tox\.ini|setup\.cfg|pyproject\.toml)$/],[/^nox$/,/^noxfile\.py$/],[/^(?:hatch|poe|pdm)$/,/^pyproject\.toml$/],[/^inv(?:oke)?$/,/^tasks\.py$/],
  [/^gradlew?$/,/^build\.gradle(?:\.kts)?$/],[/^mvnw?$/,/^pom\.xml$/],[/^rake$/,/^rakefile$/i],[/^pre-commit$/,/^\.pre-commit-config\.ya?ml$/],
  [/^lefthook$/,/^\.?lefthook\.ya?ml$/],[/^(?:nx|turbo|lerna)$/,/^(?:package|project|nx|turbo)\.json$/],
];
const shellFile=/\.(?:sh|bash|zsh|ps1|cmd|bat|mk)$/i,programFile=/\.(?:sh|bash|zsh|ps1|cmd|bat|mk|[cm]?[jt]s|py|rb|php|pl)$|^[^.]+$/i;

/** The commands in one line for a shell. Quoted text stays one word. */
export function shellCommands(line:string):Command[]{
  const parts:string[][]=[[]];
  let word:string|undefined,quote='';
  const end=()=>{if(word!==undefined)parts.at(-1)!.push(word);word=undefined;};
  for(let at=0;at<line.length;at++){
    const char=line[at]!;
    if(char==='\\'&&quote!=="'"&&/["'\\\s]/.test(line[at+1]??''))word=(word??'')+line[++at]!;
    else if(quote){if(char===quote)quote='';else word+=char;}
    else if(char==='"'||char==="'"){quote=char;word??='';}
    else if(/\s/.test(char)&&char!=='\n')end();
    else if(/[;|&()\n]/.test(char)){end();if(parts.at(-1)!.length)parts.push([]);}
    else word=(word??'')+char;
  }
  end();
  return parts.flatMap(words=>{
    // Where the output goes is no word of the command.
    words=words.filter((item,index)=>!/^\d*[<>]/.test(item)&&!/^\d*[<>]+$/.test(words[index-1]??''));
    const start=words.findIndex((item,index)=>!lead.test(item)&&!(item==='command'&&!words[index+1]?.startsWith('-')));
    return start<0?[]:[{executable:words[start]!,args:words.slice(start+1)}];
  });
}

export function followScripts(start:readonly Command[],{files,read}:Reader):Followed{
  const found:Followed={commands:[],texts:[],incomplete:false},known=new Set(files),scripts=new Map<string,Record<string,unknown>|undefined>(),done=new Set<string>(),mentioned=new Set<string>(),built=new Set<RegExp>();
  const lost=()=>{found.incomplete=true;};
  let work=0;
  const spend=(amount:number)=>{work += amount;if(work>limits.work)lost();return work<=limits.work;};
  const manifests=files.filter(file=>base(file)==='package.json');
  function manifest(file:string){
    if(!scripts.has(file)){
      let value:{name?:unknown;scripts?:unknown}|undefined;
      try{value=JSON.parse(((known.has(file)?read(file):undefined)??'').replace(/^\uFEFF/,'')) as typeof value;}catch{/* Undefined below. */}
      scripts.set(file,value&&typeof value==='object'?{name:value.name,scripts:value.scripts&&typeof value.scripts==='object'?value.scripts:{}}:undefined);
    }
    return scripts.get(file) as {name:unknown;scripts:Record<string,unknown>}|undefined;
  }
  /** The build file of such a tool, wherever it is. */
  function build(tool:string){
    for(const [runner,file] of buildFiles)if(runner.test(tool)&&!built.has(runner)){
      built.add(runner);
      const own=files.filter(item=>file.test(base(item)));
      if(own.length)own.slice(0,limits.files+1).forEach(mention);else lost();
    }
  }
  function mention(file:string){
    if(mentioned.has(file))return;
    mentioned.add(file);
    const text=mentioned.size>limits.files?undefined:read(file);
    if(text===undefined)return lost();
    if(!spend(text.length))return;
    // A comment, also one that turns a linter off, starts no tool.
    const comment=/\.(?:[cm]?[jt]s|php|gradle|kts)$/i.test(file)?/^(?:\/\/|\/?\*)/:/^(?:#|::)/;
    const lines=text.split('\n').filter(line=>!comment.test(line.trimStart())).join('\n').replace(/\b(?:eslint|biome|oxlint)-(?:disable|enable|ignore)\b/g,'');
    found.texts.push(lines);
    for(const [word] of lines.matchAll(/[\w./\\-]+/g)){
      if(/[./]/.test(word)&&word.length<=500)for(const own of [within('.',word),within(posix.dirname(file),word)])if(runnable(own))mention(own);
      // In a program, a word such as "make" is mostly no command.
      if(shellFile.test(file)||/^[^.]+$/.test(base(file)))build(program(word));
    }
    if(/\b(?:npm|pnpm|yarn|bun)\b/.test(lines)&&!base(file).startsWith('package.'))for(const own of manifests)mention(own);
  }
  const runnable=(file:string)=>known.has(file)&&programFile.test(base(file))&&!/\.(?:test|spec)\./i.test(file);
  /** A script of package.json with what runs before and after it. False when there is none. */
  function script(file:string,name:string,depth:number):boolean{
    const own=manifest(file)?.scripts,[before,after,...more]=name.replaceAll('**','*').split('*');
    if(!own||more.length)return false;
    const names=after===undefined?(Object.hasOwn(own,name)?['pre'+name,name,'post'+name]:[]):
      Object.keys(own).filter(item=>item.length>=before!.length+after.length&&item.startsWith(before!)&&item.endsWith(after));
    for(const item of names){
      const text=Object.hasOwn(own,item)?own[item]:undefined;
      if(typeof text!=='string'||done.has(file+' '+item))continue;
      done.add(file+' '+item);
      line(text,posix.dirname(file),depth);
    }
    return names.length>0;
  }
  function packageScript(manager:string,args:readonly string[],dir:string,depth:number):boolean{
    const names:string[]=[];
    let from=[within(dir,'package.json')];
    for(let index=0;index<args.length&&args[index]!=='--';index++){
      const arg=args[index]!,equals=arg.startsWith('-')?arg.indexOf('='):-1,option=equals<0?arg:arg.slice(0,equals),value=()=>equals<0?args[++index]??'':arg.slice(equals+1);
      if(/^(?:--prefix|--dir|--cwd|-C)$/.test(option))from=[within(within(dir,value()),'package.json')];
      else if(/^(?:-w|--workspace|-F|--filter)$/.test(option)&&!(manager==='pnpm'&&option==='-w')){
        const wanted=value();
        from=manifests.filter(file=>posix.dirname(file)===within('.',wanted)||manifest(file)?.name===wanted);
        // A pattern: some of the packages, and nobody here says which.
        if(!from.length){manifests.forEach(mention);return true;}
      }else if(/^(?:-ws|--workspaces|-r|--recursive)$/.test(option))from=manifests;
      else if(!arg.startsWith('-'))names.push(arg);
    }
    if(names[0]==='workspaces'){from=manifests;names.splice(0,names[1]==='foreach'?2:1);}
    if(names[0]==='workspace'){from=manifests.filter(file=>manifest(file)?.name===names[1]);names.splice(0,2);}
    // The value of an unknown option before it, as in `npm --loglevel error run check`.
    if(args[0]?.startsWith('-')&&/^run(?:-script)?$/.test(names[1]??''))names.shift();
    const asked=/^run(?:-script)?$/.test(names[0]??'');
    if(asked)names.shift();
    const name=!asked&&/^(?:t|tst)$/.test(names[0]??'')?'test':names[0];
    // `npm audit` is no script, while `yarn check` may be one.
    if(!name||!asked&&manager==='npm'&&!/^(?:test|start)$/.test(name))return false;
    if(from.length>limits.files)lost();
    const ran=from.slice(0,limits.files).map(file=>script(file,name,depth)).some(Boolean);
    if(!ran&&(asked||/^(?:test|start)$/.test(name)||from.some(file=>known.has(file)&&!manifest(file))))lost();
    return ran||asked;
  }
  function line(text:string,dir:string,depth:number){
    if(text.length>limits.line)return lost();
    let place=dir;
    for(const command of shellCommands(text)){
      if(/^(?:cd|pushd)$/i.test(command.executable))place=within(place,named(command.args)[0]??'.');
      else follow(command,place,depth+1);
    }
  }
  function follow(command:Command,dir:string,depth:number){
    if(depth>limits.depth||found.commands.length>=limits.commands)return lost();
    const {executable,args}=command,name=program(executable);
    if(!/[\\/]/.test(executable)&&bystander.test(name))return;
    if(/^(?:docker|podman)$/.test(name)){
      // What runs in a container is not known here.
      if(args.some(arg=>/^(?:run|exec)$/.test(arg)))lost();
      return;
    }
    if(/^(?:(?:ba|z|da)?sh|cmd|powershell|pwsh)$/.test(name)){
      const at=args.findIndex(arg=>/^(?:-[a-z]*c|\/c|-command)$/i.test(arg));
      if(at>=0)return line(args.slice(at+1).join(' '),dir,depth);
    }
    found.commands.push(command);
    // The program may stand behind another one, as in `npx run-s`, `timeout 600 npm run check` or `python -m tox`.
    const words=[executable,...args];
    for(const [index,word] of words.entries()){
      const tool=program(word),rest=words.slice(index+1);
      if(!spend(words.length-index))return;
      if(packageManager.test(tool)&&packageScript(tool,rest,dir,depth))break;
      if(/^(?:run-s|run-p|npm-run-all2?)$/.test(tool)){
        for(const item of named(rest))if(!script(within(dir,'package.json'),item.split(' ',1)[0]!,depth))lost();
        break;
      }
      if(tool==='concurrently'){
        for(const item of named(rest))if(!/^(?:npm|pnpm|yarn|bun):/.test(item))line(item,dir,depth);
          else if(!script(within(dir,'package.json'),item.slice(item.indexOf(':')+1),depth))lost();
        break;
      }
      if(tool==='node'&&rest[0]==='--run'&&!script(within(dir,'package.json'),rest[1]??'',depth))lost();
      build(tool);
      // Programs of the repository that no path names.
      if(tool==='cargo'&&rest[0]==='xtask'||tool==='go'&&rest[0]==='run'&&/^\./.test(named(rest)[1]??''))lost();
      if(word==='-m'&&rest[0])for(const own of [rest[0].replaceAll('.','/')+'.py',rest[0].replaceAll('.','/')+'/__main__.py'])if(known.has(within(dir,own)))mention(within(dir,own));
      const file=within(dir,word);
      if(runnable(file))mention(file);
      else if(!index&&/^\.\.?[\\/]/.test(word)||shellFile.test(word)&&!packageManager.test(tool)&&!/^(?:npx|bunx|pnpx)$/.test(tool)&&/[\\/]/.test(word))lost();
    }
  }
  for(const command of start)follow(command,'.',0);
  return found;
}
