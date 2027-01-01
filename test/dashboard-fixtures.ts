// Canned dashboard states built through the real view model, for the browser tests and screenshots.
// `node test/dashboard-fixtures.ts <directory>` writes one <state>.json per state for `src/dashboard.ts --fixture`.
import {plannerAsks} from './planner-asks.ts';
import type {ChildProcess} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {dashboardView,goalView,verdictView,type DashboardView,type GoalFacts,type OutcomeFacts,type TimedEvent} from '../src/dashboard/dashboard-model.ts';
import {DashboardData} from '../src/dashboard/dashboard-data.ts';
import {GitDelivery} from '../src/project/git.ts';
import type {Project} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';
import {terminalEvents} from '../src/work/temporal-workflow-reports.ts';

export const longRequestTitle = 'Validate the checksum for the example import and report failures for the record '.padEnd(200,'x');

export const narrowingReply = {
  decision:'narrow',title:'Keep integer totals',separable:'Import rounding can ship separately.',
  acceptance:['Keep totals in integer cents.','Keep the current export format.'],
  offByDefault:'Leave the new rounding switch off by default.',
  loss:'New rounding rules are deferred.',
  remainder:{outcome:'Add import rounding',acceptance:['Apply the new rounding rules to imports.']},
};

/** The dashboard announces its port after listening and initializing its owner key. */
export async function dashboardFixturePort(child:ChildProcess):Promise<number> {
  const output = createInterface({input:child.stdout!});
  for await (const line of output) {
    const port = /^Crucible dashboard http:\/\/127\.0\.0\.1:(\d+) /.exec(line)?.[1];
    if (port) return Number(port);
  }
  throw Error('Dashboard fixture closed stdout before announcing its listening port');
}

/** A finished child result with reused check receipts by default. */
export async function deliveredDetailFacts(state:string,now:number,{keepOutput=true,recordTriageAndIntegration=false,
  triageReply={decision:'decline-narrowing',why:'The rounding fix fits the existing acceptance.'},
}:{keepOutput?:boolean;recordTriageAndIntegration?:boolean;triageReply?:Record<string,unknown>}={}):Promise<GoalFacts> {
  const at = (seconds:number) => new Date(now-seconds*1000).toISOString();
  const title = 'Keep the report totals stable';
  const git=new GitDelivery(),repo=join(state,'repo');
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--allow-empty','-m','Base');
  const base=await git.command(repo,'rev-parse','HEAD');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--allow-empty','-m','Delivery fixture');
  const candidate=await git.command(repo,'rev-parse','HEAD');
  const project:Project = {id:'fixture-toolkit',repo,target:'main',checks:['npm run check','npm test'].map(name=>
    ({name,kind:'test',executable:'npm',args:name.split(' ').slice(1),tier:'fast'}))};
  const store = new FactoryStore(join(state,'factory.sqlite'));
  try {
    const draft = store.createIntake(project.id,title,{project,brief:{outcome:title,acceptance:['The report keeps integer totals.'],dependencies:[]}});
    const intake = store.updateIntake(draft.id,draft.revision,{pending:false,temporalAdmission:{
      workflowId:'goal',runId:'finished-run',revision:1,namespace:'default',taskQueue:'fixture',fingerprint:'fixture'}});
    store.claimTicket({intake:intake.id,outcome:'outcome',title,pending:true});
    store.saveTicket({intake:intake.id,outcome:'outcome',title,created:true,
      ticket:{tracker:'github',id:'52',url:'https://tickets.example.com/issues/52'}});
    const artifacts = join(state,'native',intake.id,'artifacts','temporal-1','outcome');
    const developer = join(artifacts,'developer'), verifier = join(artifacts,'verifier');
    const write = (directory:string,file:string,value:unknown) => writeFileSync(join(directory,file),JSON.stringify(value)+'\n');
    for (const [directory,id,start,end] of [[developer,'dev',150,105],[verifier,'ver',103,72]] as const) {
      mkdirSync(directory,{recursive:true});
      write(directory,'started.json',{id,startedAt:at(start)});
      write(directory,'result.json',{id,exitCode:0,completedAt:at(end)});
    }
    const message = (content:string) => ({type:'assistant.message',data:{content}});
    if (keepOutput) {
      write(developer,'stdout.log',message('Kept report totals in integer cents.\n'+JSON.stringify({candidate})));
      write(verifier,'stdout.log',message('Reviewed the rounding path and its tests.\n'+JSON.stringify({candidate,pass:true,
        summary:'The acceptance criterion holds. The build and test checks are still pending with the Runner.',
        criteria:[{met:true,note:'Totals remain in integer cents.'}],findings:[],followUps:['Consider covering a very large ledger.']})));
    }
    const recordChecks = (integration:boolean) => project.checks.map(({name},index)=>{
      const invocation = 'check-'+index+(integration?'-integration':'');
      const directory = join(developer,invocation);
      const checkWorkspace = index ? 'clean' as const : undefined;
      const verificationTiming = integration
        ? index ? {queuedAt:at(14),startedAt:at(14),runMs:3_100} : {queuedAt:at(17),startedAt:at(17),runMs:2_100}
        : index ? {queuedAt:at(39),startedAt:at(34),runMs:16_400} : {queuedAt:at(72),startedAt:at(70),runMs:30_400};
      mkdirSync(directory);
      write(directory,'invocation.json',{id:invocation,checkName:name,checkTier:'fast',checkWorkspace,checkAdmission:{candidate,base:'base'}});
      write(directory,'started.json',{id:invocation,startedAt:verificationTiming.queuedAt});
      write(directory,'result.json',{id:invocation,exitCode:0,verificationTiming});
      return {invocation,directory,name,tier:'fast' as const,state:'completed',exitCode:0,checkWorkspace,verificationTiming};
    });
    const checks = recordChecks(false);
    const integrationChecks = recordTriageAndIntegration ? recordChecks(true) : checks.map(check=>({...check,reusedFrom:check.invocation}));
    const events = terminalEvents({directory:developer,verification:{status:'passed',directory:verifier,candidate},checks,
      integrationChecks,delivery:{status:'delivered',commit:candidate,base}});
    if (recordTriageAndIntegration) {
      const directory = join(artifacts,'developer-triage-1'), invocation = 'triage';
      mkdirSync(directory);
      write(directory,'started.json',{id:invocation,startedAt:at(102)});
      write(directory,'result.json',{id:invocation,exitCode:0,completedAt:at(74)});
      write(directory,'stdout.log',message(JSON.stringify(triageReply)));
      events.splice(events.findIndex(event=>event.stage==='Verified'),0,{stage:'Triage',sequence:0,revision:0,invocation,directory});
      events.forEach((event,index)=>{event.sequence=index+1;});
    }
    const reports = join(state,'dashboard');
    mkdirSync(reports);
    write(reports,'retained-reports.json',{reports:{'finished-run':{at:at(0),value:{runId:'finished-run',status:'COMPLETED',
      startedAt:at(155),closedAt:at(10),receipts:[{key:'outcome',status:'Delivered'}],
      progress:[{key:'outcome',workflowId:'goal/outcome',runId:'child',revision:0,controlRevision:0,paused:false,events}]}}}});
    return await new DashboardData(state,'http://localhost:8233/','fixture',()=>undefined).goalFacts(store,intake,project.id);
  } finally {store.close();}
}

