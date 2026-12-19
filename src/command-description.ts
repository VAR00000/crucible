/** A shell command a worker ran, in plain words for the dashboard: what kind of work it is, with paths relative to the worktree. */

/** A path shown from the worktree (`.../work/src/a.ts` → `src/a.ts`), else its last three parts. */
export function shortPath(path:unknown):string{
  if(typeof path!=='string'||!path)return 'a file';
  const parts=path.replace(/^["']|["']$/g,'').replace(/\\/g,'/').split('/'),work=parts.lastIndexOf('work');
  return (work>=0&&work<parts.length-1?parts.slice(work+1):parts.slice(-3)).join('/');
}

// Codex shows a Windows command as the shell's argv (PowerShell or pwsh, with flags before -Command) or `bash -lc`; the script is what the worker ran.
const WRAPPER=/^"?[^"]*?(?:powershell|pwsh)(?:\.exe)?"?(?:\s+-(?!c(?:ommand)?\b)\w+(?:\s+(?!-)[^\s'"]+)?)*\s+-c(?:ommand)?\s+(['"])([\s\S]*)\1$|^"?[^"]*?\b(?:bash|sh)(?:\.exe)?"?\s+-l?c\s+(['"])([\s\S]*)\3$/i;
const script=(command:string)=>{const wrapped=WRAPPER.exec(command.trim());return wrapped?.[2]??wrapped?.[4]??command;};
// A leading change into the worktree is noise; the command after it is the action.
const action=(command:string)=>script(command).trim().replace(/^\s*(?:cd|Set-Location|pushd)\s+("[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/i,'')
  .split(/\r?\n/)[0]!.split(/\s*(?:&&|\|\||;|\|)\s*/)[0]!.trim()
  // `npm.cmd`, `git.exe`, `.\gradlew` and `./gradlew` read as the program itself.
  .replace(/^(?:\.[\\/])?("?)([\w.-]+?)(?:\.(?:cmd|exe|ps1|bat|sh))?\1(?=\s|$)/i,'$2');
const words=(command:string)=>command.match(/"[^"]*"|'[^']*'|\S+/g)??[];
const operand=(command:string)=>words(command).slice(1).filter(word=>!word.startsWith('-')&&!/^\d+(,\d+)?p?$/.test(word)).at(-1);

const TESTS=/(?:^|\s|\/)(?:npm\s+(?:run\s+)?test(?::\S+)?|npx\s+(?:vitest|jest|mocha|playwright\s+test)|node\s+(?:--test|test\/run-tests)|pnpm\s+(?:run\s+)?test|yarn\s+test|vitest|jest|mocha|pytest|python\s+-m\s+(?:pytest|unittest)|cargo\s+(?:test|nextest)|go\s+test|dotnet\s+test|mvn\s+(?:\S+\s+)*test|gradlew?\s+test|make\s+(?:test|check)|rspec|phpunit|Invoke-Pester)\b/i;
const BUILD=/^(?:npm\s+run\s+(?:build|check|typecheck|lint)|npx\s+(?:tsc|biome|eslint)|tsc|make|cmake|cargo\s+(?:build|check|clippy)|go\s+(?:build|vet)|dotnet\s+build|mvn\s+(?:package|compile|install)|gradlew?\s+(?:build|assemble)|msbuild)\b/i;
const READ=/^(?:cat|head|tail|less|more|type|bat|sed\s+-n|Get-Content|gc|wc|nl|od|xxd|stat|ls|dir|gci|Get-ChildItem|tree)\b/i;
const SEARCH=/^(?:grep|egrep|rg|ag|ack|findstr|Select-String|sls|find|fd|git\s+grep)\b/i;
// A redirect or a write cmdlet changes files, whatever the program is.
const WRITES=/(?:^|[^<>2&])>{1,2}(?!&)|\b(?:Set-Content|Add-Content|Out-File|tee)\b/i;

/**
 * The subcommand of a `git` command line, after any `-C path`, `-c key=value` and `--option` words. Scanned one option at a time:
 * a single nested-quantifier regex backtracks exponentially on `git -c ! -c ! ...`. Options start with `-` and the subcommand
 * with a letter, so taking every option greedily finds the same subcommand.
 */
function gitSubcommand(command:string):string|undefined{
  const start=/^git\s+/i.exec(command);
  if(!start)return undefined;
  const option=/(?:-[Cc]\s+\S+|--\S+)\s+/y,name=/[a-z][\w-]*/iy;
  let at=start[0].length;
  for(;;){
    option.lastIndex=at;
    const found=option.exec(command);
    if(!found)break;
    at+=found[0].length;
  }
  name.lastIndex=at;
  return name.exec(command)?.[0];
}

/** The plain description of one shell command, e.g. "Running tests", "Git diff", "Reading src/a.ts", "Searching the code". */
export function describeCommand(command:string):string{
  const first=action(command);
  if(TESTS.test(first))return 'Running tests';
  if(WRITES.test(first))return 'Running a command';
  if(SEARCH.test(first))return 'Searching the code';
  const git=gitSubcommand(first);
  if(git)return 'Git '+git.toLowerCase();
  if(BUILD.test(first))return /\b(check|lint|biome|eslint|clippy|vet|typecheck|tsc)\b/i.test(first)?'Checking the build':'Building';
  if(READ.test(first)){
    const target=operand(first);
    return /^(ls|dir|gci|Get-ChildItem|tree)\b/i.test(first)?'Listing '+(target?shortPath(target):'files'):'Reading '+(target?shortPath(target):'a file');
  }
  return 'Running a command';
}

/** The command as the worker ran it, without the shell wrapper, for the details behind the description. */
export function rawCommand(command:string):string{
  return script(command).trim();
}
