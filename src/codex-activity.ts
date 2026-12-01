/** One Codex thread item in words, for the dashboard's live tail read from codex-events.jsonl. */

const clean=(text:string,max=160)=>{
  const value=text.replace(/\s+/g,' ').trim();
  return value.length>max?value.slice(0,max-1).trimEnd()+'…':value;
};
// Codex shows a Windows command as the PowerShell argv; the script is what the worker ran.
const script=(command:string)=>/^"[^"]*powershell(?:\.exe)?"\s+-Command\s+(['"])([\s\S]*)\1$/i.exec(command)?.[2]??command;
const shortPath=(path:unknown)=>{
  if(typeof path!=='string'||!path)return 'a file';
  const parts=path.replace(/\\/g,'/').split('/'),work=parts.lastIndexOf('work');
  return (work>=0&&work<parts.length-1?parts.slice(work+1):parts.slice(-3)).join('/');
};

export function describeCodexItem(item:any,completed:boolean):string|undefined{
  switch(item?.type){
    case 'commandExecution':return typeof item.command==='string'&&item.command?'Running '+clean(script(item.command)):undefined;
    case 'fileChange':{
      const paths=(Array.isArray(item.changes)?item.changes:[]).map((change:any)=>shortPath(change?.path));
      return paths.length?'Editing '+paths.slice(0,3).join(', ')+(paths.length>3?` and ${paths.length-3} more`:''):undefined;
    }
    case 'mcpToolCall':return 'Using '+(typeof item.tool==='string'?item.tool:'a tool');
    case 'dynamicToolCall':return 'Using '+(typeof item.tool==='string'?item.tool:'a tool');
    case 'webSearch':return 'Looking up '+(typeof item.query==='string'&&item.query?clean(item.query,120):'a reference');
    case 'collabAgentToolCall':return 'Delegating: '+(typeof item.prompt==='string'&&item.prompt?clean(item.prompt,120):'a subtask');
    case 'agentMessage':return completed&&typeof item.text==='string'&&item.text.trim()?'Said: '+clean(item.text,200):undefined;
    case 'contextCompaction':return 'Compacting its context';
  }
  return;
}
