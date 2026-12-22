export type GuardCommand = {mode:'change'|'review'|'answer';tool:string;cwd:'.';command:string};

const tools = new Set(['exec_command','powershell','PowerShell','Bash']);
const modes = new Set(['change','review','answer']);
const operations = new Set(['add','commit','diff','log','rev-parse','show','status']);
const flags = new Set(['--','--all','--allow-empty','--cached','--message','--no-edit','--no-ext-diff','--no-textconv',
  '--oneline','--porcelain','--porcelain=v1','--quiet','--short','--signoff','--stat','--verify','-A','-a','-m','-p','-q']);
const reserved = new Set(['HEAD','--no-pager']);

/** Preserve only recognized Git syntax. Rebuild literals from fixed fixture values. */
export function guardCommandShape(mode:GuardCommand['mode'],tool:string,command:string):GuardCommand|undefined {
  const lineBreak=/[\r\n]/;
  if(!tools.has(tool)||command.length>4096||/[`$\\]/.test(command)||
    lineBreak.test(command)&&(mode!=='change'||lineBreak.test(command.replace(/"[^"]*"|'[^']*'/g,''))))return;
  const tokens=command.match(/"[^"]*"|'[^']*'|&&|;|[^\s"';&|<>]+/g)??[];
  if(!tokens.length||tokens.join('')!==command.replace(/"[^"]*"|'[^']*'|\s+/g,value=>value.trim()))return;
  const output:string[]=[];
  let operation:string|undefined,expectGit=true,message=false;
  for(const token of tokens){
    if(expectGit){
      if(token!=='git')return;
      expectGit=false;
    }else if(!operation){
      if(token!=='--no-pager'){
        if(!operations.has(token))return;
        operation=token;
      }
    }else if(message){
      const quote=token[0];
      if(quote==='"'||quote==="'"){
        const title=token.includes(';')?'Finish assignment; keep checks green':'Finish assignment';
        const body=lineBreak.test(token)?'\nKeep changes scoped':'';
        output.push(quote+title+body+quote);
      }
      else output.push('delivery');
      message=false;
      continue;
    }else if(token==='&&'||token===';'){
      expectGit=true;
      operation=undefined;
    }else if(token.startsWith('-')){
      if(!flags.has(token))return;
      message=operation==='commit'&&(token==='-m'||token==='--message');
    }else if(!reserved.has(token)&&token!=='.'){
      if(operation!=='add'&&operation!=='diff')return;
      const quote=token[0];
      output.push(quote==='"'||quote==="'"?quote+(token.includes(' ')?'new file.txt':'README.md')+quote:'README.md');
      continue;
    }
    output.push(token);
  }
  if(expectGit||!operation||message)return;
  return {mode,tool,cwd:'.',command:output.join(' ')};
}

export function isGuardCommand(value:unknown):value is GuardCommand {
  const row=value as GuardCommand|undefined;
  return !!row&&modes.has(row.mode)&&row.cwd==='.'&&typeof row.command==='string'&&
    guardCommandShape(row.mode,row.tool,row.command)?.command===row.command;
}
