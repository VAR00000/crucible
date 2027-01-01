export const MAX_PLAN_REFUSALS=3;

export type PlanningReply={path:string;sha256:string}|{finding:string;correction?:true;directory?:string};

const example={
  message:'Plan settled.',notes:'Preserve the existing article format.',ready:true,start:true,
  brief:{outcome:'Publish articles with images',acceptance:['Published articles include image metadata'],dependencies:[]},
  plan:[
    {key:'images',outcome:'Import the image manifest',acceptance:['Image metadata is available by article ID'],covers:[0],dependencies:[],
      inputs:[{input:'Image manifest',accepted:'UTF-8 JSON array of image records with an article ID and URL',otherwise:'Reject with a clear diagnostic'}]},
    {key:'publish',outcome:'Publish articles with image metadata',acceptance:['Published Markdown contains the image URL'],covers:[0],
      dependencies:[{on:'images',reason:"needs images's code: the image metadata lookup"}],
      team:[{slice:'render',files:['src/render.ts'],acceptance:['Render the image URL']},
        {slice:'test',files:['test/render.test.ts'],acceptance:['Exercise rendering with image metadata']}]},
  ],
};

export function planningFailure(refusals:readonly string[]):string{
  return `Planning failed after ${refusals.length} refusals.\n`+refusals.map((reason,index)=>`${index+1}. ${reason}`).join('\n');
}

export function planningCorrection(refusals:readonly string[]):string{
  return 'Correct the same planning turn using the original request. Validator refusals so far:\n'
    +refusals.map((reason,index)=>`${index+1}. ${reason}`).join('\n')
    +'\nReturn one JSON object shaped like this filled example. Keep the original scope and decisions. A discussion reply uses ready:false with message and notes. '
    +'A cohesive brief may omit plan. Use zero-based covers for every brief acceptance criterion and [] for independent dependencies. '
    +'Use inputs only for external inputs the ticket parses or validates, and team only for disjoint slices. Acceptance describes observable candidate behavior. '
    +'Use optional ticket:{ref} or ticket:{title,body}, documents:[{path,content}], changesDecision:[invariant number or named rule ID] and prototype:true where applicable. '
    +'Keep the choices:[{chose,rejected,undo}] of the refused reply.\n'
    +JSON.stringify(example);
}

/** Corrects a refused reply. When every try is refused, `again` plans the request once more from its original input, with its own corrections (portal fault 217). */
export async function correctPlanningReply(reply:PlanningReply,retry:(instruction:string)=>Promise<PlanningReply>,again?:()=>Promise<PlanningReply|undefined>,
  earlier:readonly string[]=[]):Promise<PlanningReply>{
  const refusals:string[]=[];
  while('finding' in reply&&reply.correction){
    refusals.push(reply.finding);
    if(refusals.length===MAX_PLAN_REFUSALS){
      const fresh=await again?.();
      return fresh?correctPlanningReply(fresh,retry,undefined,refusals):{finding:planningFailure([...earlier,...refusals])};
    }
    reply=await retry(planningCorrection(refusals));
  }
  return reply;
}
