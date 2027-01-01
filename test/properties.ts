// What the property tests share: random inputs that repeat for one seed.

/** A small deterministic generator (mulberry32). */
export function generator(seed:number){
  let state=seed>>>0;
  const next=()=>{
    state=(state+0x6D2B79F5)>>>0;
    let value=state;
    value=Math.imul(value^value>>>15,value|1);
    value^=value+Math.imul(value^value>>>7,value|61);
    return ((value^value>>>14)>>>0)/4294967296;
  };
  const int=(max:number)=>Math.floor(next()*max);
  const pick=<T>(items:readonly T[]):T=>items[int(items.length)]!;
  const shuffle=<T>(items:readonly T[]):T[]=>{
    const copy=[...items];
    for(let index=copy.length-1;index>0;index--){const other=int(index+1);[copy[index],copy[other]]=[copy[other]!,copy[index]!];}
    return copy;
  };
  return {next,int,pick,shuffle};
}
export type Random=ReturnType<typeof generator>;

/** Runs a property on many random inputs. The label names the seed and the case, so every assertion message says how to replay it. */
export function forAll(name:string,seed:number,cases:number,property:(random:Random,label:string)=>void){
  const base=Number(process.env.CRUCIBLE_PROPERTY_SEED??seed);
  for(let index=0;index<cases;index++)property(generator(base*1000+index),`${name} (seed ${base}, case ${index})`);
}
