// Rewrites the generated command table in the superagent authority reference from src/superagent/superagent-authority.ts (public #84).
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {authorityTable,authorityTableEnd,authorityTableStart} from '../src/superagent/superagent-authority.ts';

const file=fileURLToPath(new URL('../skills/superagent/crucible-superagent/references/authority.md',import.meta.url));
const text=readFileSync(file,'utf8'),start=text.indexOf(authorityTableStart),end=text.indexOf(authorityTableEnd);
if(start<0||end<start)throw Error(`${file} needs the authority table markers.`);
writeFileSync(file,text.slice(0,start+authorityTableStart.length)+'\n'+authorityTable()+'\n'+text.slice(end));
