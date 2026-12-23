#!/usr/bin/env node
import {existsSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';

/*
 * GitHub's issues for the team day (team.mjs): the `gh` calls Crucible makes, answered from one JSON file that several people share.
 *
 *   node github.mjs <store.json> <person> <gh arguments...>
 *
 * Everything a person's Crucible needs is on the command line: Crucible reads issues with almost no environment variables. A call this
 * stand-in does not know fails and is kept in `unknown`, so the run can report it instead of guessing.
 */
const [storeFile,person,...args]=process.argv.slice(2);
const people=['ana','ben','cleo'];
const fail=text=>{process.stderr.write(text+'\n');process.exit(1);};
const option=(...names)=>{const at=args.findIndex(arg=>names.includes(arg));return at<0?undefined:args[at+1];};
const field=name=>{for(let at=0;at<args.length-1;at++)if(['-f','-F','--raw-field','--field'].includes(args[at])&&args[at+1].startsWith(name+'='))return args[at+1].slice(name.length+1);};
const input=()=>option('--body-file','-F')==='-'?readFileSync(0,'utf8'):option('--body','-b')??'';
const print=value=>process.stdout.write((typeof value==='string'?value:JSON.stringify(value))+'\n');

/** One change at a time: a folder is the lock, as several people's Crucibles call at once. */
const locked=act=>{
  const lock=storeFile+'.lock';
  for(let tries=0;;tries++){
    try{mkdirSync(lock);break;}catch(error){if(error.code!=='EEXIST'||tries>400)throw error;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);}
  }
  try{
    const store=existsSync(storeFile)?JSON.parse(readFileSync(storeFile,'utf8')):{repo:'example/shop',issues:[],unknown:[],calls:[]};
    const result=act(store);
    writeFileSync(storeFile+'.new',JSON.stringify(store,null,2));renameSync(storeFile+'.new',storeFile);
    return result;
  }finally{rmSync(lock,{recursive:true,force:true});}
};
const missing=()=>{throw Error('GraphQL: Could not resolve to an issue or pull request');};
const now=()=>new Date().toISOString().replace(/\.\d+Z$/,'Z');
const address=(store,issue)=>`https://github.com/${store.repo}/issues/${issue.number}`;
const wanted=(store,text)=>store.issues.find(issue=>issue.number===Number(/(\d+)\/?$/.exec(text??'')?.[1]))??missing();
const asRest=(store,issue)=>({number:issue.number,title:issue.title,body:issue.body,state:issue.state.toLowerCase(),html_url:address(store,issue),
  user:{id:people.indexOf(issue.author)+1,login:issue.author},labels:[],assignees:(issue.assignees??[]).map(login=>({login})),created_at:issue.createdAt,updated_at:issue.updatedAt,comments:issue.comments.length});
const page=rows=>{const size=Number(field('per_page')??30),at=Number(field('page')??1);return rows.slice((at-1)*size,at*size);};

mkdirSync(dirname(storeFile),{recursive:true});
if(args[0]==='--version'){print('gh version 2.83.0 (stand-in)');process.exit(0);}
if(args[0]==='auth'){print('github.com\n  Logged in to github.com account '+person);process.exit(0);}
process.on('uncaughtException',error=>fail(error.message));
const body=args[0]==='issue'&&['create','comment','edit'].includes(args[1])?input():undefined;
print(locked(store=>{
  store.calls.push([now(),person,args.slice(0,3).join(' ')].join(' '));
  if(args[0]==='issue'&&args[1]==='create'){
    const issue={number:store.issues.length+1,title:option('--title','-t'),body,state:'OPEN',author:person,createdAt:now(),updatedAt:now(),comments:[],log:[]};
    store.issues.push(issue);
    return address(store,issue);
  }
  if(args[0]==='issue'&&args[1]==='view'){
    const issue=wanted(store,args[2]);
    const all={url:address(store,issue),number:issue.number,title:issue.title,body:issue.body,state:issue.state,updatedAt:issue.updatedAt,
      comments:issue.comments.map((comment,at)=>({id:`c${issue.number}-${at}`,author:{login:comment.author},body:comment.body,createdAt:comment.at}))};
    return Object.fromEntries((option('--json')??Object.keys(all).join(',')).split(',').map(name=>[name,all[name]]));
  }
  if(args[0]==='issue'&&['comment','edit','close','reopen'].includes(args[1])){
    const issue=wanted(store,args[2]);
    issue.log.push(`${now()} ${person} ${args[1]}${args[1]==='close'&&issue.state==='CLOSED'?' (it was closed already)':''}`);
    if(args[1]==='comment')issue.comments.push({author:person,body,at:now()});
    if(args[1]==='edit'&&body!==undefined)issue.body=body;
    if(args[1]==='close')issue.state='CLOSED';
    if(args[1]==='reopen')issue.state='OPEN';
    issue.updatedAt=now();
    return address(store,issue);
  }
  if(args[0]==='api'){
    const path=args[1].replace(/^\//,'');
    if(path==='user')return {id:people.indexOf(person)+1,login:person};
    if(path===`repos/${store.repo}`)return {full_name:store.repo,visibility:'private',private:true,default_branch:'main'};
    if(path===`repos/${store.repo}/issues`){
      const state=field('state')??'open',since=field('since');
      const rows=store.issues.filter(issue=>(state==='all'||issue.state.toLowerCase()===state)&&(!since||issue.updatedAt>=since.replace(/\.\d+Z$/,'Z')));
      if((field('direction')??'desc')==='desc')rows.reverse();
      return page(rows.map(issue=>asRest(store,issue)));
    }
    const single=new RegExp(`^repos/${store.repo}/issues/(\\d+)(/assignees)?$`).exec(path);
    if(single){
      const issue=wanted(store,single[1]),method=option('--method','-X')??'GET',login=field('assignees[]');
      issue.assignees??=[];
      if(single[2]&&method==='POST'&&!issue.assignees.includes(login))issue.assignees.push(login);
      if(single[2]&&method==='DELETE')issue.assignees=issue.assignees.filter(name=>name!==login);
      if(single[2])issue.log.push(`${now()} ${person} ${method==='POST'?'assigns':'unassigns'} ${login}`);
      return asRest(store,issue);
    }
    const comments=new RegExp(`^repos/${store.repo}/issues/(\\d+)/comments$`).exec(path);
    if(comments)return page(wanted(store,comments[1]).comments.map((comment,at)=>({id:at+1,body:comment.body,created_at:comment.at,user:{login:comment.author}})));
  }
  store.unknown.push(args.join(' ').slice(0,300));
  return undefined;
})??fail(`gh stand-in: unknown call: ${args.slice(0,4).join(' ')}`));
