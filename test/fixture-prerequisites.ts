import './require-harness.ts';
import {existsSync} from 'node:fs';
import {join} from 'node:path';

const hosted = process.env.GITHUB_ACTIONS === 'true';
const core = process.env.HERDR_CORE_PATH ?? join(process.env.LOCALAPPDATA ?? '', 'Programs', 'herdr-core', 'hc.exe');
export const herdrCoreSkip = !existsSync(core) && (hosted ? 'Herdr Core not available on the CI runner' : `Herdr Core CLI is missing at ${core}`);
export const dockerCiSkip = hosted && 'Docker with a Linux engine is not available on the CI runner';
export const signedInAgentCiSkip = hosted && 'Signed-in agent CLIs and model access are not available on the CI runner';