export function fixtureStates(now=Date.now()):Record<string,DashboardView> {
  const at = (minutes:number) => new Date(now-minutes*60_000).toISOString();
  const ticket = (id:string,title:string,closed=false) => ({label:'#'+id,url:'https://github.com/example-owner/fixture-toolkit/issues/'+id,title,...(closed?{closed}:{})});
  const event = (stage:string,minutes:number,directory='w/developer',extra:Partial<TimedEvent>={}):TimedEvent => ({stage,directory,at:at(minutes),...extra});
  const outcome = (extra:Partial<OutcomeFacts>):OutcomeFacts => ({key:'outcome',title:'',dependencies:[],events:[],repairs:[],
    ...(extra.receipt?.status==='Delivered'?{deliveryMatch:'exact'}:{}),...extra});
  const passed = (summary:string,criteria:string[]) => verdictView({pass:true,summary,criteria:criteria.map(note=>({met:true,note})),
    followUps:['A negative net below one cent prints -0.00; no criterion covers it.'],findings:[],
    evidence:['Method applied: code-review (pinned 4ae2317d, instruction revision 93ef90c7). I read the exact diff 582a9c7..2074000.','I did not run any checks. The Runner owns npm test and npm run check.']})!;
  const rejected = (finding:string) => verdictView({pass:false,summary:'Rejected: '+finding,findings:[finding],evidence:['Method applied: code-review.']})!;
  const acceptance = ['The row appears right after Expense spread','The value is correct to the cent','0.00 when there are no transactions'];
  const goal = (extra:Partial<GoalFacts>):GoalFacts => ({id:'g',project:'fixture-toolkit',projectName:'fixture-toolkit',title:'',target:'main',
    pending:false,noWork:false,turns:[],tickets:[],admitted:true,status:'RUNNING',outcomes:[],...extra});
  const delivered = (id:string,number:string,title:string,minutes:number,took:number,rounds=0) => {
    const start = minutes+took;
    const finalVerifier = rounds ? 'w/verifier-repair-1' : 'w/verifier';
    const events = [event('Working',start-1),event('Submitted',start-took*0.55),event('Verifying',start-took*0.55,'w/verifier'),
      ...(rounds?[event('Rejected',start-took*0.45,'w/verifier',{verdict:rejected("README sample duplicates the 'Mean transaction' row, so it does not match the report.")}),event('Working',start-took*0.44,'w/developer-repair-1'),
        event('Submitted',start-took*0.3,'w/developer-repair-1'),event('Verifying',start-took*0.3,finalVerifier)]:[]),
      event('Verified',minutes+3,finalVerifier,{verdict:passed('Passed: all three acceptance criteria hold and the README matches the report.',['Row placed right after Expense spread','258.48 = 2843.25 / 11, matches the golden file','0.00 with no transactions, covered by a new test'])}),event('Checking',minutes+2.5,'w/check',{check:{phase:'candidate',position:1,total:2,startedAt:at(minutes+2.4)}}),
      event('CheckPassed',minutes+1.5,'w/check',{check:{phase:'candidate',position:1,total:2}}),
      event('Checking',minutes+1.4,'w/check',{check:{phase:'candidate',position:2,total:2,startedAt:at(minutes+1.3)}}),
      event('CheckPassed',minutes+0.5,'w/check',{check:{phase:'candidate',position:2,total:2}}),event('Delivered',minutes,'w/developer',{candidate:'dc1717e5f6'})];
    return goal({id,title,tickets:[ticket(number,title,true)],status:'COMPLETED',startedAt:at(start),closedAt:at(minutes),ticketsAt:at(start),
      turns:[{at:at(start+2),end:at(start+0.5)}],outcomes:[outcome({title,acceptance,ticket:ticket(number,title,true),events,receipt:{status:'Delivered'},
        commit:{sha:'dc1717e5f667d2efa56049d9c49b88c790a93565'},temporal:'http://localhost:8233/namespaces/default/workflows/x/y',
        verdict:'All three acceptance criteria hold: the median line follows the average line, it uses integer cents throughout, and the golden files cover an even count. Checks are scheduled for the Runner.',
        repairs:rounds?[{round:1,cause:'Verifier',at:at(start-took*0.44),findings:["README sample output duplicates the 'Mean transaction' row, so it does not match the actual report."]}]:[]})]});
  };
  const slow = delivered('h1','16','Add --quiet option to suppress skipped-row warnings',95,9);
  slow.outcomes[0]!.checkTime = {fast:190,full:340,over:['over budget: fast checks 3 min 10 s (budget 2 min)'],flaky:['npm test'],at:at(95),
    trend:[{fast:48,full:300},{fast:61,full:310},{fast:95,full:330},{fast:190,full:340}]};
  const history = [
    slow,
    delivered('h2','15','Add Median expense line to text report summary',190,14,1),
    delivered('h3','14','Add Average expense line to text report summary',240,8),
    delivered('h4','9','Show input file name in the report header — café, naïve, 日本語…',26*60,7),
  ];
  const tail = {role:'Developer',text:'Editing src/report.js',at:at(0.2)};
  const running = goal({id:'r1',title:'Add --version option to the CLI',tickets:[ticket('8','Add --version option to the CLI')],startedAt:at(6),ticketsAt:at(6),
    turns:[{at:at(9),end:at(6.2)}],temporal:'http://localhost:8233/namespaces/default/workflows/goal/run',
    outcomes:[outcome({title:'Add --version option to the CLI',ticket:ticket('8','Add --version option to the CLI'),
      events:[event('Working',5.5,undefined,{observedGuardDenials:2})],tail,temporal:'http://localhost:8233/x'})]});
  const reviewTicket = ticket('53','Keep the export header stable');
  const parallelReview = goal({id:'parallel-review',title:reviewTicket.title,tickets:[reviewTicket],startedAt:at(6),ticketsAt:at(6),
    outcomes:[outcome({title:reviewTicket.title,ticket:reviewTicket,events:[event('Working',5),event('Submitted',4),
      event('Verifying',3,'w/verifier'),event('Verifying',2.5,'w/verifier-pass-2'),event('Verified',2,'w/verifier'),
      event('Checking',1,'w/check',{check:{phase:'candidate',tier:'fast',checkWorkspace:'clean',position:1,total:1,startedAt:at(1)}})],
      tail:{role:'Verifier',text:'Running git diff',at:at(0.5)}})]});
  const repair = goal({id:'r2',title:'Summary statistics use integer cents',tickets:[ticket('17','Summary statistics use integer cents')],startedAt:at(14),ticketsAt:at(14),
    turns:[{at:at(16),end:at(14.5)}],outcomes:[outcome({title:'Summary statistics use integer cents',ticket:ticket('17','Summary statistics use integer cents'),
      events:[event('Working',13),event('Submitted',8),event('Verifying',8,'w/verifier'),event('Rejected',4,'w/verifier',{verdict:verdictView({pass:true,summary:'Passed: floats only appear at formatting time.',
        criteria:acceptance.map(()=>({met:true})),findings:[],evidence:['Read src/summary.js'],
        invariants:[{index:1,status:'violated',evidence:'src/summary.js:42 divides float euros'},{index:6,status:'held',evidence:'roundHalfAway in money.js'}]},true)!}),event('Working',3.8,'w/developer-repair-1')],
      repairs:[{round:1,cause:'Verifier',at:at(3.8),findings:['Finding 1 (invariant 1, integer cents): src/summary.js:42 computes the mean as amounts.reduce((a,b)=>a+b,0)/amounts.length on floating-point euros. ARCHITECTURE.md requires integer cents; the acceptance does not change that decision and ARCHITECTURE.md is not updated.']}],
      tail:{role:'Developer',text:'Running tests',command:'npm test -- test/summary.test.js',at:at(0.1)}})]});
  const multiOutcomes = [
    outcome({key:'foundation',title:'Foundation: ARCHITECTURE.md, ADR 0002, Category type',ticket:ticket('20','Foundation',true),events:[event('Working',40),event('Submitted',31),event('Verified',27,'w/verifier'),event('CheckPassed',26,'w/check',{check:{phase:'candidate',position:1,total:1}}),event('Delivered',25)],receipt:{status:'Delivered'},commit:{sha:'ab12cd34ef'}}),
    outcome({key:'budgets',title:'Budgets file parser',ticket:ticket('21','Budgets file parser'),dependencies:['foundation'],
      events:[event('Working',22),event('Submitted',12),event('Verifying',11,'w/verifier'),event('Verified',6,'w/verifier'),
        event('Checking',5,'w/check',{check:{phase:'candidate',position:2,total:3,startedAt:at(1.2)}})]}),
    outcome({key:'report',title:'Budget column in the report',ticket:ticket('22','Budget column in the report'),dependencies:['budgets']}),
  ];
  const multi = goal({id:'m1',title:'Monthly budgets per category',tickets:multiOutcomes.map(item=>item.ticket!),startedAt:at(41),ticketsAt:at(41),
    turns:[{at:at(60),end:at(55)},{at:at(50),end:at(47)},{at:at(44),end:at(41.5)}],outcomes:multiOutcomes});
  const question = goal({id:'q1',admitted:false,status:undefined,title:'Show entry count in --top section header',turns:[{at:at(4),end:at(3)}],
    ...plannerAsks('Suggested route: architecture, then to-spec - the change adds a budgets file and a new report column, which changes the data model. Reply proceed, skip, or name another route.',{id:'q1'})});
  const grilling = goal({id:'q2',admitted:false,status:undefined,title:'Export the report as CSV',turns:[{at:at(30),end:at(28)},{at:at(9),end:at(7)}],
    ...plannerAsks('Repo facts are in: reports are plain text today and there is no CSV writer.\n\n**Q1 - Columns**: export the same columns as the text report (date, description, category, amount)? Recommended: yes.\n**Q2 - Encoding**: UTF-8 with a header row and RFC 4180 quoting? Recommended: yes.\n**Q3 - Location**: write to stdout unless --out names a file? Recommended: yes.\n\nAnswer Q1 to Q3, or say "as recommended".',{id:'q2'})});
  const settled = goal({id:'q3',admitted:false,status:undefined,revision:7,title:'Category totals as a bar chart',turns:[{at:at(20),end:at(19)}],
    ...plannerAsks('Settled: a text bar chart under the totals, scaled to the widest bar, 40 characters wide. Nothing starts until you say go.',{id:'q3',ready:true})});
  const draft = goal({id:'d1',admitted:false,status:undefined,title:'Fix the crash on a CSV with a header but no data rows',turns:[{at:at(300),end:at(299)}],
    ...plannerAsks('Suggested route: diagnosing-bugs - crash report, so reproduce it and find the root cause before the ticket. Reply proceed, skip, or name another route.',{id:'d1'})});
  const blocked = goal({id:'b1',title:'Add --format json to the report',tickets:[ticket('18','Add --format json to the report')],status:'COMPLETED',startedAt:at(80),closedAt:at(52),ticketsAt:at(80),
    turns:[{at:at(83),end:at(80.5)}],outcomes:[outcome({title:'Add --format json to the report',ticket:ticket('18','Add --format json to the report'),
      events:[event('Working',79),event('Submitted',70),event('Verifying',70,'w/verifier'),event('Rejected',66,'w/verifier'),event('Working',65,'w/developer-repair-1'),
        event('Submitted',60,'w/developer-repair-1'),event('Verifying',59,'w/verifier-repair-1'),event('Rejected',53,'w/verifier-repair-1')],
      receipt:{status:'Blocked'},repairs:[{round:1,cause:'Check',at:at(65),findings:['Required check test did not pass. Its output ends:\nnot ok 14 - json report keeps cents\n  expected: 1234\n  actual: 12.34']}],
      stop:{status:'unavailable',findings:["Stopped after 3 repair rounds; the Verifier's last findings follow.",'The JSON amounts are floats (12.34); ARCHITECTURE.md invariant 1 requires integer cents in every output format.'],
        resumeCondition:'Amend the ticket to say which amount format JSON uses, or repair the candidate, then run it again.'}})]});
  const limit = goal({id:'w1',title:'Rates file accepts comments',tickets:[ticket('19','Rates file accepts comments')],startedAt:at(25),ticketsAt:at(25),turns:[{at:at(27),end:at(25.5)}],
    outcomes:[outcome({title:'Rates file accepts comments',ticket:ticket('19','Rates file accepts comments'),
      events:[event('Working',24),event('Waiting',3,'w/developer',{detail:"Provider usage limit: You've hit your 5-hour limit",resumeAt:new Date(now+72*60_000).toISOString()})]})]});
  const planning = goal({id:'p1',admitted:false,status:undefined,pending:true,title:'Warn when a rates file is older than the transactions',turns:[{at:at(0.6)}],
    planningTail:{role:'Orchestrator',text:'Reading src/rates.js',at:at(0.1)}});
  // A failed check sends its output to the same Developer, who repairs it.
  const checkRepair = goal({id:'c1',title:'Budget column keeps integer cents',tickets:[ticket('23','Budget column keeps integer cents',true)],status:'COMPLETED',
    startedAt:at(70),closedAt:at(48),ticketsAt:at(70),turns:[{at:at(73),end:at(70.5)}],outcomes:[outcome({title:'Budget column keeps integer cents',
      ticket:ticket('23','Budget column keeps integer cents',true),acceptance:['Budget and left are integer cents','Golden files updated'],receipt:{status:'Delivered'},commit:{sha:'9e17e2f0aa'},
      events:[event('Working',69),event('Submitted',62),event('Verifying',62,'w/verifier'),event('Verified',59,'w/verifier',{verdict:passed('Passed: both criteria hold.',['Integer cents throughout','Golden files updated'])}),
        event('Checking',58.5,'w/check',{check:{phase:'candidate',position:1,total:2,startedAt:at(58.4)}}),
        event('CheckFailed',57,'w/check',{check:{phase:'candidate',position:1,total:2},detail:'Observed completed, exit code 1'}),
        event('Working',56.8,'w/developer-repair-1'),event('Submitted',53,'w/developer-repair-1'),event('Verifying',53,'w/verifier-repair-1'),
        event('Verified',51,'w/verifier-repair-1',{verdict:passed('Passed: the golden file now matches and both criteria hold.',['Integer cents throughout','Golden files updated, including sample-top'])}),
        event('Checking',50.5,'w/check',{check:{phase:'candidate',position:1,total:2,startedAt:at(50.4)}}),event('CheckPassed',49.5,'w/check',{check:{phase:'candidate',position:1,total:2}}),
        event('Checking',49.4,'w/check',{check:{phase:'candidate',position:2,total:2,startedAt:at(49.3)}}),event('CheckPassed',48.5,'w/check',{check:{phase:'candidate',position:2,total:2}}),
        event('Delivered',48)],
      repairs:[{round:1,cause:'Check',at:at(56.8),findings:['Required check npm test did not pass. Its output ends:\nnot ok 7 - top report golden\n  expected: \'dining   -50.00  budget 100.00  left 50.00\'\n  actual:   \'dining   -50.00\'\n# tests 41, pass 40, fail 1']}]})]});
  // One request split into three tickets in dependency order, each with its own verdict, then a final review.
  const doneTickets = [
    outcome({key:'foundation',title:'Budgets foundation: src/budgets.js and architecture documents',ticket:ticket('20','Budgets foundation',true),dependencies:[],
      acceptance:['parseBudgets rejects bad rows','ARCHITECTURE.md and ADR 0002 committed as agreed'],receipt:{status:'Delivered'},commit:{sha:'c0d96da111'},
      events:[event('Working',40),event('Submitted',33),event('Verifying',33,'w/f/verifier'),event('Verified',31,'w/f/verifier',{verdict:passed('Passed: the module and the agreed documents are in place; the documents match the intake commit.',['Bad rows rejected with exit 1','ARCHITECTURE.md, GLOSSARY.md and ADR 0002 identical to the intake commit'])}),event('Delivered',30)]}),
    outcome({key:'report',title:'Report: show budget and left in By category',ticket:ticket('21','Report: show budget and left',true),dependencies:['foundation'],
      acceptance:['Budgeted rows show budget and left','Unbudgeted rows print as today'],receipt:{status:'Delivered'},commit:{sha:'6f0cd78222'},
      events:[event('Working',29),event('Submitted',22),event('Verifying',22,'w/r/verifier'),event('Verified',20,'w/r/verifier',{verdict:passed('Passed: rows show budget and left; other rows unchanged.',['Budget and left on budgeted rows','Byte-identical without --budgets'])}),event('Delivered',19)]}),
    outcome({key:'cli',title:'CLI: --budgets FILE option',ticket:ticket('22','CLI: --budgets FILE option',true),dependencies:['report'],
      acceptance:['--budgets loads the file','An invalid file exits 1'],receipt:{status:'Delivered'},commit:{sha:'9e17e2f333'},
      events:[event('Working',18),event('Submitted',11),event('Verifying',11,'w/c/verifier'),event('Verified',9,'w/c/verifier',{verdict:passed('Passed: the option is wired and documented.',['Loads the file','Exits 1 on a duplicate category'])}),event('Delivered',8)],
      finalReview:{at:at(8.5),end:at(8.1),verdict:passed('Passed: the three tickets together deliver monthly budgets as agreed.',['Budgets shown per category','Months scale the budget','No change without --budgets'])}}),
  ];
  doneTickets[2]!.choices=[{chose:'An invalid budgets file stops the report with exit code 1',rejected:'Print the report without budgets',undo:'easy'}];
  const multiDone = goal({id:'m2',choices:[{chose:'A new month starts with its full budget',rejected:'Carry what is left over into the next month',undo:'easy'},
    {chose:'Budgets are saved as a CSV file with the columns category and amount',rejected:'A JSON file',undo:'hard'}],title:'Monthly budgets per category (--budgets)',tickets:doneTickets.map(item=>item.ticket!),status:'COMPLETED',startedAt:at(41),closedAt:at(8),ticketsAt:at(41),
    aggregatePassed:true,
    route:'grill-with-docs, then architecture, then to-spec and to-tickets',
    turns:[{at:at(60),end:at(57)},{at:at(52),end:at(48)},{at:at(46),end:at(43)},{at:at(42),end:at(41.5)}],
    conversation:[{role:'user',text:'Add monthly budgets per category: a budgets file passed with --budgets.'},
      {role:'assistant',text:'Suggested route: grill-with-docs, then architecture, then to-spec and to-tickets - this adds a new CLI option and a new input file format. Reply proceed, skip, or name another route.'},
      {role:'user',text:'proceed'},{role:'assistant',text:'**Q1 - Budgets file format**: CSV like the rates file? ➡️ Yes.\n**Q2 - What counts as spent**: the displayed net total? ➡️ Yes.'},
      {role:'user',text:'Yes to Q1 to Q6 as recommended. Foundation first.'},{role:'assistant',text:'Here are the ARCHITECTURE.md and ADR 0002 drafts and the three tickets: #20 foundation, #21 report, #22 CLI.'},
      {role:'user',text:'Agreed. Go: build it.'},{role:'assistant',text:'Starting delivery: three tickets, foundation first.'}],
    outcomes:doneTickets});
  // A contribution ended the ticket: the specific finding and the contribution it concerns are what the owner reads.
  const contributionReason = 'Required contribution did not complete successfully: …/team/f5058004/developer: Candidate capture is unresolved: the candidate does not contain its assignment base';
  const contribution = goal({id:'b2',title:'Establish the native Windows foundation',tickets:[ticket('25','Establish the native Windows foundation')],status:'COMPLETED',
    startedAt:at(30),closedAt:at(5),ticketsAt:at(30),turns:[{at:at(32),end:at(30.5)}],outcomes:[outcome({title:'Establish the native Windows foundation',
      ticket:ticket('25','Establish the native Windows foundation'),events:[event('Working',29),event('Unavailable',6)],
      receipt:{status:'Blocked',reason:contributionReason},stop:{status:'unavailable',findings:[contributionReason]}})]});
  // A sandboxed Codex Developer waits for the owner on a network command.
  const approval = goal({id:'a1',title:'Pin the uv bootstrap',tickets:[ticket('24','Pin the uv bootstrap')],startedAt:at(40),ticketsAt:at(40),turns:[{at:at(42),end:at(40.5)}],
    permission:'sandboxed',outcomes:[outcome({title:'Pin the uv bootstrap',ticket:ticket('24','Pin the uv bootstrap'),events:[event('Working',39),event('Submitted',20,'w/developer',{candidate:'a456def'})],
      tail:{role:'Developer',text:'Running python -c "import urllib.request …"',at:at(12)},
      approval:{invocation:'inv-1',thread:'thread-1',requestId:0,method:'item/commandExecution/requestApproval',role:'Developer',
        command:`python -c "import urllib.request,json; urllib.request.urlopen('https://pypi.org/pypi/uv/0.10.12/json')"`,
        reason:'May I retrieve the official PyPI artifact metadata needed to pin the Windows uv bootstrap?',at:at(12),until:new Date(now+18*60_000).toISOString()}})]});
  // A ticket the Verifier rejected six times for the same rule with different evidence, then the repair cap stopped it.
  const rule = (evidence:string) => 'Architecture invariant 3 ("**Availability controls every decision.** Every decision pins a dataset version, UTC cutoff and effective-dated security identity. '+
    'An observation must have been available by that cutoff. Execution must use a strictly later eligible observation.") is violated. Evidence: '+evidence;
  const evidences = ['registry.py:286 decides whether bytes returned using only earlier inputs, so a restored fact inherits its first publication time.',
    'A restored Assets value inherits its original publication time when unrelated Revenue data changes the response digest.',
    'Replaying only a corrected manifest makes the corrected value eligible at the original filing lag.',
    'Standalone replay of an existing reduced correction backdates the corrected value.',
    'A corrected fact from an older capture format is selected at the original filing lag, before it was observed.',
    'registry_capture.py:292 emits returned=false from incomplete history, and registry.py:310 lets that flag override the receipt.'];
  const summaries = ['The receipt-reuse repair passes its regression, but replay can backdate a returned value.',
    'The repair fixes byte-identical reduction, but replay can still backdate a restored value.',
    'Both reported regressions are repaired, but replay can still backdate a corrected value.',
    'The repair fixes both cases when reduction runs on the candidate, but standalone replay backdates.',
    'The repair fixes the legacy occurrence record, but a corrected fact from an older capture is backdated.',
    'The repair keeps a legacy correction off the filing lag, but revalidating a legacy receipt still backdates.'];
  // The Verifier receives numbered architecture invariants with bold titles.
  const recorded = ['**One boundary publishes the financial result.** Copy positions and quantities, cash, fills and USD portfolio value from Zipline’s public outputs.',
    '**Money has currency, scale and exact arithmetic.** Use integer minor units for posted cash and `Decimal` or exact ratios for prices, rates, allocations and aggregate basis.',
    '**Availability controls every decision.** Every decision pins a dataset version, UTC cutoff and effective-dated security identity. An observation must have been available by that cutoff. Execution must use a strictly later eligible observation.',
    '**Price basis controls use.** Execution, marks and explicit actions use nominal prices.',
    '**One account shares settled buying power.** A buy requires whole shares and an active reservation covering its full executable cost, including fees and slippage.',
    '**One committed business effect per operation key.** Commit payload digest, event identities, result and completion receipt in one application SQLite transaction.',
    '**Workflows and financial decisions are deterministic.** Workflows use SDK durable timers and replay-safe time.',
    '**Only the owned Temporal endpoint is addressable.** Use `127.0.0.1:17200`, namespace `ledger-lab`, a dedicated absolute database path and disabled Temporal UI.',
    '**Risk review preserves the historical record.** At a valid EUR valuation at or below the configured threshold, pause purchases, reconcile open buys and continue valuation and valid predefined exits.']
    .map((text,index)=>({index:index+1,rule:text}));
  const verdicts = evidences.map((evidence,index)=>verdictView({pass:false,summary:summaries[index],findings:[rule(evidence),'P1 — '+evidence],
    invariants:[{index:1,status:'held',evidence:'No financial-result publication changed.'},{index:3,status:'violated',evidence}],
    criteria:[{met:true,note:'Constructed fixtures labelled'},{met:false,note:'Availability not proven'},{met:true,note:'Offline fast check'}]},false,recorded.slice(0,3))!);
  const cappedEvents = (start:number,prefix='w') => evidences.flatMap((_evidence,index)=>{
    const suffix = index ? '-repair-'+index : '', from = start-index*9;
    return [event('Working',from,prefix+'/developer'+suffix),event('Submitted',from-5,prefix+'/developer'+suffix),event('Verifying',from-5,prefix+'/verifier'+suffix),
      event('Rejected',from-8,prefix+'/verifier'+suffix,{verdict:verdicts[index]})];
  });
  const cappedRepairs = evidences.slice(0,5).map((evidence,index)=>({round:index+1,cause:'Verifier' as const,at:at(110-index*9-8),findings:[rule(evidence),'P1 — '+evidence]}));
  const capped = (extra:Partial<OutcomeFacts>={}) => outcome({title:'Deliver the Registry adapter and owner capture command',ticket:ticket('6','Deliver the Registry adapter and owner capture command'),
    acceptance:['Constructed fixtures are labelled','Availability is proven for every decision','The fast check runs offline'],
    events:cappedEvents(110),repairs:cappedRepairs,
    receipt:{status:'Blocked',reason:rule(evidences[5]!)+' (Stopped after 5 repair rounds)'},
    stop:{status:'rejected',findings:["Stopped after 5 repair rounds; the Verifier's last findings follow.",rule(evidences[5]!),'P1 — '+evidences[5]],
      resumeCondition:'Amend the accepted requirement or repair the candidate, then resume.'},...extra});
  const repairCap = goal({id:'rc1',title:'Deliver the Registry adapter and owner capture command',tickets:[ticket('6','Deliver the Registry adapter and owner capture command')],
    status:'COMPLETED',startedAt:at(111),closedAt:at(57),ticketsAt:at(111),turns:[{at:at(114),end:at(111.5)}],outcomes:[capped()]});
  // One request split into five tickets: #30 first, #31 and #32 in parallel after it, #33 after both, #34 last.
  const tree = [['base','30','Dataset foundation',[]],['registry','31','Registry adapter',['base']],['feed','32','Feed rates adapter',['base']],
    ['coverage','33','Validated dataset and coverage report',['registry','feed']],['report','34','Coverage report on the dashboard',['coverage']]] as const;
  const done = (minutes:number,dir:string) => [event('Working',minutes+12,dir+'/developer'),event('Submitted',minutes+6,dir+'/developer'),event('Verifying',minutes+6,dir+'/verifier'),
    event('Verified',minutes+3,dir+'/verifier',{verdict:passed('Passed: the ticket meets its acceptance.',['Criteria hold'])}),
    event('Checking',minutes+2,dir+'/check',{check:{phase:'candidate',position:1,total:1,startedAt:at(minutes+2)}}),event('CheckPassed',minutes+1,dir+'/check',{check:{phase:'candidate',position:1,total:1}}),event('Delivered',minutes,dir+'/developer')];
  const child = (index:number,extra:Partial<OutcomeFacts>={}) => {const [key,number,title,dependencies] = tree[index]!;
    return outcome({key,title,ticket:ticket(number,title),dependencies:[...dependencies],acceptance:['The '+title.toLowerCase()+' works as agreed'],...extra});};
  const splitGoal = (id:string,outcomes:OutcomeFacts[],extra:Partial<GoalFacts>={}) => goal({id,title:'Deliver the Stage 2 data path',tickets:outcomes.map(item=>item.ticket!),
    startedAt:at(120),ticketsAt:at(118),turns:[{at:at(125),end:at(120.5)}],route:'architecture, then to-tickets',outcomes,...extra});
  const splitRunning = splitGoal('s1',[child(0,{events:[event('Working',8,'s1/base/developer')],tail:{role:'Developer',text:'Writing src/dataset.py',at:at(0.3)}}),child(1),child(2),child(3),child(4)],{startedAt:at(9)});
  const splitPartly = splitGoal('s2',[child(0,{events:done(90,'s2/base'),receipt:{status:'Delivered'},commit:{sha:'aa11bb22cc'}}),
    child(1,{events:[event('Working',70,'s2/registry/developer'),event('Submitted',60,'s2/registry/developer'),event('Verifying',60,'s2/registry/verifier'),
      event('Rejected',55,'s2/registry/verifier',{verdict:verdicts[0]}),event('Working',54,'s2/registry/developer-repair-1')],
      repairs:[cappedRepairs[0]!],tail:{role:'Developer',text:'Editing src/ledger_lab/activities/registry.py',at:at(0.2)}}),
    child(2,{events:done(40,'s2/feed'),receipt:{status:'Delivered'},commit:{sha:'dd33ee44ff'}}),child(3),child(4)]);
  const splitBlocked = splitGoal('s3',[child(0,{events:done(100,'s3/base'),receipt:{status:'Delivered'},commit:{sha:'aa11bb22cc'}}),
    child(1,{...capped(),key:'registry',ticket:ticket('31','Registry adapter'),title:'Registry adapter',dependencies:['base']}),
    child(2,{events:done(60,'s3/feed'),receipt:{status:'Delivered'},commit:{sha:'dd33ee44ff'}}),
    child(3,{receipt:{status:'Blocked',blockedBy:['registry'],reason:'Waits for registry, which is blocked: '+rule(evidences[5]!)}}),
    child(4,{receipt:{status:'Blocked',blockedBy:['coverage'],reason:'Waits for coverage, which is blocked: Waits for registry, which is blocked: '+rule(evidences[5]!)}})],
    {status:'COMPLETED',closedAt:at(50)});
  // A ticket amended twice: five repairs, two holds for the owner, resumed invocations.
  const attempt = (minutes:number,dir:string,verifier:string,finding:string) => [event('Working',minutes,dir),event('Submitted',minutes-6,dir),
    event('Verifying',minutes-6,verifier),event('Rejected',minutes-9,verifier,{verdict:rejected(finding)}),event('Rejected',minutes-9.5,dir)];
  const hold = (minutes:number,dir:string) => event('NeedsOwner',minutes,dir,{detail:'Needs re-planning: the Verifier has rejected 3 rounds for one class of finding (boundary). Source repair stops here.'});
  const resumed = goal({id:'rs1',title:'Enforce the Feed publication window',tickets:[ticket('24','Enforce the Feed publication window')],startedAt:at(130),ticketsAt:at(128),
    turns:[{at:at(132),end:at(130.5)}],outcomes:[outcome({ticket:ticket('24','Enforce the Feed publication window'),title:'Enforce the Feed publication window',
      events:[...attempt(125,'r/developer','r/verifier','Releases without a usable time zone are fetched.'),
        ...attempt(110,'r/developer-repair-1','r/verifier-repair-1-base-86a4','Year 0026 reads as 2026.'),
        ...attempt(95,'r/developer-repair-2','r/verifier-repair-1-base-86a4-repair-2','A folded publication line is refused.'),hold(85.5,'r/developer-repair-2'),
        ...attempt(70,'r/developer-repair-2-resume-1-d11c','r/verifier-repair-1-base-86a4-repair-2-resume-1-35a3','XML extraction hides trailing text.'),hold(60.5,'r/developer-repair-2-resume-1-d11c'),
        ...attempt(50,'r/developer-repair-2-resume-1-d11c-resume-2-6117','r/verifier-repair-1-base-86a4-repair-2-resume-1-35a3-resume-2-841c','A nested element is skipped.'),
        event('Working',30,'r/developer-repair-3-resume-2')],
      tail:{role:'Developer',text:'Editing src/ledger_lab/activities/feed.py',at:at(0.2)}})]});
  // Both tickets checked and the goal's final review running: the second ticket waits for it before it merges.
  const tiered = (stage:string,minutes:number,position:number,total:number,tier:'fast'|'full',phase:'candidate'|'integration',started?:number) =>
    event(stage,minutes,'fr/b/check-'+tier,{check:{phase,tier,name:tier,position,total,checkWorkspace:'clean',...(started!==undefined?{startedAt:at(started)}:{})}});
  const activitiesTicket = ticket('76','Activities report');
  const finalReview = goal({id:'fr1',title:'Budgets and activities on the report',tickets:[ticket('27','Budget column'),activitiesTicket],
    startedAt:at(120),ticketsAt:at(118),turns:[{at:at(125),end:at(120.5)}],
    aggregateReview:{directory:'fr/review/verifier',at:at(2),tail:{role:'Verifier',text:'Reading src/report/activities.py',at:at(0.3)}},
    outcomes:[outcome({key:'budget',title:'Budget column',ticket:ticket('27','Budget column',true),receipt:{status:'Delivered'},events:done(40,'fr/a')}),
      outcome({key:'activities',title:activitiesTicket.title,ticket:activitiesTicket,dependencies:[],events:[event('Working',40,'fr/b/developer'),
        event('Submitted',27,'fr/b/developer'),event('Verifying',27,'fr/b/verifier'),event('Verified',22,'fr/b/verifier',{verdict:passed('Passed: the activities report is complete.',['Complete'])}),
        tiered('Checking',21,1,1,'fast','candidate',21),tiered('CheckPassed',19.8,1,1,'fast','candidate'),tiered('Checking',19.7,2,2,'full','integration',19.7),tiered('CheckPassed',17,2,2,'full','integration')]})]});
  // Earlier runs of the same tickets: a blocked run and a cancelled one fold under the newest.
  const earlierBlocked = {...splitBlocked,id:'s3-old',superseded:true,startedAt:at(600),closedAt:at(540),turns:[{at:at(605),end:at(600.5)}]};
  const earlierCancelled = {...splitGoal('s3-cancel',[child(0),child(1),child(2),child(3),child(4)]),status:'CANCELLED',startedAt:at(500),closedAt:at(490),turns:[{at:at(505),end:at(500.5)}]};
  // A ticket waiting for something outside Crucible, distinct from a prerequisite that is running or stopped.
  const external = goal({id:'x1',title:'Validated dataset from the owner capture',tickets:[ticket('9','Validated dataset from the owner capture')],startedAt:at(30),ticketsAt:at(30),
    turns:[{at:at(32),end:at(30.5)}],outcomes:[outcome({title:'Validated dataset from the owner capture',ticket:ticket('9','Validated dataset from the owner capture'),
      events:[event('Working',29),event('Waiting',12,'w/developer',{detail:"Waiting for the owner's capture of the Registry dataset (run ledger-lab capture on the owner's machine)"})]})]});
  // A request drawn as a graph: a diamond (#40 before #41 and #42, #45 after both) and every phase at once.
  const graphTicket = (key:string,number:string,title:string,dependencies:string[],extra:Partial<OutcomeFacts>={}) =>
    outcome({key,title,ticket:ticket(number,title),dependencies,acceptance:['The '+title.toLowerCase()+' works as agreed'],...extra});
  const graphOutcomes = [
    graphTicket('base','40','Dataset foundation with pinned versions',[],{events:done(150,'g7/base'),receipt:{status:'Delivered'},commit:{sha:'ab12cd34ef'},repairs:[cappedRepairs[0]!]}),
    graphTicket('capture','44','Owner capture of the Registry dataset',[],{events:[event('Working',60,'g7/capture/developer'),
      event('Waiting',20,'g7/capture/developer',{detail:"Waiting for the owner's capture of the Registry dataset (run ledger-lab capture on the owner's machine)"})]}),
    graphTicket('registry','41','Registry adapter with availability proven for every decision',['base'],{events:[event('Working',70,'g7/registry/developer'),event('Submitted',60,'g7/registry/developer'),
      event('Verifying',60,'g7/registry/verifier'),event('Rejected',55,'g7/registry/verifier',{verdict:verdicts[0]}),event('Working',54,'g7/registry/developer-repair-1'),
      event('Submitted',40,'g7/registry/developer-repair-1'),event('Verifying',40,'g7/registry/verifier-repair-1'),event('Rejected',35,'g7/registry/verifier-repair-1',{verdict:verdicts[1]}),
      event('Working',34,'g7/registry/developer-repair-2')],repairs:cappedRepairs.slice(0,2),tail:{role:'Developer',text:'Editing src/ledger_lab/activities/registry.py',at:at(0.2)}}),
    graphTicket('feed','42','Feed rates adapter',['base'],{events:done(90,'g7/feed'),receipt:{status:'Delivered'},commit:{sha:'cd34ef56ab'}}),
    graphTicket('fx','43','FX rates for every trading day',['base'],{...capped(),key:'fx',ticket:ticket('43','FX rates for every trading day'),title:'FX rates for every trading day',
      dependencies:['base'],events:cappedEvents(120,'g7/fx')}),
    graphTicket('docs','47','Owner guide for the data path',['base'],{events:[event('Working',12,'g7/docs/developer')]}),
    graphTicket('coverage','45','Validated dataset and coverage report',['registry','feed']),
    graphTicket('report','46','Coverage report on the dashboard',['coverage','fx'],{receipt:{status:'Blocked',blockedBy:['fx'],reason:'Waits for fx, which is blocked.'}}),
  ];
  const graphGoal = goal({id:'g7',title:'Deliver the Stage 2 data path with explicit evidence',tickets:graphOutcomes.map(item=>item.ticket!),startedAt:at(160),ticketsAt:at(158),
    turns:[{at:at(165),end:at(160.5)}],route:'architecture, then to-tickets',outcomes:graphOutcomes});
  // Earlier runs of the same tickets. A run that worked on a ticket counts as an attempt; one cancelled before it started does not (#684).
  const graphEarlier = (id:string,keys:string[],minutes:number,ended?:'blocked'|'cancelled') => {const outcomes = graphOutcomes.filter(item=>keys.includes(item.key)).map(item=>({...item,repairs:[],
      events:ended?[event('Working',minutes-2,id+'/'+item.key+'/developer'),...ended==='blocked'?[event('Submitted',minutes-8,id+'/'+item.key+'/developer'),
        event('Rejected',minutes-10,id+'/'+item.key+'/verifier',{verdict:verdicts[0]})]:[]]:[],
      receipt:ended==='blocked'?{status:'Blocked' as const,reason:'The Verifier rejected the adapter; the run stopped for re-planning.'}:undefined}));
    return goal({id,title:'Deliver the Stage 2 data path with explicit evidence',tickets:outcomes.map(item=>item.ticket!),status:ended==='blocked'?'COMPLETED':'CANCELLED',superseded:true,startedAt:at(minutes),closedAt:at(minutes-20),
      ticketsAt:at(minutes),turns:[{at:at(minutes+5),end:at(minutes+0.5)}],outcomes});};
  // A ticket after review with either every invariant held or two violations.
  const heldEvidence = ['adapter.py:88 is still the only publisher of EUR equity.','money.py keeps Decimal throughout; no float literal in the diff.',
    'registry.py:310 selects observations available by the pinned cutoff.','Prices stay nominal; no adjusted series reaches execution.','No buying-power code changed.',
    'capture() commits receipt and result in one transaction (store.py:141).','The new activity takes session and cutoff as values.','No Temporal client constructed outside client.py.','No risk-review code changed.'];
  const judged = (id:string,statuses:Record<number,'violated'|'changed'>={}) => {
    const pass = !Object.keys(statuses).length;
    const verdict = verdictView({pass,summary:pass?'Passed: the capture command meets all three criteria.':'Rejected: the capture command writes outside its operation key.',
      criteria:[{met:true},{met:pass},{met:true}],findings:pass?[]:['capture() can commit twice for one key.'],evidence:['Read the diff'],
      invariants:recorded.map(item=>({index:item.index,status:statuses[item.index]??'held',
        evidence:statuses[item.index]==='violated'?'store.py:156 commits the receipt in a second transaction after the result.':statuses[item.index]==='changed'?'workflow.py now reads the wall clock for the cutoff.':heldEvidence[item.index-1]}))},false,recorded)!;
    return goal({id,title:'Owner capture command',tickets:[ticket('12','Owner capture command')],startedAt:at(30),ticketsAt:at(30),turns:[{at:at(32),end:at(30.5)}],
      outcomes:[outcome({title:'Owner capture command',ticket:ticket('12','Owner capture command'),acceptance:['capture writes one receipt per run','Replays are idempotent','Runs offline'],
        events:[event('Working',29,id+'/developer'),event('Submitted',14,id+'/developer'),event('Verifying',14,id+'/verifier'),
          ...(pass?[event('Verified',6,id+'/verifier',{verdict}),event('Checking',5,id+'/check',{check:{phase:'candidate',position:1,total:2,startedAt:at(5)}})]
            :[event('Rejected',6,id+'/verifier',{verdict}),event('Working',5.5,id+'/developer-repair-1')])],
        tail:{role:pass?'Runner':'Developer',text:pass?'npm test':'Editing src/ledger_lab/store.py',at:at(0.2)}})]});
  };
  const context = (projects:DashboardView['projects']=[{id:'fixture-toolkit',name:'fixture-toolkit'},
    {id:'rust-workbench',name:'rust-workbench'}]) =>
    ({at:'now',state:'C:\\Users\\dev\\fixture-state',build:'fixture',temporalUi:'http://localhost:8233/',health:{temporal:'up' as const,worker:'up' as const},projects});
  const views = (goals:GoalFacts[]) => goals.map(item=>goalView(item,now));
  // The Orchestrator settles stops: one ticket asks the owner one question, another runs under a decision with a team.
  const ask = {question:'Which Feed pubDate forms count as dated?',why:'the reviewer says the ruling does not settle the class',
    review:{verdict:'no-conflict',objection:'the reviewer says the ruling does not settle the class'},suggestions:[
      {id:'A1',label:'Keep the acceptance',recommended:true as const,consequence:'Repair continues under the current acceptance.',amendment:'Owner: keep the acceptance as written. Repair the class once, through one reading point, with a generated test through the real entry point.'},
      {id:'A2',label:'Apply the ruling',consequence:'Only RFC 1123 with a numeric offset is dated; everything else is undated.',amendment:'Settled by the owner, ruling 1 for "boundary: Feed pubDate parsing": One accepted pubDate format.'}]};
  const asking = goal({id:'t1',title:'Enforce provider-wide capture limits',tickets:[ticket('24','Enforce provider-wide capture limits')],startedAt:at(90),ticketsAt:at(90),
    outcomes:[outcome({key:'capture',title:'Enforce provider-wide capture limits',ticket:ticket('24','Enforce provider-wide capture limits'),
      needs:{kind:'replan',id:'H2',reason:'Needs re-planning: 3 rounds for one class of finding (boundary: Feed pubDate parsing).',ask},
      events:[event('Working',80),event('Rejected',60,'w/verifier'),event('Triage',3,'w/triage'),event('NeedsOwner',1)]})]});
  const askingForRule = {...asking,outcomes:asking.outcomes.map(item=>({...item,needs:{...item.needs!,ask:{
    ...ask,ruleCard:{summary:['Secrets in imported text kept getting through.','Check imported text for three supported forms.',
      'Would refuse: files that contain a password.'] as [string,string,string],why:'This proposal needs your decision.',
    fullRule:'Check only the three supported forms.\n\n'+('A long description of how the rule applies near the limit. '.repeat(28))+'End of rule.'},
    suggestions:[{...ask.suggestions[0]!,label:'Use the proposed ruling',why:'Gives the work a concrete ruling.',consequence:'Apply the proposed limit.'},
      {...ask.suggestions[1]!,label:'Keep trying under the current wording',consequence:'Work may stop again.'}]}}}))};
  const decision = {id:'D-5e1f2a9c',kind:'rule' as const,title:'One total market-data reader per record',by:'orchestrator' as const,status:'active' as const,at:at(12),
    text:'Settled by Orchestrator (conservative), ruling 1 for "boundary: market data": One total market-data reader per record.\nRule: every price and action record is parsed once into a typed record or a scoped rejection.',
    impact:{nowRejected:['booleans as amounts','timezone-free timestamps'],nowAccepted:[],acceptanceLinesTouched:[],invariantsTouched:[],verifierScope:'judges malformed records by the one reader'},
    review:{verdict:'no-conflict',settles:'yes',overrules:[{finding:'F4',why:'it asked to keep the lenient float path'}]}};
  const teamed = goal({id:'t2',title:'Coverage report from the published dataset',tickets:[ticket('8','Coverage report from the published dataset')],startedAt:at(30),ticketsAt:at(30),
    outcomes:[outcome({key:'coverage',title:'Coverage report from the published dataset',ticket:ticket('8','Coverage report from the published dataset'),
      decided:[{...decision,id:'D-0123abcd',title:'Earlier reader decision',text:'Previous evidence: '+ '0123456789abcdef'.repeat(4),status:'revoked',at:at(20)},decision],
      events:[event('Working',10,'w/developer-repair-3')],tail:{role:'Developer',text:'Running pytest tests/test_reader.py -q',at:at(0.3)},
      team:[{name:'developer-generated-tests',tail:{role:'Developer',text:'Editing tests/test_reader_shapes.py',at:at(0.2)}},
        {name:'developer-adr',tail:{role:'Developer',text:'Editing docs/adr/0004-market-data-reader.md',at:at(0.5)}}]})]});
  const rulingEvents = [...checkRepair.outcomes[0]!.events.slice(0,6),
    event('Working',50,'w/developer-repair-1'),event('Submitted',44,'w/developer-repair-1'),
    event('Rejected',43,'w/verifier-repair-1',{verdict:rejected('Passwords in escaped source text get through.')}),
    event('Working',38,'w/developer-repair-2'),event('Submitted',33,'w/developer-repair-2'),
    event('Rejected',31,'w/verifier-repair-2',{verdict:rejected('Passwords split across a folded line get through.')}),
    event('Triage',29,'w/developer-triage-1',{end:at(27),detail:'Needs re-planning: the Verifier has rejected 3 rounds for one class of finding (boundary).'}),
    event('Reviewing ruling',26,'w/developer-ruling-review-1')];
  const desktopRule = {...askingForRule,outcomes:askingForRule.outcomes.map(item=>({...item,events:[...rulingEvents,event('NeedsOwner',20)],
    temporal:'http://localhost:8233/namespaces/default/workflows/rule/run'}))};
  const desktopReview = {...desktopRule,outcomes:desktopRule.outcomes.map(item=>({...item,events:rulingEvents,needs:null,
    tail:{role:'Verifier',text:'Reviewing the proposed rule against the imported text contract.',at:at(0.3)}}))};
  const desktopGoals = [running,repair,limit,question,draft,graphGoal,...history,
    {...teamed,project:'rust-workbench',projectName:'rust-workbench',tickets:[ticket('81',teamed.title)],
      outcomes:teamed.outcomes.map(item=>({...item,ticket:ticket('81',item.title)}))}];
  const recheck = {...asking,outcomes:asking.outcomes.map(item=>({...item,needs:{kind:'recheck' as const,id:'H2',
    reason:'The required check stopped while its worker was unavailable.'}}))};
  const queued = {...multi,outcomes:multi.outcomes.map(item=>({...item,events:[],receipt:undefined,started:false,tail:undefined}))};
  const sibling = outcome({key:'sibling',title:'Unlabelled sibling',events:[event('Working',10,'sibling/developer')]});
  const withoutLabels = (request:GoalFacts) => ({...request,tickets:[],outcomes:[...request.outcomes.map(item=>({...item,ticket:undefined})),sibling]});
  const labelledSibling = ticket('42','Labelled sibling');
  const phoneHold = {...recheck,tickets:[labelledSibling],outcomes:[
    {...recheck.outcomes[0]!,ticket:undefined},{...sibling,title:labelledSibling.title,ticket:labelledSibling}]};
  const twoHolds = {...phoneHold,outcomes:[phoneHold.outcomes[0]!,
    {...phoneHold.outcomes[0]!,key:'second-hold',title:'Second unlabelled hold'},phoneHold.outcomes[1]!]};
  const reviewTickets = Array.from({length:5},(_,index)=>ticket(String(index+4),'Reporting change '+(index+1),true));
  const reviewRejected = goal({id:'goal-review-rejected',title:'Make reports consistent',status:'COMPLETED',closedAt:at(1),
    tickets:reviewTickets,aggregatePassed:false,outcomes:reviewTickets.map((item,index)=>outcome({
      key:String(index+1),title:item.title,ticket:item,receipt:{status:'Delivered'},events:[event('Delivered',2)],
      ...(index===4?{finalReview:{at:at(2),end:at(1),verdict:rejected('The reports use different totals.')}}:{})}))});
  const phoneTickets = ['Schedule the hourly report','Build the report pages','Connect the report data','Add the export action','Document the report']
    .map((title,index)=>ticket(String(101+index),title));
  const phoneRun = goal({id:'phone-run',title:'Prepare the reporting repository',startedAt:at(8),tickets:phoneTickets,
    outcomes:phoneTickets.map((item,index)=>outcome({key:item.label,title:item.title,ticket:item,
      dependencies:index>=2?phoneTickets.slice(0,2).map(item=>item.label):[],
      events:index===0?[event('Working',7),event('Checking',1,'w/check',{check:{name:'fast check',tier:'fast',checkWorkspace:'clean',
        phase:'candidate',position:1,total:1,startedAt:at(1)}})]
        :index===1?[event('Working',6),event('Submitted',0.2),event('Verifying',0.1,'w/verifier')]:[],
      tail:index===0?{role:'Verifier',text:"Running Get-ChildItem -LiteralPath 'C:\\fixture\\native\\work'",at:at(0.2)}
        :index===1?{role:'Developer',text:'Said: Submitted candidate d26c6c4',at:at(0.15)}:undefined}))});
  return {
    'phone-run':dashboardView(views([phoneRun,...Array.from({length:11},(_,index)=>
      delivered('phone-earlier-'+index,String(201+index),'Earlier report change '+(index+1),90+index,6))]),
      context([{id:'fixture-toolkit',name:'fixture-toolkit',
        parallelism:'Parallelism auto: 1 ticket running · 1 queued (CPU 95%)'}])),
    'phone-hold':dashboardView(views([phoneHold]),context()),
    'phone-hold-after-replan':dashboardView(views([{...phoneHold,outcomes:phoneHold.outcomes.slice(0,1)}]),context()),
    'two-holds':dashboardView(views([twoHolds]),context()),
    'sibling-recheck':dashboardView(views([withoutLabels(recheck)]),context()),
    'sibling-approval':dashboardView(views([withoutLabels(approval)]),context()),
    desktop:dashboardView(views([...desktopGoals,desktopRule]),context()),
    'desktop-review':dashboardView(views([...desktopGoals,desktopReview]),context()),
    'desktop-owner':dashboardView(views([desktopRule,teamed,...history]),context()),
    'desktop-controls':dashboardView(views([{...running,paused:'paused',pausedAt:at(1)},recheck,queued]),context()),
    'proposed-rule':dashboardView(views([askingForRule]),context()),
    idle:dashboardView(views([...history,draft]),context()),
    'check-repair':dashboardView(views([checkRepair,...history]),context()),
    'multi-done':dashboardView(views([multiDone,...history]),context()),
    running:dashboardView(views([{...running,permission:'yolo'},...history]),context()),
    'parallel-review':dashboardView(views([parallelReview]),context()),
    approval:dashboardView(views([approval,...history]),context()),
    'mixed-approval':dashboardView(views([{...approval,permission:'mixed',outcomes:approval.outcomes.map(item=>({...item,
      approval:{...item.approval!,command:'"C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe" -Command "Invoke-WebRequest https://example.invalid/"',
        cwd:'C:/work/owned',scopes:JSON.stringify({additionalPermissions:{fileSystem:{write:['C:/outside']}},networkApprovalContext:{host:'example.invalid',protocol:'https'}})}}))},...history]),context()),
    contribution:dashboardView(views([contribution,...history]),context()),
    multi:dashboardView(views([multi,...history]),context()),
    'planning-refused':dashboardView(views([{...question,...plannerAsks(question.lastReply!,{id:'q1',lastError:'Planning failed after 3 refusals.\n'+[1,2,3].map(number=>number+
      '. security needs {signals:[{kind,where}],deployment,review,reason}: kind is untrusted-input, secrets, outbound-network or outside-writes').join('\n')})}]),context()),
    question:dashboardView(views([question,grilling,settled,draft,...history]),context()),
    blocked:dashboardView(views([blocked,...history]),context()),
    repair:dashboardView(views([repair,...history]),context()),
    limit:dashboardView(views([limit,...history]),context()),
    busy:dashboardView(views([planning,running,repair,multi,limit,question,blocked,draft,...history]),context()),
    down:dashboardView(views([running,...history]),{...context(),health:{temporal:'down',worker:'down'}}),
    empty:dashboardView([],context([])),
    'repair-cap':dashboardView(views([repairCap,...history]),context()),
    'invariants-held':dashboardView(views([judged('i1'),...history]),context()),
    'invariants-broken':dashboardView(views([judged('i2',{6:'violated',7:'changed'}),...history]),context()),
    'split-running':dashboardView(views([splitRunning,...history]),context()),
    'split-partly':dashboardView(views([splitPartly,external,...history]),context()),
    'split-blocked':dashboardView(views([splitBlocked,earlierCancelled,earlierBlocked,...history]),context()),
    'final-review':dashboardView(views([finalReview,...history]),context()),
    'final-review-rejected':dashboardView(views([reviewRejected]),context()),
    resumed:dashboardView(views([resumed,...history]),context()),
    reruns:dashboardView(views([{...splitBlocked,superseded:true},splitPartly,earlierCancelled,earlierBlocked,...history]),context()),
    orchestrator:dashboardView(views([asking,teamed,...history]),context([{id:'fixture-toolkit',name:'fixture-toolkit',
      parallelism:'Parallelism auto: 2 tickets running (CPU 41%)'},{id:'rust-workbench',name:'rust-workbench',archived:true}])),
    'split-graph':dashboardView(views([graphGoal,graphEarlier('g7-old3',['registry'],250),graphEarlier('g7-old2',['registry'],300,'cancelled'),graphEarlier('g7-old1',['base','registry'],400,'blocked'),...history]),context()),
  };
}

if (import.meta.url===pathToFileURL(process.argv[1]??'').href) {
  const directory = process.argv[2] ?? '.';
  mkdirSync(directory,{recursive:true});
  for (const [name,value] of Object.entries(fixtureStates())) writeFileSync(join(directory,name+'.json'),JSON.stringify(value,null,1));
}
