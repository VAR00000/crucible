import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {generator} from './properties.ts';
import {FactoryStore} from '../src/store.ts';
import {runCommand} from './commands-at-once-commands.ts';
import {fresh,more,runner,setup,template,together} from './commands-at-once-fixture.ts';

test('random commands at nearly the same moment, after random others, end as one after the other',{timeout:840_000},async t=>{
  const shared=setup(t),commands={...shared.commands,...more},names=Object.keys(commands),seed=Number(process.env.CRUCIBLE_PROPERTY_SEED??1450),failures:string[]=[];
  await Promise.all(Array.from({length:3},async(_,lane)=>{
    const runners=[await runner(t),await runner(t)];
    for(let index=lane;index<24;index+=3){
      const random=generator(seed*1000+index),[first,second,...rest]=random.shuffle(names);
      const failure=await together(shared.parent,shared.source,commands,runners,[first!,second!],rest.slice(0,random.int(4)),random.int(40));
      if(failure)failures.push(`seed ${seed}, case ${index}: ${failure}`);
    }
  }));
  assert.equal(failures.length,0,failures.join('\n'));
});

test('what the owner saves in the project file while setup commands run is kept (#1450)',async t=>{
  const parent=mkdtempSync(join(tmpdir(),'hf-setup-owner-edit-')),source=join(parent,'template');
  t.after(()=>rmSync(parent,{recursive:true,force:true,maxRetries:5}));
  template(source);
  const root=fresh(source,parent),file=join(root,'repo','crucible.json'),checks=()=>JSON.parse(readFileSync(file,'utf8')).checks.map((check:{name:string})=>check.name);
  const add=(name:string)=>runCommand(root,{name:'setup',command:'setup checks add',args:[name],check:['node',name+'.js']});
  const saving=Promise.all([add('lint'),add('integration')]);
  // The command has read the file and now asks Git about it.
  const own=JSON.parse(readFileSync(file,'utf8'));
  own.checks.push({name:'mine',executable:'node',args:['mine.js']});
  writeFileSync(file,JSON.stringify(own,null,2)+'\n');
  assert.deepEqual(await saving,['done','done']);
  assert.deepEqual(checks().sort(),['integration','lint','mine','test']);
  const store=new FactoryStore(join(root,'state','factory.sqlite'));
  try{assert.deepEqual(store.project('sample').checks.map(check=>check.name).sort(),['integration','lint','mine','test']);}finally{store.close();}
});
