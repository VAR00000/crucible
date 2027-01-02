import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

/** A fake `gh`/`az` behind a .cmd shim, as the real Azure CLI is on Windows. Each call is logged with its stdin. */
export function fakeTrackerTools(root:string){
  const log=join(root,'calls.jsonl'),script=join(root,'fake-tracker.mjs');
  writeFileSync(script,`import {appendFileSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const [tool,...args]=process.argv.slice(2);let stdin='';
try{stdin=readFileSync(0,'utf8');}catch{}
const option=name=>args[args.indexOf(name)+1];
// On Windows the real az drops what its code page cannot write; to_string(@) makes the answer one JSON string in ASCII.
if(tool==='az'){
  const write=process.stdout.write.bind(process.stdout),ascii=text=>text.replace(/[^\\x00-\\x7f]/g,char=>'\\\\u'+char.charCodeAt(0).toString(16).padStart(4,'0'));
  process.stdout.write=(value,...rest)=>{
    let text=String(value);
    if(option('--query')!=='to_string(@)')text=text.replace(/[^\\x00-\\x7f]/g,'');
    else try{text=JSON.stringify(ascii(JSON.stringify(JSON.parse(text))));}catch{}
    return write(text,...rest);
  };
}
const sentBody=tool==='az'&&args.includes('--in-file')?JSON.parse(readFileSync(option('--in-file'),'utf8')):undefined;
// A work item update travels as one request of the wit batch route; its answer carries the item, or the refusal with its HTTP code.
const batched=tool==='az'&&option('--resource')==='batch'?sentBody?.[0]:undefined;
const batchedId=batched&&/^\\/_apis\\/wit\\/workitems\\/(\\d+)\\?api-version=7\\.1$/.exec(batched.uri)?.[1];
const patch=batched?batched.body:sentBody;
const resource=option('--resource'),method=option('--http-method');
const action=tool!=='az'?undefined:args[0]==='boards'?(args[2]??args[1]):resource==='batch'?(patch?.[0]?.op==='test'?'acceptance':'update'):resource==='workItems'?
  (args.some(arg=>arg.startsWith('validateOnly='))?'check':'create'):resource;
const fields=action==='create'||action==='update'||action==='check'?Object.fromEntries((patch??[]).map(op=>[op.path.slice(8),op.value])):undefined;
appendFileSync(process.env.FAKE_TRACKER_LOG,JSON.stringify({tool,args,stdin,patch,action,fields,id:batchedId})+'\\n');
// \`az devops invoke\` names its route and query parameters; the fake refuses a name the REST route does not take, as Azure DevOps would.
const parameters=flag=>{
  const start=args.indexOf(flag)+1;if(!start)return {};
  const end=args.findIndex((arg,index)=>index>=start&&arg.startsWith('--'));
  return Object.fromEntries(args.slice(start,end<0?undefined:end).map(arg=>[arg.split('=')[0],arg.slice(arg.indexOf('=')+1)]));
};
if(tool==='az'&&args[0]==='devops'&&args[1]==='invoke'){
  const routes=parameters('--route-parameters'),query=parameters('--query-parameters');
  // Seen on a real organization (#933): the CLI knows routes by area and resource name only, and of the routes named workItems it
  // always takes the one that creates by type; an api version with a preview number is no float to it.
  if(resource==='workItems'&&!('type' in routes)){process.stderr.write("KeyError: 'type'\\nTo check existing issues, please visit: https://github.com/Azure/azure-cli/issues");process.exit(1);}
  if(/-preview\\.\\d/.test(option('--api-version'))){process.stderr.write("ERROR: could not convert string to float: '7.1.4'");process.exit(1);}
  if(resource==='batch'&&(batched?.method!=='PATCH'||!batchedId||sentBody.length!==1||batched.headers?.['Content-Type']!=='application/json-patch+json')){
    process.stderr.write('fake batch: one PATCH of a work item with a JSON patch');process.exit(2);}
  const accepted={batch:{PATCH:[[],[]]},wiql:{POST:[['project'],['$top']]},workItemsBatch:{POST:[['project'],[]]},
    commits:{GET:[['project','repositoryId'],['searchCriteria.itemVersion.versionType','searchCriteria.itemVersion.version','searchCriteria.$top','searchCriteria.includeWorkItems','searchCriteria.ids']]},workItemTypes:{GET:[['project'],[]]},
    workItemTypeStates:{GET:[['project','type'],[]]},comments:{GET:[['project','workItemId'],['continuationToken']]},
    workItems:{POST:[['project','type'],['validateOnly']]},pullRequestThreads:{GET:[['project','repositoryId','pullRequestId'],[]]}}[resource]?.[method];
  const wrong=!accepted?['resource '+resource+' '+method]:[
    ...accepted[0].filter(name=>!(name in routes)).map(name=>'missing route parameter '+name),
    ...Object.keys(routes).filter(name=>!accepted[0].includes(name)).map(name=>'unknown route parameter '+name),
    ...Object.keys(query).filter(name=>!accepted[1].includes(name)).map(name=>'unknown query parameter '+name)];
  if(option('--area')!==(resource==='commits'||resource==='pullRequestThreads'?'git':'wit'))wrong.push('area '+option('--area'));
  // The reference says commits ids "may not be combined with other parameters".
  if(resource==='commits'&&'searchCriteria.ids' in query&&Object.keys(query).length>1)wrong.push('searchCriteria.ids combined with other parameters');
  if(wrong.length){process.stderr.write('fake az devops invoke: '+wrong.join(', '));process.exit(2);}
}
if(tool==='az'&&process.env.FAKE_AZ_SLEEP_MS&&(!process.env.FAKE_AZ_SLEEP_ONLY||process.env.FAKE_AZ_SLEEP_ONLY===action))await new Promise(resolve=>setTimeout(resolve,Number(process.env.FAKE_AZ_SLEEP_MS)));
// FAKE_AZ_FAIL_ONCE="<action>:<message>" fails the first call of that action (create, workItemTypes, ...) with the message.
if(tool==='az'&&process.env.FAKE_AZ_FAIL_ONCE){
  const [once,...text]=process.env.FAKE_AZ_FAIL_ONCE.split(':'),marker=process.env.FAKE_TRACKER_LOG+'.failed-once';
  if(once===action&&!existsSync(marker)){writeFileSync(marker,'1');process.stderr.write(text.join(':'));process.exit(1);}
}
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
// Tickets of one delivery are commented by processes that run at the same time: each comment is appended, never read and rewritten (#1278).
const comments=()=>{
  const saved=existsSync(commentsFile)?JSON.parse(readFileSync(commentsFile,'utf8')):{};
  if(existsSync(commentsFile+'.added'))for(const line of readFileSync(commentsFile+'.added','utf8').split('\\n').slice(0,-1)){
    const [id,text]=JSON.parse(line);
    (saved[id]??=[]).push(text);
  }
  return saved;
};
const retainComment=(id,text)=>appendFileSync(commentsFile+'.added',JSON.stringify([id,text])+'\\n');
const filingAccount='crucible';
const author=process.env.FAKE_TRACKER_AUTHOR??filingAccount;
// Who has which ticket (#1113): FAKE_TRACKER_ASSIGNED={"12":["bob"]} is the state before the first assignment by Crucible.
const assignedFile=process.env.FAKE_TRACKER_LOG+'.'+tool+'.assigned';
const assigned=()=>JSON.parse(existsSync(assignedFile)?readFileSync(assignedFile,'utf8'):process.env.FAKE_TRACKER_ASSIGNED??'{}');
const assign=(id,names)=>writeFileSync(assignedFile,JSON.stringify({...assigned(),[id]:names}));
// What a ticket shows about its work: labels on GitHub, state, tags and revision in Azure DevOps. FAKE_TRACKER_SHOWN is the state before Crucible's first change.
const shownFile=process.env.FAKE_TRACKER_LOG+'.'+tool+'.shown';
const shown=()=>JSON.parse(existsSync(shownFile)?readFileSync(shownFile,'utf8'):process.env.FAKE_TRACKER_SHOWN??'{}');
const show=(id,change)=>writeFileSync(shownFile,JSON.stringify({...shown(),[id]:{...shown()[id],...change}}));
function retainCreated(item){
  writeFileSync(createdFile,JSON.stringify([...createdItems(),item]));
  if(process.env.FAKE_TRACKER_LOSE_CREATE_ACK){process.stderr.write('Tracker acknowledgement was lost');process.exit(1);}
}
if(tool==='az'&&args[0]==='repos'&&['create','show'].includes(args[1])){
  // FAKE_AZ_REPO_SIZE: the project already has a repository of that name; Azure DevOps refuses a second one.
  const name=option(args[1]==='create'?'--name':'--repository'),size=process.env.FAKE_AZ_REPO_SIZE;
  if(args[1]==='create'&&size!==undefined){process.stderr.write('ERROR: TF400948: A Git repository with the name '+name+' already exists.');process.exit(1);}
  process.stdout.write(JSON.stringify({name,size:Number(size??0),webUrl:'https://dev.azure.com/acme/'+option('--project')+'/_git/'+name}));process.exit(0);
}
// FAKE_REMARKS_FILE holds what people wrote, on both hosts: [{id,on:'ticket'|'pull-request',by,at,text,vote,line,drafted,bot}]; \`crucible\` is the signed-in account.
const said=on=>process.env.FAKE_REMARKS_FILE?JSON.parse(readFileSync(process.env.FAKE_REMARKS_FILE,'utf8')).filter(item=>item.on===on):[];
const person=item=>tool==='gh'?{login:item.by,type:item.bot?'Bot':'User'}:{id:item.by===filingAccount?'me-id':item.by+'-id',displayName:item.by,descriptor:item.bot?'svc.x':'aad.x'};
// FAKE_AZ_OWN_ITEM: the work item that is assigned to this account, where no pull request of its own names it.
if(tool==='az'&&process.env.FAKE_AZ_OWN_ITEM&&resource==='wiql'&&patch?.query.includes('[System.AssignedTo] = @Me')){process.stdout.write(JSON.stringify({workItems:[{id:Number(process.env.FAKE_AZ_OWN_ITEM)}]}));process.exit(0);}
if(tool==='az'&&args[2]==='show'&&option('--id')===process.env.FAKE_AZ_OWN_ITEM){process.stdout.write(JSON.stringify({fields:{'System.AssignedTo':{id:'me-id'}}}));process.exit(0);}
if(tool==='gh'&&process.env.FAKE_REMARKS_FILE&&/^repos\\/acme\\/widgets\\/issues\\/\\d+\\/comments$/.test(args[1])&&args.some(arg=>arg.startsWith('since='))){
  const on=args[1].split('/')[4]===(process.env.FAKE_PULL_NUMBER??'5')?'pull-request':'ticket';
  process.stdout.write(JSON.stringify(said(on).filter(item=>!item.vote&&!item.line).map(item=>({id:item.id,body:item.text,created_at:item.at,user:person(item)}))));process.exit(0);
}
if(tool==='az'&&process.env.FAKE_REMARKS_FILE&&resource==='comments'){
  process.stdout.write(JSON.stringify({comments:said('ticket').map(item=>({id:item.id,text:'<div>'+item.text+'</div>',format:'html',createdDate:item.at,createdBy:person(item)}))}));process.exit(0);
}
if(tool==='az'&&resource==='pullRequestThreads'){
  const text=value=>({$type:'System.String',$value:value});
  process.stdout.write(JSON.stringify({value:said('pull-request').map(item=>({id:item.id,isDeleted:false,
    properties:item.vote?{CodeReviewThreadType:text('VoteUpdate'),CodeReviewVoteResult:text(item.vote==='approved'?'10':'-5')}:null,
    comments:[{id:1,commentType:item.vote?'system':'text',content:item.vote?item.by+' voted':item.text,publishedDate:item.at,author:person(item)}]}))}));process.exit(0);
}
// FAKE_PULLS_FILE holds the pull requests of both hosts: [{number,branch,state:'open'|'draft'|'merged'|'closed',ended,head,into,repository}].
if(process.env.FAKE_PULLS_FILE&&(tool==='az'?args[0]==='repos'&&args[1]==='pr':args[0]==='api'&&/^repos\\/acme\\/widgets\\/pulls(\\/|$)/.test(args[1]))){
  const all=JSON.parse(readFileSync(process.env.FAKE_PULLS_FILE,'utf8')).toReversed(),ended=pull=>pull.ended??null;
  // A reviewer called ghost is nobody this host knows. Asking somebody again takes the vote away, as on Azure DevOps.
  const requested=tool==='gh'?option('--method')==='POST'&&/^repos\\/acme\\/widgets\\/pulls\\/(\\d+)\\/requested_reviewers$/.exec(args[1])?.[1]:args[2]==='reviewer'&&option('--id');
  if(requested){
    const who=tool==='gh'?option('-f').split('=')[1]:option('--reviewers'),list=JSON.parse(readFileSync(process.env.FAKE_PULLS_FILE,'utf8')),pull=list.find(item=>item.number===Number(requested));
    if(who==='ghost'||who===pull.author){process.stderr.write(tool==='gh'?'gh: Reviews may only be requested from collaborators. (HTTP 422)':'ERROR: Could not resolve identity: '+who);process.exit(1);}
    pull.reviewers=[...(pull.reviewers??[]).filter(item=>item.name!==who),{name:who}];
    writeFileSync(process.env.FAKE_PULLS_FILE,JSON.stringify(list));process.stdout.write('{}');process.exit(0);
  }
  if(tool==='gh'&&option('--method')!=='GET'){process.stderr.write('fake pulls: only GET reads');process.exit(2);}
  const shape=pull=>tool==='gh'?{number:pull.number,state:['open','draft'].includes(pull.state)?'open':'closed',draft:pull.state==='draft',
    merged_at:pull.state==='merged'?ended(pull):null,closed_at:ended(pull),head:{ref:pull.branch,sha:pull.head,repo:pull.fork?null:{id:7,full_name:'acme/gadgets'}},base:{ref:pull.into??'main',repo:{id:7,full_name:'acme/gadgets'}},user:{login:pull.author??'crucible'},requested_reviewers:(pull.reviewers??[]).map(({name})=>({login:name}))}:
    {pullRequestId:pull.number,status:{open:'active',draft:'active',merged:'completed',closed:'abandoned'}[pull.state],isDraft:pull.state==='draft',
      closedDate:ended(pull),sourceRefName:'refs/heads/'+pull.branch,targetRefName:'refs/heads/'+(pull.into??'main'),lastMergeSourceCommit:pull.head?{commitId:pull.head}:null,createdBy:{uniqueName:pull.author??'crucible'},reviewers:(pull.reviewers??[]).map(({name,vote})=>({uniqueName:name,vote:vote??0})),repository:{name:pull.repository??'widgets',project:{name:'Shop'}},...(pull.fork?{forkSource:{name:pull.branch}}:{})};
  const field=name=>args.find(arg=>arg.startsWith(name+'='))?.slice(name.length+1);
  const one=tool==='gh'?args[1].split('/')[4]:args[2]==='show'?option('--id'):undefined;
  if(tool==='az'&&option('--creator')==='me'){process.stdout.write(JSON.stringify(process.env.FAKE_NO_OWN_PULL?[]:[{createdBy:{id:'me-id'}}]));process.exit(0);}
  if(tool==='gh'&&args[1].split('/')[5]==='reviews'){
    const reviews=said('pull-request').filter(item=>item.vote||item.line),id=args[1].split('/')[6];
    process.stdout.write(JSON.stringify(id?reviews.filter(item=>item.line&&item.id===Number(id)).map(item=>({id:item.id+1000,body:item.text,created_at:item.drafted??item.at,user:person(item)})):
      reviews.map(item=>({id:item.id,body:item.line?'':item.text,submitted_at:item.at,state:{approved:'APPROVED','changes-requested':'CHANGES_REQUESTED'}[item.vote]??'COMMENTED',user:person(item)}))));
    process.exit(0);
  }
  if(one){
    const pull=all.find(item=>item.number===Number(one));
    if(!pull){process.stderr.write(tool==='gh'?'gh: Not Found (HTTP 404)':'ERROR: TF401180: The requested pull request was not found.');process.exit(1);}
    process.stdout.write(JSON.stringify(shape(pull)));process.exit(0);
  }
  // Without the word all, both hosts list only the open ones.
  const every=(tool==='gh'?field('state'):option('--status'))==='all',branch=tool==='gh'?field('head')?.slice('acme:'.length):option('--source-branch');
  process.stdout.write(JSON.stringify(all.filter(pull=>pull.branch===branch&&(every||['open','draft'].includes(pull.state))).map(shape)));process.exit(0);
}
if(tool==='gh'){
  const action=args[1];
  // FAKE_GH_RENAMED={"acme/old":"acme/widgets"}: GitHub answers an old name with the repository it became; any other name is its own repository.
  if(args[0]==='api'&&process.env.FAKE_GH_RENAMED){
    const renamed=JSON.parse(process.env.FAKE_GH_RENAMED);
    args[1]=args[1].replace(/^repos\\/([^/]+\\/[^/]+)/,(_,name)=>'repos/'+(renamed[name.toLowerCase()]??name));
    const [,name]=/^repos\\/([^/]+\\/[^/]+)$/.exec(args[1])??[];
    if(name){process.stdout.write(JSON.stringify({full_name:name,visibility:process.env.FAKE_GH_VISIBILITY}));process.exit(0);}
  }
  if(action==='close'&&args[2]===process.env.FAKE_TRACKER_REJECT_CLOSE){process.stderr.write('HTTP 422: close rejected');process.exit(1);}
  if(action==='close'){writeFileSync(process.env.FAKE_TRACKER_LOG+'.closed',args[2]);show(args[2].split('/').at(-1),{state:'closed'});}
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
  else if(args[0]==='api'&&args[1]==='repos/acme/widgets/labels'){process.stderr.write('HTTP 422: Validation Failed: already_exists');process.exit(1);}
  else if(args[0]==='api'&&/\\/issues\\/\\d+\\/labels/.test(args[1])){
    const [,,,,id,,name]=args[1].split('/'),labels=shown()[id]?.labels??[];
    if(process.env.FAKE_GH_LABELS_REFUSED){process.stderr.write('HTTP 403: Must have triage rights');process.exit(1);}
    const added=args.find(arg=>arg.startsWith('labels[]='))?.slice('labels[]='.length),removed=name&&decodeURIComponent(name);
    if(removed&&!labels.includes(removed)){process.stderr.write('HTTP 404: Label does not exist');process.exit(1);}
    show(id,{labels:added?[...labels,added]:labels.filter(label=>label!==removed)});
    if(process.env.FAKE_TRACKER_LOSE_MARK_ACK){process.stderr.write('Tracker acknowledgement was lost');process.exit(1);}
    process.stdout.write(JSON.stringify(shown()[id].labels.map(name=>({name}))));
  }
  else if(args[0]==='api'&&/^repos\\/acme\\/widgets\\/issues\\/\\d+(\\/assignees)?$/.test(args[1])){
    const id=args[1].split('/')[4],name=args.find(arg=>arg.startsWith('assignees[]='))?.slice('assignees[]='.length);
    // GitHub ignores an account that may not be assigned; FAKE_GH_ASSIGN_RACE is a teammate assigned in the same moment.
    if(option('--method')==='POST'&&!process.env.FAKE_GH_ASSIGN_IGNORED)
      assign(id,[...new Set([...(assigned()[id]??[]),name,...(process.env.FAKE_GH_ASSIGN_RACE?[process.env.FAKE_GH_ASSIGN_RACE]:[])])]);
    if(option('--method')==='DELETE')assign(id,(assigned()[id]??[]).filter(other=>other!==name));
    process.stdout.write(JSON.stringify({id:1000+Number(id),number:Number(id),assignees:(assigned()[id]??[]).map(login=>({login})),
      state:shown()[id]?.state??'open',labels:(shown()[id]?.labels??[]).map(name=>({name}))}));
  }
  // FAKE_GH_SUB_ISSUES_FAIL: the repository or the account takes no sub-issues.
  else if(args[0]==='api'&&args[1].endsWith('/sub_issues')){
    if(process.env.FAKE_GH_SUB_ISSUES_FAIL){process.stderr.write('HTTP 422: '+process.env.FAKE_GH_SUB_ISSUES_FAIL);process.exit(1);}
    process.stdout.write('{}');
  }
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
      await new Promise(resolve=>process.stdout.write(Array.isArray(issues)?JSON.stringify(issues.slice((page-1)*size,page*size)):fixture,resolve));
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
    await output(process.stdout,JSON.stringify({url:args[2],number:41,title:'Existing',body,updatedAt,state:process.env.FAKE_TRACKER_STATE??shown()[args[2].split('/').at(-1)]?.state?.toUpperCase()??'OPEN',comments:[]}));
  }
  else process.stdout.write('ok\\n');
}else{
  // A work item has one assignee; \`@Me\` and \`--assigned-to me\` are the signed-in account.
  const assignee=id=>assigned()[id]?.length?{'System.AssignedTo':{displayName:assigned()[id][0],uniqueName:assigned()[id][0]+'@example.com'}}:{};
  if(args[2]==='update'&&args.includes('--assigned-to'))assign(option('--id'),[option('--assigned-to')==='me'?filingAccount:option('--assigned-to')]);
  const mine=args[1]==='query'&&/\\[System\\.Id\\] = (\\d+) AND \\[System\\.AssignedTo\\] = @Me/.exec(option('--wiql')??'');
  if(mine){process.stdout.write(assigned()[mine[1]]?.[0]===filingAccount?JSON.stringify([{id:Number(mine[1]),fields:{}}]):'None\\n');process.exit(0);}
  // #79: FAKE_AZ_ITEMS_FILE holds a shared Azure DevOps project ([{id,title,state,area,tags,parent,description}]).
  // Queries keep the WIQL scope (ids, area, tag, parent subtree), and an unscoped query returns the whole project.
  if(process.env.FAKE_AZ_ITEMS_FILE){
    const project=args.includes('--project')?option('--project'):'Shop',org=option('--org');
    const all=JSON.parse(readFileSync(process.env.FAKE_AZ_ITEMS_FILE,'utf8'));
    const shape=item=>({id:item.id,rev:1,url:org+'/_apis/wit/workItems/'+item.id,fields:{'System.Title':item.title,
      'System.TeamProject':item.project??project,'System.State':item.state??'Active','System.AreaPath':item.area??project,
      'System.Description':item.description,'System.Tags':item.tags,'System.WorkItemType':item.type??'Issue',
      ...(item.parent?{'System.Parent':item.parent}:{}),...assignee(item.id)}});
    const children=id=>all.filter(item=>item.parent===id).flatMap(item=>[{rel:'System.LinkTypes.Hierarchy-Forward',source:{id},target:{id:item.id}},...children(item.id)]);
    const literal=(text,pattern)=>{const match=pattern.exec(text);return match&&match[1].replaceAll("''","'");};
    if(args[0]==='devops'&&option('--resource')==='wiql'&&/\\[Source\\]/.test(patch.query)){
      const root=Number(/\\[Source\\]\\.\\[System\\.Id\\] = (\\d+)/.exec(patch.query)?.[1]);
      await new Promise(resolve=>process.stdout.write(JSON.stringify({queryType:'tree',workItemRelations:[{rel:null,source:null,target:{id:root}},...children(root)]}),resolve));
      process.exit(0);
    }
    // A flat WIQL query keeps its project, open states, type, area and tag conditions.
    if(args[0]==='devops'&&option('--resource')==='wiql'){
      const wiql=patch.query,inProject=literal(wiql,/\\[System\\.TeamProject\\] = '((?:[^']|'')*)'/);
      const finished=[.../\\[System\\.State\\] NOT IN \\(([^)]*)\\)/.exec(wiql)?.[1].matchAll(/'((?:[^']|'')*)'/g)??[]].map(match=>match[1].replaceAll("''","'"));
      const ids=/\\[System\\.Id\\] IN \\(([\\d, ]+)\\)/g,listed=[...wiql.matchAll(ids)].flatMap(match=>match[1].split(',').map(Number));
      const under=literal(wiql,/\\[System\\.AreaPath\\] UNDER '((?:[^']|'')*)'/),exact=literal(wiql,/\\[System\\.AreaPath\\] = '((?:[^']|'')*)'/);
      const tag=literal(wiql,/\\[System\\.Tags\\] CONTAINS '((?:[^']|'')*)'/),type=literal(wiql,/\\[System\\.WorkItemType\\] = '((?:[^']|'')*)'/);
      const rows=all.filter(item=>(item.project??project)===inProject&&!finished.includes(item.state??'Active')&&
        (!listed.length||listed.includes(item.id))&&(under===null||(item.area??project).startsWith(under))&&
        (exact===null||(item.area??project)===exact)&&(type===null||(item.type??'Issue')===type)&&
        (tag===null||(item.tags??'').split(';').map(value=>value.trim()).includes(tag)));
      await new Promise(resolve=>process.stdout.write(JSON.stringify({queryType:'flat',workItems:rows.map(item=>({id:item.id,url:org+'/_apis/wit/workItems/'+item.id}))}),resolve));
      process.exit(0);
    }
    if(args[0]==='devops'&&option('--resource')==='workItemsBatch'){
      if(patch.ids.length>200){process.stderr.write('VS403474: The maximum number of work items in a batch is 200.');process.exit(1);}
      await new Promise(resolve=>process.stdout.write(JSON.stringify({count:patch.ids.length,value:patch.ids.map(id=>all.find(item=>item.id===id)).map(item=>item?shape(item):null)}),resolve));
      process.exit(0);
    }
    if(args[0]==='boards'&&args[1]==='query'&&args.includes('--id')){
      const ids=JSON.parse(process.env.FAKE_AZ_SAVED_QUERY_IDS??'[]');
      await new Promise(resolve=>process.stdout.write(JSON.stringify(all.filter(item=>ids.includes(item.id)).map(item=>({id:item.id,fields:{}}))),resolve));
      process.exit(0);
    }
    if(args[0]==='boards'&&args[1]==='query'){
      const wiql=option('--wiql'),closed=literal(wiql,/\\[System\\.State\\] <> '((?:[^']|'')*)'/);
      const ids=/\\[System\\.Id\\] IN \\(([\\d, ]+)\\)/g,listed=[...wiql.matchAll(ids)].flatMap(match=>match[1].split(',').map(Number));
      const under=literal(wiql,/\\[System\\.AreaPath\\] UNDER '((?:[^']|'')*)'/),exact=literal(wiql,/\\[System\\.AreaPath\\] = '((?:[^']|'')*)'/);
      const tag=literal(wiql,/\\[System\\.Tags\\] CONTAINS '((?:[^']|'')*)'/);
      const scoped=listed.length||under!==null||exact!==null||tag!==null;
      const rows=all.filter(item=>(item.state??'Active')!==closed&&(!scoped||listed.includes(item.id)||
        under!==null&&(item.area??project).startsWith(under)||exact!==null&&(item.area??project)===exact||
        tag!==null&&(item.tags??'').split(';').map(value=>value.trim()).includes(tag)));
      await new Promise(resolve=>process.stdout.write(JSON.stringify(rows.map(shape)),resolve));
      process.exit(0);
    }
    if(args[0]==='boards'&&args[2]==='show'){
      const item=all.find(entry=>entry.id===Number(option('--id')));
      if(!item){process.stderr.write('TF401232: Work item '+option('--id')+' does not exist');process.exit(1);}
      await new Promise(resolve=>process.stdout.write(JSON.stringify(shape(item)),resolve));
      process.exit(0);
    }
    if(args[0]==='repos'&&args[1]==='pr'&&args[2]==='list'){
      await new Promise(resolve=>process.stdout.write(JSON.stringify(Object.keys(JSON.parse(process.env.FAKE_AZ_PR_ITEMS??'{}')).map(id=>({pullRequestId:Number(id)}))),resolve));
      process.exit(0);
    }
    if(args[0]==='repos'&&args[1]==='pr'&&args[2]==='work-item'){
      const linked=JSON.parse(process.env.FAKE_AZ_PR_ITEMS??'{}')[option('--id')]??[];
      await new Promise(resolve=>process.stdout.write(JSON.stringify(linked.map(id=>({id,url:org+'/_apis/wit/workItems/'+id}))),resolve));
      process.exit(0);
    }
  }
  // Commits' Development links (#933): FAKE_AZ_COMMIT_ITEMS maps a commit id to the work items whose ArtifactLink names it.
  if(args[0]==='devops'&&option('--resource')==='commits'){
    const linked=JSON.parse(process.env.FAKE_AZ_COMMIT_ITEMS??'{}'),query=parameters('--query-parameters');
    if(query['searchCriteria.itemVersion.versionType']!=='commit'||!/^[0-9a-f]{40,64}$/.test(query['searchCriteria.itemVersion.version']??'')){
      process.stderr.write('fake commits: itemVersion must be a commit id');process.exit(1);}
    // History back from the version, as Azure Repos walks it: the fake reads the repository it runs in.
    let history;
    try{history=execFileSync('git',['rev-list','-n',query['searchCriteria.$top']??'100',query['searchCriteria.itemVersion.version']],{encoding:'utf8'}).split(/\\s+/).filter(Boolean);}
    catch{process.stderr.write('TF401019: The Git commit does not exist or you are not authorized');process.exit(1);}
    const include=query['searchCriteria.includeWorkItems']==='true';
    await new Promise(resolve=>process.stdout.write(JSON.stringify({count:history.length,value:history.map(id=>({commitId:id,
      ...(include?{workItems:(linked[id]??[]).map(item=>({id:String(item),url:'https://dev.azure.com/acme/_apis/wit/workItems/'+item}))}:{})}))}),resolve));
    process.exit(0);
  }
  // Without a shared project the parent tree query (#79) finds only its root; it never reaches the work item writes below (#80).
  if(args[0]==='devops'&&option('--resource')==='wiql'){
    const root=Number(/\\[Source\\]\\.\\[System\\.Id\\] = (\\d+)/.exec(patch.query)?.[1]);
    await new Promise(resolve=>process.stdout.write(JSON.stringify(root?{queryType:'tree',workItemRelations:[{rel:null,source:null,target:{id:root}}]}:{queryType:'flat',workItems:[]}),resolve));
    process.exit(0);
  }
  if(args[0]==='devops'&&option('--resource')==='workItemsBatch'){
    const created=createdItems();
    await new Promise(resolve=>process.stdout.write(JSON.stringify({value:patch.ids.map(id=>created.find(item=>item.id===id)??null)}),resolve));
    process.exit(0);
  }
  if(args[0]==='devops'&&option('--resource')==='comments'){
    const id=args.find(arg=>arg.startsWith('workItemId=')).split('=')[1];
    await new Promise(resolve=>process.stdout.write(JSON.stringify({comments:(comments()[id]??[]).map(text=>({text}))}),resolve));
    process.exit(0);
  }
  const routeStart=args.indexOf('--route-parameters')+1;
  const routeEnd=routeStart&&args.findIndex((arg,index)=>index>=routeStart&&arg.startsWith('--'));
  const routes=Object.fromEntries(routeStart?args.slice(routeStart,routeEnd<0?undefined:routeEnd).map(arg=>[arg.split('=')[0],arg.slice(arg.indexOf('=')+1)]):[]);
  const invoked=args[0]!=='devops'?undefined:batched?'PATCH':option('--resource')==='workItems'?option('--http-method'):undefined;
  if(batchedId)routes.id=batchedId;
  // The batch call itself succeeds; the refusal is inside its answer.
  const refuse=(code,message)=>{
    if(!batched){process.stderr.write('ERROR: '+message);process.exit(1);}
    process.stdout.write(JSON.stringify({count:1,value:[{code,headers:{},body:JSON.stringify(code===400?{errorMessage:message}:{count:1,value:{Message:message}})}]}));process.exit(0);
  };
  const typeNames=(process.env.FAKE_AZ_TYPES??'Epic,Issue,Task').split(',');
  // Each process has its own states: Basic closes as Done, Agile and CMMI as Closed, Scrum as Done; Agile and Scrum also have Removed.
  const process_=process.env.FAKE_AZ_PROCESS??(typeNames.includes('User Story')?'Agile':typeNames.includes('Product Backlog Item')?'Scrum':
    typeNames.includes('Requirement')?'CMMI':'Basic');
  const statesOf=type=>({
    Basic:[['To Do','Proposed'],['Doing','InProgress'],['Done','Completed']],
    Agile:[['New','Proposed'],['Active','InProgress'],['Resolved','Resolved'],['Closed','Completed'],['Removed','Removed']],
    Scrum:type==='Task'?[['To Do','Proposed'],['In Progress','InProgress'],['Done','Completed'],['Removed','Removed']]:
      [['New','Proposed'],['Approved','Proposed'],['Committed','InProgress'],['Done','Completed'],['Removed','Removed']],
    CMMI:[['Proposed','Proposed'],['Active','InProgress'],['Resolved','Resolved'],['Closed','Completed']]}[process_]
    .map(([name,category])=>({name,color:'b2b2b2',category})));
  if(args[0]==='devops'&&option('--resource')==='workItemTypes'){
    process.stdout.write(JSON.stringify({count:typeNames.length,value:typeNames.map(name=>({name,isDisabled:false,
      // A type's form can lack the Acceptance Criteria field, which the API keeps all the same (#933).
      ...(process.env.FAKE_AZ_FORM_WITHOUT_ACCEPTANCE?{xmlForm:'<FORM/>'}:{}),
      ...(process.env.FAKE_AZ_TYPES_WITHOUT_STATES?{}:{states:statesOf(name)})}))}));
    process.exit(0);
  }
  if(args[0]==='devops'&&option('--resource')==='workItemTypeStates'){
    await new Promise(resolve=>process.stdout.write(JSON.stringify({count:1,value:statesOf(routes.type)}),resolve));
    process.exit(0);
  }
  const fieldsOf=ops=>Object.fromEntries((ops??[]).filter(op=>op.path?.startsWith('/fields/')).map(op=>[op.path.slice(8),op.value]));
  const sent=invoked?fieldsOf(patch):{};
  if(invoked==='POST'){
    if(!typeNames.includes(routes.type)){
      process.stderr.write('ERROR: VS402323: Work item type '+routes.type+' does not exist in project '+routes.project+' or you do not have permission to access it.');process.exit(1);
    }
    if(process.env.FAKE_AZ_DENY_CREATE){process.stderr.write('ERROR: TF401027: You need the Create work item permission to perform this action.');process.exit(1);}
    if(process.env.FAKE_AZ_MISSING_LINK&&patch.some(op=>op.path==='/relations/-'&&op.value.url.endsWith('/'+process.env.FAKE_AZ_MISSING_LINK))){
      process.stderr.write('ERROR: TF401232: Work item 99 does not exist, or you do not have permissions to read it.');process.exit(1);}
    if(args.some(arg=>arg.startsWith('validateOnly='))){process.stdout.write(JSON.stringify({id:0,fields:sent}));process.exit(0);}
  }
  if(invoked==='POST'||invoked==='PATCH'){
    if(sent['System.State']&&process.env.FAKE_AZ_STATE_FAIL)refuse(400,"The field 'State' contains the value 'Done' that is not in the list of supported values");
    if(sent['System.History']!==undefined)retainComment(invoked==='POST'?7+createdItems().length:routes.id,sent['System.History']);
  }
  if(invoked==='PATCH'){
    const now=shown()[routes.id]??{},{'System.State':state,'System.Tags':tags}=sent,rev=now.rev??1;
    if(patch[0]?.op==='test'&&(state!==undefined||tags!==undefined)&&patch[0].value!==rev)
      refuse(412,'VS403351: Test Operation for path /rev failed, value '+rev+' was not equal to test value '+patch[0].value+'.');
    // As the real organization does: "add" keeps the tags an item has, "replace" sets them all.
    if((state!==undefined||tags!==undefined)&&!process.env.FAKE_AZ_STATE_FAIL)show(routes.id,{rev:rev+1,...(state!==undefined?{state}:{}),
      ...(tags!==undefined?{tags:patch.find(op=>op.path==='/fields/System.Tags').op==='add'?[now.tags,tags].filter(Boolean).join('; '):tags}:{})});
    if(process.env.FAKE_TRACKER_LOSE_MARK_ACK){process.stderr.write('Tracker acknowledgement was lost');process.exit(1);}
    if(patch[0]?.op==='test'&&(state!==undefined||tags!==undefined)){
      process.stdout.write(JSON.stringify({count:1,value:[{code:200,headers:{},body:JSON.stringify({id:Number(routes.id)})}]}));process.exit(0);}
  }
  const id=invoked==='POST'?7+createdItems().length:invoked==='PATCH'?Number(routes.id):(args[2]==='create'?7+createdItems().length:(Number(option('--id'))||7));
  if(process.env.FAKE_AZ_STATE_FAIL&&args.includes('--state')){process.stderr.write("ERROR: The field 'State' contains the value 'Done' that is not in the list of supported values");process.exit(1);}
  if(args.includes('--discussion'))retainComment(id,option('--discussion'));
  const field='Microsoft.VSTS.Common.AcceptanceCriteria';
  const acceptanceFile=process.env.FAKE_TRACKER_LOG+'.acceptance',projectFile=process.env.FAKE_TRACKER_LOG+'.project';
  // Azure DevOps rewrites the HTML it is given: numeric entities become characters, and list tags get spaces around them.
  const stored=html=>html.replace(/&#(\\d+);/g,(_,code)=>String.fromCodePoint(Number(code))).replace(/<\\/li>/g,' </li>').replace(/ <\\/li><\\/ul>/g,' </li> </ul>');
  const value=sent[field]??args.find(arg=>arg.startsWith(field+'='))?.slice(field.length+1);
  if((args[2]==='create'||invoked==='POST')&&value&&process.env.FAKE_AZ_NO_ACCEPTANCE){
    process.stderr.write("TF401326: Invalid field status 'InvalidNotEmpty' for field 'Acceptance Criteria'.");process.exit(1);
  }
  if(args[2]==='create'||invoked==='POST'){
    writeFileSync(acceptanceFile,stored(value??''));
    writeFileSync(projectFile,invoked?routes.project:option('--project'));
  }
  const ownerEdit=process.env.FAKE_AZ_CONCURRENT_EDIT;
  if(ownerEdit&&(patch||args[2]==='update'&&value!==undefined))writeFileSync(acceptanceFile,ownerEdit);
  const rev=ownerEdit&&existsSync(acceptanceFile)&&readFileSync(acceptanceFile,'utf8')===ownerEdit?2:1;
  if((args[2]==='update'||invoked==='PATCH'&&patch?.[0]?.op!=='test')&&value!==undefined)writeFileSync(acceptanceFile,stored(value));
  if(patch&&(!invoked||patch[0]?.op==='test')){
    if(patch[0]?.op!=='test'||patch[0]?.path!=='/rev'||patch[0]?.value!==rev){
      refuse(412,'VS403351: Test Operation for path /rev failed, value '+rev+' was not equal to test value '+patch[0]?.value+'.');
    }
    if(patch[1]?.op!=='replace'||!['/fields/'+field,'/fields/System.Description'].includes(patch[1]?.path)){process.stderr.write('Invalid acceptance patch');process.exit(1);}
    if(patch[1].path==='/fields/'+field)writeFileSync(acceptanceFile,stored(patch[1].value));
    else writeFileSync(createdFile,JSON.stringify(createdItems().map(item=>item.id===id?{...item,fields:{...item.fields,'System.Description':stored(patch[1].value)}}:item)));
  }
  const acceptance=existsSync(acceptanceFile)?readFileSync(acceptanceFile,'utf8'):undefined;
  const organization=process.env.FAKE_AZ_ORGANIZATION??option('--org');
  let project=existsSync(projectFile)?readFileSync(projectFile,'utf8'):process.env.FAKE_AZ_PROJECT;
  if(process.env.FAKE_AZ_MOVE_ON_SHOW&&args[2]==='show'){
    const shows=readFileSync(process.env.FAKE_TRACKER_LOG,'utf8').trim().split('\\n')
      .filter(line=>{const call=JSON.parse(line);return call.tool==='az'&&call.args[2]==='show';}).length;
    if(shows>=Number(process.env.FAKE_AZ_MOVE_ON_SHOW))project='Other Project';
  }
  const seen=shown()[id]??{};
  const item={id,rev:seen.rev??rev,url:organization+'/_apis/wit/workItems/'+id,fields:{'System.Title':'Fake',
    'System.Description':invoked==='POST'?stored(sent['System.Description']):args[2]==='create'?option('--description'):
      createdItems().find(item=>item.id===id)?.fields?.['System.Description']??'<div>Body</div>',
    'System.TeamProject':project,'System.CreatedBy':{uniqueName:author},'System.State':seen.state??process.env.FAKE_AZ_STATE??'To Do','System.WorkItemType':seen.type??typeNames.find(name=>['Issue','User Story','Product Backlog Item','Requirement'].includes(name))??'Issue',...(seen.tags?{'System.Tags':seen.tags}:{}),[field]:acceptance,...assignee(id)}};
  if(args[2]==='create'||invoked==='POST')retainCreated(item);
  if(args[1]==='query'){
    const wiql=option('--wiql');
    if(/@project/i.test(wiql)){process.stderr.write('The inline WIQL query has no project macro context');process.exit(1);}
    const items=createdItems().reverse().filter(item=>item.fields['System.TeamProject']===option('--project')&&
      (!wiql.includes('[System.CreatedBy] = @Me')||item.fields['System.CreatedBy'].uniqueName===filingAccount));
    process.stdout.write(process.env.FAKE_AZ_QUERY_OUTPUT??(items.length?JSON.stringify(items):'None\\n'));
  }else process.stdout.write(JSON.stringify(batched?{count:1,value:[{code:200,headers:{},body:JSON.stringify(item)}]}:item));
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
    {tool:string;args:string[];stdin:string;patch?:{op:string;path:string;value:unknown}[];action?:string;fields?:Record<string,string>;id?:string}):[];
  /** What a ticket shows about its work, as the tracker has it now. */
  const shown=(tool:'gh'|'az',id:string)=>{
    const file=`${log}.${tool}.shown`;
    return (existsSync(file)?JSON.parse(readFileSync(file,'utf8'))[id]??{}:{}) as {state?:string;tags?:string;labels?:string[];rev?:number};
  };
  /** A person changes the ticket by hand. */
  const change=(tool:'gh'|'az',id:string,value:Record<string,unknown>)=>{
    const file=`${log}.${tool}.shown`,all=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{};
    writeFileSync(file,JSON.stringify({...all,[id]:{...all[id],...value}}));
  };
  /** The comments a ticket got, oldest first. */
  const comments=(tool:'gh'|'az',id:string)=>{
    const file=`${log}.${tool}.comments.added`;
    return (existsSync(file)?readFileSync(file,'utf8').split('\n').filter(Boolean):[]).map(line=>JSON.parse(line) as [string|number,string])
      .filter(([ticket])=>String(ticket)===id).map(([,text])=>text);
  };
  return {env,calls,shown,change,comments};
}

