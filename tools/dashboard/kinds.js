// The mark and colour of each kind of item, the same on the Knowledge map and in the project's lists of checks.
// A mark is an outline, a filled shape or both.
const symbols={
  Invariant:['','M12 2.5 21.5 12 12 21.5 2.5 12Z'],
  Decision:['M12 3.5 20.5 12 12 20.5 3.5 12Z'],
  Component:['M3.5 3.5H20.5V20.5H3.5Z','M7 7H17V17H7Z'],
  Journey:['M2.5 14.5Q5 9 8 12T13.5 12H21 M17 8L21.5 12 17 16'],
  Check:['M4.5 13L9.5 18 20 6.5'],
  // A die: random inputs.
  'Property test':['M6 3.5H18A2.5 2.5 0 0 1 20.5 6V18A2.5 2.5 0 0 1 18 20.5H6A2.5 2.5 0 0 1 3.5 18V6A2.5 2.5 0 0 1 6 3.5Z',
    'M6.4 8.2a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0 -3.6 0Z M10.2 12a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0 -3.6 0Z M14 15.8a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0 -3.6 0Z'],
  Proof:['M4 3L12 21 20 3M7 10H17'],
  Coverage:['M12 3.5A8.5 8.5 0 1 0 20.5 12','M14.5 2.5A8 8 0 0 1 21.5 9.5H14.5Z'],
  Mutation:['M7 3C7 9 17 9 17 15 17 18 16 20 15 21.5 M17 3C17 9 7 9 7 15 7 18 8 20 9 21.5 M8.5 5.5H15.5 M8.5 18H15.5'],
  Environment:['M4 4H20V10.5H4Z M4 13.5H20V20H4Z M7.5 7.2H8 M7.5 16.8H8'],
  'App evidence':['M3.5 7.5H8L10 4.5H14L16 7.5H20.5V19.5H3.5Z M8.7 13a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0 -6.6 0Z'],
  'Hosted CI':['M7 18.5A4.2 4.2 0 0 1 6.8 10A5.6 5.6 0 0 1 17.5 9.6A4.5 4.5 0 0 1 17.3 18.5Z'],
  Term:['M4 6V4H20V6 M12 4V20 M9 20H15'],
  Instruction:['M5 21V3H20L16 8 20 13H5'],
  Procedure:['M4 5H6 M4 12H6 M4 19H6 M10 5H20 M10 12H20 M10 19H20'],
  Area:['M3 5H10L12 8H21V20H3Z'],
  Project:['M2.5 12 12 3.5 21.5 12 M5.5 10V20.5H18.5V10'],
  Document:['M5 2H15L20 7V22H5Z M9 11H16 M9 16H16'],
};
// Every kind on the map has a colour of its own, and so has every kind of check in a list. What only holds the others together stays grey.
const inks={Invariant:'#edb68c',Decision:'#b9a6e1',Component:'#5bc4be',Check:'#8ccf7e','Property test':'#f28cc6',Proof:'#62a7ff',Journey:'#e6cf6a',Term:'#dd9aa8',
  Coverage:'#5bc4be',Mutation:'#e6cf6a',Environment:'#d3bd9b','App evidence':'#edb68c'};
export const ink=kind=>inks[kind]??'#aab1c0';
export function svg(parent,tag,attrs){
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
  parent.append(node);
  return node;
}
export function icon(kind){
  const box=document.createElement('i');
  box.style.color=ink(kind);
  const [outline,fill]=symbols[kind]??symbols.Document;
  const mark=svg(box,'svg',{viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':kind==='Check'?3.4:2,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true});
  if(outline)svg(mark,'path',{d:outline});
  if(fill)svg(mark,'path',{d:fill,fill:'currentColor',stroke:'none'});
  return box;
}

const checkKinds={'property test':'Property test','Lean proof':'Proof',coverage:'Coverage',mutation:'Mutation','environment check':'Environment','app evidence':'App evidence','hosted CI':'Hosted CI'};
/** A check's kind as a coloured label, so that a property test or a proof stands out in a list of checks. */
export function checkLabel(kind){
  const label=document.createElement('span'),mark=checkKinds[kind]??'Check';
  label.className='rules-kind';
  label.style.setProperty('--kind',ink(mark));
  label.append(icon(mark),kind[0].toUpperCase()+kind.slice(1));
  return label;
}
