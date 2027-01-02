import type {SuperagentPermission} from './superagent-queue.ts';

/**
 * The one authority model for commands a superagent runs with `--as <name>` (public #84). Authorization (superagent-cli.ts), the
 * refusal text, the owner's notices and the superagent skill reference (skills/superagent/crucible-superagent/references/authority.md)
 * all come from this table, and test/superagent-authority.test.ts fails when a command, a dashboard action or the reference drifts.
 *
 * Who may run a command, in order:
 * - `permission`: an identity holding that permission runs it within its listening scope (`identity`: any identity, on itself).
 * - `ownerProject`: owner authority for the command's project (the goal, event, notice or project it names) runs it as the owner.
 * - `setup`: any identity runs it on the owner's word in its chat, never in an automatic wake (only plain `doctor` runs there): it registers or describes a project and
 *   gives the identity no right over one.
 * - `self`: any owner authority lets an identity run it on itself (its own scope, owner authority and permissions).
 * - Owner authority for all projects runs every command, as the owner's own.
 */
export interface CommandAuthority {
  permission?:Exclude<SuperagentPermission,'owner'>|'identity';
  ownerProject?:true;
  setup?:true;
  self?:true;
  /** A success under owner authority leaves the owner a dashboard notice: it changes who may do what, or stops work across projects. */
  notice?:true;
  does:string;
  /** Side effects beyond what `does` says: what else changes, what a revoke removes, which notices it raises. */
  effects?:string;
  /** The task-level skill text that tells the superagent how and when to use it (a path under skills/superagent). */
  skill:string;
}

const holds='crucible-holds/SKILL.md',intake='crucible-intake/SKILL.md',operate='crucible-operate/SKILL.md',commands='crucible-superagent/references/commands.md',
  watchers='crucible-superagent/references/watchers.md',cloud='crucible-cloud/SKILL.md',setup='crucible-setup/SKILL.md',environments='crucible-superagent/references/environments.md',
  authority='crucible-superagent/references/authority.md',lessCommon='crucible-superagent/references/less-common-commands.md';

