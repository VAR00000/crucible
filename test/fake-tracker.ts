import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

/** A fake `gh`/`az` behind a .cmd shim, as the real Azure CLI is on Windows. Each call is logged with its stdin. */
export function fakeTrackerTools(root:string){
  const log=join(root,'calls.jsonl'),script=join(root,'fake-tracker.mjs');
  writeFileSync(script,`import {appendFileSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
const [tool,...args]=process.argv.slice(2);let stdin='';
try{stdin=readFileSync(0,'utf8');}catch{}
const option=name=>args[args.indexOf(name)+1];
const patch=tool==='az'&&args.includes('--in-file')?JSON.parse(readFileSync(option('--in-file'),'utf8')):undefined;
appendFileSync(process.env.FAKE_TRACKER_LOG,JSON.stringify({tool,args,stdin,patch})+'\\n');
async function output(stream,value){
  const bytes=Buffer.from(value),split=process.env.FAKE_TRACKER_SPLIT_UTF8&&bytes.findIndex(byte=>byte>=0xc2)+1;
  if(split){stream.write(bytes.subarray(0,split));await new Promise(resolve=>setTimeout(resolve,150));}
  stream.write(bytes.subarray(split||0));
}
if(process.env.FAKE_TRACKER_FAIL){await output(process.stderr,process.env.FAKE_TRACKER_FAIL);process.exit(1);}
if(args.includes('create')&&process.env.FAKE_TRACKER_CRASH_BEFORE_CREATE){process.stderr.write('Tracker crashed before creating the ticket');process.exit(1);}
const createdFile=process.env.FAKE_TRACKER_LOG+'.'+tool+'.created';
const createdItems=()=>existsSync(createdFile)?JSON.parse(readFileSync(createdFile,'utf8')):[];
const commentsFile=process.env.FAKE_TRACKER_LOG+'.'+tool+'.comments';
const comments=()=>existsSync(commentsFile)?JSON.parse(readFileSync(commentsFile,'utf8')):{};
function retainComment(id,text){
  const saved=comments();
  (saved[id]??=[]).push(text);
  writeFileSync(commentsFile,JSON.stringify(saved));
}
const filingAccount='crucible';
const author=process.env.FAKE_TRACKER_AUTHOR??filingAccount;
function retainCreated(item){
  writeFileSync(createdFile,JSON.stringify([...createdItems(),item]));
  if(process.env.FAKE_TRACKER_LOSE_CREATE_ACK){process.stderr.write('Tracker acknowledgement was lost');process.exit(1);}
}
if(tool==='gh'){
  const action=args[1];
  if(action==='close'&&args[2]===process.env.FAKE_TRACKER_REJECT_CLOSE){process.stderr.write('HTTP 422: close rejected');process.exit(1);}
  if(action==='close')writeFileSync(process.env.FAKE_TRACKER_LOG+'.closed',args[2]);
  if(action==='comment')retainComment(args[2].split('/').at(-1),stdin);
  const bodyFile=process.env.FAKE_TRACKER_LOG+'.body';
  if(action==='create')writeFileSync(bodyFile,stdin);
  if(action==='edit')writeFileSync(bodyFile,stdin);
  if(action==='create'){
    const url='https://github.com/acme/widgets/issues/'+(41+createdItems().length);
    const now=new Date().toISOString().replace(/\\.\\d{3}Z$/,'Z');
    retainCreated({url,html_url:url,body:stdin,user:{id:author===filingAccount?1:2,login:author},
      created_at:process.env.FAKE_TRACKER_CREATED_AT??now,updated_at:now});
    process.stdout.write(url+'\\n');
  }
  else if(action==='list')process.stdout.write(JSON.stringify(createdItems().reverse()));
  else if(args[0]==='api'&&args.includes('user'))process.stdout.write(JSON.stringify({id:1,login:filingAccount}));
  else if(args[0]==='api'&&args[1]==='repos/acme/widgets'){
    process.stdout.write(JSON.stringify({full_name:'acme/widgets',visibility:process.env.FAKE_GH_VISIBILITY}));
  }
  else if(args[0]==='api'&&args[1].endsWith('/comments')){
    process.stdout.write(JSON.stringify((comments()[args[1].split('/').at(-2)]??[]).map(body=>({body}))));
  }
  else if(args[0]==='api'&&args.includes('repos/acme/widgets/issues')){
    const field=name=>args.find(arg=>arg.startsWith(name+'='))?.slice(name.length+1);
    const since=Date.parse(field('since'));
    const size=Number(field('per_page')??30),page=Number(field('page')??1);
    if(field('state')==='open'&&process.env.FAKE_GH_OPEN_ISSUES_FILE){
      const fixture=readFileSync(process.env.FAKE_GH_OPEN_ISSUES_FILE,'utf8');
      let issues;
      try{issues=JSON.parse(fixture);}catch{}
      process.stdout.write(Array.isArray(issues)?JSON.stringify(issues.slice((page-1)*size,page*size)):fixture);
      process.exit(0);
    }
    const items=createdItems().reverse().sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
    process.stdout.write(JSON.stringify(items.filter(item=>!Number.isFinite(since)||Date.parse(item.updated_at)>since)
      .slice((page-1)*size,page*size)));
  }
  else if(action==='view'){
    const body=existsSync(bodyFile)?readFileSync(bodyFile,'utf8'):'Body';
    const ownerEdit=process.env.FAKE_TRACKER_OWNER_EDIT;
    if(ownerEdit&&!body.startsWith(ownerEdit))writeFileSync(bodyFile,ownerEdit+'\\n\\n'+body);
    const views=readFileSync(process.env.FAKE_TRACKER_LOG,'utf8').trim().split('\\n')
      .filter(line=>JSON.parse(line).args[1]==='view').length;
    if(process.env.FAKE_TRACKER_ARCHIVE_ON_VIEW===String(views))
      writeFileSync(process.env.FAKE_TRACKER_ARCHIVE_FILE,JSON.stringify({version:1,archived:['p']}));
    const updatedAt=process.env.FAKE_TRACKER_CHANGE_UPDATED_AT&&views%2===0?'2026-12-01T10:01:00Z':'2026-12-01T10:00:00Z';
    await output(process.stdout,JSON.stringify({url:args[2],number:41,title:'Existing',body,updatedAt,state:process.env.FAKE_TRACKER_STATE??'OPEN',comments:[]}));
  }
  else process.stdout.write('ok\\n');
}else{
  if(args[0]==='devops'&&option('--resource')==='comments'){
    const id=args.find(arg=>arg.startsWith('workItemId=')).split('=')[1];
    process.stdout.write(JSON.stringify({comments:(comments()[id]??[]).map(text=>({text}))}));
    process.exit(0);
  }
  const id=args[2]==='create'?7+createdItems().length:(Number(patch?option('--route-parameters').split('=')[1]:option('--id'))||7);
  if(process.env.FAKE_AZ_STATE_FAIL&&args.includes('--state')){process.stderr.write("ERROR: The field 'State' contains the value 'Done' that is not in the list of supported values");process.exit(1);}
  if(args.includes('--discussion'))retainComment(id,option('--discussion'));
  const field='Microsoft.VSTS.Common.AcceptanceCriteria';
  const acceptanceFile=process.env.FAKE_TRACKER_LOG+'.acceptance',projectFile=process.env.FAKE_TRACKER_LOG+'.project';
  const value=args.find(arg=>arg.startsWith(field+'='))?.slice(field.length+1);
  if(args[2]==='create'&&value&&process.env.FAKE_AZ_NO_ACCEPTANCE){
    process.stderr.write("TF401326: Invalid field status 'InvalidNotEmpty' for field 'Acceptance Criteria'.");process.exit(1);
  }
  if(args[2]==='create'){
    writeFileSync(acceptanceFile,value??'');
    writeFileSync(projectFile,option('--project'));
  }
  const ownerEdit=process.env.FAKE_AZ_CONCURRENT_EDIT;
  if(ownerEdit&&(patch||args[2]==='update'&&value!==undefined))writeFileSync(acceptanceFile,ownerEdit);
  const rev=ownerEdit&&existsSync(acceptanceFile)&&readFileSync(acceptanceFile,'utf8')===ownerEdit?2:1;
  if(args[2]==='update'&&value!==undefined)writeFileSync(acceptanceFile,value);
  if(patch){
    if(patch[0]?.op!=='test'||patch[0]?.path!=='/rev'||patch[0]?.value!==rev){
      process.stderr.write('TF401028: The work item has already been updated.');process.exit(1);
    }
    if(patch[1]?.op!=='replace'||patch[1]?.path!=='/fields/'+field){process.stderr.write('Invalid acceptance patch');process.exit(1);}
    writeFileSync(acceptanceFile,patch[1].value);
  }
  const acceptance=existsSync(acceptanceFile)?readFileSync(acceptanceFile,'utf8'):undefined;
  const organization=process.env.FAKE_AZ_ORGANIZATION??option('--org');
  let project=existsSync(projectFile)?readFileSync(projectFile,'utf8'):process.env.FAKE_AZ_PROJECT;
  if(process.env.FAKE_AZ_MOVE_ON_SHOW&&args[2]==='show'){
    const shows=readFileSync(process.env.FAKE_TRACKER_LOG,'utf8').trim().split('\\n')
      .filter(line=>{const call=JSON.parse(line);return call.tool==='az'&&call.args[2]==='show';}).length;
    if(shows>=Number(process.env.FAKE_AZ_MOVE_ON_SHOW))project='Other Project';
  }
  const item={id,rev,url:organization+'/_apis/wit/workItems/'+id,fields:{'System.Title':'Fake',
    'System.Description':args[2]==='create'?option('--description'):'<div>Body</div>',
    'System.TeamProject':project,'System.CreatedBy':{uniqueName:author},'System.State':process.env.FAKE_AZ_STATE??'To Do',[field]:acceptance}};
  if(args[2]==='create')retainCreated(item);
  if(args[1]==='query'){
    const wiql=option('--wiql');
    if(/@project/i.test(wiql)){process.stderr.write('The inline WIQL query has no project macro context');process.exit(1);}
    const items=createdItems().reverse().filter(item=>item.fields['System.TeamProject']===option('--project')&&
      (!wiql.includes('[System.CreatedBy] = @Me')||item.fields['System.CreatedBy'].uniqueName===filingAccount));
    process.stdout.write(process.env.FAKE_AZ_QUERY_OUTPUT??(items.length?JSON.stringify(items):'None\\n'));
  }else process.stdout.write(JSON.stringify(item));
}
`);
  const shim=(name:string)=>{
    if(process.platform!=='win32'){
      const path=join(root,name);
      const quoted=(value:string)=>`'${value.replaceAll("'","'\\''")}'`;
      writeFileSync(path,`#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(script)} ${name} "$@"\n`,{mode:0o755});
      return path;
    }
    const path=join(root,name+'.cmd');writeFileSync(path,`@"${process.execPath}" "${script}" ${name} %*\r\n`);return path;
  };
  const env={...process.env,GH_EXECUTABLE:shim('gh'),AZ_EXECUTABLE:shim('az'),FAKE_TRACKER_LOG:log};
  const calls=()=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line) as
    {tool:string;args:string[];stdin:string;patch?:{op:string;path:string;value:unknown}[]}):[];
  return {env,calls};
}

