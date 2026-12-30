import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {resolveAdmissionBackend} from '../agents/backend-startup.ts';
import {captureInstructions} from '../contracts/engineering-skills.ts';
import {turnReply} from './intake-output.ts';
import type {Project} from '../project/project.ts';
import {planningCostHold} from '../runtime/invocation-cost.ts';
import type {DraftableSetupFinding} from '../project/project-setup-findings.ts';
import {FactoryStore} from '../store.ts';
import {processTemporalConsoleTurn} from './temporal-delegation.ts';
import {ensureTemporalRoute} from '../project/temporal-route.ts';

const requests:Record<DraftableSetupFinding['kind'],string>={
  architecture:'Draft the complete root ARCHITECTURE.md with links only to named rules. Draft the rules separately in docs/invariants/<area>.md under headings such as ## LEDGER-001. Use existing architecture notes and source as evidence.',
  decisions:'Draft decision records for evidenced decisions in docs/adr. Include a proposed path for each record and identify decisions that still need the owner’s input.',
  checks:'Draft the checks array for crucible.json using the repository’s actual test tooling. Include the command, arguments, and any setup the commands require.',
  tracker:'Draft the tracker setting for crucible.json if the repository identifies a supported tracker. Otherwise ask the owner which tracker and destination to use.',
};

export function registerSetupProject(state:string,project:Project):void{
  mkdirSync(state,{recursive:true});
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    store.registerProject(project,{ifAbsent:true});
  }finally{store.close();}
}

export async function draftProjectSetup(state:string,project:Project,finding:DraftableSetupFinding):Promise<string>{
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const registered=store.project(project.id);
    if(registered.repo!==project.repo||registered.target!==project.target)
      throw Error('This project ID already belongs to another repository or branch. Choose a distinct project ID.');
    ensureTemporalRoute(store,project);
    const instructions=captureInstructions(state);
    const backend=await resolveAdmissionBackend(store,project,{},project.configFile,instructions,false);
    const request=`This is a read-only setup draft for the owner. ${finding.line}\n${requests[finding.kind]}\n`+
      'Return {"message":"complete Markdown draft","notes":"","ready":false,"start":false}. The owner applies approved text separately.';
    const intake=store.createIntake(project.id,request,{project:{...project,intake:{workflow:'skip'}},backend,instructions});
    try{
      const result=await processTemporalConsoleTurn(store,state,intake.id,new AbortController().signal);
      const draft=turnReply(result);
      if(!draft||result.pending||result.ready||result.start||result.lastError)
        throw Error(result.lastError??planningCostHold(store,result)??(result.waitsForResume?'Crucible is paused. The draft is written after crucible resume.':'The Orchestrator did not return a draft.'));
      const directory=join(state,'project-setup-drafts');
      mkdirSync(directory,{recursive:true});
      const file=join(directory,`${intake.id}-${finding.kind}.md`);
      writeFileSync(file,draft+'\n',{flag:'wx',flush:true});
      return file;
    }finally{
      const current=store.intake(intake.id);
      if(!current.pending)store.updateIntake(current.id,current.revision,{ready:false,start:false,dashboardDismissedAt:new Date().toISOString()});
    }
  }finally{store.close();}
}
