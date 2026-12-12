interface CoverageTotal {[metric:string]:{pct:number}|undefined}
export class Compactor{merged:{result:unknown[]};files:number;fold(rawDirectory:string,options?:{final?:boolean}):void;write(outFile:string):void}
export function compact(rawDirectory:string,outFile:string):void;
export function ratchetFailures(total:CoverageTotal,baseline:Record<string,unknown>,allowed?:number):string[];
export function report(dataDirectory:string,options?:{ratchet?:boolean;reportsDirectory?:string;baselineFile?:string}):number;
