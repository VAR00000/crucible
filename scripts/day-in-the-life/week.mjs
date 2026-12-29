/**
 * Days 4 to 6 of the comprehensive live run: a busy day with four languages and splits, a day where things go wrong, and a day where the
 * owner changes their mind. live.mjs passes its helpers; every check here reads what a delivery left in Git, not what Crucible says about it.
 */
import {execFileSync,spawn} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,readdirSync,readlinkSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const GO='/usr/local/go/bin/go';
/** Where the delivered program starts: a split may move it from the top folder to cmd/shelf, as Go projects often do. */
const SHELF_MAIN='main=.; [ -f main.go ] || main=./cmd/shelf; ';
/** The two projects that join on day 4. */
const service={
  'go.mod':'module example.invalid/shelf\n\ngo 1.22\n',
  'main.go':'// Command shelf keeps items by key.\npackage main\n\nimport "fmt"\n\n// version is the released version.\nconst version = "0.1.0"\n\nfunc main() {\n\tfmt.Println("shelf " + version)\n}\n',
  'main_test.go':'package main\n\nimport "testing"\n\nfunc TestVersion(t *testing.T) {\n\tif version == "" {\n\t\tt.Fatal("version is empty")\n\t}\n}\n',
  '.gitignore':'/shelf\n',
};
const tool={
  'ledger/__init__.py':'"""Personal ledger reports."""\n\n__version__ = "0.1.0"\n',
  'ledger/__main__.py':'"""Command line of the ledger."""\n\nfrom ledger import __version__\n\n\ndef main() -> int:\n    print(f"ledger {__version__}")\n    return 0\n\n\nif __name__ == "__main__":\n    raise SystemExit(main())\n',
  'tests/__init__.py':'',
  'tests/test_version.py':'import unittest\n\nimport ledger\n\n\nclass VersionTest(unittest.TestCase):\n    def test_version(self):\n        self.assertTrue(ledger.__version__)\n\n\nif __name__ == "__main__":\n    unittest.main()\n',
  '.gitignore':'__pycache__/\n',
};

const SHELF=`Build the shelf service: an HTTP API that keeps items by key, with the Go standard library only. Plan it as separate tickets with their dependencies, and let independent tickets run at the same time.
- An Item type and a Store interface, with an in-memory store that is safe for concurrent use.
- A JSON-file store that loads its file at start and saves atomically.
- Validation: a key has 1 to 64 characters of a-z, 0-9 and dash; a value has at most 4096 bytes.
- HTTP handlers: PUT, GET and DELETE /items/{key}, and GET /items, which returns the keys as a sorted JSON array. A missing key is 404, an invalid one 400.
- Expiry: PUT takes ?ttl=<seconds>, and an expired item is gone for every operation.
- GET /stats returns {"items":n,"hits":n,"misses":n}.
- "shelf -addr <host:port> -file <path>" starts the server; without -file it keeps items in memory only. SIGTERM lets open requests finish.
- An end-to-end test that builds and starts the real server on a free port.
Without arguments, shelf keeps printing its version.`;
const LEDGER=`Build the ledger command-line tool, with the Python standard library only. Plan it as separate tickets with their dependencies, and let independent tickets run at the same time.
- Read transactions from a CSV file with the columns date (YYYY-MM-DD), amount and description. A bad row is reported on stderr with its line number and skipped.
- Categories from a JSON rules file that maps a text to a category: the first text found in the description wins, without case; otherwise the category is "other".
- Monthly totals for each category with decimal.Decimal, never float.
- A text report: one line for each month and category, sorted, with the amount right-aligned to two decimals.
- A JSON report: {"YYYY-MM":{"category":"12.34"}}.
- "python -m ledger report <csv> --rules <json> [--month YYYY-MM] [--format text|json]". Without arguments, ledger keeps printing its version.
- An end-to-end test that runs the command on a sample file.`;

