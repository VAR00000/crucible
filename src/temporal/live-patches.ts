/**
 * Patches whose Verifier-side decision comes after the workflow awaited a child. patched() answers false in any activation that the SDK flags
 * as replaying, and a query activation leaves that flag set for the continuations that run after it, so a live task could take the old path
 * for good (#920). The preparing Activity records these ids in the Review input instead, which history keeps, so replay reads the same answer.
 * A Review prepared before it did lacks them and keeps the ordinary patched() marker.
 */
export const livePatchIds=['retry-vanished-verifier','retry-incomplete-model-turn','hold-vanished-verifier','resume-vanished-developer','vanished-verifier-resume-bound','rerun-vanished-check','escaped-defect-suggestion'] as const;
export type LivePatch=typeof livePatchIds[number];
