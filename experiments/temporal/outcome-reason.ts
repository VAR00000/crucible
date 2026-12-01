/** The finding to show for a stopped outcome: after a repair cap, the last real finding rather than the cap's introduction. */
export function specificFinding(findings:readonly string[]|undefined):string|undefined{
  if(!findings?.length)return;
  return findings.length>1&&/^Stopped after \d+ repair rounds/.test(findings[0]!)?`${findings[1]} (${findings[0]!.replace(/;.*$/,'')})`:findings[0];
}
