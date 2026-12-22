import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { TEMPORAL_ISSUE_SOURCE_UNAVAILABLE, temporalErrorSignatures } from '../contracts/temporal-evidence-signatures.ts';
import { matchDiagnosis } from '../work/temporal-diagnosis.ts';
import { migratedLocation } from '../platform/state-home.ts';

const checkLimit = 10;

function artifact(directory) {
  return { directory, available: statSync(directory, { throwIfNoEntry: false })?.isDirectory() === true };
}

function scopedArtifacts(recordedRoot) {
  // A state moved from %LOCALAPPDATA%\herdr-factory records its artifacts under the old path; read them where they are now.
  const moved = migratedLocation(recordedRoot), root = moved?.real ?? recordedRoot;
  let validRoot = false;
  try { validRoot = relative(root, realpathSync.native(root)) === ''; }
  catch {}
  return recorded => {
    if (!validRoot || typeof recorded !== 'string' || !isAbsolute(recorded) || recorded.length > 2048) return { available: false };
    const inRecordedRoot = moved ? relative(moved.recorded, recorded) : undefined;
    const directory = inRecordedRoot !== undefined && !isAbsolute(inRecordedRoot) && inRecordedRoot !== '..' && !inRecordedRoot.startsWith('..' + sep)
      ? join(root, inRecordedRoot) : recorded;
    const path = relative(root, directory);
    if (!path || isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) return { available: false };
    const segments = path.split(sep);
    if (segments.length > 16) return { available: false };
    let current = root;
    for (const segment of segments) {
      current = join(current, segment);
      try {
        const entry = lstatSync(current, { throwIfNoEntry: false });
        if (!entry) return { directory, available: false };
        if (entry.isSymbolicLink()) return { available: false };
        if (!entry.isDirectory()) return { directory, available: false };
      } catch { return { available: false }; }
    }
    return { directory, available: true };
  };
}

function transportReference({ cause, invocation, session, directory }, readArtifact) {
  return { cause, invocation, session, artifact: readArtifact(directory) };
}

function repairAttempt(attempt, superseded, artifact) {
  const { sequence, invocation, directory, briefRevision, candidate, base, policyHash, verification, aggregate, changedFiles } = attempt;
  const checks=attempt.checks?.map(check=>{
    const {stage,invocation,candidate:checkedCandidate,base:checkedBase,state,exitCode,directory:checkedDirectory}=check;
    const matchesRevision=!!candidate&&!!base&&checkedCandidate===candidate&&checkedBase===base;
    return {stage,invocation,candidate:checkedCandidate,base:checkedBase,state,exitCode,matchesRevision,
      triggeredRepair:matchesRevision&&verification?.status==='rejected'&&verification.directory===checkedDirectory&&state==='completed'&&exitCode>0,
      artifact:artifact(checkedDirectory)};
  });
  return {
    sequence, invocation, superseded, briefRevision, candidate, base, policyHash, author: artifact(directory),
    ...(verification ? { verification: { status: verification.status, artifact: artifact(verification.directory),
      ...(attempt.secondOpinion ? { secondOpinion: attempt.secondOpinion } : {}) } } : {}),
    ...(attempt.verifierTransportFailures?.length ? { verifierTransportFailures: attempt.verifierTransportFailures.map(
      failure => transportReference(failure, artifact)) } : {}),
    ...(aggregate ? { aggregate: { pass: aggregate.pass, artifact: artifact(aggregate.directory) } } : {}),
    ...(checks ? { checks, remainingChecks: attempt.remainingChecks } : {}),
    ...(changedFiles ? { changedFiles } : {}),
  };
}

const subdirectories = directory => readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory())
  .map(entry => join(directory, entry.name));

/**
 * The running-app screenshots (#897) of the delivered commit, for a requested pull request. A joint delivery ran its own
 * checks beside its author's files, so the ticket's receipts show an earlier commit than the one delivered. An author that
 * resumed has a new directory next to the recorded one.
 */
function deliveredScreenshots({ checks, integrationChecks, delivery, ticketIntegration }, readArtifact) {
  if (delivery?.status !== 'delivered') return;
  const joint = ticketIntegration?.state === 'delivered' ? readArtifact(dirname(ticketIntegration.directory)) : undefined;
  const directories = [
    ...[...(checks ?? []), ...(integrationChecks ?? [])].map(check => readArtifact(check.directory)).filter(item => item.available)
      .map(item => item.directory),
    ...(joint?.available ? subdirectories(joint.directory).flatMap(subdirectories) : []),
  ];
  const found = directories.flatMap(directory => {
    const file = join(directory, 'evidence.json');
    try {
      const { candidate, images } = JSON.parse(readFileSync(file, 'utf8'));
      return candidate === delivery.commit && images.length
        ? [{ at: statSync(file).mtimeMs, directory, images }] : [];
    } catch { return []; }
  });
  const latest = found.sort((a, b) => b.at - a.at)[0];
  return latest && { commit: delivery.commit, directory: latest.directory, images: latest.images };
}

