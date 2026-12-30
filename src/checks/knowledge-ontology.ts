import {NAMED_INVARIANT_ID} from './architecture.ts';

/** Templates are opt-in fragments. Code, configuration and observed results already have owners. */
export const ontology={
  Project:{path:'README.md',text:'# {name}\n\n<Purpose>'},
  Area:{path:'ARCHITECTURE.md',text:'### {name}\n\n<Responsibility and boundaries>'},
  Term:{path:'GLOSSARY.md',text:'**{name}** — <Definition>'},
  Component:{path:'ARCHITECTURE.md',text:'#### {name}\n\n<Public boundary>'},
  Journey:{path:'docs/journeys.md',text:'## {name}\n\n<User action and observable outcome>'},
  Invariant:{path:'docs/invariants/{area}.md',text:'## {name}\n\n**<Promise>**\nBreaks when <example>.\ncheck: <check and tier>'},
  Decision:{path:'docs/adr/{slug}.md',text:'# {name}\n\n<Context, choice and trade-off>'},
  Check:{path:'crucible.json'},
  Proof:{path:'<configured Lean source>'},
  Instruction:{path:'AGENTS.md',text:'## {name}\n\n<When to act and what to do>'},
  Procedure:{path:'docs/procedures/{slug}.md',text:'# {name}\n\n1. <Action>\n2. <Verify the result>'},
} as const;
export type Entity=keyof typeof ontology;
type Relation={from:Entity[];kind:string;to:Entity[];required?:true};
const roots:Entity[]=['Project','Area'];
const all=Object.keys(ontology) as Entity[];
const structures:Entity[]=[...roots,'Component'];
export const relationships:Relation[]=[
  {from:roots,kind:'contains',to:['Area']},
  {from:roots,kind:'owns',to:all.filter(type=>!roots.includes(type))},
  {from:['Component'],kind:'depends-on',to:['Component']},
  {from:['Invariant'],kind:'depends-on',to:['Invariant']},
  {from:['Journey'],kind:'exercises',to:['Component']},
  {from:['Invariant'],kind:'constrains',to:['Area','Component']},
  {from:['Decision'],kind:'motivates',to:['Invariant']},
  {from:['Decision'],kind:'shapes',to:['Area','Component']},
  {from:['Decision'],kind:'supersedes',to:['Decision']},
  {from:['Check'],kind:'tests',to:['Invariant','Journey']},
  {from:['Proof'],kind:'formalizes',to:['Invariant'],required:true},
  {from:['Instruction'],kind:'applies-to',to:structures,required:true},
  {from:['Procedure'],kind:'operates-on',to:structures,required:true},
  {from:all,kind:'references',to:all},
];

/** GitHub's heading anchor: each space becomes a hyphen, so `Orders & billing` gives two. */
export const slug=(text:string)=>text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu,'').replace(/\s/g,'-');
export function template(type:Entity,name:string,area='global'){
  if(!Object.hasOwn(ontology,type))throw Error('Unknown knowledge type.');
  const entry=ontology[type];
  if(!('text' in entry))throw Error('Use the configured check or proof directly.');
  if(!slug(name)||/[\r\n]/.test(name)||!slug(area))throw Error('Provide a name and area.');
  if(type==='Invariant'&&!NAMED_INVARIANT_ID.test(name))throw Error('Expected an invariant ID such as PAY-003.');
  if(type==='Decision'&&!/^\d{4}-/.test(name))throw Error('Start a decision name with its number, e.g. 0012-refunds.');
  return {path:entry.path.replace('{area}',slug(area)).replace('{slug}',slug(name)),text:entry.text.replace('{name}',()=>name)+'\n'};
}
