import {readFileSync} from 'node:fs';
import {globalConfigFile} from '../platform/state-home.ts';

/** What the dashboard's Usage report shows and flags. It never changes what budgets count or keep. */
export interface UsageReportSettings {
 /** Days of recorded usage the report reads; zero reads all of it. */
 historyDays:number;
 /** Days before a delivery whose tickets of the same project and size it is compared with. */
 comparisonDays:number;
 /** Earlier deliveries a comparison needs. */
 minimumSamples:number;
 /** A delivery is flagged when it used more than this many times the median. */
 outlierMultiple:number;
 /** A ticket is flagged when Verifiers used more than this share of its tokens. */
 verificationShare:number;
}
const DEFAULT_USAGE_REPORT:UsageReportSettings={historyDays:0,comparisonDays:60,minimumSamples:8,outlierMultiple:2,verificationShare:0.55};
const KEYS=Object.keys(DEFAULT_USAGE_REPORT) as (keyof UsageReportSettings)[];
const rules:Record<keyof UsageReportSettings,{accepts:(value:number)=>boolean;is:string}>={
 historyDays:{accepts:value=>Number.isInteger(value)&&value>=0,is:'zero or a positive whole number of days'},
 comparisonDays:{accepts:value=>Number.isInteger(value)&&value>0,is:'a positive whole number of days'},
 minimumSamples:{accepts:value=>Number.isInteger(value)&&value>0,is:'a positive whole number'},
 outlierMultiple:{accepts:value=>value>1,is:'a number above 1'},
 verificationShare:{accepts:value=>value>0&&value<1,is:'a number between 0 and 1'},
};

export function parseUsageReport(value:unknown):Partial<UsageReportSettings>{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('usageReport must be a JSON object');
 const result:Partial<UsageReportSettings>={};
 for(const [key,setting] of Object.entries(value)){
  const name=KEYS.find(known=>known===key);
  if(!name)throw Error(`usageReport.${key} is not a setting (${KEYS.join(', ')})`);
  if(typeof setting!=='number'||!Number.isFinite(setting)||!rules[name].accepts(setting))throw Error(`usageReport.${name} must be ${rules[name].is}`);
  result[name]=setting;
 }
 return result;
}

/** The settings in force: the defaults, then the global config.json `usageReport`. An unreadable file keeps the defaults. */
export function resolveUsageReport(localAppData:string|undefined=process.env.LOCALAPPDATA):UsageReportSettings{
 let configured:Partial<UsageReportSettings>={};
 try{
  if(localAppData)configured=parseUsageReport(JSON.parse(readFileSync(globalConfigFile(localAppData),'utf8')).usageReport??{});
 }catch{/* Missing or invalid configuration leaves the defaults; doctor and config report the file. */}
 return {...DEFAULT_USAGE_REPORT,...configured};
}

/** The first day the report reads, or '' for all of it. */
export function usageHistoryStart(settings:Pick<UsageReportSettings,'historyDays'>,now=Date.now()):string{
 return settings.historyDays?new Date(now-(settings.historyDays-1)*86_400_000).toISOString().slice(0,10):'';
}