export const commandAuthority:Readonly<Record<string,CommandAuthority>>={
  // Reading.
  status:{permission:'status',does:'Goal and ticket state; `--intake <id> --json` gives `status` and `outcomeReceipts[].deliveredCommit`.',skill:commands},
  'setup status':{permission:'status',does:'Where a project\'s setup stands and what is missing.',skill:setup},
  version:{permission:'identity',does:'The installed version.',skill:lessCommon},
  '--version':{permission:'identity',does:'The installed version.',skill:lessCommon},
  whatsnew:{permission:'identity',does:'What the installed version changed.',skill:operate},
  config:{permission:'status',does:'The effective backend, model and permission settings of a project.',skill:lessCommon},
  'contract check':{permission:'status',does:'Checks a project\'s contract file.',skill:lessCommon},
  'env list':{permission:'status',does:'The project\'s environment profiles.',skill:environments},
  'env check':{permission:'status',does:'Runs an environment\'s read-only check. Refused for an ask-first environment, whose check needs the owner\'s own terminal.',skill:environments},
  conversation:{permission:'reports',does:'The planning history of a request.',skill:commands},
  'superagent brief':{permission:'reports',does:'One event with its question, options and answer commands.',skill:holds},
  'superagent log':{permission:'reports',does:'The identity\'s action log.',skill:watchers},
  'superagent list':{permission:'identity',does:'The identity\'s permissions, `ownerProjects` and start grants (stale ones with their fix).',skill:authority},
  'superagent heartbeat':{permission:'identity',does:'Marks the identity alive.',skill:watchers},
  'superagent note':{permission:'note',does:'Adds a note to the identity\'s action log.',skill:watchers},
  // Listening.
  'superagent council':{permission:'identity',does:'Runs an experimental Council from this identity’s connected Claude Code chat. `on` or `off`: whether this installation has Council and its message cards. Without a value: the setting.',
    effects:'Shares only the agreed discussion with guests. Guest turns consume provider usage. Ending Council leaves the chat and factory work open. `on` and `off` apply to the whole installation: they need owner authority for all projects, never run in an automatic wake, and change only when the owner asks.',skill:'crucible-superagent/references/council.md'},
  'superagent connect':{permission:'watch',does:'Connects this chat, so Crucible messages it.',effects:'Replaces the identity\'s earlier connected chat, and names its Herdr tab after its scope. A chat that already is another identity needs `--confirm <name>` to be this one as well.',skill:holds},
  'superagent reopen':{permission:'watch',does:'`on` or `off`: whether Crucible opens all superagent chats again when the owner opens Herdr after a restart. Without a value: the setting.',
    effects:'Applies to every superagent on this installation, so change it only when the owner asks.',skill:watchers},
  'superagent resume':{permission:'manage',does:'With a name: resumes that listener. Without a name (any identity, on itself): lists everything that waits, the goals that ended and the events the chat missed. The list answers, claims and changes no request.',
    effects:'The list only marks what it shows as read: the reminders to this chat and the missed-message warning (doctor `missed`) stop. With a name, see `superagent pause`.',skill:watchers},
  'superagent pause':{permission:'manage',does:'Pauses a superagent listener (any identity\'s).',effects:'Its events wait until `superagent resume <name>`.',skill:watchers},
  'watch wait':{permission:'watch',does:'Waits for the next event of the identity\'s registration.',skill:watchers},
  'watch list':{permission:'watch',does:'The identity\'s registration: listening scope and event kinds.',skill:watchers},
  'watch ack':{permission:'watch',does:'Acknowledges an event without handling it.',skill:watchers},
  'watch register':{notice:true,does:'Registers a watcher.',skill:watchers},
  'watch unregister':{notice:true,does:'Removes a watcher.',skill:watchers},
  'superagent claim':{permission:'watch',does:'Claims an event so no other identity handles it.',skill:holds},
  'superagent release':{permission:'watch',ownerProject:true,does:'Releases a claim; under owner authority, any identity\'s claim.',skill:holds},
  'superagent complete':{permission:'watch',does:'Closes a claimed event with a reason.',skill:watchers},
  'superagent defer':{permission:'watch',does:'Defers a claimed event until a goal ends or a time.',skill:holds},
  'notify escalate':{permission:'watch',does:'Hands an event to the owner.',effects:'Raises an escalation on the dashboard.',skill:holds},
  'notify handled':{ownerProject:true,does:'Closes a warning, notice or escalation for everyone.',
    effects:'An installation-wide one needs owner authority for all projects; a notice of the identity\'s own owner-authority action is closed with any owner authority it still holds.',skill:authority},
  'schedule list':{permission:'watch',does:'The identity\'s schedules.',skill:watchers},
  'schedule add':{permission:'schedule',does:'Adds a schedule that wakes the identity.',skill:watchers},
  'schedule remove':{permission:'schedule',does:'Removes a schedule.',skill:watchers},
  'schedule pause':{does:'Pauses a schedule.',skill:watchers},
  'schedule resume':{does:'Resumes a schedule.',skill:watchers},
  'remote-run list':{permission:'watch',does:'Pending hosted Developer requests.',skill:cloud},
  'remote-run brief':{permission:'watch',does:'One hosted Developer request.',skill:cloud},
  'remote-run started':{permission:'watch',does:'Reports a hosted Developer start.',skill:cloud},
  'remote-run finished':{permission:'watch',does:'Reports a hosted Developer result.',skill:cloud},
  'remote-run failed':{permission:'watch',does:'Reports a hosted Developer failure.',skill:cloud},
  'remote-run cancel-request':{does:'Cancels a hosted Developer request.',effects:'The connected chat gets `remote-writer-cancelled`.',skill:cloud},
  // Starting and steering work.
  intake:{permission:'start',ownerProject:true,does:'Starts a request; under owner authority also continues or retries one.',effects:'Starting work may record the identity\'s chat as unreachable and warn that it cannot be reached.',skill:intake},
  submit:{permission:'start',ownerProject:true,does:'Starts a settled brief.',effects:'Starting work may record the identity\'s chat as unreachable and warn that it cannot be reached.',skill:commands},
  delegate:{ownerProject:true,does:'Starts a settled draft (Start on Needs you).',effects:'Starting work may record the identity\'s chat as unreachable and warn that it cannot be reached.',skill:commands},
  'superagent answer':{permission:'answer',does:'Answers a Needs you item with a decision file: an offered answer, a ruling, or a way out (a `recheck` answer needs permission `recheck` instead of `answer`, and on a ticket that contradicts itself also `amend` or owner authority; `retry`, `continue-dependants` and `not-now` need owner authority, and so does an offered answer that narrows or splits the ticket, revokes a decision, changes a recorded invariant or integrates without the reviewer\'s evidence).',skill:holds},
  recheck:{permission:'recheck',ownerProject:true,does:'Re-checks a goal or outcome. On a ticket that contradicts itself, permission `recheck` also needs `amend` or owner authority.',skill:holds},
  run:{permission:'restart',ownerProject:true,does:'Restarts a goal\'s worker; under owner authority `--intake` also starts a settled plan that was never started.',effects:'Starting a plan may record the identity\'s chat as unreachable and warn that it cannot be reached.',skill:commands},
  land:{permission:'answer',ownerProject:true,does:'Records a delivery that landed outside Crucible.',skill:commands},
  'pull-request':{permission:'watch',ownerProject:true,does:'Records the pull request of a goal by its address, that the owner asked for one (`--wanted`), or that none is wanted (`--none`).',
    effects:'The dashboard shows it, and the worker follows its state. Nothing changes on GitHub or Azure DevOps.',skill:commands},
  amend:{ownerProject:true,does:'Amends a running assignment.',skill:commands},
  revoke:{ownerProject:true,does:'Override: revokes a ticket decision; the ticket asks how to continue.',skill:commands},
  narrow:{ownerProject:true,does:'Narrows an outcome.',skill:commands},
  retry:{ownerProject:true,does:'Retries an outcome.',skill:commands},
  cancel:{permission:'cancel',ownerProject:true,does:'Cancels a goal or outcome.',skill:commands},
  discard:{permission:'discard',ownerProject:true,does:'Closes a plan or conversation that nothing was started for. A request under way is called off with `crucible cancel`.',skill:commands},
  dismiss:{permission:'dismiss',ownerProject:true,does:'Dismisses a goal from Needs you.',skill:commands},
  'continue-dependants':{ownerProject:true,does:'Lets dependent goals continue.',skill:commands},
  // Setting a project up. Registering gives an identity no right over the project: starting work, holds and permissions keep their own rows.
  init:{setup:true,does:'Registers a repository, writing and committing `crucible.json` when it has none.',
    effects:'An identity limited to a project registers only that one. `--force` and `--yolo` need owner authority for all projects: they replace settings the owner chose.',skill:setup},
  'setup checks add':{setup:true,does:'Adds a check the owner approved.',skill:setup},
  'setup coverage':{setup:true,does:'Sets the coverage check.',skill:setup},
  'setup tracker none':{setup:true,does:'Keeps tickets local.',skill:setup},
  'setup tracker scope':{setup:true,does:'Sets the part of an Azure DevOps project that is this repository\'s queue.',skill:setup},
  'setup intake':{setup:true,does:'Sets how a request picks its route.',skill:setup},
  'setup reviewers':{setup:true,does:'Sets who is asked to review the pull requests of a project.',skill:setup},
  'setup decline':{setup:true,does:'Records that the owner declined a stage or feature.',
    effects:'`registration`, `owner` and `chat` are the person\'s own answers: they stay on this computer and out of `crucible.json`.',skill:setup},
  'setup sync':{setup:true,does:'Brings the stored project record up to date with its file or folder.',skill:setup},
  dashboard:{setup:true,does:'With `--ensure`: starts the dashboard if needed and gives its address. Every other option needs owner authority for all projects.',skill:setup},
  doctor:{setup:true,does:'Checks the installation; `--fix` repairs what it can.',effects:'An identity limited to a project or goal runs it without `--fix`. An automatic wake runs it without `--fix` and `--deep`.',skill:lessCommon},
  update:{setup:true,does:'Updates Crucible when the owner asks.',effects:'Not for an identity limited to a project or goal.',skill:commands},
  'notify test':{setup:true,does:'Sends a test notification to the owner\'s devices.',skill:watchers},
  'setup budget':{ownerProject:true,does:'Sets the spending limits of a project (`--goal`, `--day`, `--project <id>`). It edits its `crucible.json`; a held ticket goes on after a re-check. Without owner authority it sets only a first limit, where none applies yet.',skill:'crucible-superagent/references/budgets.md'},
  pause:{permission:'pause',ownerProject:true,notice:true,does:'With `--intake`: pauses a goal. Without: pauses the whole installation (owner authority for all projects).',skill:operate},
  resume:{permission:'resume',ownerProject:true,notice:true,does:'With `--intake`: resumes a goal. Without: resumes the whole installation (owner authority for all projects).',skill:operate},
  // Projects and the installation.
  'project archive':{ownerProject:true,does:'Archives a project.',skill:operate},
  'project unarchive':{ownerProject:true,does:'Unarchives a project.',skill:operate},
  'project remove':{ownerProject:true,notice:true,does:'Removes a project (`--dry-run` previews).',effects:'`--remove-identity` also removes identities.',skill:operate},
  tray:{does:'Turns the icon next to the Windows clock on or off. It shows whether the dashboard runs.',skill:commands},
  uninstall:{notice:true,does:'`--stop-only` stops the installation\'s processes.',skill:operate},
  // Identities.
  'superagent permissions':{self:true,notice:true,does:'Grants or revokes permissions, start grants and owner authority.',
    effects:'Without `--as`, `--revoke owner` with no `--project` removes owner authority for every project. Under `--as` a self-revoke of owner authority needs `--project <id>` (`--project "*"` for all projects), and removing the last owner authority also needs `--confirm`. The output names the owner authority that remains. A revoke releases claims outside both the scope and the remaining owner authority.',skill:authority},
  'superagent scope':{self:true,notice:true,does:'Sets the listening scope: project, goal and event kinds.',
    effects:'Only changes which events reach the identity; owner authority is separate and reaches events outside the scope only by ID. Events leaving the scope go to other identities; holds entering it are offered. Refused while a start grant lies outside the new scope.',skill:authority},
  'superagent install':{notice:true,does:'Installs an identity, or refreshes its skills; with `--launcher` also changes how it is woken.',
    effects:'`--launcher` on an installed identity ends a waking pause, so a connected chat needs `--as` for it. A plain skill refresh leaves no notice.',skill:watchers},
  'superagent limits':{notice:true,does:'Sets wake limits.',skill:watchers},
  'superagent reset-session':{notice:true,does:'Forgets the standing wake session.',skill:watchers},
  'superagent remove':{notice:true,does:'Removes an identity.',skill:watchers},
};

