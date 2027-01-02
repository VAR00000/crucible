import {join} from 'node:path';
import {removeProject} from '../src/install/project-removal.ts';
import {syncSetupRecord,writeSetupSettings} from '../src/install/setup-settings.ts';
import {setArchived} from '../src/project/dashboard-archive.ts';
import {GitDelivery} from '../src/project/git.ts';
import {FactoryStore} from '../src/store.ts';
import {noteGoalPause} from '../src/work/factory-pause.ts';

/** Commands that change what Crucible or the owner keeps, each as its name on the command line, and `args` as that command takes them. */
export type Command={name:'setup';command:string;args?:string[];options?:Record<string,string>;check?:string[]}
  |{name:'sync'}|{name:'remove'}|{name:'goal';text:string}|{name:'publish';candidate:string;base:string}
  |{name:'archive'|'unarchive';project:string}|{name:'pause'|'resume';goal:string};

export async function runCommand(root:string,command:Command):Promise<'done'|{refused:string}>{
  const state=join(root,'state'),repo=join(root,'repo');
  try{
    switch(command.name){
      case 'setup':await writeSetupSettings(state,'sample',command.command,command.args??[],new Map(Object.entries(command.options??{})),command.check);break;
      case 'sync':await syncSetupRecord(state,'sample');break;
      case 'publish':await new GitDelivery().publish({repo,target:'main'},command.candidate,command.base);break;
      case 'archive':setArchived(state,command.project,true);break;
      case 'unarchive':setArchived(state,command.project,false);break;
      case 'resume':noteGoalPause(state,command.goal,undefined);break;
      case 'pause':noteGoalPause(state,command.goal,'owner',new Date(0));break;
      default:{
        const store=new FactoryStore(join(state,'factory.sqlite'));
        try{
          if(command.name==='goal')store.createIntake('sample',command.text);
          else await removeProject(state,store,'sample',{finished:async()=>true});
        }finally{store.close();}
      }
    }
    return 'done';
  }catch(error){return {refused:(error as Error).message};}
}
