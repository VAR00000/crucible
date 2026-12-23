/**
 * The owner actions the dashboard offered before it became read-only (#976), and the CLI command that does each one. The owner now asks
 * the superagent, which runs the command with --as under owner authority (ARCHITECTURE.md invariant 14, public #76);
 * test/dashboard-action-cli.test.ts checks that each command exists and that owner authority authorizes it.
 */
export const dashboardActionCli:Readonly<Record<string,{cli:readonly string[]}>>={
  // Needs you, goal cards and projects.
  new:{cli:['intake']},
  reply:{cli:['intake','superagent answer']},
  start:{cli:['delegate']},
  'dispatch-as-is':{cli:['delegate']},
  retry:{cli:['superagent answer','retry','delegate','intake']},
  'continue-dependants':{cli:['superagent answer','continue-dependants']},
  discard:{cli:['discard']},
  dismiss:{cli:['dismiss']},
  pause:{cli:['pause']},
  resume:{cli:['resume']},
  cancel:{cli:['cancel']},
  recheck:{cli:['superagent answer','recheck']},
  amend:{cli:['superagent answer','amend']},
  revoke:{cli:['revoke']},
  approve:{cli:['superagent answer']},
  decline:{cli:['superagent answer']},
  archive:{cli:['project archive']},
  unarchive:{cli:['project unarchive']},
  'remove-project':{cli:['project remove']},
  'start-request':{cli:['intake']},
  // The Superagent page and its warnings.
  'superagent-handle-warning':{cli:['notify handled']},
  'superagent-pause':{cli:['superagent pause','superagent resume']},
  'superagent-schedule-pause':{cli:['schedule pause','schedule resume']},
  'superagent-release':{cli:['superagent release']},
  'superagent-permissions':{cli:['superagent permissions']},
  'superagent-start-grant':{cli:['superagent permissions']},
  'superagent-limits':{cli:['superagent limits']},
  'superagent-scope':{cli:['superagent scope']},
  'superagent-reset-session':{cli:['superagent reset-session']},
  'superagent-remove':{cli:['superagent remove']},
};
