import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {failedCheckPrint,failurePrint} from '../src/checks/failure-print.ts';
import {certainFailure,noProgress,sameFailure,type RepairMark} from '../src/work/repair-progress.ts';
import {repairMark} from '../src/temporal/ticket-run-steps.ts';
import {LoopController} from '../src/work/loop-controller.ts';

const A={cwd:'/work/checks/ab12-x1',directory:'/state/run-1/check',commits:['434a921c0de434a921c0de434a921c0de434a921']};
const B={cwd:'/work/checks/zz98-q8',directory:'/state/run-2/check',commits:['98fe1c0b98fe1c0b98fe1c0b98fe1c0b98fe1c0b']};
const same=(before:string,now:string)=>sameFailure(failurePrint(before,A),failurePrint(now,B));
const mark=(candidate:string,text:string,more:Partial<RepairMark>={}):RepairMark=>
  ({kind:'check',key:'check:unit',candidate,print:failurePrint(text,{cwd:'/work'}),findings:1,...more});

test('two runs of one failure read the same, whatever checkout, commit, place, duration or small timing step they name',()=>{
  for(const [before,now] of [
    ['parse 1.0431x is slower than the limit 1.03x','parse 1.0472x is slower than the limit 1.03x'],
    ['took 930 ms, limit 100 ms','took 900 ms, limit 100 ms'],
    ['wrong header at 434a921 in /work/checks/ab12-x1/src/bench.js:14:3','wrong header at 98fe1c0b in /work/checks/zz98-q8/src/bench.js:20:5'],
    [`log kept in ${tmpdir()}/x-Ab3dQz/log\nno footer`,`log kept in ${tmpdir()}/x-Qr9sTu/log\nno footer`],
    [`cannot open '${tmpdir()}/suite/0b0e9b3a-5435-4670-8c70-28e336a94e9f/app.json'`,`cannot open '${tmpdir()}/suite/7f1c22d0-1111-4670-8c70-28e336a94e9f/app.json'`],
    [`cannot open ${tmpdir()}/tmpab12cd_x/app.json`,`cannot open ${tmpdir()}/tmpzz98qq_y/app.json`],
    [`cannot open ${tmpdir()}/tmp.Ab3dQz91Lk`,`cannot open ${tmpdir()}/tmp.Zz3dQz91Lk`],
    // The name ends at the punctuation that a shell, Node or Python puts behind it.
    [`cat: ${tmpdir()}/tmp.Ab3dQz91Lk: No such file`,`cat: ${tmpdir()}/tmp.Zz3dQz91Lk: No such file`],
    [`ENOENT ${tmpdir()}/x-Ab3dQz, stat`,`ENOENT ${tmpdir()}/x-Qr9sTu, stat`],
    [`cwd <${tmpdir()}/x-Ab3dQz>`,`cwd <${tmpdir()}/x-Qr9sTu>`],
    [`cannot open ${tmpdir()}/.tmpAb3dQz/log`,`cannot open ${tmpdir()}/.tmpQr9sTu/log`],
    [`cannot open ${tmpdir()}/foo.Ab3dQz91Lk/log`,`cannot open ${tmpdir()}/foo.Qr9sTu72Mn/log`],
    [`cannot open ${tmpdir()}/TestExport1234567/001/app.json`,`cannot open ${tmpdir()}/TestExport7654321/001/app.json`],
    ['✖ parses a footer (12.5ms)\nℹ tests 12\nℹ pass 11\nℹ fail 1\nℹ duration_ms 784.8','✖ parses a footer (3ms)\nℹ tests 13\nℹ pass 12\nℹ fail 1\nℹ duration_ms 91.4'],
    ['Tests: 1 failed, 411 passed, 412 total\nTime: 3.2 s','Tests: 1 failed, 412 passed, 413 total\nTime: 12.8 s'],
    ['=== 1 failed, 3 passed in 0.12s ===','=== 1 failed, 4 passed in 3.40s ==='],
    ['✔ parses a header (3.2ms)\n✖ parses a footer (1ms)','✔ parses a header (4ms)\n✔ parses a body (2ms)\n✖ parses a footer (2ms)'],
    ['src/a.ts(14,3): error TS2322: wrong','src/a.ts(19,7): error TS2322: wrong'],
  ])assert.equal(same(before!,now!),true,now);
});

