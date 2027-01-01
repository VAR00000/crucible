import {maskCredentials} from '../checks/ci-log.ts';
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {dashboardCredentials,dashboardNotificationsFile} from '../platform/dashboard-auth.ts';
import {emptyDispatch,escalationId,NotificationInputError,OwnerNotifications,type DispatchSummary} from './owner-notifications.ts';
import {WatchQueue} from './watch-queue.ts';

type NotifySummary=DispatchSummary&{undelivered?:number};

function format(result:NotifySummary,test:boolean){
  if(!result.subscribed)return 'No subscribed devices. Enable Notifications in the signed-in dashboard.';
  return [`The push service accepted ${result.sent} of ${result.subscribed} notifications.`,
    result.failed?`${result.failed} failed. See crucible doctor.`:'',
    result.undelivered?`${result.undelivered} undelivered.`:result.queued?`${result.queued} queued for delivery.`:'',
    result.skipped?`${result.skipped} skipped ${test?'by the test cooldown':'because the event was already handled or muted'}.`:'',
    result.dropped?`${result.dropped} expired wakes dropped.`:'',
  ].filter(Boolean).join(' ');
}

export async function dispatchOwnerNotification(state:string,event:string|undefined):Promise<NotifySummary>{
  let store:OwnerNotifications|undefined;
  let queue:WatchQueue|undefined;
  try{
    if(event!==undefined)escalationId(event);
    const directory=dashboardCredentials(state);
    if(event!==undefined&&lstatSync(join(state,'watcher','queue.sqlite'),{throwIfNoEntry:false})){
      queue=new WatchQueue(state,{busyMs:750,autoOwnerWake:false});
      queue.requestOwnerWake(event,Date.now());
    }
    let result:NotifySummary=emptyDispatch();
    if(lstatSync(dashboardNotificationsFile(directory),{throwIfNoEntry:false})){
      store=new OwnerNotifications(directory);
      if(event===undefined)result=await store.test();
      else{
        queue??=new WatchQueue(state,{busyMs:750,autoOwnerWake:false});
        if(queue.detectorRunning())result=await store.deliverOwnerWake(event,queue);
        else{
          result=await store.deliverOfflineOwnerWakes(queue,event);
          if(result.failed||result.queued)result.undelivered=result.failed+result.queued;
        }
      }
    }
    return result;
  }finally{queue?.close();store?.close();}
}

export async function deliverRecordedOwnerWakes(state:string){
  const directory=dashboardCredentials(state);
  if(!lstatSync(dashboardNotificationsFile(directory),{throwIfNoEntry:false})||
    !lstatSync(join(state,'watcher','queue.sqlite'),{throwIfNoEntry:false}))return 0;
  const queue=new WatchQueue(state,{busyMs:750,autoOwnerWake:false});
  try{
    if(queue.detectorRunning())return 0;
    const store=new OwnerNotifications(directory);
    try {
      const {failed,queued}=await store.deliverOfflineOwnerWakes(queue);
      return failed+queued;
    }
    finally {store.close();}
  }finally{queue.close();}
}

export async function notifyCommand(state:string,event:string|undefined,json:boolean,showQueued=false,fromSuperagent=false){
  try{
    const result=await dispatchOwnerNotification(state,event);
    // The owner has no device, so a superagent's own chat is the only place the escalation can reach them (public #59).
    const warning=fromSuperagent&&!result.subscribed?'The owner has no subscribed device. The escalation reaches them only as a plain message in your connected chat: tell the owner there now.':undefined;
    if(showQueued&&!result.sent&&!result.failed&&!result.undelivered)
      console.log(json?JSON.stringify({event,status:'queued',...warning?{warning}:{}}):'Escalation queued for the owner.'+(warning?'\nWarning: '+warning:''));
    else console.log(json?JSON.stringify({...result,...warning?{warning}:{}}):format(result,event===undefined)+(warning?'\nWarning: '+warning:''));
    return result.failed||result.undelivered?1:0;
  }catch(error){
    const message=error instanceof NotificationInputError?error.message:'Notification delivery is unavailable. Check Owner notifications in crucible doctor.';
    if(json)console.log(JSON.stringify({status:'error',message}));
    else console.error(maskCredentials(message,process.env));
    return 1;
  }
}
