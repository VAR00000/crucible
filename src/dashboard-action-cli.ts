/**
 * Every owner action the dashboard server performs, and the CLI commands that do the same. An identity with owner authority runs
 * each of them with --as (ARCHITECTURE.md invariant 14, public #76); test/dashboard-action-cli.test.ts fails when a dashboard action
 * has no entry here. An action left out names why: it changes nothing in the Factory, or only opens a view on the owner's desktop.
 */
export const dashboardActionCli:Readonly<Record<string,{cli:readonly string[]}|{excluded:string}>>={
  // Needs you, goal cards and projects (dashboard-actions.ts).
  new:{cli:['intake']},
  reply:{cli:['intake','superagent answer']},
  start:{cli:['delegate']},
  'dispatch-as-is':{cli:['delegate']},
  retry:{cli:['retry','delegate','intake']},
  'continue-dependants':{cli:['continue-dependants']},
  discard:{cli:['discard']},
  dismiss:{cli:['dismiss']},
  pause:{cli:['pause']},
  resume:{cli:['resume']},
  cancel:{cli:['cancel']},
  recheck:{cli:['recheck','superagent recheck']},
  amend:{cli:['superagent answer','amend']},
  revoke:{cli:['revoke']},
  approve:{cli:['superagent answer']},
  decline:{cli:['superagent answer']},
  archive:{cli:['project archive']},
  unarchive:{cli:['project unarchive']},
  'remove-project':{cli:['project remove']},
  'start-request':{cli:['intake']},
  // The Superagent page and its warnings (dashboard-superagent.ts, dashboard.ts).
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
  // Views on the owner's desktop: nothing in the Factory changes.
  orchestrator:{excluded:'Opens the project Orchestrator terminal on the owner\'s desktop; the superagent starts work with crucible intake --as.'},
  open:{excluded:'Opens the goal\'s worker terminals in Herdr on the owner\'s desktop; crucible status --intake shows the same work.'},
  'dismiss-whats-new':{excluded:'Hides release notes the owner read on the dashboard; crucible whatsnew reads them and nothing in the Factory changes.'},
};
