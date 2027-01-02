// This one phrase with its capital, "rule" being the older word: "do not change the recorded invariant 6" names nothing, also when a line break splits it.
const RULE_CHANGE=String.raw`Change the recorded (?:rule|invariant)s? ([A-Za-z0-9-]*\d(?:(?:, and |, | and )[A-Za-z0-9-]*\d)*)\b`;
const ON_A_LINE=new RegExp(String.raw`^[ \t-]*(?:(?:Owner|Rule): )?${RULE_CHANGE}`,'gm');
// The full stop of a list number ("1.", "b.") starts an option, not a sentence.
const IN_A_SENTENCE=new RegExp(String.raw`(?<!(?:^|[.!?:;,][ \t]+)\(?(?:\d{1,2}|[A-Za-z]))[.!]\)?[ \t\u00a0]+${RULE_CHANGE}`,'gm');
const QUOTED=/"[^"\n]*"|“[^”\n]*”|`[^`\n]*`/g;
const plain=(text:string)=>text.replace(/[*`"#\uFEFF]/g,'');
const named=(text:string,phrase:RegExp)=>[...text.matchAll(phrase)].flatMap(match=>match[1]!.toUpperCase().split(/, AND |, | AND /));
/** The recorded invariants a text changes, by number or ID: those a line names after it starts "Change the recorded invariant" (#1119). */
export const lineChangedRules=(text:string):string[]=>[...new Set(named(plain(text),ON_A_LINE))];
/** Also those a sentence names that starts so within a line, unless it is quoted (#1352). */
export const changedRules=(text:string):string[]=>[...new Set([...lineChangedRules(text),...named(plain(text.replace(QUOTED,'')),IN_A_SENTENCE)])];
/** The whole text of each new invariant that a text orders: what follows "Add the recorded invariant:" at the start of a line (#1461). */
export const addedRules=(text:string):string[]=>[...text.replace(/^\uFEFF/,'').matchAll(/^[ \t-]*(?:(?:Owner|Rule): )?Add the recorded (?:rule|invariant): *(\S.*)$/gm)].map(match=>match[1]!.trim());
