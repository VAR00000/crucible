/** What somebody else wrote on a ticket or a pull request, as its host tells it. */
export interface HostedRemark {
  /** The host's own identifier, with its kind in front where a place has several. */
  id:string;
  at:string;by:string;text:string;
  /** A review's verdict. */
  vote?:'approved'|'changes-requested';
}
export type RemarkPlace='ticket'|'pull-request';
/** One that Crucible read for a goal. Those that were read together share a batch, and the chat hears of a batch once. */
export interface Remark extends Omit<HostedRemark,'id'> {place:RemarkPlace;url:string;batch:string}
export interface GoalRemarks {
  /** Per address, up to when it was read, and the remarks from then on that are known. `ended`: the end of the work there after which it was read for the last time. */
  read:Record<string,{until:string;ids:string[];ended?:string}>;
  latest:Remark[];
}
/** One batch in words that hold nothing from outside. */
export interface RemarkNews {batch:string;place:RemarkPlace;url:string;at:string;said:string}

export function remarkNews(remarks:GoalRemarks|undefined):RemarkNews[]{
  return Object.values(Object.groupBy(remarks?.latest??[],({batch})=>batch)).map(items=>{
    const {batch,place,url}=items![0]!,count=(vote?:Remark['vote'])=>items!.filter(item=>item.vote===vote).length;
    const comments=count(),approved=count('approved'),changes=count('changes-requested'),on=place==='ticket'?'the ticket':'the pull request';
    const said=[...(comments?[`${comments} new comment${comments===1?'':'s'} on ${on}`]:[]),...(approved?[`${approved} approval${approved===1?'':'s'} of ${on}`]:[]),
      ...(changes?[`${changes} review${changes===1?'':'s'} of ${on} ask${changes===1?'s':''} for changes`]:[])].join(', ')+'.';
    return {batch,place,url,at:items!.map(({at})=>at).sort().at(-1)!,said};
  });
}
