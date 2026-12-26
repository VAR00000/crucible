import './require-harness.ts';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {azurePipelinesCi} from '../src/checks/azure-pipelines-ci.ts';
import {parseCiCheck} from '../src/checks/ci-check.ts';
import {githubActionsCi} from '../src/checks/github-actions-ci.ts';
import {hostedCi} from '../src/checks/hosted-ci.ts';
import {ticketAddressLabel} from '../src/dashboard/dashboard-data.ts';
import {remoteIdentity} from '../src/project/publication-readback.ts';
import {openTracker,setupTracker,setupTrackerAnswer} from '../src/project/tracker.ts';

// ARCHITECTURE.md invariant 15: what Crucible does with GitHub it does with Azure DevOps, and the other way round.
const root=join(import.meta.dirname,'..'),read=(path:string)=>readFileSync(join(root,path),'utf8');
const origins={github:'https://github.com/acme/shop.git',azure:'https://dev.azure.com/acme/Shop/_git/shop'};

/** Tracker operations that one host has alone, with the reason that the other one needs nothing there. */
const oneHostOnly:Record<string,string>={
  confirmName:'A renamed GitHub repository changes its issue addresses; a work item keeps its number in the whole organization.',
  otherNames:'Belongs to confirmName.',
  repositoryVisibility:'Hosted Developers exchange work through a GitHub repository, whatever the tracker.',
  checkBinding:'Only an Azure DevOps project can lack the work item type or its closed state.',
};

test('both trackers have the same operations (invariant 15)',()=>{
  const [github,azure]=[setupTracker('acme/shop'),setupTracker('https://dev.azure.com/acme/Shop')]
    .map(config=>Object.keys(openTracker(config,root)!));
  const alone=[...github!.filter(name=>!azure!.includes(name)),...azure!.filter(name=>!github!.includes(name))];
  assert.deepEqual(alone.filter(name=>!Object.hasOwn(oneHostOnly,name)),[],
    'Give the other tracker this operation too. Only when that host needs nothing there, add it to oneHostOnly with the reason.');
});

test('both CI services stand behind the one interface, from the check to the origin (invariant 15)',()=>{
  assert.deepEqual(Object.keys(azurePipelinesCi()).sort(),Object.keys(githubActionsCi()).sort());
  for(const [provider,origin,other,workflow] of [
    ['github-actions',origins.github,origins.azure,'build.yml'],['azure-pipelines',origins.azure,origins.github,'azure-pipelines.yml'],
  ] as const){
    const check=parseCiCheck({kind:'ci',name:'Build',provider,remote:'origin',branchPrefix:'crucible/ci',workflow});
    assert.equal(check.provider,provider);
    assert.ok(hostedCi().repository(origin,provider),`${provider} reads its own origin`);
    assert.equal(hostedCi().repository(other,provider),undefined,`${provider} refuses the other host's origin`);
  }
});

test('setup, init and the origin address know both hosts (invariant 15)',()=>{
  for(const answer of ['acme/shop','https://dev.azure.com/acme/Shop'])assert.equal(setupTrackerAnswer(setupTracker(answer)),answer);
  assert.equal(ticketAddressLabel('https://github.com/acme/shop/issues/12'),'#12');
  assert.equal(ticketAddressLabel('https://dev.azure.com/acme/Shop/_workitems/edit/12'),'AB#12');
  assert.equal(remoteIdentity(origins.github)?.provider,'github');
  assert.equal(remoteIdentity(origins.azure)?.provider,'azure');
  const init=/^ {2}init: \{usage: '([^\n]*)/m.exec(read('src/cli.ts'))?.[1]??'';
  assert.match(init,/--github /);
  assert.match(init,/--azure-devops /);
});

test('a guide or superagent skill that names one host names the other (invariant 15)',()=>{
  const files=[...readdirSync(join(root,'docs')).map(name=>'docs/'+name),
    ...readdirSync(join(root,'skills/superagent'),{recursive:true,encoding:'utf8'}).map(name=>'skills/superagent/'+name.replaceAll('\\','/'))]
    .filter(file=>file.endsWith('.md'));
  assert.ok(files.length>20);
  const pairs=[[/GitHub Actions/,/Azure Pipelines/],[/GitHub issues?\b/,/Azure DevOps|work items?/]] as const;
  const missing=files.flatMap(file=>{
    const text=read(file);
    return pairs.filter(([one,other])=>one.test(text)!==other.test(text)&&(one.test(text)||one.source==='GitHub Actions')).map(([one])=>`${file}: ${one.source}`);
  });
  assert.deepEqual(missing,[]);
});
