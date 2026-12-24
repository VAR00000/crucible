export function codeScanFindings(sarif:unknown):{rule:string;file:string;line:number;text:string}[];
export function codeScanOfRun(api:(method:'GET',path:string)=>unknown,ciRun:number):{failed:boolean;note?:string};
export function main(argv?:string[]):number;