test('a step forward is progress, although the rest of the output is the same',()=>{
  for(const [before,now] of [
    ['12 tests failed in 3 s','3 tests failed in 2 s'],
    ['3 of 10 tests failed','1 of 10 tests failed'],
    ['5 of 10 passed','9 of 10 passed'],
    ['5 mutants survived','1 mutants survived'],
    ['Coverage 70.2% is below 85%','Coverage 84.9% is below 85%'],
    ['accuracy 0.71 is below 0.75','accuracy 0.74 is below 0.75'],
    ['score 0.96 must be at least 1.0','score 0.99 must be at least 1.0'],
    ['took 900 ms, limit 100 ms','took 110 ms, limit 100 ms'],
    ['took 900 ms, expected 100 ms','took 110 ms, expected 100 ms'],
    ['startup 900ms; needs 100ms','startup 110ms; needs 100ms'],
    ['rendered in 900 ms\nlimit 100 ms','rendered in 110 ms\nlimit 100 ms'],
    ['took 5 s, limit 1500 ms','took 1.6 s, limit 1500 ms'],
    ['took 5 s, limit 500 ms','took 600 ms, limit 500 ms'],
    ['Expected 100 bytes\nReceived 900 bytes','Expected 100 bytes\nReceived 200 bytes'],
    ['bundle is 900 kB (target 500 kB)','bundle is 510 kB (target 500 kB)'],
    ['FAIL test/unit/a.test.ts','FAIL test/unit/b.test.ts'],
    // A stable name below the temporary folder is what failed, so it counts (#1217).
    [`ENOENT: no such file, open '${tmpdir()}/x-Ab3dQz/config.json'`,`ENOENT: no such file, open '${tmpdir()}/x-Qr9sTu/users.db'`],
    [`ENOENT: no such file, open '${tmpdir()}/x-Ab3dQz/api/log'`,`ENOENT: no such file, open '${tmpdir()}/x-Qr9sTu/web/log'`],
    [`cat: ${tmpdir()}/case-users1: No such file`,`cat: ${tmpdir()}/case-order2: No such file`],
    [`cannot open ${tmpdir()}/.tmpconfig`,`cannot open ${tmpdir()}/.tmporders`],
    [`cannot open ${tmpdir()}/v-ORDERS`,`cannot open ${tmpdir()}/v-CLIENT`],
    [`cannot open ${tmpdir()}/config.json`,`cannot open ${tmpdir()}/users.db`],
    ['/work/checks/ab12-x1/packages/api/src/index.ts\n  error Missing return','/work/checks/zz98-q8/packages/web/src/index.ts\n  error Missing return'],
    ['1 !== 4','2 !== 7'],
    ['1:30 !== 2:30','1:45 !== 2:30'],
    ['status 404 !== 200','status 500 !== 200'],
    ['expected localhost:3000 got 1','expected localhost:3001 got 1'],
    ['expected 1234567890 got 1111111111','expected 1234567890 got 1234567891'],
    ['expected deadbeef1 got abc123456','expected deadbeef1 got abc123457'],
    ['src/a.ts(14,3): error TS2322: wrong','src/a.ts(14,3): error TS2345: wrong'],
    ['expected the header','expected the footer'],
  ])assert.equal(same(before!,now!),false,now);
  assert.equal(noProgress([mark('a','12 tests failed')],mark('b','3 tests failed')),undefined);
});

