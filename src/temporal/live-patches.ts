/**
 * Patches whose Verifier-side decision comes after the workflow awaited a child. patched() answers false in any activation that the SDK flags
 * as replaying, and a query activation leaves that flag set for the continuations that run after it, so a live task could take the old path
 * for good (#920). The preparing Activity records these ids in the Review input instead, which history keeps, so replay reads the same answer.
 * A Review prepared before it did lacks them and keeps the ordinary patched() marker; without 'keep-review-notes' the ticket keeps no notes,
 * and without 'late-goal-prerequisites' (#1166), 'contribution-asks-its-ticket' (#1164), 'repair-earns-next' (#1181)
 * or 'contribution-rule-changes' (#1156) it goes on as it started, and a goal without 'review-after-cancellations' (#1079) keeps its final review for two or more
 * remaining tickets. A ticket without 'hosted-ci-outcomes' (#1239, #1242) treats a slow or passed hosted run as it did when it started, and one
 * without 'go-on-after-external-wait' (#1244) holds for a decision when its Developer reports that something outside the code is missing.
 * A ticket without 'nothing-to-deliver' delivers work that took its own change back, and one without 'same-failure-before'
 * keeps the older words for a failure that the old version has too, because a role compares the input it was started with.
 * A ticket without 'conflict-names-its-change' asks about a merge conflict in the words it started with.
 * A ticket without 'go-on-after-contradiction' refuses a Re-check of a hold for two passages that contradict each other, as its history may record.
 * A ticket without 'invariants-at-hand-in' (#1209) goes from its Developer to the review: its Developer started with every invariant's text.
 * A ticket without 'shared-assumption' (#1399) keeps the repair instructions it started with, because a role compares its input.
 * A ticket without 'declined-narrowing-settles-nothing' records a declined narrowing as an owner ruling, as its history may.
 */
export const livePatchIds=['retry-vanished-verifier','retry-incomplete-model-turn','hold-vanished-verifier','resume-vanished-developer','vanished-verifier-resume-bound','rerun-vanished-check','escaped-defect-suggestion',
  'final-review-working-time','keep-review-notes','late-goal-prerequisites','contribution-asks-its-ticket','repair-earns-next','contribution-rule-changes','review-after-cancellations','hosted-ci-outcomes','go-on-after-external-wait','nothing-to-deliver','conflict-names-its-change','same-failure-before','go-on-after-contradiction','invariants-at-hand-in','shared-assumption','declined-narrowing-settles-nothing'] as const;
export type LivePatch=typeof livePatchIds[number];
