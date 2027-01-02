// Property tests of promises about text that Crucible reads and passes on. CRUCIBLE_PROPERTY_SEED replays a failure, as in core-properties.test.ts.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {forAll,type Random} from './properties.ts';
import {documentInvariants} from '../src/checks/architecture.ts';
import {maskCredentials,maskedLog,maskedReport} from '../src/checks/ci-log.ts';
import {invariantFindings} from '../src/checks/invariant-verdict.ts';
import {closedCaseBlock,formatCaseBlock,omitCaseBlocks,withoutCaseBlocks} from '../src/contracts/case-blocks.ts';
import {reportOutput} from '../src/platform/report-output.ts';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const chars=(random:Random,length:number,from=alphabet)=>Array.from({length},()=>from[random.int(from.length)]).join('');

test('a credential stays hidden wherever it stands, also as JSON (PLATFORM-008)',()=>{
  // Made here, so that no scan of the repository takes one for real.
  const shapes:Record<string,(random:Random)=>string>={
    github:random=>'ghp_'+chars(random,36),
    npm:random=>'npm_'+chars(random,36),
    aws:random=>'AKIA'+chars(random,16,'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'),
    azure:random=>chars(random,76)+'AZDO'+chars(random,4),
    'older azure':random=>chars(random,52,'abcdefghijklmnopqrstuvwxyz234567'),
    'hugging face':random=>'hf_'+chars(random,34),
    jwt:random=>'eyJ'+chars(random,30)+'.eyJ'+chars(random,40)+'.'+chars(random,43),
    owner:random=>'sa_'+chars(random,43),
    'older owner':random=>chars(random,43),
  };
  const before=['','\n','\t','\r\n','\f','\b','\x1b[31m','\x1b[1;31m','\x07',' ','"','\'','(','=','key: ','https://x.example/?a=','https://x.example/?q=a%3D','C:\\','\\\\host\\','é'];
  const after=['','\n','\t',' ','"','\'',')',',','.','\x1b[0m','\nnext','&b=1'];
  forAll('credentials',8,6000,(random,label)=>{
    const shape=random.pick(Object.keys(shapes)),secret=shapes[shape]!(random);
    const left=random.pick(before),text=random.pick(['','first line '])+left+secret+random.pick(after);
    const where=`${label}: ${shape} after ${JSON.stringify(left)}`;
    const report={tests:[{message:text}]},indent=random.pick([undefined,2]);
    for(const [name,shown] of Object.entries({
      'shared JSON':reportOutput().json(report,indent),'saved report':maskedReport(JSON.stringify(report,null,indent),{}),
    })){
      assert.ok(!shown.includes(secret),`${where} is in the ${name}`);
      assert.doesNotThrow(()=>JSON.parse(shown),`${where} breaks the ${name}`);
    }
    assert.ok(!reportOutput().text(text).includes(secret),`${where} is in shared text`);
    // A log loses these two without a trace, so what stood before them joins the credential.
    if(!['\b','\x07'].includes(left))assert.ok(!maskedLog(text,{}).includes(secret),`${where} is in a log`);
  });
});

test('hiding a long name at the start of a line leaves the JSON readable (PLATFORM-008)',()=>{
  forAll('long names',10,4000,(random,label)=>{
    const name=chars(random,35+random.int(50),random.pick([alphabet,'abcdefghijklmnopqrstuvwxyz234567','0123456789abcdef']));
    const json=reportOutput().json({message:random.pick(['\n','\t','\x1b','C:\\','\\\\host\\','\\\n'])+name});
    assert.doesNotThrow(()=>JSON.parse(json),`${label}: ${json}`);
  });
});

test('a file name of a token\'s length behind a Windows path, and a longer word, stay readable (PLATFORM-008)',()=>{
  const name='test_delivery_keeps_the_owner_folder_complet';
  assert.equal(JSON.parse(reportOutput().json({path:'C:\\repo\\'+name})).path,'C:\\repo\\'+name);
  for(const text of ['preauthorization: required by bank','{"reauthorization":"pending"}','OLDPWD=/srv/app;'])assert.equal(maskCredentials(text,{}),text);
});

