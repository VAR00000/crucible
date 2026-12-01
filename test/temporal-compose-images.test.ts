import assert from 'node:assert/strict';
import {test} from 'node:test';
const service:string='../deploy/temporal/compose-service.mjs';
const {compatibleImage}=await import(service) as {compatibleImage:(service:string,recorded:string|undefined,configured:string)=>boolean};

test('a retained Temporal volume accepts moving tags but not a PostgreSQL major change',()=>{
 assert.equal(compatibleImage('temporal','temporalio/server:1.32.2','temporalio/server:1'),true);
 assert.equal(compatibleImage('temporal','temporalio/auto-setup:1.29.1','temporalio/server:1'),false);
 assert.equal(compatibleImage('postgres','postgres:16.11-alpine','postgres:16-alpine'),true);
 assert.equal(compatibleImage('postgres','postgres:15-alpine','postgres:16-alpine'),false);
 assert.equal(compatibleImage('postgres',undefined,'postgres:16-alpine'),false);
 assert.equal(compatibleImage('ui','localhost:5000/temporalio/ui','localhost:5000/temporalio/ui:latest'),true);
});
