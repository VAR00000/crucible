# Protect a critical rule with a Lean 4 proof

[Back to docs](README.md)

A test tries some cases. A proof covers all of them. [Lean 4](https://lean-lang.org) is a language in which a computer checks such a proof. Crucible can hold one proof per critical rule and refuse every change that breaks it.

It is off unless you ask for it. Use it for a rule that is small, can be stated exactly and would be costly to get wrong: money, permissions, a state that may be entered only once. For everything else, tests are cheaper.

A project can have several proofs: add one `lean` check per model, and list all of its theorems. Keep them few: a proof is the [top of the pyramid](RULES-AND-CHECKS.md). You read and approve each one yourself, and every check runs on every ticket.

## An example

An escrow holds money until it is released. The rule: **a release pays exactly when money is pending, and a second release never pays.**

Four files protect it ([see them](examples/lean/README.md)):

| File | What it is |
| --- | --- |
| `Escrow.lean` | A small model of the release, and the proof that the rule always holds for it. |
| `escrow.mjs` | Your real code. |
| `check.mjs` | The comparison: it runs the real code and the model on the same inputs and compares the answers. |
| `lean-toolchain` | The exact Lean version. |

The comparison matters as much as the proof. Lean proves the model, not your code. The comparison shows that your code answers like the model on the inputs it tries.

The escrow has only two inputs, so the comparison tries both. An amount has far too many. The second example, a refund that never pays back more than was paid, therefore compares a few chosen amounts and 500 random ones ([see it](examples/lean/README.md#compare-with-random-inputs)). Every new commit tries other amounts, and the same commit always tries the same ones, so a failure can be repeated.

This way of writing the model is called a **shallow embedding**: the rule is an ordinary Lean function, and the proof is about that function. A **deep embedding** would describe a whole programming language, such as JavaScript, inside Lean. Protecting one rule doesn't need that.

An entry with `"kind": "lean"` in `crucible.json` names the files and holds their fingerprint, `sha256`. If one of the protected files changes, the fingerprint no longer matches.

## Start using it

1. **Ask.** You don't have to name Lean: when a request or its ticket asks for a proof, planning offers one, with a property test as the other choice. To ask directly: "Use Lean 4 for escrow release only. Prove that a release pays exactly when money is pending and that the next release cannot pay. Compare the real code with the model."
2. **Crucible builds it.** The ticket states the rule, its assumptions and the required theorem. A Developer writes the proof and the comparison, and an independent Verifier reviews them.
3. **You adopt it.** Read the theorem: does it say what you mean? A proof of the wrong sentence protects nothing. Then add or approve the `lean` entry in `crucible.json`, commit it on the target branch, run `crucible setup sync`, and approve the checks again as in [Checks](CHECKS.md#4-commit-then-run-them-once).

From the next request on, the rule is protected. The machine that runs your checks needs the pinned Lean version.

## What happens on every later ticket

| Step | Who | What about Lean |
| --- | --- | --- |
| Plan | Orchestrator | Sees which rules are proven and puts the affected ones in the ticket. |
| Build | Developer | Changes the real code. Leaves the protected files alone. |
| Check | Runner, a program and not an agent | Runs the `lean` check. |
| Review | Verifier | Judges whether the comparison still reaches the real code and what it leaves out. |
| Deliver | Runner | Runs the `lean` check again on the final code, also when the ticket was about something else. |

The check passes only when all of this is true:

- The entry in `crucible.json` and the protected files are the ones you approved.
- Lean accepts the proof. Nothing is left unfinished (`sorry`), and it rests only on Lean's three standard axioms.
- The comparison ran to its end, compared at least one case and found no difference.

If it fails, nothing is delivered and the Developer repairs the code. If Lean is missing or has another version, the ticket asks for setup and a re-check.

## Change the rule

A ticket cannot change a rule that protects it, not even with a good reason. Review and commit the new proof, comparison and fingerprint on the target branch yourself first, then start a new request. [How to update the fingerprint](examples/lean/README.md#change-a-rule)

## What it does not show

- **Only the inputs you compare.** The proof covers every case of the model. Your code is checked on the chosen and random cases of the comparison. Random cases find much more than a few chosen ones, but they are still not all cases.
- **Only what the model contains.** The escrow model knows nothing about two releases at the same moment, a database or a network. Test those separately.
- **Not deliberate deception.** The comparison runs your real code, and code written to fake a pass can do so. The Verifier's review is there for that.