test('the whole output is compared, so failures and totals above the kept end count too',t=>{
  const root=mkdtempSync(join(tmpdir(),'failure-print-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const run=(name:string,failing:number,time:number)=>{
    const directory=join(root,name);
    mkdirSync(directory);
    writeFileSync(join(directory,'stdout.log'),[`ℹ fail ${failing}`,...Array.from({length:failing},(_,index)=>`✖ case ${index} (${time+index}ms)`),
      ...Array.from({length:90},()=>'    at the same helper of every failing case')].join('\n'));
    writeFileSync(join(directory,'stderr.log'),'');
    return failedCheckPrint(directory,{cwd:'/work'});
  };
  const twenty=run('twenty',20,3);
  assert.equal(sameFailure(twenty,run('again',20,1204)),true);
  assert.equal(sameFailure(twenty,run('five',5,3)),false);
});

test('without anything to compare, no two failures are called the same',()=>{
  assert.equal(failurePrint('',A),undefined);
  assert.equal(failurePrint('---\n42\n',A),undefined);
  assert.equal(sameFailure(undefined,undefined),false);
});

test('a repair earns the next one only when it changed something and the failure moved',()=>{
  assert.equal(noProgress([],mark('a','broken')),undefined,'the first failure is always repaired');
  assert.match(noProgress([mark('a','broken')],mark('b','broken'))!,/same failure came back/);
  assert.match(noProgress([mark('a','broken')],mark('a','other'))!,/changed no code/);
  assert.equal(noProgress([mark('a','broken')],mark('b','other')),undefined);
  assert.match(noProgress([mark('a','one'),mark('b','two')],mark('a','three'))!,/changed no code/,'back to an earlier candidate changes nothing either');
  assert.equal(noProgress([mark('a','broken',{kind:'verifier'})],mark('b','broken')),undefined,'a review and a check are never the same problem');
  assert.match(noProgress([mark('a','broken'),mark('b','other')],mark('c','broken'))!,/same failure came back/,'back and forth is no progress');
  assert.equal(noProgress([mark('a','broken')],mark('b','broken',{key:'check:lint'})),undefined,'another check is another problem');
  assert.equal(noProgress([mark('a','',{print:undefined})],mark('b','',{print:undefined})),undefined,'a failure without readable output says nothing');
  assert.equal(noProgress([mark('a','moved',{kind:'merge'})],mark('b','moved',{kind:'merge'})),undefined,'a moved target is new work');
});

test('a review that only repeats itself is no progress, unless it repeats less',()=>{
  const review=(candidate:string,text:string,findings:number,repeats=false)=>mark(candidate,text,{kind:'verifier',key:'review',findings,...(repeats?{repeats}:{})});
  assert.match(noProgress([review('a','one',2)],review('b','two',2,true))!,/every finding repeats/);
  assert.equal(noProgress([review('a','one',2)],review('b','two',1,true)),undefined);
  assert.equal(noProgress([review('a','one',2)],review('b','two',2)),undefined);
});

test('two long verdicts, of which only a fixed sentence is kept, never count as the same finding',()=>{
  const long=(candidate:string)=>repairMark({candidate,base:'c',pass:false,status:'rejected',findings:['The verdict is retained.'],evidence:[],directory:'/v',verdictSha256:candidate.repeat(64)},'verifier');
  assert.equal(noProgress([long('a')],long('b')),undefined);
});

test('only a check that answers the same way every time is believed at once',()=>{
  const check=(name:string,...args:string[])=>certainFailure({name,executable:'npm',args});
  for(const sure of [check('build','run','build'),check('types','exec','tsc','--noEmit'),check('lint','run','lint'),check('gate','exec','tsc','--noEmit')])assert.equal(sure,true);
  for(const unsure of [check('unit','test'),check('build and test','run','all'),check('speed','run','bench'),check('ci','run','build','&&','pytest'),check('gate','run','gate'),check('gate','build/run.js'),check('size','check-size.js','--format','json')])assert.equal(unsure,false);
});

test('two failed repairs count only at the same check, in the same brief',()=>{
  const loop=new LoopController(5),keep=(...rounds:RepairMark[])=>{for(const round of rounds)loop.keepFailure(round);return loop.twoRepairsFailed;};
  assert.equal(loop.twoRepairsFailed,false);
  assert.equal(keep(mark('a','one'),mark('b','two')),false,'the second failure is one failed repair');
  assert.equal(keep(mark('c','review',{kind:'verifier'})),false,'a review is another problem');
  assert.equal(keep(mark('c','lint',{key:'check:lint'})),false);
  assert.equal(keep(mark('d','three')),true);
  assert.equal(keep(mark('e','moved',{kind:'merge',key:'review'})),false,'a moved target is new work');
  loop.resetExecutionRepairs();
  assert.equal(keep(mark('f','one')),false);
});

test('without progress triage comes at once, then the owner, and an amendment starts afresh',()=>{
  const loop=new LoopController(5);
  assert.equal(loop.reject({}),'repair');
  assert.equal(loop.reject({stalled:true}),'triage');
  assert.equal(loop.canChangeApproach,true);
  loop.changeApproach();
  assert.equal(loop.canChangeApproach,false);
  assert.equal(loop.reject({}),'focused-repair','the new approach moved the failure');
  assert.equal(loop.reject({stalled:true}),'owner-hold');
  loop.keepFailure(mark('a','broken'));
  assert.match(loop.noProgress(mark('b','broken'))!,/same failure came back/);
  loop.amend();loop.resetExecutionRepairs();
  assert.equal(loop.canChangeApproach,true);
  assert.equal(loop.noProgress(mark('b','broken')),undefined);
});