// Read the existing outcome without interpreting stored claims as fresh evidence.
export function evidenceReferences({ workflowId, runId }, outcome, { artifactRoot, revision } = {}) {
  const readArtifact = artifactRoot ? scopedArtifacts(artifactRoot) : artifact;
  const { verification, delivery, repairHistory, aggregate, ticketIntegration } = outcome;
  const matchesRevision = ({ candidate, base, policyHash }) =>
    candidate === revision.candidate && base === revision.base && policyHash === revision.policyHash;
  const matchesVerification = check => !!verification?.candidate &&
    check.candidate === verification.candidate && check.base === verification.base;
  const checks = [
    ...(outcome.checks ?? []).map(check => ({ ...check, stage: 'candidate' })),
    ...(outcome.integrationChecks ?? []).map(check => ({ ...check, stage: 'integration' })),
  ];
  const selected = [
    ...checks.filter(matchesVerification).slice(0, checkLimit),
    ...checks.filter(check => !matchesVerification(check)).slice(0, checkLimit),
  ].slice(0, checkLimit);
  const screenshots = deliveredScreenshots(outcome, readArtifact);
  const attempts = repairHistory?.attempts.map((attempt, index) => ({
    ...repairAttempt(attempt, index < repairHistory.attempts.length - 1, readArtifact),
    ...(revision ? { matchesRevision: matchesRevision(attempt) } : {}),
  }));
  if (revision) attempts?.sort((a, b) => Number(b.matchesRevision) - Number(a.matchesRevision) || b.sequence - a.sequence);
  const finalPolicy = delivery?.status === 'delivered' && (delivery.commit === verification?.candidate || ticketIntegration?.state === 'delivered') &&
    delivery.base === verification?.base ? delivery.policyHash : verification?.transportPolicyHash;
  const transportFailures = new Map([
    ...(repairHistory?.attempts.flatMap(attempt => attempt.verifierTransportFailures ?? []) ?? []),
    ...(outcome.verifierTransportFailures ?? []),
  ].map(failure => [failure.invocation, failure]));
  return {
    execution: { workflowId, runId },
    author: readArtifact(outcome.directory),
    ...(transportFailures.size ? { verifierTransportFailures: Array.from(transportFailures.values(),
      failure => transportReference(failure, readArtifact)) } : {}),
    ...(outcome.failureCode === TEMPORAL_ISSUE_SOURCE_UNAVAILABLE
      ? { failureCode: outcome.failureCode } : {}),
    ...(revision ? { matchesRevision: matchesRevision({ ...verification, policyHash: finalPolicy }) } : {}),
    ...(verification ? { verification: {
      status: verification.status, candidate: verification.candidate, base: verification.base,
      ...(verification.transportPolicyHash ? { policyHash: verification.transportPolicyHash } : {}),
      artifact: readArtifact(verification.directory),
      ...(outcome.secondOpinion ? { secondOpinion: outcome.secondOpinion } : {}),
      ...(verification.resumeCondition?{resumeCondition:verification.resumeCondition}:{}),
      ...(verification.status === 'unavailable' && verification.failureCode === TEMPORAL_ISSUE_SOURCE_UNAVAILABLE
        ? { failureCode: verification.failureCode } : {}),
    } } : {}),
    ...(aggregate?.failureCode === TEMPORAL_ISSUE_SOURCE_UNAVAILABLE
      ? { aggregate: { ...(aggregate.status==='unavailable'?{status:aggregate.status}:{pass:false}),
        failureCode: aggregate.failureCode, artifact: readArtifact(aggregate.directory) } } : {}),
    checks: selected.map(check => ({
      stage: check.stage, invocation: check.invocation, candidate: check.candidate, base: check.base, exitCode: check.exitCode,
      ...(check.reusedFrom?{reusedFrom:check.reusedFrom}:{}),...(check.policyHash?{policyHash:check.policyHash}:{}),
      ...(check.carriedFrom?{carriedFrom:{
        invocation:check.carriedFrom.receipt.invocation,candidate:check.carriedFrom.receipt.candidate,
        base:check.carriedFrom.receipt.base,policyHash:check.carriedFrom.receipt.policyHash,
      }}:{}),
      matchesVerification: matchesVerification(check), artifact: readArtifact(check.directory),
    })),
    remainingChecks: checks.length - selected.length,
    ...(screenshots ? { screenshots } : {}),
    ...(repairHistory ? {
      attempts,
      omittedAttempts: repairHistory.omitted,
    } : {}),
    ...(delivery ? { delivery: {
      status: delivery.status, commit: delivery.commit, base: delivery.base, policyHash: delivery.policyHash,
      ...(delivery.unchanged ? { unchanged: true } : {}),
    } } : {}),
    ...(ticketIntegration?{ticketIntegration:{state:ticketIntegration.state,workflowId:ticketIntegration.workflowId,
      artifact:readArtifact(ticketIntegration.directory),
      ...(ticketIntegration.verificationDirectory?{verification:readArtifact(ticketIntegration.verificationDirectory)}:{}),
      ...(ticketIntegration.reason?{reason:ticketIntegration.reason}:{})}}:{}),
  };
}

