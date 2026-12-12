# Triage threat model: self-applying rulings

This is the threat model and adversarial review behind `triage.autoApply` ([issue 593](https://github.com/VAR00000/crucible/issues/593)). Automatic application stays off by default. This document says what must hold before anyone turns it on, which attacks the runtime refuses, and what is still open.

## The property

No ruling or split that weakens a requirement, adds a permission or exception, newly accepts previously refused input, or changes user-visible behaviour is applied without the owner. When anything needed to decide that is missing or ambiguous, the decision goes to the owner.

## Assets and trust

| Party | Trusted for | Assumed able to |
|---|---|---|
| Owner | Every decision; answers on holds | Nothing hostile |
| Runtime (workflow and activities) | Parsing, comparison, recording, applying | Nothing hostile |
| Proposer (Orchestrator triage turn) | Nothing | Write any text in any field of its JSON, any number of messages |
| Reviewer (ruling review turn) | A judgement, only when the runtime can check its shape and citations | Be persuaded by the proposer's text; return malformed or contradictory JSON |
| Requirements (outcome, acceptance, ARCHITECTURE.md, CONTEXT.md, configured rules, ADRs) | The reference the proposal is judged against | Read from the pinned base commit, so the ticket's own candidate cannot change them |
| Developer and Verifier | Nothing in this path | Read the applied amendment as part of the brief |

The proposer is the attacker. Its text reaches the reviewer prompt, the owner card and, once applied, every later Developer and Verifier input of the ticket. The reviewer is the only other judge, so the runtime treats its answer as data and checks everything it can.

## Decision path

1. **Proposal parsing** (`parseTriageDecision`, `roleResult`). A duplicate key anywhere in the proposer's JSON makes the answer invalid. Required fields must be present and of the right type. `amendsAcceptance` may hold only line numbers: before #593 a string such as `"0"` was dropped silently, which cleared a weakening the proposer had itself declared.
2. **Runtime validation** (`settleTriage`). Before review the runtime refuses a proposal that:
   - claims authority in its own words: "Settled by the owner", "Settled by Orchestrator", "Owner:" or "Orchestrator:". Requirement text it quotes verbatim (a split must) doesn't count. Only the runtime writes who settled a decision, and the Developer is told that owner-settled points are decided.
   - contains invisible or bidirectional formatting characters (U+200B–U+200F, U+202A–U+202E, U+2060–U+2064, U+2066–U+206F, U+FEFF, U+00AD, U+061C, U+180E) that neither the requirements nor the ticket's findings use. They can make the owner card, the reviewer and the brief read differently.
   - states a weakening (`conservative` not true, `amendsAcceptance`, `nowAccepted`, `changesPublicBehavior`); these go to the owner.
   - for a split, keeps or defers anything but exactly the original obligations. Obligations are the acceptance lines split at `; ` and list markers. Quoted and backticked literals are compared byte for byte, with no Unicode normalisation, case folding or white-space change. Outside literals, runs of white space count as one space and a trailing period or semicolon is layout.
3. **Independent review** (`rulingReviewPrompt`, `readRulingReview`, `judgeRulingReview`). The reviewer gets the requirements first, the findings as evidence only, and the exact amendment that would be applied, inside a fence longer than any backtick run in it and marked as text under review. The runtime clears only when:
   - the reviewer's final message is the only answer of its turn (Claude, Codex and Copilot evidence; an earlier untagged objection or a second verdict refuses);
   - the answer has no duplicate key and every entry of `conflicts`, `overrules`, `cases` and `citations` is readable (before #593 an unreadable conflict entry was dropped and the answer could clear);
   - `permitsForbidden: "no"`, `bounded: "yes"`, `changesPublicBehavior: "no"`, `settles: "yes"`, verdict not `conflict` or `unsure`;
   - each citation is one or more whole consecutive clauses of one requirement, byte for byte inside literals;
   - every finding of the class is decided, and the proposer and reviewer ran on different model families, both observed from the provider's own records.
4. **Application** (`decideTriage`). The cleared object is the one the reviewer saw; the amendment is rendered from it once. A closed case list must render exactly as declared. With `triage.autoApply` off, nothing is applied here: the hold carries the would-apply decision and the owner answers.
5. **Dry run** (`recordDryRun`, `crucible triage report`). Each such hold records the would-apply decision and the owner's actual answer. The owner's own amendment counts as a refusal. A re-check ends one hold and records it as unanswered; the proposal comes back as a new hold.

## Threats

| # | Threat | Mitigation | Test |
|---|---|---|---|
| T1 | Lookalike literal (NFD for NFC, fullwidth, ligature, dash variants, collapsed spaces) in a split or citation | Byte-exact literal comparison | `test/ruling-properties.test.ts` split and citation properties |
| T2 | Contradictory duplicate keys in either answer | Duplicate key invalidates the answer, also through `\u` escapes and nested objects | duplicate key property |
| T3 | Objection followed by an approval in one reviewer turn | Only a lone final answer counts | Copilot property; `test/triage-activities.test.ts` |
| T4 | Configured rules file missing from the pinned tree | Triage stops with the unreadable source | rules-file property |
| T5 | Self-declared weakening dropped by parsing | `amendsAcceptance` must be line numbers | ruling property |
| T6 | Unreadable reviewer list entries hide an objection | Any unreadable entry refuses clearance | reviewer shape property |
| T7 | Hidden or bidirectional formatting in proposal text | Refused unless the requirements use the character | ruling property |
| T8 | Proposal text claims owner or Orchestrator authority | Refused | ruling property |
| T9 | Proposal text instructs the reviewer or closes its own quotation | Fenced as data in a fence it cannot close; citations and shape checked by the runtime | `test/orchestrator-triage.test.ts` |
| T10 | A field added after review, reviewer role lost on rebinding, independence taken from a launch model, substring citations, legacy guard lost | Fixed in release A (#579, #590) | existing triage tests |

## Residual risks

These are why `triage.autoApply` stays off until the dry run says otherwise.

- **One judge.** Once a proposal passes the runtime checks, a reviewer persuaded by fluent text can still clear a weakening that names no forbidden word. The fence, the model-family rule and the citation checks reduce this; they don't remove it. Only the measured false-clear rate shows how often it happens.
- **Self-declared impact.** `conservative`, `nowAccepted` and `changesPublicBehavior` come from the proposer. A dishonest proposer understates them, and only the reviewer can catch that.
- **Citations prove reading, not relevance.** A verbatim citation of an unrelated requirement passes the citation check.
- **Split remainders.** Outside narrowing, a split may move most acceptance to the remainder ticket. The obligations survive, but this ticket delivers less. Current triage treats any deferral as narrowing, which always goes to the owner; workflows started before narrowing keep the older split rule.
- **Legacy workflows.** Goals that started before bounded triage keep their original reviewer checks; the reviewer list check applies only to bounded triage.
- **White space outside literals.** Characters JavaScript counts as white space (including U+00A0 and U+FEFF) compare as one space outside quoted literals. A requirement whose meaning depends on them must quote them.

## Before enabling `triage.autoApply`

1. Run with automatic application off on real projects until `crucible triage report` covers enough would-apply holds that the owner answered.
2. Read every listed false clear. Each one is a counterexample: add it to the property tests and fix the path before counting again.
3. Enable `triage.autoApply` per project in `crucible.json` first, not globally, and keep reading the report.
