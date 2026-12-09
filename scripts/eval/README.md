# Crucible A/B eval

A is a release checkout and B is a candidate branch checkout. Use fresh,
separate Git checkouts of those versions and a separate state directory for each.
Build or install the dependencies in each checkout separately. Keep both
checkouts clean and leave their installation records absent. Run both from the
same copy of this eval tooling and catalog.

## Prepare the private testbed

In a disposable local clone of the private factory-testbed, create a seed branch
named `eval-ledger-v1` from the chosen testbed base. Copy the files in
`scripts/eval/seed/` into `eval-ledger/` at the testbed root, then commit them
on that branch. The baseline suite passes; the date, sorting and currency
defects are present in code and have no baseline regression assertions. Keep
the seed pinned at the same commit for A and B. Use the same local clone as
the seed source for both runs.

The runner stages each ticket in a fresh repository with a local `eval` target
and no configured remote. It copies only Git data from the supplied local
testbed and declares the catalog's local required checks. Submit tickets include
a fenced `crucible-cases` block in acceptance. Intake tickets pass the request verbatim so the
Orchestrator can ask for missing details. Case lists and expected owner-question
counts describe the expected results for these tickets.

Answer files contain objects with `kind` and `text`. Use `planning` for intake
replies, `decision` or `replan` for ticket amendments, and `recheck` for a held
check that should rerun. A `recheck` entry needs no text. For a satisfaction or
supersession decision, use `decision` with the offered ID as `text` (`close` or
`dispatch`). The runner uses the first unused answer of the matching kind whose
optional `match` appears in the question, ignoring case. When a question has
no matching answer, the result is **needs owner**. When delivery has already
started, the runner requests cancellation and waits for the recorded goal to
end before starting the next ticket.

## Run the two versions

Use native Windows and an existing Temporal service. Create separate namespaces
and use short, fresh paths for both states. Supply the same `config.json` in
both states. The eval launcher accepts the existing guarded public Codex
profile. Set every role explicitly to `gpt-6.2-sol` with `low` reasoning or let triage and ruling review
inherit those bindings. A minimal shared configuration is:

```json
{
  "version": 1,
  "default": {"cli": "codex", "model": "gpt-6.2-sol", "reasoning": "low"}
}
```

Follow the guarded public Codex setup and audit in
[test/live/README.md](../../test/live/README.md). Use a qualified guarded
launcher receipt (`public-test-policy.json`), its pinned executable on the
shell's PATH, and a private `CODEX_HOME` inside each side's state. Copy the same
provider settings into each private profile. Use the same qualified Herdr Core
(`HERDR_CORE_PATH`), provider executable, policy, permissions, prices and
environment settings for both sides. The runner checks the policy receipt and
selected executable and probes the effective policy in each ticket's
repository before sending a request. Audit the retained model and effort of
the roles and native descendants in both states before using results.

From PowerShell in the checkout containing the eval scripts, set the paths and
addresses in these examples to the two prepared profiles:

```powershell
$env:CODEX_HOME = Join-Path $stateA 'codex'
node scripts/eval/run.mjs --checkout $release --state $stateA --address $addressA --namespace $namespaceA --repo $testbed --tickets scripts/eval/tickets.json --output a.json --guard $guard

$env:CODEX_HOME = Join-Path $stateB 'codex'
node scripts/eval/run.mjs --checkout $candidate --state $stateB --address $addressB --namespace $namespaceB --repo $testbed --tickets scripts/eval/tickets.json --output b.json --guard $guard

node scripts/eval/compare.mjs a.json b.json --markdown comparison.md
```

The runner writes results after each ticket. Wall time starts with submission
or intake and ends when the ticket settles, reaches its limit, or needs an
unscripted owner answer. Each request and status poll uses the remaining ticket
time. Cleanup has its own short deadline. If the runner cannot confirm that a
started ticket stopped, it leaves an incomplete result and stops the campaign.
Use the retained state to inspect that ticket. Keep the two worker states and
their evidence through the audit.

Delivered requires completed workflows and Delivered outcome receipts. Review
rounds, gate rejections and Verifier rejections come from the retained workflow
reports. Counts can be partial if workflow evidence is unavailable. The report
counts enforced guard refusals and observed-only guard denials separately from
the retained invocation journals. Launcher refusals count guarded Codex launch
rejections in invocation stderr logs. Owner questions count separate prompts and
holds presented to the runner. Tokens and cost use the saved goal spending
records when present. A measured subtotal
with missing records is shown as a value plus **unknown**. A missing total is
shown as **unknown**.

Comparison requires complete result files with the same catalog, config and
seed commits. It prints A and B side by side for each ticket and the totals.
Missing refusal or denial counts in older result files are shown as **unknown**.
Changed values carry an asterisk in the terminal and appear in bold in Markdown.
