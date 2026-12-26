import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {dashboardCredentials,expiredDashboardSessions} from '../platform/dashboard-auth.ts';
import {appliedSince} from '../platform/update-applied.ts';
import {FactoryStore} from '../store.ts';
import {completeResume,type ResumeDigest} from './superagent-resume.ts';
import {staleChangeText,startGrantFreshness} from './superagent-start.ts';
import type {ProjectStartGrant} from './superagent-start.ts';

/**
 * Completes a digest with what the queue cannot know: the verified commit of each delivered ending, from the Factory store, and the
 * start grants whose checks, target or worker permissions moved while the Factory was away (public #55, #52).
 */
export async function completeResumeDigest(state:string,digest:ResumeDigest,grants:ProjectStartGrant[]=[]):Promise<ResumeDigest> {
  const file=join(state,'factory.sqlite');
  let store:FactoryStore|undefined;
  try{store=existsSync(file)?new FactoryStore(file,{readOnly:true}):undefined;}catch{store=undefined;}
  try{
    return await completeResume(digest,{
      commit:goal=>{
        try{
          return store?.tickets(goal).flatMap(binding=>binding.settlement?.outcome==='Delivered'&&!binding.settlement.pending
            ?[binding.settlement.commit??binding.settlement.deliveredCommits?.at(-1)]:[]).findLast(Boolean)??undefined;
        }catch{return undefined;}
      },
      branch:goal=>{try{return store?.intake(goal).temporalProject?.delivery?.branch;}catch{return undefined;}},
      // One recorded while this message is on its way gets its own (see noteUpdates).
      updates:()=>appliedSince(state,Date.parse(digest.since)).filter(item=>item.at<=digest.at),
      dashboardNote:()=>{
        try{
          const expired=expiredDashboardSessions(dashboardCredentials(state),Date.parse(digest.since),Date.parse(digest.at));
          return expired?'Dashboard sign-in expired while you were away; the owner opens a fresh link with: crucible dashboard, or clicks Sign in on this machine in a browser on the machine that runs Crucible':undefined;
        }catch{return undefined;}
      },
      staleGrants:async()=>(await Promise.all(grants.map(async grant=>{
        const freshness=await startGrantFreshness(state,digest.name,grant);
        return freshness&&'changes' in freshness?[{kind:'start-grant' as const,project:grant.project,
          detail:`start grant for ${grant.project} is stale (${staleChangeText(freshness.changes,freshness.checkChanges)}). The owner re-approves it with the permissions command its fix names`,
          fix:freshness.fix}]:[];
      }))).flat(),
    });
  }finally{store?.close();}
}
