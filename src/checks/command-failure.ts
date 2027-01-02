import {maskedLog} from './ci-log.ts';

const FIRST_LINES=6,LAST_LINES=18,LINE_LENGTH=600;
/** npm's side notes: they never name the cause. */
const sideNote=/^npm (?:warn|notice)\b/i;

/** What a command that failed said, without credentials and short enough to print. Its errors can stand on either output: `tsc` writes them to stdout. */
export function commandOutput(result:{text?:string;error?:string},env:NodeJS.ProcessEnv=process.env):string {
  const all=maskedLog([result.text,result.error].filter(Boolean).join('\n'),env).split('\n').map(line=>line.trimEnd()).filter(Boolean);
  const telling=all.filter(line=>!sideNote.test(line)),lines=telling.length?telling:all;
  // The first error often causes the others, and the last lines hold the command's own summary.
  const kept=lines.length>FIRST_LINES+LAST_LINES+1
    ?[...lines.slice(0,FIRST_LINES),`[${lines.length-FIRST_LINES-LAST_LINES} lines left out]`,...lines.slice(-LAST_LINES)]:lines;
  return kept.map(line=>line.length>LINE_LENGTH?line.slice(0,LINE_LENGTH)+'…':line).join('\n');
}

/** What to do about a command that failed, and below it what the command said. */
export function commandFailure(advice:string,result:{text?:string;error?:string},env:NodeJS.ProcessEnv=process.env):string {
  const said=commandOutput(result,env);
  return said?`${advice}\n${said}`:advice;
}
