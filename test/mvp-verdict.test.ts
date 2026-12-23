import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateMvpReview} from '../src/guard/mvp-verdict.ts';

const binding={candidate:'candidate-sha',base:'base-sha',briefRevision:2,policyHash:'policy-sha'};
const acceptance=['Exports current vendor schema','Preserves existing identifiers'];

test('follow-ups and speculative observations cannot produce a Runner repair',()=>{
 const verdict=validateMvpReview({version:1,binding,findings:[
  {classification:'FOLLOW-UP',summary:'Could add a general provider plugin framework'},
  {classification:'SPECULATIVE',summary:'A future provider might rename this API'}
 ]},binding,acceptance);
 assert.equal(verdict.valid,true);
 assert.equal(verdict.blockers.length,0);
 assert.equal(verdict.observations.length,2);
});

test('an observed acceptance violation is a repairable blocker',()=>{
 const verdict=validateMvpReview({version:1,binding,findings:[{
  classification:'BLOCKER',summary:'Vendor identifier is omitted',basis:'acceptance',
  reference:acceptance[1],location:'CSV export output',evidence:['Observed missing identifier in the current candidate']
 }]},binding,acceptance);
 assert.equal(verdict.valid,true);
 assert.equal(verdict.blockers.length,1);
});

test('made-up criteria and content-free blockers do not authorize repair',()=>{
 for(const finding of [
  {classification:'BLOCKER',summary:'More defensive checks are needed',basis:'acceptance',
   reference:'Invent a new provider protocol',location:'adapter',evidence:['Maybe later']},
  {classification:'BLOCKER',summary:'Unknown concern',basis:'observed-defect',reference:'vague',location:'adapter',evidence:[]}
 ]){
  const verdict=validateMvpReview({version:1,binding,findings:[finding]},binding,acceptance);
  assert.equal(verdict.valid,false);
 }
});

test('stale candidate, brief or policy evidence cannot establish an MVP pass',()=>{
 for(const key of ['candidate','base','briefRevision','policyHash'] as const){
  const old={...binding,[key]:key==='briefRevision'?1:'stale'};
  const verdict=validateMvpReview({version:1,binding:old,findings:[]},binding,acceptance);
  assert.equal(verdict.valid,false,key);
 }
});

test('missing and malformed new review contracts cannot silently pass',()=>{
 for(const data of [undefined,{version:0,binding,findings:[]},{version:1,binding,findings:null},
  {version:1,binding,findings:[{classification:'BLOCKER'}]}]){
  assert.equal(validateMvpReview(data,binding,acceptance).valid,false);
 }
});
