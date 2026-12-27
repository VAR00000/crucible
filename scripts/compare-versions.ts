// The Versions table of the Usage report for saved analyses, such as those of two test runs:
//   node scripts/compare-versions.ts 1.5.4=old/crucible-usage-analysis.json new/crucible-usage-analysis.json
// `<version>=` names the version of a file whose deliveries have none, which is so before 1.5.5. Prints Markdown. Exits 3 when the newest version is clearly slower.
import {readFileSync} from 'node:fs';
import {releaseVersion} from '../src/contracts/release-version.ts';
import {effortOf,usageVersions,versionSignal,type VersionedDelivery} from '../src/dashboard/dashboard-usage-versions.ts';

type Place={project:string;goal:string;ticket?:string};
interface Analysis {deliveries?:(VersionedDelivery&Place)[];records?:(Place&{role:string;effort?:string})[]}
const place=({project,goal,ticket}:Place)=>JSON.stringify([project,goal,ticket]);

const files=process.argv.slice(2);
if(!files.length){console.error('Usage: node scripts/compare-versions.ts [<version>=]<analysis.json> ...');process.exit(2);}
const delivered=files.flatMap(argument=>{
  const at=argument.indexOf('='),given=at>0?releaseVersion(argument.slice(0,at))?.core:undefined,file=given?argument.slice(at+1):argument;
  const {deliveries,records=[]}=JSON.parse(readFileSync(file,'utf8')) as Analysis;
  if(!Array.isArray(deliveries))throw Error(file+' is no usage analysis: export it with Full analysis (JSON)');
  // An analysis from before 1.5.5 has no commands or demand, which stay unknown, and the effort only in the records of the runs.
  const runs=Map.groupBy(records,place);
  return deliveries.map((ticket):VersionedDelivery=>({...ticket,effort:ticket.effort??effortOf(runs.get(place(ticket))??[]),commands:ticket.commands??null,demand:ticket.demand??null,
    version:ticket.version&&ticket.version!=='Unknown'?ticket.version:given??'Unknown'}));
});
const result=usageVersions(delivered,8),signal=versionSignal(result);
const minutes=(value:number|null)=>value==null?'unknown':value.toFixed(1)+' min',whole=(value:number|null)=>value==null?'unknown':Math.round(value).toLocaleString('en-US');
const against=({change}:typeof result.rows[number])=>{
  if(!change)return 'nothing earlier';
  const ratio=(value:number|null)=>value==null?'unknown':value.toFixed(2)+'×';
  return (change.enough?(change.clear??'no clear change')+': time '+ratio(change.time)+', tokens '+ratio(change.tokens)+', acceptance '+ratio(change.demand):'too few to tell')+
    ' against '+change.version+' ('+change.count+' against '+change.earlier+' tickets)';
};
console.log('| Version | Delivered | Working time | Slowest tenth | Commands | Thinking | Tokens | Repairs | First pass | Acceptance | Like for like |\n|'+' --- |'.repeat(11));
for(const row of result.rows)console.log('| '+[row.version,row.count,minutes(row.time),minutes(row.slowest),minutes(row.commands),minutes(row.thinking),whole(row.tokens),row.repairs.toFixed(2),
  row.first==null?'unknown':Math.round(100*row.first)+'%',whole(row.demand),against(row)].join(' | ')+' |');
if(result.mixed||result.unknown)console.log('\nLeft out: '+result.mixed+' that an update came in between, '+result.unknown+' without a known version.');
if(signal)console.log('\n**'+signal.title+'.** '+signal.evidence);
if(result.rows[0]?.change?.clear==='slower')process.exitCode=3;