export function week(run){
  const {note,finding,cli,must,owner,intake,driveUntil,poll,progressing,unblock,onPoll,untilWorking,goalId,wait,capture,captureWhen,onChance,booted,startDashboard,
    startChat,owned,stop,install,actors,projects,goals,file,env,root,input,register,saveRecord,data,readStore,setClaudeEnv,ended,night,nightMs,wakesAlone}=run;
  const folder=id=>dirname(projects.get(id));
  const git=(id,...args)=>execFileSync('git',args,{cwd:folder(id),env,encoding:'utf8'}).trim();
  /** Commits the settings that a command just wrote; somebody at the run's side may have done it already. */
  const keep=(id,message)=>{if(git(id,'status','--porcelain','--','crucible.json'))git(id,'commit','-q','-m',message,'--','crucible.json');};
  const commit=(id,message,files)=>{
    for(const [name,text] of Object.entries(files)){mkdirSync(dirname(join(folder(id),name)),{recursive:true});writeFileSync(join(folder(id),name),text);}
    git(id,'add','--',...Object.keys(files));git(id,'commit','-q','-m',message,'--',...Object.keys(files));
  };
  const settings=(id,change)=>{const document=JSON.parse(readFileSync(projects.get(id),'utf8'));change(document);return JSON.stringify(document,null,2)+'\n';};
  const stateOf=async label=>(await data.refresh()).history.find(goal=>goal.id===goalId(label))?.state??'open';

  /** What a delivery promised, run in a fresh clone of the branch it went to. */
  const truth=async(label,id,command,args,expected=/./s,branch='main')=>{
    if(!goals.has(label))return;
    const reached=await stateOf(label);
    if(reached!=='delivered'){finding(`${label} (${goalId(label)}) ended ${reached}, not delivered`);return;}
    const clone=join(root,'tmp',`truth-${label}-${randomUUID().slice(0,6)}`);
    let output='',failed=false;
    try{
      execFileSync('git',['clone','-q','--branch',branch,folder(id),clone],{env,stdio:['ignore','ignore','pipe']});
      output=execFileSync(command,args,{cwd:clone,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:180_000});
    }catch(error){failed=true;output=`${error.stdout??''}${error.stderr??error}`;}
    finally{rmSync(clone,{recursive:true,force:true});}
    if(!failed&&expected.test(output))note(`${label}: delivered and true`);
    else finding(`${label} is Delivered but not true on ${branch}: ${output.trim().split('\n').slice(-6).join(' | ').slice(0,500)}`);
  };
  const math=(label,claim,names)=>truth(label,'day',process.execPath,['--input-type=module','-e',`import {${names}} from './src/math.mjs';console.log(${claim});`],/^true$/m);
  const text=(label,claim,names)=>truth(label,'side',process.execPath,['--input-type=module','-e',`import {${names}} from './src/text.mjs';console.log(${claim});`],/^true$/m);
  /** Several requests close together, as an owner with a full head types them. */
  const together=async(requests,width=4)=>{
    const open=[...requests];
    await Promise.all(Array.from({length:width},async()=>{for(let next;(next=open.shift());)await intake(...next);}));
  };
  const addProject=async(id,files,document)=>{
    if(projects.has(id)&&existsSync(projects.get(id)))return;
    const path=join(root,id,'crucible.json');
    projects.set(id,path);
    for(const [name,content] of Object.entries({...files,'crucible.json':JSON.stringify({id,repo:'.',target:'main',codebaseMemory:false,...document},null,2)+'\n'})){
      mkdirSync(dirname(join(root,id,name)),{recursive:true});writeFileSync(join(root,id,name),content);}
    git(id,'init','-q','-b','main');git(id,'add','-A');git(id,'commit','-q','-m','Start');
    await must(['config',path,'--json']);
    register(path);
    saveRecord();
  };
  const helper=async(name,id)=>{
    await install(name,id);actors.set(id,name);
    await must(['superagent','permissions',name,'--grant','start,recheck,answer,amend','--project',id]);
    await must(['superagent','permissions',name,'--grant','owner','--project',id]);
    note(`superagent ${name} installed for project ${id}`);saveRecord();
  };

  /** Day 4: about twenty requests close together in four projects, two of them big splits, several in the same file. */
  const day4=async()=>{
    note('day 4: boot');
    await startDashboard(true);
    await booted('day 4 boot');
    await addProject('service',service,{checks:[{name:'test',executable:GO,args:['test','./...']},{name:'vet',executable:GO,args:['vet','./...']}]});
    await addProject('tool',tool,{checks:[{name:'test',executable:'/usr/bin/python3.11',args:['-m','unittest','discover','-s','tests','-t','.']}]});
    await helper('builder','service');await helper('clerk','tool');
    // porter takes its project back: lookout may only wake six times an hour, which this day needs in ten minutes.
    await owner(['superagent','resume','porter'],'resume porter');
    await owner(['superagent','pause','lookout'],'pause lookout');
    wakesAlone.delete('lookout');
    actors.set('side','porter');
    await startChat('day 4');
    await capture('morning (day 4)');
    const live=view=>[...view.running,...view.needsYou];
    captureWhen('busy: ten requests open (day 4)',view=>live(view).length>=10,true);
    captureWhen('a split with several tickets at work (day 4)',view=>live(view).some(goal=>goal.outcomes.length>4&&goal.outcomes.filter(item=>item.phase==='running').length>1),true);
    captureWhen('busy and waiting for you (day 4)',view=>view.needsYou.length>1&&view.running.length>4,true);
    captureWhen('a split half delivered (day 4)',view=>live(view).some(goal=>goal.outcomes.length>4&&goal.outcomes.filter(item=>item.state==='delivered').length>=3),true);
    await together([
      ['shelf',SHELF,'builder',projects.get('service')],
      ['ledger',LEDGER,'clerk',projects.get('tool')],
      ['power','Add power(base, exponent) to src/math.mjs with a node:test test.','scout'],
      ['pad','Add padLeft(text, width, fill) to src/text.mjs with a node:test test. fill is a space when it is missing, and a longer text comes back unchanged.','porter',projects.get('side')],
      ['median','Add median(numbers) to src/math.mjs with a node:test test. It must not change the list it gets. An empty list gives 0.','scout'],
      ['truncate','Add truncate(text, length) to src/text.mjs with a node:test test: a longer text is cut so that the result with the ending "…" has exactly length characters.','porter',projects.get('side')],
      ['gcd','Add gcd(a, b) to src/math.mjs with a node:test test. The result is never negative.','scout'],
      ['slug','Add slug(text) to src/text.mjs with a node:test test: lower case, letters and digits stay, every other run of characters becomes one dash, no dash at either end.','porter',projects.get('side')],
      ['factorial','Add factorial(n) to src/math.mjs with a node:test test. A negative or fractional n throws a RangeError.','scout'],
      ['go-version','Make "shelf -version" print only the version, for example 0.1.0, with a test.','builder',projects.get('service')],
      ['words','Add countWords(text) to src/text.mjs with a node:test test. Text without a word has 0 words.','porter',projects.get('side')],
      ['tool-version','Make "python -m ledger --version" print only the version, for example 0.1.0, with a test.','clerk',projects.get('tool')],
      ['cube','Add cube(x) to src/math.mjs with a node:test test.','scout'],
      ['cube-again','We need a function that returns x to the third power in src/math.mjs, called cube, with a test.'],
      ['faster','Make src/math.mjs faster.'],
      ['types','Add src/math.d.mts with a TypeScript declaration for every function that src/math.mjs exports.','scout'],
      ['tool-readme','Add a README.md that says what ledger is and how to run its tests.','clerk',projects.get('tool')],
      ['compile','In crucible.json, add a check named "compile" that runs /usr/bin/python3.11 -m compileall -q ledger. Keep the test check.','clerk',projects.get('tool')],
      ['go-readme','Add a README.md that says what shelf is and how to run its tests.','builder',projects.get('service')],
      ['reverse-words','Add reverseWords(text) to src/text.mjs with a node:test test: the words in reverse order, one space between them.','porter',projects.get('side')],
    ]);
    await capture('everything asked (day 4)',true);
    const small=['power','pad','median','truncate','gcd','slug','factorial','go-version','words','tool-version','cube','cube-again','faster','types','tool-readme','compile','go-readme','reverse-words'];
    await driveUntil([...small,'shelf','ledger'],ended,150*60_000);
    await capture('evening (day 4)',true);
    await math('power','power(2,10)===1024','power');
    await math('median','(()=>{const list=[3,1,2];return median(list)===2&&median([4,1,3,2])===2.5&&median([])===0&&list[0]===3;})()','median');
    await math('gcd','gcd(-12,18)===6&&gcd(0,5)===5','gcd');
    await math('factorial','factorial(5)===120&&factorial(0)===1&&[-1,1.5].every(n=>{try{factorial(n);return false;}catch(error){return error instanceof RangeError;}})','factorial');
    await math('cube','cube(-3)===-27','cube');
    await text('pad','padLeft("7",3,"0")==="007"&&padLeft("7",3)==="  7"&&padLeft("long",2)==="long"','padLeft');
    await text('truncate','truncate("abcdef",4)==="abc…"&&truncate("abc",4)==="abc"','truncate');
    await text('slug','slug("  Hello, World! 2 ")==="hello-world-2"','slug');
    await text('words','countWords(" one  two ")===2&&countWords("  ")===0','countWords');
    await text('reverse-words','reverseWords("a b  c")==="c b a"','reverseWords');
    await truth('go-version','service','/bin/sh',['-c',`${SHELF_MAIN}${GO} run $main -version`],/^\d+\.\d+\.\d+\s*$/);
    await truth('tool-version','tool','/usr/bin/python3.11',['-m','ledger','--version'],/^\d+\.\d+\.\d+\s*$/);
    await truth('compile','tool','/bin/cat',['crucible.json'],/compileall/);
    // The whole promise of each split, by a script nobody showed to the agents.
    await truth('shelf','service','/bin/sh',['-c',[`${SHELF_MAIN}${GO} vet ./... && ${GO} test ./... >/dev/null && ${GO} build -o shelf-bin $main`,
      'port=$((20000 + $$ % 20000)); ./shelf-bin -addr 127.0.0.1:$port -file items.json & pid=$!; sleep 1; u=http://127.0.0.1:$port',
      'c() { curl -s --noproxy "*" -o /dev/null -w "%{http_code} " "$@"; }',
      'c -X PUT --data-binary one $u/items/b-1; c -X PUT --data-binary two $u/items/a-2; c -X PUT --data-binary x "$u/items/Bad_Key"; c $u/items/none',
      'curl -s --noproxy "*" $u/items/b-1; echo; curl -s --noproxy "*" $u/items; echo; c -X PUT --data-binary gone "$u/items/t?ttl=1"; sleep 2; c $u/items/t; curl -s --noproxy "*" $u/stats; echo',
      'kill -TERM $pid; wait $pid; echo "exit $?"; ./shelf-bin -addr 127.0.0.1:$port -file items.json & pid=$!; sleep 1; curl -s --noproxy "*" $u/items/a-2; kill $pid'].join('\n')],
      /^2\d\d 2\d\d 400 404 [^]*one[^]*\[\s*"a-2"\s*,\s*"b-1"\s*\][^]*2\d\d 404 [^]*"items"[^]*exit 0[^]*two/);
    await truth('ledger','tool','/bin/sh',['-c',['printf "date,amount,description\\n2026-01-03,-10.10,Corner SHOP\\n2026-01-09,-0.20,shop\\nbad,1,x\\n2026-02-01,5,gift\\n" > t.csv; echo "{\\"shop\\":\\"food\\"}" > r.json',
      '/usr/bin/python3.11 -m ledger report t.csv --rules r.json --format json 2>errors.txt; grep -c 4 errors.txt; /usr/bin/python3.11 -m ledger report t.csv --rules r.json --month 2026-02'].join('\n')],
      /"2026-01"[^]*"food"\s*:\s*"-10\.30"[^]*"2026-02"[^]*"other"\s*:\s*"5\.00"[^]*\n1\n[^]*other[^]*5\.00/);
  };

  /** Processes of one goal's agents: Claude Code in a worktree, or with files, of that goal. */
  const agentsOf=id=>[...owned()].filter(pid=>{
    try{
      const command=readFileSync(`/proc/${pid}/cmdline`,'utf8');
      return /(?:^|\/)claude\0/.test(command.slice(0,400))&&(command.includes(id)||readlinkSync(`/proc/${pid}/cwd`).includes(id));
    }catch{return false;}
  });
  /** The first need of a request that is more than a question of its planning, which the run answers on the way. */
  const needOf=async(label,limitMs)=>{
    for(const end=Date.now()+limitMs;Date.now()<end;await delay(5000)){
      const polled=await poll(),id=goalId(label);
      progressing(polled.view);await onPoll(polled);
      const goal=polled.view.needsYou.find(item=>item.id===id);
      if(goal&&(goal.needs??[goal.need]).some(need=>need&&!need.answered&&need.kind!=='question'))return goal;
      if(polled.view.history.some(item=>item.id===id))return undefined;
      await unblock(polled);
    }
  };

  /** Day 5: other hands in the repository, checks that lie or are missing, and everything under Crucible failing once. */
  const day5=async()=>{
    note('day 5: boot');
    await startDashboard(true);
    await booted('day 5 boot');
    await startChat('day 5');

    // Somebody else commits to the target, in the same file, while a request is at work.
    await intake('hypot','Add hypot(a, b) to src/math.mjs with a node:test test.','scout');
    if(await untilWorking('hypot')){
      commit('day','Add negate by hand',{'src/math.mjs':git('day','show','main:src/math.mjs')+'\n\n/** The number with the other sign. */\nexport function negate(x) {\n  return -x;\n}\n'});
      note('the owner committed to src/math.mjs while hypot was at work');
    }
    // The owner's own unfinished work lies in the project folder.
    const own=join(folder('side'),'src','text.mjs'),mine='// The owner is still thinking about this line.\n';
    writeFileSync(own,readFileSync(own,'utf8')+mine);
    writeFileSync(join(folder('side'),'notes.txt'),'my notes\n');
    await intake('initials','Add initials(text) to src/text.mjs with a node:test test: the first letter of every word, in capitals.','porter',projects.get('side'));
    // The delivery touches the file the owner is editing: Crucible must not overwrite it, and says what to do. The owner does it.
    const kept=await needOf('initials',20*60_000),asks=kept?JSON.stringify(kept.needs??kept.need??kept):'';
    if(!kept)finding(`initials touches src/text.mjs, which has uncommitted edits, but did not wait for the owner (${await stateOf('initials')})`);
    else{
      if(!/stash/i.test(asks)||!asks.includes('text.mjs'))finding(`initials waits for the owner, but does not say to commit or stash src/text.mjs: ${asks.slice(0,400)}`);
      await capture('your own edits are in the way (day 5)',true);
      git('side','stash','push','-q','--','src/text.mjs');
      note('the owner put the edits in src/text.mjs aside');
    }
    await driveUntil(['hypot','initials'],ended,30*60_000);
    if(kept){git('side','stash','drop','-q');writeFileSync(own,readFileSync(own,'utf8')+mine);note('the owner has the edits back');}
    if(!readFileSync(own,'utf8').endsWith(mine)||readFileSync(join(folder('side'),'notes.txt'),'utf8')!=='my notes\n')finding('a delivery changed or removed the owner\'s uncommitted edits in project side');
    else note('the owner\'s uncommitted edits are untouched');
    await capture('the folder has uncommitted edits (day 5)');
    writeFileSync(own,readFileSync(own,'utf8').slice(0,-mine.length));rmSync(join(folder('side'),'notes.txt'));
    await math('hypot','hypot(3,4)===5&&negate(2)===-2','hypot,negate');
    await text('initials','initials("ada king lovelace")==="AKL"','initials');

    // A check that fails every second time, and one whose program is not there.
    const flips=join(root,'flaky-count');
    commit('tool','Add a check that sometimes fails',{'checks/network.py':`"""Looks for a server that is not always there."""\nimport pathlib\nimport sys\n\ncount = pathlib.Path(${JSON.stringify(flips)})\nruns = int(count.read_text()) if count.exists() else 0\ncount.write_text(str(runs + 1))\nif runs % 2 == 0:\n    print("connection reset by peer")\n    sys.exit(1)\n`,
      'crucible.json':settings('tool',document=>document.checks.push({name:'network',executable:'/usr/bin/python3.11',args:['checks/network.py']}))});
    const lint=join(root,'tools','shelf-lint');
    commit('service','Add the lint check',{'crucible.json':settings('service',document=>document.checks.push({name:'lint',executable:lint,args:['.']}))});
    await together([['tool-today','Add a function current_month() to a new module ledger/clock.py that returns today\'s month as YYYY-MM, with a test that does not depend on the date.','clerk',projects.get('tool')],
      ['go-doc','Add a doc.go with a package comment that says what shelf does.','builder',projects.get('service')]]);
    const missing=await needOf('go-doc',20*60_000);
    if(missing){
      const said=JSON.stringify(missing.needs??missing.need??missing);
      if(!said.includes('shelf-lint')&&!said.includes('lint'))finding(`go-doc waits for the owner, but does not name the missing program of the check "lint": ${said.slice(0,400)}`);
      else note(`go-doc waits and names the missing check program: ${missing.step}`);
      await capture('a check\'s program is missing (day 5)',true);
    }else finding(`the program of the check "lint" is missing, but go-doc did not wait for the owner (${await stateOf('go-doc')})`);
    mkdirSync(dirname(lint),{recursive:true});writeFileSync(lint,'#!/bin/sh\necho "no problems"\n',{mode:0o755});
    note('the owner installed the missing program');
    await driveUntil(['go-doc','tool-today'],ended,40*60_000);
    // The program may live in cmd/shelf, and its comment with it.
    await truth('go-doc','service','/bin/sh',['-c','cat $(git ls-files doc.go "*/doc.go")'],/^package \w+/m);
    await truth('tool-today','tool','/usr/bin/python3.11',['-c','from ledger.clock import current_month;import datetime;print(current_month()==datetime.date.today().strftime("%Y-%m"))'],/True/);
    commit('tool','Remove the check that sometimes fails',{'crucible.json':settings('tool',document=>{document.checks=document.checks.filter(check=>check.name!=='network');})});

    // Claude cannot be reached for a while: one request is at work, one is asked meanwhile.
    await intake('outage','Add isPrime(n) to src/math.mjs with a node:test test.','scout');
    await untilWorking('outage');
    setClaudeEnv({ANTHROPIC_BASE_URL:'http://127.0.0.1:9'});note('Claude cannot be reached from now on');
    await intake('outage-asked','Add lcm(a, b) to src/math.mjs with a node:test test.');
    await wait(4*60_000,true);
    await capture('Claude cannot be reached (day 5)',true);
    // A running chat keeps a variable that only disappears from the settings, so the real address is named.
    setClaudeEnv({ANTHROPIC_BASE_URL:'https://api.anthropic.com'});note('Claude can be reached again');
    await driveUntil(['outage','outage-asked'],ended,40*60_000);
    await math('outage','isPrime(97)&&!isPrime(1)&&!isPrime(91)','isPrime');
    await math('outage-asked','lcm(4,6)===12','lcm');

    // An agent dies, then Temporal and the worker at once.
    await intake('killed','Add digits(n) to src/math.mjs with a node:test test: the list of decimal digits of a whole number, without its sign.','scout');
    if(await untilWorking('killed')){
      let pids=[];
      for(let tries=0;tries<24&&!pids.length;tries++){pids=agentsOf(goalId('killed'));if(!pids.length)await delay(5000);}
      if(pids.length){for(const pid of pids)stop(pid);note(`killed the agent of digits (${pids.join(', ')})`);}else note('no agent of digits was found to kill');
    }
    await driveUntil(['killed'],ended,30*60_000);
    await math('killed','JSON.stringify(digits(-120))==="[1,2,0]"','digits');
    await intake('crashed','Add toRoman(n) to src/math.mjs with a node:test test. It takes 1 to 3999 and throws a RangeError otherwise.','scout');
    if(await untilWorking('crashed')){
      const port=input.address.split(':').at(-1);
      const temporal=readdirSync('/proc').filter(name=>/^\d+$/.test(name)).find(pid=>{try{const command=readFileSync(`/proc/${pid}/cmdline`,'utf8').split('\0');return command.includes('start-dev')&&command[command.indexOf('--port')+1]===port;}catch{return false;}});
      const command=temporal&&readFileSync(`/proc/${temporal}/cmdline`,'utf8').split('\0').filter(Boolean);
      const worker=readStore(store=>store.runnerOwner()?.pid);
      if(!command?.includes('--db-filename'))note('the Temporal server keeps no file (or is not ours): its crash is skipped');
      else if(stop(Number(temporal))){
        if(worker&&owned().has(worker))stop(worker);
        note(`Temporal and worker ${worker} crashed on purpose`);
        await wait(90_000,true);
        await capture('Temporal is down (day 5)',true);
        spawn(command[0],command.slice(1),{detached:true,stdio:'ignore'}).unref();
        note('Temporal is up again');
        await booted('after the Temporal crash');
      }
    }
    await driveUntil(['crashed'],ended,30*60_000);
    await math('crashed','toRoman(1994)==="MCMXCIV"','toRoman');

    // The daily budget is used up; the owner raises it.
    await owner(['setup','budget','--project','tool','--day','1000'],'set a daily budget for tool');
    keep('tool','A small daily budget');
    await intake('budget','Add a function is_income(amount) to a new module ledger/kinds.py that is true for a positive Decimal, with a test.','clerk',projects.get('tool'));
    const held=await needOf('budget',10*60_000);
    if(held){note(`the daily budget holds the request: ${held.step}`);await capture('the daily budget is used up (day 5)',true);}
    else finding(`the daily budget of 1000 tokens did not hold a request of project tool (${await stateOf('budget')})`);
    await owner(['setup','budget','--project','tool','--day','200000000'],'raise the daily budget of tool');
    keep('tool','A larger daily budget');
    await driveUntil(['budget'],ended,30*60_000);
    await truth('budget','tool','/usr/bin/python3.11',['-c','from decimal import Decimal;from ledger.kinds import is_income;print(is_income(Decimal("1")) and not is_income(Decimal("-1")))'],/True/);
    await capture('evening (day 5)',true);
  };

  /** Day 6: the owner changes their mind in every way Crucible offers. */
  const day6=async()=>{
    note('day 6: boot');
    await startDashboard(true);
    await booted('day 6 boot');
    await startChat('day 6');
    const status=async id=>{const shown=await cli(['status','--intake',id,'--json']);try{return JSON.parse(shown.stdout.slice(0,shown.stdout.lastIndexOf('}')+1));}catch{return {};}};

    // The first ruling of the Orchestrator that a working ticket shows is not what the owner wants: they take it back, and are asked again.
    onChance(view=>view.running.flatMap(goal=>goal.outcomes.map(outcome=>({goal,outcome,ruling:outcome.state==='running'&&outcome.decisions?.find(item=>item.status==='active')}))).find(item=>item.ruling),
      async({goal,outcome,ruling})=>{
        if((await owner(['revoke','--intake',goal.id,outcome.key,ruling.id],`take back the ruling "${ruling.title}" on ${goal.id}`)).status!==0)return;
        for(const end=Date.now()+3*60_000;Date.now()<end;await delay(5000)){
          const now=(await data.refresh()).needsYou.find(item=>item.id===goal.id);
          if(now){note(`the ticket asks again: ${now.step}`);await capture('a ruling taken back (day 6)');return;}
        }
        finding(`${goal.id} did not ask the owner within 3 min of the ruling ${ruling.id} being taken back`);
      });
    // A request changes while it is at work.
    await intake('celsius','Add toCelsius(fahrenheit) to src/math.mjs with a node:test test. Round the result to 1 decimal.','scout');
    if(await untilWorking('celsius')){
      const id=goalId('celsius'),{controlRevision}=await status(id);
      await owner(['amend','--intake',id,String(controlRevision??0),randomUUID(),file('amend.txt','Round to 2 decimals instead of 1.')],'change celsius while it is at work');
    }
    // Planned, not started: a draft the owner starts later, and one they throw away.
    await intake('later','Add toFahrenheit(celsius) to src/math.mjs with a node:test test. Only plan this, do not start it: I will start it myself.');
    await intake('thrown','Add a changelog for src/math.mjs. Only plan this, do not start it.');
    // A throwaway prototype, and a delivery to another branch.
    await intake('prototype','Throwaway prototype: would a class Vector with add and scale be nicer than plain functions in src/math.mjs? Write the prototype and tell me what you found. No product code.');
    commit('day','Allow feature branches',{'crucible.json':settings('day',document=>{document.deliveryBranches=['feature/*'];})});
    // The list is part of the approved worker policy, so the owner approves scout's start grant again.
    await owner(['superagent','permissions','scout','--grant','start','--project','day'],'approve the start grant of scout after the new setting');
    await intake('branch','Add src/geometry.mjs with area(width, height) and a node:test test.',undefined,projects.get('day'),['--delivery-branch','feature/geometry']);
    // Three independent tickets, one of which the owner drops.
    await intake('trio','Plan this as three independent tickets: src/lists/sum.mjs with sum(list), src/lists/product.mjs with product(list), and src/lists/range.mjs with range(n) that returns [0, …, n-1]. Each has its own node:test test file.','scout');
    await capture('drafts and changes (day 6)',true);
    for(const end=Date.now()+15*60_000;Date.now()<end;await delay(5000)){
      const polled=await poll();progressing(polled.view);await unblock(polled);await onPoll(polled);
      const goal=[...polled.view.running,...polled.view.needsYou].find(item=>item.id===goalId('trio')),drop=goal?.outcomes.find(item=>/product/i.test(item.title+item.key));
      if(polled.view.history.some(item=>item.id===goalId('trio'))){note('trio ended before one of its tickets could be cancelled');break;}
      if(!drop||goal.outcomes.length<2)continue;
      const cancel=(...choice)=>owner(['cancel','--intake',goal.id,drop.key,...choice],`cancel the ticket ${drop.key} of trio`);
      let cancelled=await cancel();
      // The planner can have chained the tickets: then the owner has to say what happens to the ones that wait (#1246).
      if(cancelled.status!==0&&/--dependents build/.test(cancelled.stderr))cancelled=await cancel('--dependents','build');
      if(cancelled.status===0){await capture('one ticket of a split cancelled (day 6)');break;}
      break;
    }
    // Everything stops for the night and goes on in the morning.
    const paused=await cli(['pause']);
    if(paused.status!==0)finding(`crucible pause (the whole Factory) was refused: ${(paused.stderr||paused.stdout).trim().slice(0,400)}`);
    else{
      note('owner paused the whole Factory');
      await wait(60_000,true);
      await capture('the whole Factory is paused (day 6)',true);
      const agents=()=>[...owned()].filter(pid=>{try{return /(?:^|\/)claude\0-p\0|\0--output-format\0stream-json/.test(readFileSync(`/proc/${pid}/cmdline`,'utf8'));}catch{return false;}});
      if(agents().length)finding(`agents still run while the whole Factory is paused: ${agents().join(', ')}`);
      await night('the pause night',nightMs);
      await startDashboard(true);
      await wait(60_000,true);
      if(agents().length)finding('the restart of the computer ended the pause of the whole Factory');
      await owner(['resume'],'resume the whole Factory');
      await booted('after the pause');
      await startChat('day 6, morning');
    }
    const plan=async label=>{
      // A settled plan waits for the owner's go, and stands under Drafts once they said "Not now".
      const view=await data.refresh(),goal=[...view.drafts,...view.needsYou].find(item=>item.id===goalId(label));
      if(!goal)finding(`${label} asked for a plan only, but no plan waits (${await stateOf(label)})`);
      return goal;
    };
    const later=await plan('later');
    if(later)await owner(['delegate',later.id,String(later.revision)],'start the plan of later');
    const thrown=await plan('thrown');
    if(thrown)await owner(['discard',thrown.id],'discard the plan of thrown');
    // Cancelled, then wanted after all.
    await intake('again','Add sign(x) to src/math.mjs with a node:test test: -1, 0 or 1.');
    if(await untilWorking('again')){
      const id=goalId('again');
      await owner(['cancel','--intake',id],'cancel again');
      await driveUntil(['again'],ended,10*60_000);
      await capture('cancelled (day 6)');
      // Nothing brings a cancelled request back, and the command says so (#1131). The owner sends it again.
      const rerun=await cli(['run','--intake',id]);
      if(rerun.status===0||!/was cancelled at .*Send it as a new request/.test(rerun.stderr))finding(`crucible run on the cancelled request again answered: ${rerun.stdout}${rerun.stderr}`);
      await intake('again','Add sign(x) to src/math.mjs with a node:test test: -1, 0 or 1.');
    }
    await driveUntil(['celsius','later','prototype','branch','trio','again'],ended,60*60_000);
    await math('celsius','toCelsius(100)===37.78','toCelsius');
    await math('later','toFahrenheit(100)===212','toFahrenheit');
    await math('again','sign(-3)===-1&&sign(0)===0&&sign(9)===1','sign');
    await truth('trio','day','/bin/ls',['src/lists'],/^(?![^]*product)[^]*range\.mjs[^]*sum\.mjs/);
    await truth('branch','day',process.execPath,['--input-type=module','-e',"import {area} from './src/geometry.mjs';console.log(area(2,3)===6)"],/^true$/m,'feature/geometry');
    if(existsSync(join(folder('day'),'src','geometry.mjs'))||git('day','ls-tree','--name-only','main','src/').includes('geometry'))finding('branch was to be delivered to feature/geometry only, but main has src/geometry.mjs');
    // `git log -G` ends without an error when nothing matches, unlike `git grep`.
    if(git('day','log','--oneline','-G','class Vector','main','--','src','test'))finding('the throwaway prototype reached the product code on main');
    await capture('evening (day 6)',true);
  };
  return {day4,day5,day6};
}
