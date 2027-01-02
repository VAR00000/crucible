import {createHash} from 'node:crypto';

// Crucible's own wrappers and the Node that runs them move with every installation, so only their names count.
const installed=/[^"]*[\\/]((?:affected-check|environment-check|app-evidence|lean-check)-cli)\.[jt]s(?=\\*")/g;
const node=/[^"]*[\\/]node(?:\.exe)?(?=\\*")/gi;

/** What a check's command is, short enough to keep with each run: two runs with the same one ran the same command. */
export const checkFingerprint=(executable:string,args:readonly string[])=>
  createHash('sha256').update(JSON.stringify([executable,...args]).replace(installed,'$1').replace(node,'node')).digest('hex').slice(0,16);
