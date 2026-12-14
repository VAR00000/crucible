import {dirname,join} from 'node:path';

/** npm's CLI script as installed with this Node: beside node.exe on Windows, under ../lib on Linux. */
export function bundledNpmCli(execPath=process.execPath):string {
  const prefix=process.platform==='win32'?dirname(execPath):join(dirname(execPath),'..','lib');
  return join(prefix,'node_modules','npm','bin','npm-cli.js');
}
