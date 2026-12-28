// Draw a Crucible Council as one card per speaker. Only the drawing changes: the conversation and the commands stay as they are.
const colors={You:'green',Claude:'#d97757',Codex:'cyan',Copilot:'magenta'};
const shells=new Set(['Bash','PowerShell']);
const council=String.raw`crucible(?:\.cmd)?[ \t]+(?:superagent[ \t]+)?council[ \t]+(?!on\b|off\b)([a-z]+)((?:[ \t]+[\w.:,=-]+)*)`;
const forms=[new RegExp(String.raw`^${council}[ \t]*$`),
  new RegExp(String.raw`^${council}[ \t]*<<-?[ \t]*(['"]?)(\w+)\3[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\4$`),
  new RegExp(String.raw`^@'\r?\n([\s\S]*?)\r?\n'@[ \t]*\|[ \t]*${council}$`)];

/**
 * The Council action of a tool call and the text piped to it. A call that does anything else is not one, so it is never hidden:
 * neither a second command after an earlier end of the text, nor one that the shell runs inside unquoted text. The switch keeps its own row.
 */
export function councilCall(tool,input){
  if(!shells.has(tool)||typeof input?.command!=='string')return;
  const command=input.command.trim();
  const plain=forms[0].exec(command);
  if(plain)return {action:plain[1],text:''};
  const bash=forms[1].exec(command);
  if(bash)return bash[5].split('\n').some(line=>line.trim()===bash[4])||!bash[3]&&/[$`\\]/.test(bash[5])?undefined:{action:bash[1],text:bash[5]};
  const powershell=forms[2].exec(command);
  if(powershell&&!/^'@/m.test(powershell[1]))return {action:powershell[2],text:powershell[1]};
}

/**
 * Crucible fences each reply with a longer run of ~ than any inside it. Read the replies strictly from the start,
 * so text inside an answer cannot become a speaker.
 */
export function councilReplies(output){
  const replies=[];
  let rest=output.replaceAll('\r\n','\n').trim();
  for(;;){
    const reply=/^(~{3,}) \[(Claude|Codex|Copilot)\]\n([\s\S]*?)\n\1(?:\n+|$)/.exec(rest);
    const skipped=reply?null:/^\[(Claude|Codex|Copilot) skipped\](?:\n+|$)/.exec(rest);
    if(!reply&&!skipped)return {replies,status:rest};
    replies.push(reply?{who:reply[2],text:reply[3]}:{who:skipped[1],text:'(turn skipped)'});
    rest=rest.slice((reply??skipped)[0].length);
  }
}

// Claude Code follows $ only into functions declared at the top of this file.
// Messages between an invitation and its end, by ID. Read from the conversation, so a resumed chat looks the same.
let shown=new Set(),known=new Set(),open=false,reading;
const commands=new Set(),seen=new Set(),said=new Set(),typed=new Set();

async function read($){
  const next=new Set(),all=new Set();
  let live=false,owner;
  for(const message of await $.session.messages({last:4096})){
    const ended=message.toolUses.some(use=>!use.isError&&councilCall(use.tool,use.input)?.action==='end');
    if(message.uuid)all.add(message.uuid);
    if(message.role==='user'&&message.text&&!message.toolResults?.length)owner=message.uuid;
    if(message.toolUses.some(use=>!use.isError&&councilCall(use.tool,use.input)?.action==='invite')){
      live=true;
      if(owner)next.add(owner);
    }
    if(live&&message.uuid)next.add(message.uuid);
    if(ended)live=false;
  }
  shown=next;
  known=all;
  open=live;
}
function load($){return reading??=read($).catch(()=>{});}
async function reload($){
  reading=undefined;
  await load($);
  $.ui.invalidate('ui.render');
}

const card=(ui,who,body)=>ui.Box({flexDirection:'column',borderStyle:'round',borderColor:colors[who],paddingX:1,width:'100%',
  children:[ui.Text({bold:true,color:colors[who],children:[who]}),body]});
const plain=(ui,who,text)=>card(ui,who,ui.Text({wrap:'wrap',children:[text]}));
const nothing=ui=>ui.Box({children:[]});
const dim=(ui,text)=>ui.Text({dimColor:true,wrap:'wrap',children:[text]});
// The person's own words. Another sender, a schedule or a plugin keeps Claude Code's row.
const person=({from,task,origin})=>!from&&!task&&(!origin||origin.kind==='composer'||origin.kind==='bridge');
const terminal=e=>e.surface==='terminal';
async function belongs($,e){
  await load($);
  // A message that the last reading did not hold is newer than the invitation.
  if(open&&!known.has(e.requestId))shown.add(e.requestId);
  return shown.has(e.requestId);
}

export function register(on){
  on('classic.SessionStart',async($,e,next)=>{reading=undefined;for(const ids of [commands,seen,said,typed])ids.clear();return next(e);});

  on('ui.render',{component:'ToolUse'},async($,e,next)=>{
    const call=terminal(e)&&councilCall(e.props.tool,e.props.input);
    // A failed or interrupted command keeps Claude Code's own row, with its error.
    if(!call||e.props.isErrored||e.props.isInterrupted)return next(e);
    commands.add(e.props.tool_use_id);
    const ui=$.ui.resolve(e),{action,text}=call;
    if(e.props.isRunning)return action==='next'||action==='retry'?ui.Text({dimColor:true,children:['Waiting for the guest to answer…']}):
      action==='say'&&text?plain(ui,'Claude',text):nothing(ui);
    const output=e.props.output?.stdout;
    if(typeof output!=='string'||!output.trim()){
      commands.delete(e.props.tool_use_id);
      return next(e);
    }
    if((action==='invite'||action==='end')&&!seen.has(e.props.tool_use_id)){
      seen.add(e.props.tool_use_id);
      await reload($);
    }
    const {replies,status}=councilReplies(output),rows=[];
    // What goes out as the owner's words shows, unless it is exactly what the owner typed.
    if((action==='invite'||action==='ask')&&!typed.has(text.trim()))rows.push(dim(ui,'Shared with the guests: '+text));
    if(action==='say'&&text){
      said.add(text.trim());
      rows.push(plain(ui,'Claude',text));
    }
    // Claude's answer already has a card where Claude gave it.
    for(const {who,text:answer} of replies)if(who!=='Claude'||!said.has(answer.trim()))rows.push(plain(ui,who,answer));
    const paused=status.split('\n').find(line=>line.includes('Council paused.'));
    if(paused)rows.push(ui.Text({color:'red',wrap:'wrap',children:[paused]}));
    else if(action==='begin')rows.push(dim(ui,'Council started.'+(status.includes('answers sealed')?' The first answers stay unseen by the others until all are in.':'')));
    // Claude Code notes there that it reset the folder of its shell.
    const warning=(e.props.output.stderr??'').split('\n').filter(line=>line.trim()&&!line.startsWith('Shell cwd was reset')).join('\n');
    if(warning)rows.push(dim(ui,warning));
    return ui.Box({flexDirection:'column',width:'100%',children:rows});
  });

  on('ui.render',{component:'ToolResult'},async($,e,next)=>{
    // The command's own row already drew the replies.
    return terminal(e)&&!e.props.isErrored&&commands.has(e.props.tool_use_id)?nothing($.ui.resolve(e)):next(e);
  });

  on('ui.render',{component:'UserMessage'},async($,e,next)=>{
    if(!terminal(e)||!person(e.props))return next(e);
    typed.add(e.props.text.trim());
    if(!await belongs($,e))return next(e);
    return plain($.ui.resolve(e),'You',e.props.text);
  });
  on('ui.render',{component:'AssistantMessage'},async($,e,next)=>{
    if(!terminal(e)||!await belongs($,e))return next(e);
    const ui=$.ui.resolve(e),text=e.props.text.trim();
    return text==='Your turn.'?ui.Text({dimColor:true,children:[text]}):card(ui,'Claude',ui.Markdown({text}));
  });
}
