import '../../../test/require-harness.ts';
import {verifierTransportCase} from './verifier-transport-case.mjs';

for(const mode of ['exhausted', 'stopped', 'malformed'])verifierTransportCase(mode);
