import {ECDH} from 'node:crypto';
import * as webPush from 'web-push';

export type PushSubscription={endpoint:string;keys:{auth:string;p256dh:string}};
export type VapidKeys={publicKey:string;privateKey:string};
/** `url` is a dashboard path: `/`, or `/#detail=<goal>` for the goal the push is about. */
export type PushMessage={title?:string;body:string;url:string};
/** `about` lists the queued events (hashed IDs) a push covers; only tests read it. */
export type PushSender=(subscription:PushSubscription,message:PushMessage,authorization:string,about?:{events:string[]})=>Promise<number>;
export const generateVapidKeys=():VapidKeys=>webPush.generateVAPIDKeys();
export const vapidAuthorization=(audience:string,{publicKey,privateKey}:VapidKeys)=>
  webPush.getVapidHeaders(audience,'https://github.com/VAR00000/crucible',publicKey,privateKey,'aes128gcm').Authorization;

function pushEndpoint(value:unknown){
  if(typeof value!=='string'||value.length>4096)return;
  const url=URL.parse(value);
  if(!url||url.protocol!=='https:'||url.port||url.username||url.password||url.hash)return;
  const host=url.hostname;
  if((host==='fcm.googleapis.com'&&url.pathname.startsWith('/fcm/send/'))||
    (host==='updates.push.services.mozilla.com'&&url.pathname.startsWith('/wpush/'))||
    host.endsWith('.push.apple.com')||host.endsWith('.notify.windows.com')||host.endsWith('.wns.windows.com'))return url.href;
}

function base64Key(value:unknown,size:number){
  if(typeof value!=='string'||value.length!==Math.ceil(size*8/6)||!/^[\w-]+$/.test(value))return;
  const key=Buffer.from(value,'base64url');
  return key.length===size&&key.toString('base64url')===value?key:undefined;
}

export function parsePushSubscription(value:unknown):PushSubscription|undefined{
  const data=value as {endpoint?:unknown;keys?:{auth?:unknown;p256dh?:unknown}}|undefined;
  const endpoint=pushEndpoint(data?.endpoint),auth=base64Key(data?.keys?.auth,16),point=base64Key(data?.keys?.p256dh,65);
  if(!endpoint||!auth||!point||point[0]!==4)return;
  try{ECDH.convertKey(point,'prime256v1');}catch{return;}
  return {endpoint,keys:{auth:auth.toString('base64url'),p256dh:point.toString('base64url')}};
}

export const sendWebPush:PushSender=async(subscription,message,authorization)=>{
  if(!pushEndpoint(subscription.endpoint))throw Error('Unsupported browser push endpoint.');
  const request=webPush.generateRequestDetails(subscription,JSON.stringify(message),{
    TTL:3600,contentEncoding:'aes128gcm',headers:{Authorization:authorization},
  });
  const response=await fetch(request.endpoint,{method:'POST',headers:request.headers,body:new Uint8Array(request.body),
    redirect:'error',signal:AbortSignal.timeout(10_000)});
  void response.body?.cancel().catch(()=>{});
  return response.status;
};