/** A `notice:true` command that runs under owner authority leaves a notice. */
export const noticedOwnerCommands=new Set(Object.entries(commandAuthority).filter(([,entry])=>entry.notice).map(([command])=>command));
export const delegableOwnerCommands=new Set(Object.entries(commandAuthority).filter(([,entry])=>entry.ownerProject).map(([command])=>command));
export const setupCommands=new Set(Object.entries(commandAuthority).filter(([,entry])=>entry.setup).map(([command])=>command));
export const selfWideningCommands=new Set(Object.entries(commandAuthority).filter(([,entry])=>entry.self).map(([command])=>command));
export const commandPermissions:Readonly<Record<string,SuperagentPermission|'identity'>>=Object.fromEntries(
  Object.entries(commandAuthority).flatMap(([command,entry])=>entry.permission?[[command,entry.permission]]:[]));

/** Who may run the command under `--as`, in words, from the model. */
export function whoMayRun(command:string):string{
  const entry=commandAuthority[command];
  if(!entry)return 'owner authority for all projects';
  return [entry.permission==='identity'?'any identity, on itself':entry.permission?`permission \`${entry.permission}\``:undefined,
    entry.setup?'any identity, when its owner asks in the chat':undefined,entry.ownerProject?'owner authority for its project':undefined,entry.self?'any owner authority, on the identity itself':undefined,
    'owner authority for all projects'].filter(Boolean).join('; ');
}

