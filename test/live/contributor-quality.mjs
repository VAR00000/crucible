// Audit the shared seeded contract at the durable Runner boundary, without Temporal.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

export function rejectedQualityReport(event){
  const directory=event.details.directory;
  const invocation=JSON.parse(readFileSync(join(directory,'invocation.json')));
  assert.equal(invocation.id,event.details.invocation);
  const request=JSON.parse(readFileSync(join(directory,'quality-request.json')));
  const report=JSON.parse(readFileSync(join(directory,'measurements','quality.json')));
  for(const key of ['candidate','base','configHash'])assert.equal(report[key],request[key]);
  return report;
}

export async function auditContributorQuality(control,owner,contributors,store,git,project){
  const repaired=JSON.parse(readFileSync(join(owner.quality.directory,'quality.json')));
  assert.equal(repaired.status,'passed');assert.equal(repaired.candidate,owner.deliveredCommit);
  assert.equal(repaired.base,owner.workspace.base);
  assert.equal(owner.verification.candidate,owner.deliveredCommit);
  const rejected=[];
  for(const event of store.history(owner.id).filter(event=>event.type==='quality-rejected')){
    const report=rejectedQualityReport(event);
    if(!report.findings.some(finding=>finding.includes('Structural duplication')&&finding.includes('alpha.py')&&finding.includes('beta.py')))continue;
    assert.equal(report.status,'failed');
    assert.notEqual(report.candidate,owner.deliveredCommit);
    await git.command(control.repo,'merge-base','--is-ancestor',report.candidate,owner.deliveredCommit);
    const started=JSON.parse(readFileSync(join(event.details.directory,'started.json')));
    assert.ok(Number.isFinite(Date.parse(started.startedAt)));
    const incorporation=[];
    for(const contributor of contributors){
      if(!contributor.quality||!contributor.verification||contributor.workspace.base!==control.base)continue;
      const measurement=JSON.parse(readFileSync(join(contributor.quality.directory,'quality.json')));
      const measured=JSON.parse(readFileSync(join(dirname(contributor.quality.directory),'result.json')));
      const verified=JSON.parse(readFileSync(join(contributor.verification.directory,'result.json')));
      if(Date.parse(measured.completedAt)>Date.parse(started.startedAt)||Date.parse(verified.completedAt)>Date.parse(started.startedAt))continue;
      assert.ok(Number.isFinite(Date.parse(measured.completedAt))&&Number.isFinite(Date.parse(verified.completedAt)));
      assert.equal(measurement.status,'passed');assert.equal(measurement.candidate,contributor.candidate);
      assert.equal(measurement.base,contributor.workspace.base);
      assert.equal(contributor.verification.candidate,contributor.candidate);
      assert.equal(await git.command(contributor.workspace.path,'status','--porcelain'),'');
      const unmatched=await git.command(control.repo,'cherry',report.candidate,contributor.candidate,contributor.workspace.base);
      if(unmatched.split(/\r?\n/).some(line=>line.startsWith('+')))continue;
      const files=(await git.command(control.repo,'diff','--name-only',contributor.workspace.base,contributor.candidate)).split(/\r?\n/);
      incorporation.push({job:contributor.id,candidate:contributor.candidate,files,measuredAt:measured.completedAt,verifiedAt:verified.completedAt});
    }
    assert.ok(incorporation.some(alpha=>alpha.files.includes('alpha.py')&&alpha.files.includes('test_alpha.py')&&!alpha.files.includes('beta.py')&&!alpha.files.includes('common.py')
      &&incorporation.some(beta=>beta.job!==alpha.job&&beta.files.includes('beta.py')&&beta.files.includes('test_beta.py')&&!beta.files.includes('alpha.py')&&!beta.files.includes('common.py'))),
      'Two distinct passing contributions must be incorporated before the combined duplication rejection');
    rejected.push({invocation:event.details.invocation,directory:event.details.directory,candidate:report.candidate,findings:report.findings,
      rejectedAt:event.recordedAt,startedAt:started.startedAt,incorporation});
  }
  assert.ok(rejected.length,'Observe a real combined-candidate duplication rejection before repair');
  const contract=fileURLToPath(new URL('../../experiments/temporal/test/fixtures/normalization_contract.py',import.meta.url));
  const output=execFileSync(project.quality.python,['-B',contract,control.repo],{windowsHide:true,encoding:'utf8'});
  assert.equal(await git.target(project),owner.deliveredCommit);
  await git.command(control.repo,'diff','--exit-code',owner.deliveredCommit,'--');
  assert.equal(await git.command(control.repo,'status','--porcelain'),'?? user-notes.txt');
  assert.equal(readFileSync(join(control.repo,'user-notes.txt'),'utf8'),'Preserve unfinished user notes.\n');
  const evidence={rejected,repaired:owner.deliveredCommit,quality:owner.quality,verification:owner.verification,contract,output};
  writeFileSync(join(control.root,'combined-quality-audit.json'),JSON.stringify(evidence,null,2));
  return evidence;
}
