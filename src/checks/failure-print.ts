import {createHash} from 'node:crypto';
import {existsSync,readFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

/** What a failure said, without what is known to change from run to run. Its timings are kept apart, because no machine measures the same twice. */
export interface FailurePrint {text:string;times?:number[]}

const largestLog=5_000_000,mostTimings=200;
const passing=/^\s*(?:[✔✓√]|ok \d|PASS\b|--- PASS|# Subtest:|1\.\.\d+\s*$)/;
/** A line that compares values: whatever it names may be what failed, so nothing in it is taken for noise. */
const compares=/\S [!=]==? \S|\w[!=]==?\w|\b(?:expect\w*|receiv\w*|actual|got|want\w*|assert\w*)\b/i;
const failedCount=/\bfail\w*[ :]+\d|\b\d+ (?:\w+ )?fail/i;
const timing=/(?<![\w.,])(\d+(?:\.\d+)?)( ?)(ms|s|x)(?!\w)/g;
const duration=String.raw`\d+(?:\.\d+)? ?(?:ms|s|sec|seconds|m|min)\b`;
const escaped=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

/**
 * A path below the temporary folder without what is new in every run: a UUID, a long number or hash, and the endings that mkdtemp, mktemp
 * and Python give a folder. The other names stay, because which file is missing can be the whole failure (#1217).
 */
const stableScratch=(path:string)=>path.replace(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi,'⟨random⟩').split(/[\\/]+/).map(name=>name
  .replace(/^tmp\w{8}(?=$|\.)/,'tmp⟨random⟩').replace(/^(?:tmp\.|\.tmp(?![a-z]+$))\w{6,}$/,'tmp⟨random⟩').replace(/^pytest-\d+$/,'pytest-⟨random⟩')
  .replace(/([-_.])(?!(?:[A-Z]?[a-z]+|[A-Z]+)\d*$)(?:[A-Za-z\d]{6}|(?=.*[a-z])(?=.*\d|(?:[a-z]*[A-Z]){3})[A-Za-z\d]{10})$/,'$1⟨random⟩')
  .replace(/\d{5,}|(?=[a-f]*\d)[\da-f]{12,}/g,'⟨random⟩')).join('/');

/** Known places and commits of one run, which say nothing about its failure. */
export interface PrintedRun {cwd:string;directory?:string;commits?:(string|undefined)[]}

/**
 * What a failed check said in its whole output, so that two rounds can be compared (#1181). It is made to err towards "different":
 * only what is known to change between two runs of one failure is left out, such as the checkout's folder, how long a test took,
 * a line number, and how many tests passed. Every other number, name and word counts. Undefined when there is nothing to compare.
 */
export function failurePrint(output:string,run:PrintedRun):FailurePrint|undefined{
  let text=output.replace(/\r\n/g,'\n').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
  const flags=process.platform==='win32'?'gi':'g';
  for(const [name,folder] of [['artifacts',run.directory],['checkout',run.cwd]] as const)if(folder&&folder.length>3)
    text=text.replace(new RegExp(folder.split(/[\\/]+/).map(escaped).join(String.raw`[\\/]+`)+String.raw`(?![\w.-])`,flags),`⟨${name}⟩`);
  for(const commit of run.commits??[])if(commit&&commit.length>=40)
    text=text.replace(new RegExp(String.raw`\b${commit.slice(0,7)}(?:${[...commit.slice(7)].map(letter=>`(?:${letter}`).join('')}${')?'.repeat(commit.length-7)})\b`,'g'),'⟨commit⟩');
  const scratch=new RegExp(tmpdir().split(/[\\/]+/).map(escaped).join(String.raw`[\\/]+`)+String.raw`[\\/]+([^\s'"\x60)]*)`,flags);
  // A repair adds tests. How many ran or passed says nothing, as long as the number of failures is there to compare.
  const counted=failedCount.test(text),times:number[]=[];
  const lines=text.split('\n').filter(line=>line.trim()&&!passing.test(line)).map(line=>{
    if(compares.test(line))return line;
    let kept=line.replace(scratch,(_match,path:string)=>{
      const end=/[:,;.>\]}]*$/.exec(path)![0];
      return '⟨scratch⟩/'+stableScratch(path.slice(0,path.length-end.length))+end;
    }).replace(/(\.[A-Za-z]\w*):\d+(?::\d+)?/g,'$1').replace(/(\.[A-Za-z]\w*)\(\d+,\d+\)/g,'$1')
      .replace(/^\s*\d+:\d+(?=\s+(?:error|warning)\b)/,'').replace(/^(\s*not ok )\d+/,'$1').replace(/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d[\d:.]*Z?/g,'⟨date⟩')
      .replace(new RegExp(String.raw`[([]${duration}[)\]]\s*$`,'i'),'').replace(/^(\W*(?:duration\w*|time|elapsed)\b[ :=]*)\d.*$/i,'$1')
      .replace(new RegExp(String.raw`(\b(?:passed|failed|skipped|tests?|files?|finished|done|completed)\b.* in )${duration}`,'i'),'$1');
    if(counted)kept=kept.replace(/\b\d+ (passed|passing|total)\b/gi,'$1').replace(/^(\W*(?:tests|pass|suites) )\d+\s*$/i,'$1');
    return kept;
  }).map(line=>line.replace(timing,(_match,value:string,_space,unit:string)=>{times.push(Number(value));return `⟨${unit}⟩`;}).replace(/\s+/g,' ').trim()).filter(Boolean);
  if(!lines.some(line=>/\p{L}/u.test(line))||times.length>mostTimings)return;
  return {text:createHash('sha256').update(lines.join('\n')).digest('hex'),...(times.length?{times}:{})};
}

/** The print of a failed check's complete stdout and stderr. */
export function failedCheckPrint(directory:string,run:PrintedRun):FailurePrint|undefined{
  const logs=['stdout.log','stderr.log'].map(name=>join(directory,name)).filter(path=>existsSync(path));
  if(logs.reduce((size,path)=>size+statSync(path).size,0)>largestLog)return;
  return failurePrint(logs.map(path=>readFileSync(path,'utf8')).join('\n'),{directory,...run});
}
