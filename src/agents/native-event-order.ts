import type {NativeEventOrder} from '../store.ts';

export function nextEvent(previous:NativeEventOrder|undefined,event:NativeEventOrder):NativeEventOrder|undefined{
  if(event.id&&(event.id===previous?.id||previous?.sameTick?.includes(event.id)))return;
  if(previous?.timestamp&&event.timestamp&&Date.parse(event.timestamp)<Date.parse(previous.timestamp))return;
  return {...event,sameTick:[...new Set([
    ...(event.timestamp===previous?.timestamp?[...(previous?.sameTick??[]),...(previous?.id?[previous.id]:[])]:[]),
    ...(event.id?[event.id]:[])])]};
}

