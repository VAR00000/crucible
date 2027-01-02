// One of the two processes of the commands-at-once tests: runs the commands it is sent, one JSON line each, and answers with one line.
import {createInterface} from 'node:readline';
import {runCommand,type Command} from './commands-at-once-commands.ts';

process.stdout.write('ready\n');
for await(const line of createInterface({input:process.stdin})){
  const {root,command,at}=JSON.parse(line) as {root:string;command:Command;at:number};
  // Both processes start at the same moment, not when their line happens to arrive.
  while(Date.now()<at);
  process.stdout.write(JSON.stringify(await runCommand(root,command))+'\n');
}
