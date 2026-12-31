// Shared by the mutate-*.mjs scripts: finds the lines that this change added or edited, and prints the planted bugs on them that the tests
// missed, as Crucible's `mutation` setting expects.
import {spawnSync} from 'node:child_process';

export const fail=message=>{console.error(message);process.exit(1);};

/** Runs a command and ends with an error unless its exit code is accepted. Its stdout goes to stderr, or is returned with `output`. */
export function run([executable,...args],{accept=[0],output=false,...options}={}){
  const result=spawnSync(executable,args,{stdio:['ignore',output?'pipe':2,2],encoding:'utf8',maxBuffer:1024**3,windowsHide:true,...options});
  if(!accept.includes(result.status))fail(`${[executable,...args].join(' ').slice(0,200)} failed: ${result.error?.message??`exit code ${result.status??result.signal}`}`);
  return result.stdout;
}

/** The difference between the two commits, with file names as they are. */
export function changes(...options){
  const {HERDR_CHECK_BASE:base,HERDR_CHECK_CANDIDATE:candidate}=process.env;
  if(!base||!candidate)fail('HERDR_CHECK_BASE and HERDR_CHECK_CANDIDATE are needed to find the changed lines.');
  return run(['git','-c','core.quotePath=false','diff','--find-renames','--no-ext-diff','--no-textconv','--no-color','--inter-hunk-context=0','--src-prefix=a/','--dst-prefix=b/',...options.slice(0,1),base,candidate,...options.slice(1)],{output:true});
}

function changedLines(isSource){
  const changed=new Set(JSON.parse(process.env.HERDR_MUTATION_FILES??fail('HERDR_MUTATION_FILES is not set.')).filter(isSource)),lines=new Map();
  if(!changed.size)return lines;
  const diff=changes('--unified=0').split('\n');
  for(let index=0,file;index<diff.length;index++){
    if(diff[index].startsWith('+++ "'))fail(`Cannot read the file name ${diff[index].slice(4)}.`);
    if(diff[index].startsWith('+++ '))file=diff[index].slice(6).replace(/\t$/,'');
    const binary=/^Binary files .* and b\/(.*) differ$/.exec(diff[index]);
    if(binary&&changed.has(binary[1]))fail(`Git shows no changed lines for ${binary[1]}. See the diff attribute in .gitattributes.`);
    const hunk=/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(diff[index]);
    if(!hunk)continue;
    const removed=Number(hunk[1]??1),start=Number(hunk[2]),added=Number(hunk[3]??1);
    index+=removed+added; // the text of the change may itself look like a header
    if(added&&changed.has(file))lines.set(file,[...lines.get(file)??[],[start,start+added-1]]);
  }
  return lines;
}

/**
 * `plant` runs the tool on the changed files, given as a map from the file to its changed ranges of lines, and returns every bug it
 * planted: its `file`, its first and last line (`from`, `to`), `what` it changed, and `missed`: why it counts as missed, or nothing.
 */
export function printSurvivors({isSource,plant}){
  const lines=changedLines(isSource);
  if(!lines.size)return console.log('[]');
  const planted=plant(lines).filter(({file,from,to})=>lines.get(file)?.some(([first,last])=>from>=first&&to<=last));
  let size=0; // Crucible reads at most 64 KiB: after many survivors only the place is named, so that the number stays right
  const survivors=planted.filter(({missed})=>missed).map(({file,from,what,missed})=>{
    const text=`${file}:${from} ${what}, ${missed}`;
    return (size+=Buffer.byteLength(JSON.stringify(text)))<40_000?text:`${file}:${from}`;
  });
  console.error(`${planted.length} planted bugs on the changed lines of ${[...lines.keys()].join(', ')}: ${survivors.length} missed by the tests.`);
  console.log(JSON.stringify(survivors));
}

export const short=(text,length=80)=>JSON.stringify((text??'').replace(/\s+/g,' ').trim().slice(0,length));
