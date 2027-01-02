import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import type {Project} from '../src/project/project.ts';
import {readPullRequests} from '../src/work/pull-requests.ts';
import {closeMergedTickets,openTickets,settleTicket} from '../src/work/tickets.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

// Two people, each with their own copy and their own Crucible, share one repository. Whatever way their work takes there, one rule holds after
// every step: a delivered ticket is closed exactly when the shared main holds all of its work. What main holds is read from its files, never
// from commits, so this does not repeat how Crucible decides it. A new way to share work belongs in `ways`.

const minute=60_000;
const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.com','-c','commit.gpgsign=false','-c','protocol.file.allow=always','-c','core.autocrlf=false',...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();

type Git=(...args:string[])=>string;
/** Each brings the last ticket, two commits on top of `start`, to the shared main. It may look in between, when only a part is there. */
const ways:Record<string,(git:Git,start:string,look:()=>Promise<void>)=>void|Promise<void>>={
  'a push':git=>{git('pull','-q','--no-rebase','--no-edit');git('push','-q','origin','main');},
  'a push of the first commit, and later of the rest':async(git,_start,look)=>{git('pull','-q','--rebase');git('push','-q','origin','HEAD~1:main');git('fetch','-q');await look();git('push','-q','origin','main');},
  'the last commit alone, and later the first':async(git,start,look)=>{
    const [first,last]=git('rev-list','--reverse',start+'..HEAD').split('\n') as [string,string];
    git('fetch','-q');git('switch','-q','-C','part','origin/main');git('cherry-pick',last);git('push','-q','origin','part:main');git('fetch','-q');await look();
    git('cherry-pick',first);git('push','-q','origin','part:main');git('switch','-q','-C','main');
  },
  'a rebase':git=>{git('pull','-q','--rebase');git('push','-q','origin','main');},
  'a squash':git=>{git('fetch','-q');git('switch','-q','-C','squashed','origin/main');git('merge','-q','--squash','main');git('commit','-q','-m','All at once');git('push','-q','origin','squashed:main');git('switch','-q','-C','main');},
};

for(const {host,tracker} of [{host:'GitHub',tracker:{type:'github',repo:'acme/widgets'}},{host:'Azure DevOps',tracker:{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'}}] as const)
  test(`for two people with their own copies, a ticket is closed exactly when the shared main holds all of its work (${host})`,async t=>{
    const root=mkdtempSync(join(tmpdir(),'hf-two-people-')),shared=join(root,'shared.git');
    const stores:FactoryStore[]=[];
    t.after(()=>{for(const store of stores)store.close();rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
    execFileSync('git',['init','-q','--bare','-b','main',shared]);
    const names=Object.keys(ways);
    const person=async(name:string)=>{
      const home=join(root,name),repo=join(home,'repo');mkdirSync(home);
      git(home,'clone','-q',shared,'repo');
      const run:Git=(...args)=>git(repo,...args);
      for(const [key,value] of [['user.name',name],['user.email',name+'@example.com'],['commit.gpgsign','false'],['core.autocrlf','false']] as const)run('config',key,value);
      if(!existsSync(join(repo,'ARCHITECTURE.md'))){run('switch','-q','-C','main');writeFileSync(join(repo,'ARCHITECTURE.md'),'# Rules\n');run('add','.');run('commit','-q','-m','Start');run('push','-q','-u','origin','main');}
      const env:NodeJS.ProcessEnv={...fakeTrackerTools(home).env,...(tracker.type==='github'?{}:{FAKE_AZ_PROJECT:'Shop',FAKE_AZ_TYPES:'Epic,Task,User Story',FAKE_AZ_STATE:'New'})};
      const store=new FactoryStore(join(home,'factory.sqlite'));stores.push(store);
      const project:Project={id:name,repo,target:'main',checks:[],tracker};store.registerProject(project);
      const draft=store.createIntake(name,'Work of '+name),acceptance=names.map((_way,index)=>'part '+index);
      const {id}=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,brief:{outcome:'Work of '+name,acceptance,dependencies:[]},
        plan:acceptance.map((line,index)=>({key:'t'+index,outcome:line,acceptance:[line],covers:[index],dependencies:[]}))});
      await openTickets(store,id,{env});
      const waits=new Map(),made=new Map<string,string[]>();let now=Date.now();
      return {
        /** Two commits, and every second ticket changes a rule of the project in its first one. */
        async deliver(index:number){
          const start=run('rev-parse','HEAD'),key='t'+index,files=[`${name}-${index}-a.txt`,`${name}-${index}-b.txt`];
          for(const [at,file] of [...files].entries()){
            writeFileSync(join(repo,file),file+'\n');
            if(!at&&index%2){const rule=`${name}-${index}-rule.md`;writeFileSync(join(repo,rule),'An approved rule\n');files.push(rule);}
            run('add','.');run('commit','-q','-m',file);
          }
          made.set(key,files);
          const deliveredCommits=run('rev-list','--reverse',start+'..HEAD').split('\n');
          await settleTicket(store,id,key,{outcome:'Delivered',commit:deliveredCommits.at(-1)!,deliveredCommits},{env,capturedProject:project});
          return start;
        },
        run,
        async look(step:string){
          run('fetch','-q');now+=3*minute;
          await readPullRequests(store,{waits,env,now});await closeMergedTickets(store,{env,now});
          const there=new Set(run('ls-tree','-r','--name-only','origin/main').split('\n'));
          for(const [key,files] of made)assert.equal(store.tickets(id).find(ticket=>ticket.outcome===key)?.settlement?.closed,files.every(file=>there.has(file)),`${step}: ${name}'s ticket ${key}`);
        },
      };
    };
    const people=[await person('anna'),await person('ben')];
    for(const [index,way] of names.entries()){
      // Both deliver before either shares, so the second always meets work of the first.
      const starts:string[]=[];
      for(const one of people){starts.push(await one.deliver(index));await one.look('before '+way);}
      for(const [at,one] of people.entries()){
        await ways[way]!(one.run,starts[at]!,()=>one.look('during '+way));
        for(const other of people)await other.look('after '+way);
      }
    }
  });
