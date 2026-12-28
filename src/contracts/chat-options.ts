import type {SuperagentTool} from './record-types.ts';

/** How many words follow an option: that many, `?` one or none, `*` every word up to the next option. */
type Values=0|1|'?'|'*';
const options=(...groups:[Values,string][])=>new Map(groups.flatMap(([values,names])=>names.split(/\s+/).map(name=>[name,values] as const)));

/**
 * What a chat CLI's start options mean when its chat is started again (#1063). `keep` options say how the chat runs: permissions,
 * model, folders, instructions. `drop` options chose the conversation or belonged to its first message. An option in neither list stops
 * the reopen, because dropping one silently could give the chat more rights than the owner started it with. `<cli> --help` lists them.
 */
const chatOptions:Readonly<Record<SuperagentTool,{keep:Map<string,Values>;drop:Map<string,Values>}>>={
  claude:{
    keep:options([0,`--allow-account-switch --allow-dangerously-skip-permissions --ax-screen-reader --bare --brief --chrome --dangerously-skip-permissions
      --disable-slash-commands --exclude-dynamic-system-prompt-sections --ide --no-chrome --restricted --safe-mode --strict-mcp-config --verbose`],
    [1,`--agent --agents --append-system-prompt --append-system-prompt-file --autocompact --debug-file --effort --fallback-model --model --permission-mode
      --plugin-dir --plugin-url --remote-control-session-name-prefix --setting-sources --settings --system-prompt --system-prompt-file --system-prompt-snapshot`],
    ['?','-d --debug --prompt-suggestions --remote-control'],
    ['*','--add-dir --allowedTools --allowed-tools --betas --disallowedTools --disallowed-tools --mcp-config --tools']),
    drop:options([0,'-c --continue --fork-session'],[1,'-n --name --session-id'],['?','--from-pr -r --resume'],['*','--file']),
  },
  codex:{
    keep:options([0,`--approve-for-me --dangerously-bypass-approvals-and-sandbox --dangerously-bypass-hook-trust --no-alt-screen --no-daemon --oss --search
      --strict-config --yolo`],
    [1,`-a --add-dir --ask-for-approval -c -C --cd --config --disable --enable --local-provider -m --model -p --profile --remote --remote-auth-token-env
      -s --sandbox`]),
    drop:options([0,'--all --include-non-interactive --last'],['*','-i --image']),
  },
  copilot:{
    keep:options([0,`--allow-all --allow-all-mcp-server-instructions --allow-all-paths --allow-all-tools --allow-all-urls --assisted-approval --autopilot --banner
      --disable-builtin-mcps --disable-client-telemetry --disallow-temp-dir --enable-all-github-mcp-tools --enable-memory --experimental --no-ask-user
      --no-auto-update --no-bash-env --no-color --no-custom-instructions --no-eager-powershell-resolution --no-mouse --plan --sandbox --screen-reader
      --sync-session --trust-folder --yolo`],
    [1,`--add-dir --add-github-mcp-tool --add-github-mcp-toolset --additional-mcp-config --agent --auto-tier -C --context --disable-mcp-server
      --dynamic-retrieval --effort --enable-mcp-server --log-dir --log-level --max-ai-credits --max-autopilot-continues --mcp-github-auth --mode --model --plugin-dir
      --reasoning-effort --stream`],
    ['?','--bash-env --mouse'],
    ['*','--allow-tool --allow-url --available-tools --deny-tool --deny-url --excluded-tools --secret-env-vars']),
    drop:options([0,'--continue'],[1,'--attachment -i --interactive -n --name --session-id'],['?','-r --resume']),
  },
};

const packages:Readonly<Record<SuperagentTool,RegExp>>={claude:/[\\/]@anthropic-ai[\\/]claude-code[\\/]/i,codex:/[\\/]@openai[\\/]codex[\\/]/i,
  copilot:/[\\/]@github[\\/]copilot[\\/]/i};

/**
 * The words after the program in a chat CLI's command line: the native program, or Node or Bun with the CLI's npm package. Undefined for
 * another program, for Codex's shared background server, and where Node replaced the command line with a process title, as on Linux.
 */
export function chatWords(tool:SuperagentTool,commandLine:string[]):string[]|undefined {
  const [program='']=commandLine,native=/(?:^|[\\/])(claude|codex|copilot)(?:\.exe)?$/i.exec(program)?.[1]?.toLowerCase()===tool||
    tool==='claude'&&/[\\/]claude[\\/]versions[\\/][^\\/]+$/i.test(program);
  const at=native?0:commandLine.findIndex(word=>packages[tool].test(word)),words=commandLine.slice(at+1);
  return at<0||words.length&&!words.some(Boolean)||tool==='codex'&&words.includes('app-server')?undefined:words;
}

/** The options to start the chat with again, or the first one that Crucible does not know. */
export function carriedOptions(tool:SuperagentTool,words:string[],onFlag?:(name:string)=>void):{options:string[]}|{unknown:string} {
  const {keep,drop}=chatOptions[tool],carried:string[]=[];
  for(let index=0;index<words.length&&words[index]!=='--';){
    const start=index++,word=words[start]!;
    // A first message, which is not sent again, or Codex's `resume <session>`.
    if(!word.startsWith('-')||word==='-')continue;
    const equals=word.startsWith('--')?word.indexOf('='):-1,name=equals<0?word:word.slice(0,equals);
    const values=keep.get(name)??drop.get(name);
    if(values===undefined)return {unknown:name};
    if(values===0&&equals<0)onFlag?.(name);
    const limit=equals>=0?0:values==='*'?Infinity:values==='?'?1:values;
    while(index-start<=limit&&index<words.length&&(values===1||!words[index]!.startsWith('-')))index++;
    if(keep.has(name))carried.push(...words.slice(start,index));
  }
  return {options:carried};
}

/** The arguments that open the same conversation again with those options. */
export function resumeArguments(tool:SuperagentTool,session:string,carried:string[]=[]):string[] {
  // Codex's shared background server would run the chat's commands outside its terminal, so Herdr could not list its workers.
  if(tool==='codex')return ['resume',session,...(carried.includes('--no-daemon')?[]:['--no-daemon']),...carried];
  // Copilot CLI loads the extension that carries Crucible's messages only in this mode.
  return [...(tool==='copilot'&&!carried.includes('--experimental')?['--experimental']:[]),'--resume',session,...carried];
}
