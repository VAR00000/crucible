import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';

export type TerminalTone = 'title' | 'accent' | 'tool' | 'success' | 'warning' | 'error' | 'muted';

const codes: Record<TerminalTone, string> = {
  title: '\u001b[1;96m',
  accent: '\u001b[1;95m',
  tool: '\u001b[96m',
  success: '\u001b[92m',
  warning: '\u001b[93m',
  error: '\u001b[91m',
  muted: '\u001b[90m',
};

// Only decorate interactive terminals. Tests and redirected output stay plain.
export function factoryUsesColor(env: NodeJS.ProcessEnv = process.env, tty = Boolean(process.stdout.isTTY)): boolean {
  if (env.HERDR_FACTORY_COLOR === 'never') return false;
  if (env.HERDR_FACTORY_COLOR === 'always') return true;
  return env.NO_COLOR === undefined && tty;
}

export function tint(text: string, tone: TerminalTone, enabled = factoryUsesColor()): string {
  return enabled ? codes[tone] + text + '\u001b[0m' : text;
}

type FactoryPaneRole = 'Orchestrator' | 'Developer' | 'Verifier' | 'Worker';
export interface FactoryPane {role:FactoryPaneRole;title:string;task?:string}

function paneText(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
}

export function factoryPaneTitle(role: FactoryPaneRole, task: string): string {
  const characters=Array.from(paneText(task));
  return characters.length?`${role} · ${characters.length>64?characters.slice(0,63).join('')+'…':characters.join('')}`:role;
}

export function reportFactoryPane(role: FactoryPaneRole, state: string, title: string, task = title, kind?:string): void {
  const name=paneText(title), encode=(text:string)=>Buffer.from(text).toString('base64');
  process.stdout.write(`\u001b]0;${name}\u0007\u001b]7501;state=${state}:app=${role}:title=${encode(name)}:msg=${encode(paneText(task))}${kind?':kind='+kind:''}\u001b\\`);
}

// Codex owns activity and permission status. Restore only the Factory label
// when its TUI sends a new root record for this terminal.
export function observeCodexPaneStatus(core:string,terminal:string,pane:FactoryPane,signal:AbortSignal,onError:(error:Error)=>void,
  onStatus?:(status:{state:string;kind?:string})=>void):void {
  let last='';
  const child=spawn(core,['events','--json','--terminal',terminal],{stdio:['ignore','pipe','ignore'],windowsHide:true,signal});
  child.on('error',error=>{if(!signal.aborted)onError(error);});
  child.on('close',code=>{if(!signal.aborted)onError(Error(`Herdr terminal status subscription closed (${code})`));});
  createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
    if(signal.aborted)return;
    let event;
    try{event=JSON.parse(line);}catch{return;}
    const change=event?.params;
    const status=change?.terminal===terminal&&change.type==='status'?change.data?.status:
      Array.isArray(event?.terminals)?event.terminals.find((item:{address:string})=>item.address===terminal)?.status:undefined;
    if(status?.app!=='codex'||!['idle','working','blocked','done','error'].includes(status.state))return;
    const kind=status.state==='blocked'&&['permission','question','auth'].includes(status.kind)?status.kind:undefined;
    reportFactoryPane(pane.role,status.state,pane.title,pane.task,kind);
    // Only changes are reported: a prompt shows as blocked with its kind until the terminal works again.
    const key=status.state+':'+(kind??'');
    if(key!==last){last=key;try{onStatus?.({state:status.state,...(kind?{kind}:{})});}catch{/* Status evidence is optional. */}}
  });
}

// Keep the native Copilot TUI in the real Herdr PTY. Do not redirect its
// output, replace COPILOT_HOME, or overwrite the user's persisted theme.
export function copilotForegroundEnv(env: NodeJS.ProcessEnv, tty: boolean): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = { ...env, COPILOT_ALLOW_ALL: 'true', COPILOT_MULTIPLEXER: 'herdr' };
  const mode = env.HERDR_FACTORY_COLOR;
  if (mode === 'never') {
    childEnv.NO_COLOR = '1';
    delete childEnv.FORCE_COLOR;
    delete childEnv.CLICOLOR_FORCE;
    return childEnv;
  }
  if (mode === 'always') {
    delete childEnv.NO_COLOR;
    childEnv.FORCE_COLOR = '3';
    childEnv.CLICOLOR_FORCE = '1';
  }
  if ((tty || mode === 'always') && childEnv.NO_COLOR === undefined) {
    childEnv.FORCE_COLOR ??= '3';
    childEnv.CLICOLOR_FORCE ??= '1';
    childEnv.COLORTERM ||= 'truecolor';
    if (!childEnv.TERM || childEnv.TERM === 'dumb') childEnv.TERM = 'xterm-256color';
  }
  return childEnv;
}
