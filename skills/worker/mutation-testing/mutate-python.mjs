// Mutation testing with cosmic-ray on the lines this change added or edited. Needs changed-lines.mjs beside it.
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fail,printSurvivors,run,short} from './changed-lines.mjs';

// Set these three for the project: which files hold product code, the Python that has cosmic-ray (such as ['uv','run','python']),
// and the command that runs the tests.
const isSource=path=>/^src\/.*\.py$/.test(path);
const python=[['.venv/bin/python','.venv/Scripts/python.exe'].filter(existsSync).map(path=>resolve(path))[0]??(process.platform==='win32'?'python':'python3')];
const tests=[...python,'-m','pytest','-x','-q'];

// Leaves out what is not worth a test run: other lines, lines with the comment `# pragma: no mutate`, `is` for `==` and back, which
// gives the same result for small numbers, and type hints.
const choose=`
import ast, json, sys, tokenize
from cosmic_ray.work_db import use_db
from cosmic_ray.work_item import WorkerOutcome, WorkResult
session, file, lines = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
with tokenize.open(file) as source:
    text = source.read()
nodes, rows = list(ast.walk(ast.parse(text))), text.split("\\n")
hints = [hint for node in nodes for hint in (getattr(node, "annotation", None), getattr(node, "returns", None)) if hint]
def place(line, column):  # ast counts bytes, cosmic-ray counts letters
    return line, len(rows[line - 1].encode()[:column].decode())
def wanted(bug):
    start, end = tuple(bug.start_pos), tuple(bug.end_pos)
    last = end[0] if end[1] else end[0] - 1
    return (any(first <= start[0] and last <= final for first, final in lines)
        and "pragma: no mutate" not in rows[last - 1]
        and not bug.operator_name.endswith(("_Eq_Is", "_NotEq_IsNot", "_Is_Eq", "_IsNot_NotEq"))
        and not any(place(hint.lineno, hint.col_offset) <= start and end <= place(hint.end_lineno, hint.end_col_offset) for hint in hints))
with use_db(session) as work:
    left = [item.job_id for item in work.pending_work_items if not all(map(wanted, item.mutations))]
    work.set_multiple_results(left, WorkResult(worker_outcome=WorkerOutcome.SKIPPED))
`;

// The settings file is TOML that cosmic-ray reads in the machine's own encoding, so everything else than ASCII is escaped.
const toml=text=>JSON.stringify(text).replace(/[^\x20-\x7e]/gu,letter=>'\\U'+letter.codePointAt(0).toString(16).padStart(8,'0'));
const quoted=text=>`'${text.replaceAll('\\','/').replaceAll("'",`'"'"'`)}'`;

printSurvivors({isSource,plant(lines){
  const folder=mkdtempSync(join(tmpdir(),'mutation-')),config=join(folder,'config.toml'),bugs=[];
  process.on('exit',()=>rmSync(folder,{recursive:true,force:true}));
  const settings=(file,timeout)=>writeFileSync(config,`[cosmic-ray]
module-path = ${toml(file)}
timeout = ${timeout}
excluded-modules = []
test-command = ${toml(tests.map(quoted).join(' '))}
distributor.name = "local"
`);
  // cosmic-ray reads the output of the tests as UTF-8, and Windows writes another encoding unless told.
  const files=[...lines.keys()],env={...process.env,PYTHONIOENCODING:'utf-8'},ray=(...args)=>run([...python,'-m','cosmic_ray.cli',...args],{env});
  settings(files[0],1800);
  const start=Date.now();
  ray('baseline',config); // the tests must pass before anything is planted
  const timeout=Math.ceil(10+(Date.now()-start)/1000*5);
  for(const [index,file] of files.entries()){
    const session=join(folder,index+'.sqlite');
    settings(file,timeout);
    ray('init',config,session);
    run([...python,'-c',choose,session,file,JSON.stringify(lines.get(file))]);
    ray('exec',config,session);
    for(const line of run([...python,'-m','cosmic_ray.cli','dump',session],{output:true}).split('\n').filter(Boolean)){
      const [{mutations:[{start_pos:[from],end_pos:[end,column]}]},result]=JSON.parse(line);
      if(result?.worker_outcome==='skipped')continue;
      if(result?.worker_outcome!=='normal'||result.test_outcome==='incompetent')fail(`cosmic-ray could not try a bug in ${file}:${from}: ${result?.output??'no result'}`);
      const edit=sign=>short(result.diff.split('\n').slice(3).filter(text=>text[0]===sign).map(text=>text.slice(1)).join('\n'),160);
      bugs.push({file,from,to:column?end:end-1,what:`${edit('-')} became ${edit('+')}`,missed:result.test_outcome==='survived'&&'all tests passed'});
    }
  }
  return bugs;
}});
