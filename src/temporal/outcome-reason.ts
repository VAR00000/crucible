/** The finding to show for a stopped outcome: after a repair cap, the last real finding rather than the cap's introduction. */
export function specificFinding(findings:readonly string[]|undefined):string|undefined{
  if(!findings?.length)return;
  return findings.length>1&&/^Stopped after \d+ repair rounds?/.test(findings[0]!)?`${findings[1]} (${findings[0]!.replace(/;.*$/,'')})`:findings[0];
}

/** Leaves out the execution of a Developer that was handed invariants: it repeats the whole assignment, which the reader has (#1209). */
export function withoutRepeatedInput(this:unknown,key:string,value:unknown):unknown{
  return key==='execution'&&(this as {appliedInvariants?:unknown}).appliedInvariants?undefined:value;
}

/** What the Developer of a repair reads about the rejected attempt. A reviewer's notes stay out: they would widen the repair (#1146). */
export const repairEvidence=(outcome:unknown)=>JSON.stringify(outcome,function(this:unknown,key,value:unknown){
  return key==='followUps'?undefined:withoutRepeatedInput.call(this,key,value);
});
