import type {CliBackend} from '../../src/agents/backend-config.ts';

export function cutoverProviders(options:{reverse?:boolean;forwardOnly?:boolean}):CliBackend[]{
 if(options.reverse&&options.forwardOnly)throw Error('Choose one cutover direction profile');
 return options.reverse?['codex','copilot']:options.forwardOnly?['copilot','codex']:['copilot','codex','copilot'];
}
