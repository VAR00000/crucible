/**
 * Patches whose Verifier-side decision comes after the workflow awaited a child. patched() answers false in any activation that the SDK flags
 * as replaying, and a query activation leaves that flag set for the continuations that run after it, so a live task could take the old path
 * for good (#920). The preparing Activity records these ids in the Review input instead, which history keeps, so replay reads the same answer.
 * A Review prepared before it did lacks them and keeps the ordinary patched() marker; without 'keep-review-notes' the ticket keeps no notes,
 * and without 'late-goal-prerequisites' (#1166), 'contribution-asks-its-ticket' (#1164), 'repair-earns-next' (#1181)
 * or 'contribution-rule-changes' (#1156) it goes on as it started, and a goal without 'review-after-cancellations' (#1079) keeps its final review for two or more
 * remaining tickets. A ticket without 'hosted-ci-outcomes' (#1239, #1242) treats a slow or passed hosted run as it did when it started.
 */
export const livePatchIds=['retry-vanished-verifier','retry-incomplete-model-turn','hold-vanished-verifier','resume-vanished-developer','vanished-verifier-resume-bound','rerun-vanished-check','escaped-defect-suggestion',
  'final-review-working-time','keep-review-notes','late-goal-prerequisites','contribution-asks-its-ticket','repair-earns-next','contribution-rule-changes','review-after-cancellations','hosted-ci-outcomes'] as const;
export type LivePatch=typeof livePatchIds[number];
