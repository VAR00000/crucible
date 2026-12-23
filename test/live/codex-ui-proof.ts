export {observesCodexStatus,type CodexStatusExpectation} from '../../src/agents/codex-ui.ts';

/** Inspect only the current composer, never an older rendered user message. */
export function codexComposerContains(text:string,prompt:string):boolean{
 if(/Hooks need review/i.test(text))return false;
 const marker=[...text.matchAll(/^[ \t]*›[ \t]*/gm)].at(-1);if(!marker||!marker[0].startsWith('›'))return false;
 const normalize=(value:string)=>value.replace(/\s+/g,' ').trim();
 return normalize(text.slice(marker.index+marker[0].length)).startsWith(normalize(prompt));
}
