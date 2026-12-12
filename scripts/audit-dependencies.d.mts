interface AuditAdvisory {id:string;severity:string;title:string;url:string;packages:string[]}
type AuditResult = {report:unknown}|{outage:string}|{failure:string};
interface AuditRunOptions {cwd?:string;env?:NodeJS.ProcessEnv;retryDelayMs?:number;
  spawn?:(command:string,args:string[],options:{env:NodeJS.ProcessEnv})=>{stdout:string;stderr:string;status:number|null;error?:Error}}
export const auditAllowlistFile:string;
export function parseAuditAllowlist(content:string|undefined,today:string):{entries:{id:string;reason:string;expires:string}[];problems:string[]};
export function auditAdvisories(report:unknown):AuditAdvisory[];
export function evaluateAudit(input:{production:unknown;all:unknown;allowlist?:string;today:string}):
  {errors:string[];warnings:string[];accepted:string[]};
export function runNpmAudit(args:string[],options?:AuditRunOptions):AuditResult;
export function auditWithRetry(args:string[],options?:AuditRunOptions):AuditResult;
export function main(argv?:string[],options?:{cwd?:string;today?:string;
  run?:(args:string[],options:{cwd:string})=>Partial<{report:unknown;outage:string;failure:string}>}):number;
