import {lstatSync} from 'node:fs';
import {dashboardCredentials,dashboardNotificationsFile} from './dashboard-auth.ts';
import {emptyDispatch,escalationId,NotificationInputError,OwnerNotifications,type DispatchSummary} from './owner-notifications.ts';
import {WatchQueue} from './watch-queue.ts';

function format(result:DispatchSummary,test:boolean){
  if(!result.subscribed)return 'No subscribed devices. Enable Notifications in the signed-in dashboard.';
  return [`The push service accepted ${result.sent} of ${result.subscribed} notifications.`,
    result.failed?`${result.failed} failed. See crucible doctor.`:'',
    result.queued?`${result.queued} queued for delivery.`:'',
    result.skipped?`${result.skipped} skipped ${test?'by the test cooldown':'because the event was already handled or muted'}.`:'',
    result.dropped?`${result.dropped} expired wakes dropped.`:'',
  ].filter(Boolean).join(' ');
}

export async function notifyCommand(state:string,event:string|undefined,json:boolean){
  let store:OwnerNotifications|undefined;
  let queue:WatchQueue|undefined;
  try{
    if(event!==undefined)escalationId(event);
    const directory=dashboardCredentials(state);
    let result=emptyDispatch();
    if(lstatSync(dashboardNotificationsFile(directory),{throwIfNoEntry:false})){
      store=new OwnerNotifications(directory);
      if(event===undefined)result=await store.test();
      else{
        queue=new WatchQueue(state,{busyMs:750});
        result=await store.escalate(event,queue);
      }
    }
    console.log(json?JSON.stringify(result):format(result,event===undefined));
    return result.failed?1:0;
  }catch(error){
    const message=error instanceof NotificationInputError?error.message:'Notification delivery is unavailable. Check Owner notifications in crucible doctor.';
    if(json)console.log(JSON.stringify({status:'error',message}));
    else console.error(message);
    return 1;
  }finally{queue?.close();store?.close();}
}
