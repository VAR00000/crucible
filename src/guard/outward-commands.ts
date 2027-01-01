// Words that run the program after them, and the options they take first, some with a value of their own.
const runners=/^(?:if|then|elif|else|while|until|do|!|time|exec|command|builtin|eval|nohup|setsid|nice|sudo|env|timeout|stdbuf|xargs|npx|bunx|&|(?:cmd|powershell|pwsh)(?:\.exe)?|[a-z_]\w*=\S*)$/i,
 runnerOption=/^(?:-\S*|\/{1,2}[a-z]|\d\S*)$/i,runnerOptionWithValue=/^(?:-[ugkCI]|--(?:unset|user|group|chdir|kill-after|signal))$/;
/** Another shell that gets the quoted text right after it to run. */
const runsQuoted=/(?:(?:^|[\s;&|(){}\\/"'])(?:(?:ba|z|da|k)?sh|pwsh|powershell|cmd)(?:\.exe)?["']?(?:\s+[-/][\w-]+(?:\s+(?![-/])\w+)?){0,8}?\s+(?:-\w*c|-command|\/{1,2}c)|(?:^|[\s;&|(){}])eval)\s+$/i;
const shellReadsDocument=/(?:^|[\s;&|(){}\\/])(?:ba|z|da|k)?sh(?:\.exe)?(?:\s+-\w+)*\s*$/i;
const gitOptionWithValue=/^(?:-C|-c|--git-dir|--work-tree|--namespace|--config-env|--exec-path)$/;
const ghReads=/^(?:view|list|status|diff|checks|download|watch|browse|token|ls|verify|clone|item-list|field-list)$/,
 ghGroups=/^(?:pr|issue|release|repo|run|workflow|secret|variable|label|gist|ruleset|cache|project|ssh-key|gpg-key|codespace)$/;
const azWrites=/^(?:create|update|delete|add|remove|set|set-vote|purge|start|stop|restart|deploy|run|queue|import|lock|unlock|reset|revoke|assign)$/;
/** Longer text is no command that an agent types. */
const longest=65_536;

/** Crucible commands that only read. Every other one starts, steers, answers or configures work, which is the owner's. */
const crucibleReads=/^(?:status|version|help|whatsnew|conversation|config|contract|architecture|doctor|superagent (?:list|log)|setup status|env (?:list|check)|watch list)(?: |$)/;
/** Options that turn a command that reads into one that acts: a repair, the owner's go, and checks in the owner's context. */
const crucibleActs=/^--(?:fix|install|yes|verify-checks)(?:=|$)/;
/** Whether a Crucible command line acts as the owner rather than only reading. */
export function actsAsOwner(all:readonly string[]):boolean{
 // What follows `--` belongs to the program that the command names.
 const end=all.indexOf('--'),line=end<0?all:all.slice(0,end);
 if(line[0]==='--version'||line.some(word=>/^(?:--help|-h)$/.test(word)))return false;
 const words=line.filter((word,index)=>!/^--state(?:=|$)/.test(word)&&line[index-1]!=='--state');
 return words.length>0&&(words.some(word=>crucibleActs.test(word))||!crucibleReads.test(words.filter(word=>!word.startsWith('-')).join(' ')));
}

/** The command without the text that it only hands to a program: here-documents and PowerShell here-strings. */
function withoutDocuments(script:string):string{
 const lines=script.split(/\r?\n/),last=new Map(lines.map((line,index)=>[line.trim(),index])),kept:string[]=[];
 for(let index=0;index<lines.length;index++){
  const line=lines[index]!,start=/<<-?[ \t]*\\?(['"]?)([\w.-]+)\1/.exec(line);
  const end=start?start[2]!:/@'\s*$/.test(line)?"'@":/@"\s*$/.test(line)?'"@':undefined;
  const closes=(at:string)=>end===at||(end==="'@"||end==='"@')&&at.startsWith(end);
  const final=end===undefined?-1:start?last.get(end)??-1:lines.findLastIndex(closes);
  if(end===undefined||final<=index){kept.push(line);continue;}
  kept.push(start?line.slice(0,start.index)+line.slice(start.index+start[0].length):line.replace(/@['"]\s*$/,'\0'));
  const runs=start&&shellReadsDocument.test(line.slice(0,start.index));
  while(!closes(lines[++index]!.trim()))if(runs)kept.push(lines[index]!);
  if(!start)kept.push(lines[index]!.trim().slice(2));
 }
 return kept.join('\n');
}

/** The programs a shell command runs, with their words. Quoted text is data, except what another shell gets to run and what Bash substitutes. */
function programs(script:string):{program:string;words:string[]}[]{
 const nested:{program:string;words:string[]}[]=[],text=withoutDocuments(script.slice(0,longest));
 const code=text.replace(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\d?>&\d|(?<=^|\s)#[^\n]*/g,(quoted,at:number)=>{
  if(!/^['"]/.test(quoted))return ' ';
  const inside=quoted.slice(1,-1);
  if(/\s/.test(inside)&&runsQuoted.test(text.slice(Math.max(0,at-200),at))){
   // Another shell reads the quotes inside on its own.
   nested.push(...programs(quoted.startsWith('"')?inside.replace(/\\(["\\$`])/g,'$1'):inside));
   return ' ';
  }
  if(/^[\w./\\:@=+-]+$/.test(inside))return inside;
  return '\0'+(quoted.startsWith('"')?(inside.replace(/\\[\s\S]/g,' ').match(/\$\([^)]*\)|`[^`]*`/g)??[]).map(part=>'\n'+part+'\n').join(''):'');
 }).replace(/\\\r?\n/g,' ');
 return [...nested,...code.split(/\|\||&&|\$\(|[;&\n|(){}`]/).flatMap(part=>{
  const words=part.trim().split(/\s+/);let at=0;
  while(runners.test(words[at]!)){
   at++;
   while(runnerOption.test(words[at]??''))at+=runnerOptionWithValue.test(words[at]!)?2:1;
  }
  const program=(words[at]??'').replace(/^.*[\\/]/,'').replace(/\.(?:exe|cmd|bat|ps1)$/i,'').toLowerCase();
  return program?[{program,words:words.slice(at+1)}]:[];
 })];
}

function gitLeaves(words:string[]):boolean{
 let at=0;
 while(words[at]?.startsWith('-'))at+=gitOptionWithValue.test(words[at]!)?2:1;
 const operation=words[at]??'',rest=words.slice(at+1),operands=rest.filter(word=>!word.startsWith('-'));
 if(/^(?:push|send-pack|http-push|update-ref)$/.test(operation)||operation==='subtree'&&operands[0]==='push')return true;
 if(operation==='symbolic-ref')return operands.length>1||rest.some(word=>/^(?:-d|--delete)$/.test(word));
 // `git fetch . HEAD:main` moves a branch of this repository. A tracking branch is only a note of what the server has.
 return operation==='fetch'&&operands.slice(1).some(word=>/^\+?[^:]*:(?!refs\/remotes\/)[^:]+$/.test(word));
}

/** The method that an API call names, or what its fields imply. */
function httpWrites(words:string[],fields:boolean):boolean{
 const joined=words.join(' '),method=/(?:^|\s)(?:-X ?|--(?:http-)?method[= ])(\w+)/i.exec(joined)?.[1];
 return method?!/^(?:get|head|options)$/i.test(method):fields&&/(?:^|\s)(?:-[fF]\S*|--field|--raw-field|--input)(?:[= ]|$)/.test(joined);
}

/**
 * What a shell command does outside the ticket, which no worker may do in any role: it publishes work, moves a branch of the shared
 * repository, changes the host, or runs Crucible as the owner. The guard reads few commands completely and only records the rest, so this
 * looks at every program the command runs. It prevents accidents and is no sandbox: it does not look into a script, a program's own code
 * or a name that the shell puts together.
 */
export function outwardCommand(script:string):'publish'|'owner'|undefined{
 for(const {program,words} of programs(script)){
  const [first='',second='']=words.filter((word,index)=>!word.startsWith('-')&&!/^(?:-R|--repo|--hostname)$/.test(words[index-1]??''));
  if(program==='crucible'||program==='herdr-factory'){if(actsAsOwner(words))return 'owner';continue;}
  if(program==='git'&&gitLeaves(words))return 'publish';
  // A GraphQL query is sent as a field too, so only the word mutation tells that it writes.
  if(program==='gh'&&(first==='api'?second==='graphql'?/\bmutation\b/.test(script):httpWrites(words,true):ghGroups.test(first)&&second&&!ghReads.test(second)))return 'publish';
  if(program==='az'&&(words.some(word=>azWrites.test(word))||httpWrites(words,false)))return 'publish';
  if(words.includes('--dry-run'))continue;
  if(/^(?:npm|pnpm|yarn|bun|cargo)$/.test(program)&&(first==='publish'||first==='npm'&&second==='publish'))return 'publish';
  if(program==='twine'&&first==='upload'||/^(?:docker|podman)$/.test(program)&&(first==='push'||first==='image'&&second==='push'))return 'publish';
 }
 return undefined;
}
