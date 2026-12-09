interface SourceReviewer {mvpMode?:string;nativeCopilot?:boolean;backend?:{cli?:string}}

/** Whether the source Verifier receives the captured candidate/base/policy review binding. */
export function bindsSourceMvpReview(invocation:SourceReviewer):boolean{
  if(invocation.mvpMode!=='review')return false;
  return !!invocation.nativeCopilot||invocation.backend?.cli==='codex'||invocation.backend?.cli==='claude';
}