/** The refusal's last sentence: who may run this command (public #84). */
export const authorityRefusal=(command:string)=>`Who may run crucible ${command} --as: ${whoMayRun(command)}.`;

/** The command table of the skill reference, generated from the model. Owner authority for all projects runs every
 * command (the grant table above it says so), so a row names it only when nothing else allows the command (#991). */
export function authorityTable():string{
  // The table sits in crucible-superagent/references, so its siblings link by file name (#991).
  const where=(skill:string)=>{
    const sibling=skill.match(/^crucible-superagent\/references\/([^/]+)\.md$/)?.[1];
    return sibling?`[${sibling}](${sibling}.md)`:`[${skill.replace(/^crucible-|\/SKILL\.md$/g,'')}](../../${skill})`;
  };
  const who=(command:string)=>whoMayRun(command).replace(/; owner authority for all projects$/,'');
  const rows=Object.entries(commandAuthority).map(([command,entry])=>`| \`crucible ${command}\` | ${entry.does} | ${who(command)} | ${
    [entry.effects,entry.notice?'Under owner authority: an owner notice.':undefined].filter(Boolean).join(' ')||'—'} | ${where(entry.skill)} |`);
  return ['| Command | What it does | Who may run it with `--as` | Side effects | Where |','| --- | --- | --- | --- | --- |',...rows].join('\n');
}

export const authorityTableStart='<!-- authority table: generated from src/superagent/superagent-authority.ts; update it with npm run authority:table -->';
export const authorityTableEnd='<!-- end of authority table -->';
