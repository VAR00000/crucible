export interface TimelineBundle {from:number;to:number;threads:number;style:number;reach?:number}
export function timelineBundles(count:number):TimelineBundle[];
export function pipelineBundles(ys:number[]):TimelineBundle[];
export function timelineThread(bundle:TimelineBundle,index:number,ys:number[],x:number,time?:number):{start:number[];curves:number[][]};
