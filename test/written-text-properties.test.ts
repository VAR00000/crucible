// Property tests of three promises about text that Crucible passes on. CRUCIBLE_PROPERTY_SEED replays a failure, as in core-properties.test.ts.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {forAll,type Random} from './properties.ts';
import {maskCredentials,maskedLog,maskedReport} from '../src/checks/ci-log.ts';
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
