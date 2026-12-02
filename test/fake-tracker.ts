import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

/** A fake `gh`/`az` behind a .cmd shim, as the real Azure CLI is on Windows. Each call is logged with its stdin. */
export function fakeTrackerTools(root:string){
  const log=join(root,'calls.jsonl'),script=join(root,'fake-tracker.mjs');
  writeFileSync(script,`import {appendFileSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
const [tool,...args]=process.argv.slice(2);let stdin='';
try{stdin=readFileSync(0,'utf8');}catch{}
appendFileSync(process.env.FAKE_TRACKER_LOG,JSON.stringify({tool,args,stdin})+'\\n');
if(process.env.FAKE_TRACKER_FAIL){process.stderr.write(process.env.FAKE_TRACKER_FAIL);process.exit(1);}
if(tool==='gh'){
  const action=args[1];
  const bodyFile=process.env.FAKE_TRACKER_LOG+'.body';
  if(action==='create')writeFileSync(bodyFile,stdin);
  if(action==='edit')writeFileSync(bodyFile,stdin);
  if(action==='create')process.stdout.write('https://github.com/acme/widgets/issues/'+(41+readFileSync(process.env.FAKE_TRACKER_LOG,'utf8').split('\\n').filter(line=>line.includes('"create"')).length-1)+'\\n');
  else if(action==='view'){
    const body=existsSync(bodyFile)?readFileSync(bodyFile,'utf8'):'Body';
    const ownerEdit=process.env.FAKE_TRACKER_OWNER_EDIT;
    if(ownerEdit&&!body.startsWith(ownerEdit))writeFileSync(bodyFile,ownerEdit+'\\n\\n'+body);
    process.stdout.write(JSON.stringify({url:args[2],number:41,title:'Existing',body,state:'OPEN',comments:[]}));
  }
  else process.stdout.write('ok\\n');
}else{
  const id=Number(args[args.indexOf('--id')+1])||7;
  if(process.env.FAKE_AZ_STATE_FAIL&&args.includes('--state')){process.stderr.write("ERROR: The field 'State' contains the value 'Done' that is not in the list of supported values");process.exit(1);}
  const field='Microsoft.VSTS.Common.AcceptanceCriteria';
  const acceptanceFile=process.env.FAKE_TRACKER_LOG+'.acceptance';
  const value=args.find(arg=>arg.startsWith(field+'='))?.slice(field.length+1);
  if(args[2]==='create'&&value&&process.env.FAKE_AZ_NO_ACCEPTANCE){
    process.stderr.write("TF401326: Invalid field status 'InvalidNotEmpty' for field 'Acceptance Criteria'.");process.exit(1);
  }
  if(args[2]==='create')writeFileSync(acceptanceFile,value??'');
  if(args[2]==='update'&&value!==undefined)writeFileSync(acceptanceFile,value);
  const acceptance=existsSync(acceptanceFile)?readFileSync(acceptanceFile,'utf8'):undefined;
  process.stdout.write(JSON.stringify({id,rev:1,url:'https://dev.azure.com/acme/_apis/wit/workItems/'+id,fields:{'System.Title':'Fake','System.Description':'<div>Body</div>','System.State':'To Do',[field]:acceptance}}));
}
`);
  const shim=(name:string)=>{const path=join(root,name+'.cmd');writeFileSync(path,`@"${process.execPath}" "${script}" ${name} %*\r\n`);return path;};
  const env={...process.env,GH_EXECUTABLE:shim('gh'),AZ_EXECUTABLE:shim('az'),FAKE_TRACKER_LOG:log};
  const calls=()=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line) as {tool:string;args:string[];stdin:string}):[];
  return {env,calls};
}