test('a named secret stays hidden at the start of a line, also as JSON (PLATFORM-008)',()=>{
  const named:((secret:string)=>string)[]=[
    secret=>`https://${secret}@git.example/a.git`,secret=>`https://app:${secret}@git.example/a.git`,
    secret=>`Authorization: Basic ${secret}`,secret=>`Bearer ${secret}`,secret=>`password=${secret};Server=db`,
    secret=>`SIGNING_KEY=${secret}`,secret=>`--token ${secret}`,secret=>`token: ${secret}`,
  ];
  forAll('named secrets',9,3000,(random,label)=>{
    const secret=chars(random,12)+'A7',text='first line '+random.pick(['\n','\t','\r\n','\x1b[31m',' '])+random.pick(named)(secret)+random.pick(['','\n',' next']);
    const shown=maskCredentials(JSON.stringify({message:text}),{});
    assert.ok(!shown.includes(secret),`${label}: ${JSON.stringify(text)} reads ${shown}`);
    assert.ok(!maskedLog(text,{}).includes(secret),`${label}: ${JSON.stringify(text)} in a log`);
  });
});

test('no order or repetition of reports hides a broken invariant (CHECKS-001)',()=>{
  forAll('verdict',11,5000,(random,label)=>{
    const invariants=Array.from({length:1+random.int(4)},(_,index)=>({index:index+1,rule:'Invariant '+(index+1),...(random.int(2)?{id:'PAY-00'+(index+1)}:{})}));
    const reported=Array.from({length:random.int(9)},()=>{
      const {index,id}=random.pick(invariants);
      return {...(id&&random.int(2)?{id}:{index}),status:random.pick(['held','held','held','violated','changed']),evidence:'seen',at:index};
    });
    const findings=invariantFindings(invariants,reported,{changesDecision:[],recordChanged:true});
    const broken=invariants.filter(({index})=>!reported.some(item=>item.at===index)||reported.some(item=>item.at===index&&item.status!=='held'));
    assert.equal(findings.length>0,broken.length>0,`${label}: ${JSON.stringify(reported)} gives ${JSON.stringify(findings)}`);
    for(const {index} of invariants)if(reported.some(item=>item.at===index&&item.status==='violated'))
      assert.ok(findings.some(finding=>finding.startsWith(`Architecture invariant ${index} `)&&finding.includes('is violated')),`${label}: ${index} of ${JSON.stringify(reported)}`);
  });
});

test('every invariant of ARCHITECTURE.md reaches the agents with all its text, whatever lists it holds (CHECKS-015)',()=>{
  forAll('invariants',12,5000,(random,label)=>{
    const count=1+random.int(5),inSection=1+random.int(count),shift=random.pick(['','',' ','  ','   ','\t','    ']),tabs=random.int(3)===0,gap=()=>random.pick(['','\n']);
    let word=0;
    const expected:string[][]=[],blocks=Array.from({length:count},(_,at)=>{
      const words:string[]=[],say=()=>{words.push(`word${++word}.`);return words.at(-1)!;};
      const mark=`${at+1}${random.pick(['.',')'])}${' '.repeat(random.pick([1,1,1,2,3]))}`,under=tabs?shift+'\t':shift+' '.repeat(mark.length);
      let block=!shift&&random.int(3)===0?`**${at+1}. ${say()}** ${say()}\n`:`${shift}${mark}**${say()}** ${say()}\n`;
      for(let part=random.int(3);part>0;part--){
        const kind=random.int(4);
        if(kind===0)block+=`${under}${say()}\n`;
        else if(kind===1)block+=`\n${under}${say()}\n`;
        else block+=gap()+Array.from({length:1+random.int(4)},(_step,step)=>`${under}${kind===2?`${step+1}.`:'-'} ${say()}\n`).join('');
      }
      expected.push(words);
      return block+gap();
    });
    const document=['# Shop\n\n## Invariants\n\n',...blocks.slice(0,inSection),...(inSection<count?['\n## More\n\n',...blocks.slice(inSection)]:[]),'\n## Other\n\nOther text.\n'].join('');
    const {invariants,warning}=documentInvariants(random.int(2)?document:document.replaceAll('\n','\r\n'));
    assert.equal(warning,undefined,`${label}\n${document}`);
    assert.deepEqual(invariants.map(({index,rule})=>[index,rule.match(/word\d+\./g)]),expected.map((words,at)=>[at+1,words]),`${label}\n${document}`);
  });
});