export async function historicalEvidenceReferences(identity,outcome,options){
  const report=evidenceReferences(identity,outcome,options);
  const {path,errorSignature,diagnosis,matchPath,readPriorDiagnoses}=options;
  if(path===undefined&&errorSignature===undefined&&diagnosis===undefined)return report;
  const facets=async(observation,revision,retained)=>{
    const signatures=observation.errorSignatures??temporalErrorSignatures(observation);
    const complete=(!retained||observation.errorSignatures!==undefined)&&signatures.length<12;
    return {
      ...(path===undefined?{}:{path:await matchPath(revision?.base,revision?.candidate,path)}),
      ...(errorSignature===undefined?{}:{errorSignature:signatures.includes(errorSignature)?'matched':complete?'absent':'unavailable'}),
    };
  };
  const current=await facets(outcome,outcome.verification,false);
  if(diagnosis!==undefined){
    const summaries=[outcome.verification,outcome.aggregate].filter(Boolean);
    const results=summaries.map(summary=>matchDiagnosis(summary.findings,diagnosis));
    current.diagnosis=results.includes('matched')?'matched':results.length&&results.every(match=>match==='absent')?'absent':'unavailable';
  }
  const prior=diagnosis!==undefined&&report.attempts?.some(attempt=>attempt.superseded)
    ?await readPriorDiagnoses().catch(()=>[]):[];
  for(const attempt of report.attempts??[]){
    const observation=outcome.repairHistory.attempts.find(item=>item.sequence===attempt.sequence);
    attempt.facets=await facets(observation,attempt,true);
    if(diagnosis!==undefined){
      const aggregate=observation.aggregate?.directory===observation.verification?.directory;
      const receipts=prior.filter(receipt=>receipt.directory===observation.verification?.directory&&
        receipt.candidate===attempt.candidate&&receipt.aggregate===aggregate&&(aggregate||receipt.base===attempt.base));
      attempt.facets.diagnosis=attempt.superseded?(receipts.length===1?receipts[0].match:'unavailable'):current.diagnosis;
    }
  }
  return {...report,facets:current};
}

export async function matchingEvidenceReferences(identity,outcome,options){
  const report=await historicalEvidenceReferences(identity,outcome,options);
  const observations=report.attempts??[{
    candidate:report.verification?.candidate,base:report.verification?.base,policyHash:report.verification?.policyHash??report.delivery?.policyHash,
    superseded:false,matchesRevision:report.matchesRevision,facets:report.facets,
  }];
  const matches=observations.filter(item=>{
    if(!options.path&&!options.errorSignature&&!options.diagnosis)return item.matchesRevision===true;
    return (!options.path||item.facets.path==='matched')&&(!options.errorSignature||item.facets.errorSignature==='matched')&&
      (!options.diagnosis||item.facets.diagnosis==='matched');
  }).map(({sequence,invocation,candidate,base,policyHash,superseded,matchesRevision})=>({
    ...report.execution,superseded,
    ...(sequence===undefined?{}:{sequence}),...(invocation?{invocation}:{}),
    ...(candidate?{candidate}:{}),...(base?{base}:{}),...(policyHash?{policyHash}:{}),
    ...(matchesRevision===undefined?{}:{matchesRevision}),
  }));
  return {matches,incomplete:observations.some(item=>Object.values(item.facets??{}).includes('unavailable'))};
}
