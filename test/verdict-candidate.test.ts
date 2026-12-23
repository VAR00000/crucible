import assert from 'node:assert/strict';
import {test} from 'node:test';
import {namesCandidate} from '../src/checks/source-verdict.ts';

test('a verdict may name the candidate by a short unambiguous hash prefix',()=>{
 const candidate='85047a0fcfd4df419118798712af182870b29331';
 assert.equal(namesCandidate(candidate,candidate),true);
 assert.equal(namesCandidate('85047a0',candidate),true);
 assert.equal(namesCandidate('85047A0FCFD4',candidate),true);
 assert.equal(namesCandidate('85047a',candidate),false,'fewer than 7 characters is too ambiguous');
 assert.equal(namesCandidate('85047a1',candidate),false);
 assert.equal(namesCandidate(undefined,candidate),false);
 assert.equal(namesCandidate('85047a0 fixes',candidate),false);
});