test('a case reaches the agents letter by letter (CHECKS-015)',()=>{
  const parts=['The page keeps ','<!--','-->','<!-- keep -->','```','```crucible-cases','~~~','"','\\','\\n','{"cases":[]}',' ','é','<b>','`','x'];
  forAll('cases',13,5000,(random,label)=>{
    const cases=Array.from({length:1+random.int(4)},(_,index)=>({id:'c'+index,text:'t'+Array.from({length:random.int(6)},()=>random.pick(parts)).join('')}));
    const before=random.pick(['','Totals are right','<!-- example:\n'+formatCaseBlock([{id:'other',text:'other'}])+' -->','<!--\n'+formatCaseBlock([{id:'other',text:'q --> <!-- r'}])+'\n-->','<!-- a note -->','Text <!-- a note\nof two lines --> more']),after=random.pick(['','Keep the total','<!-- local -->','<!-- open']);
    const block=formatCaseBlock(cases),text=[before,block,after].join('\n');
    assert.deepEqual(closedCaseBlock(text),cases,`${label}\n${text}`);
    assert.deepEqual(closedCaseBlock(text.replaceAll('\n','\r\n')),cases,`${label}, with Windows line ends\n${text}`);
    assert.equal(withoutCaseBlocks(text),[before,after].join('\n').trimEnd(),`${label}\n${text}`);
    assert.deepEqual(omitCaseBlocks([before,...block.split('\n'),after]),[before,'','','',after],`${label}\n${text}`);
  });
});

test('a list of invariants keeps its number and scope however it is indented',()=>{
  const read=(section:string)=>documentInvariants('## Invariants\n\n'+section).invariants;
  assert.deepEqual(read('1. **A.** a\n\n   scope: src/a/\n\n   2. **B.** b\n\n   scope: src/b/\n'),[{index:1,rule:'**A.** a',scope:['src/a/']},{index:2,rule:'**B.** b',scope:['src/b/']}]);
  assert.deepEqual(read('1. **A.** a:\n   1. **x** first\n   2. **y** second\n\t3. third\n2. **B.** b\tb\n'),[{index:1,rule:'**A.** a: 1. **x** first 2. **y** second 3. third'},{index:2,rule:'**B.** b\tb'}]);
  assert.deepEqual(read('  1. Money is exact.\n    1. no floats\n    2. no rounding\n  2. Replay is safe.\n'),[{index:1,rule:'Money is exact. 1. no floats 2. no rounding'},{index:2,rule:'Replay is safe.'}]);
  const both=(first:string)=>[{index:1,rule:'**A.** '+first},{index:2,rule:'**B.** b'}];
  for(const [section,first] of [
    ['Read these:\n\n- How\n    1. detail\n    2. more\n\n1. **A.** a\n','a'],['Example:\n\n    1. **Title.** text\n\n1. **A.** a\n','a'],
    ['1.   **A.** a:\n    1. s\n    2. t\n','a: 1. s 2. t'],['1. **A.** a:\n   - x\n     2. y\n','a: - x 2. y'],['1. **A.** a:\n   2. s\n   3. t\n','a: 2. s 3. t'],['  1. **A.** a:\n    2. s\n','a: 2. s'],['  1. **A.** a:\n    1. **x** s\n    2. **y** t\n  ','a: 1. **x** s 2. **y** t'],
  ] as const)assert.deepEqual(read(section+'2. **B.** b\n'),both(first),section);
  assert.deepEqual(read('1. **A.** a\n\n## More\n\n\t2. **B.** b\n\nprose\n\n\t3. **C.** c\n\n## Release\n\n1. **Build** it\n'),[...both('a'),{index:3,rule:'**C.** c'}]);
});

test('a long text without a closed case list is read in one go',()=>{
  const started=performance.now();
  assert.equal(closedCaseBlock('```crucible-cases\n'.repeat(60_000)+'<!--'),null);
  assert.equal(closedCaseBlock(('<!-- a -->'+formatCaseBlock([{id:'a',text:'<!--'}])+'\n').repeat(10_000)),null);
  assert.ok(performance.now()-started<5_000);
});
