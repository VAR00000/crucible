/**
 * Acceptance describes observable behaviour of the candidate. Only criteria whose subject is the factory's own delivery of
 * this ticket match: merging, delivering, publishing or integrating this ticket's change into main or the target branch,
 * merging or closing this ticket or its pull request, and ordering relative to the other tickets of the plan.
 * A product's own dialogs, reports, journals or work items never match.
 */
const target=String.raw`(?:main|master|the (?:main|target|default|delivery) branch)`;
const own=String.raw`(?:(?:this|the|its)\s+(?:ticket|change|changes|candidate|pull request|PR|work|branch|commit|fix|feature)\s+)?`;
const ending=String.raw`(?=\s*$|\s*[.,;:]|\s+(?:when|after|once|on|before|and)\b)`;
const obligations=[
  // Deliver (merge, publish, integrate, land, push, ship) this ticket's change into the target branch.
  new RegExp(String.raw`^\s*(?:deliver|merge|integrate|land|push|publish|ship)(?:ed|d|s|es)?\s+${own}(?:to|into|on)\s+${target}${ending}`,'i'),
  new RegExp(String.raw`\b(?:this|the)\s+(?:ticket|change|candidate|pull request|PR)\s+is\s+(?:delivered|merged|integrated|landed|published)\s+(?:to|into|on)\s+${target}${ending}`,'i'),
  // Merge or close this ticket or its pull request.
  new RegExp(String.raw`^\s*(?:merge|close)(?:d|s)?\s+(?:this|the)\s+(?:ticket|issue|work item|pull request|PR)${ending}`,'i'),
  new RegExp(String.raw`\b(?:this|the)\s+(?:ticket|issue|pull request|PR)\s+is\s+(?:closed|merged)${ending}`,'i'),
  // Ordering relative to the other tickets of the plan.
  new RegExp(String.raw`\b(?:before|until)\s+(?:starting|beginning)\s+(?:another|any other|other|the next|a new)\s+(?:ticket|outcome|assignment)s?\b`,'i'),
  new RegExp(String.raw`\b(?:before|until)\s+(?:another|any other|other|the next)\s+(?:ticket|outcome|assignment)s?\s+(?:starts?|begins?|runs?)\b`,'i'),
  new RegExp(String.raw`\bnothing else\b[^.;]*?\b(?:before|until)\s+(?:#\d+|this ticket|this change|it)\s+(?:is|has been)\s+(?:delivered|merged)\b`,'i'),
];

/** Whether an acceptance criterion is the factory's own delivery, merge, closing or ordering of this ticket. */
export function factoryObligation(criterion:string):boolean{
  return obligations.some(pattern=>pattern.test(criterion));
}

export function factoryObligationFinding(criterion:string):string{
  return `Acceptance criterion "${criterion.trim()}" is something only the factory does (delivering or merging this ticket, closing it, or ordering it among the plan's tickets), so no review can find it met. Express ordering as a dependency or plan order and keep acceptance to observable behaviour of the candidate.`;
}
