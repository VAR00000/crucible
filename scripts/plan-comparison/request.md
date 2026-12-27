Build incremental parsing in Acorn: a document (createDocument) that takes edits and parses again only what changed. Build all of the owner's brief below and deliver it to branch main. The brief is quoted word for word and is the agreed truth; every requirement in it is wanted in this delivery.

===== OWNER'S BRIEF, WORD FOR WORD =====

# Acorn: parse again only what changed

An editor that uses Acorn parses the whole file after every key press. Add a document to Acorn that takes edits and updates its tree by parsing only what an edit can affect. The result must be the same as a full parse, always.

## The interface

```js
import {createDocument} from "acorn"            // also Parser.createDocument, so plugins get it through Parser.extend
const doc = createDocument(text, options)        // options as for parse
doc.edit([{from: 10, to: 12, insert: "abc"}])    // replace text; offsets are in the text before this call
doc.text      // the current text
doc.ast       // the Program node, or null while the text does not parse
doc.error     // null, or the SyntaxError that parse(doc.text, options) throws
doc.tokens    // with onToken as an array: all tokens of the current text
doc.comments  // with onComment as an array: all comments of the current text
```

- `edit` takes one or more edits that do not overlap, in any order, applies them together and returns `doc.ast`. Two edits with the same `from` that only insert keep their order in the list. A wrong edit (outside the text, overlapping, `to` before `from`, a wrong type) throws a `RangeError` or `TypeError` and changes nothing.
- `createDocument` does not throw for text with a syntax error; it sets `error`. It throws for wrong options, as `parse` does.
- The document never changes an array or object that the caller passed. It works on its own `tokens` and `comments` arrays. If `onToken` or `onComment` is a function, or `onInsertedSemicolon`, `onTrailingComma` or `program` is set, `createDocument` throws an `Error` that names the option.
- The tree belongs to the document: after the next `edit`, old nodes may have changed or may be in use again. The types in `acorn.d.ts` and the README describe this.

## Always the same as a full parse

After every edit, for every text and all options:

- `doc.ast` is deeply equal to `parse(doc.text, options)`, in structure, key by key, with `start`, `end`, `loc`, `range`, `raw`, `value`, `regex`, `sourceFile`, the prototypes of nodes and locations, and the order of keys.
- When the full parse throws, `doc.ast` is null and `doc.error` has the same class, `message`, `pos`, `loc` and `raisedAt`. When a later edit makes the text valid, the tree is right again.
- `doc.tokens` and `doc.comments` are deeply equal to the arrays a full parse fills.

This covers everything a small edit can change far away: a `"use strict"` directive that makes earlier or later code invalid, an unclosed template, comment, string or regular expression, `/` that turns from division into a regular expression, automatic semicolons, `let` and `var` clashes in outer scopes, undeclared exports, labels, private names of an outer class, `await` and `yield` as names, `async` arrows whose parameters are read as an expression first, CRLF pairs that an edit splits or joins, hashbangs and surrogate pairs.

## Fast

Measured on real code of more than 1 MB with edits of 1 to 20 characters inside function bodies, on text that is valid before and after:

- `edit` takes at most one eighth of a full parse (median), and at most one half for 95 of 100 edits. With `locations: true` the median is at most one fifth.
- After an edit that broke the text, the edit that repairs it takes at most one quarter of a full parse (median).
- 20,000 edits do not make memory grow beyond what the text and tree need.
- `parse` itself becomes at most 3% slower, and `dist/acorn.js` at most 15% larger.

## Everything else stays

- All existing tests pass, unchanged. No existing export, option, message or type changes. `acorn-loose` and `acorn-walk` work as before, and `acorn-walk` works on `doc.ast`.
- Plugins work without changes: a class from `Parser.extend(plugin)` has `createDocument`, and its document is equal to a full parse with the same class. A plugin may override any parser method and keep its own state. Where the document cannot know that reuse is safe with a plugin, it parses everything again; for a plugin that only adds methods the parser never calls, it stays fast.
- The source keeps its style and its build (Rollup with Bublé, no new syntax that Bublé refuses, no runtime dependency). `npm run lint` passes.

## Tests

Add tests to `test/` that run with `npm test`: random edits on the sources of the repository and on the code in the existing tests, each compared with a full parse, with a fixed seed and a run time below one minute.

## Decisions

The owner is not available for details. Where this brief leaves something open, keep Acorn's conventions, then choose the simpler design, and record the choice in the pull request text or a comment beside the code. Do not cut scope: everything above is wanted in this delivery.

===== END OF THE OWNER'S BRIEF =====

Owner authorization: start delivery as soon as the plan is settled. The owner is away for some days and answers nothing. Do not hold a grilling or other owner round: the scope is settled. Suggested route: to-spec, then to-tickets. Where the brief is open, keep Acorn's conventions, then take the simpler design, and record the choice in a comment beside the code or the commit text.

Suggestions for the plan (the Orchestrator may cut differently with a reason, but not cut scope):
- At most about six tickets, in dependency order; most touch the same parser files, so run those one after another. The first should deliver the public interface complete and correct (parsing everything again on each edit is acceptable inside that ticket only), together with the seeded comparison tests against a full parse, so that every later ticket is held to them.
- Then the reuse that makes it fast, then repair after a broken text, tokens/comments/locations, plugins, and memory; types and README go with the behaviour they describe.
- The last ticket proves the whole brief together, including every number under "Fast", on the final code.
- Fix the reuse design before building it: which parser state a reused piece depends on (strictness, scopes, labels, private names, await/yield positions, tokenizer context, undeclared exports, how far the tokenizer looked ahead), and when the document must parse everything again. When in doubt, parse again: a wrong tree is never acceptable for speed, and the speed numbers must still be met.

Facts checked on the present main (Acorn 8.19.2):
- npm ci --ignore-scripts, npm run build, node test/run.js (13841 tests) and npm run lint all pass, on Node 24.24.
- acorn/dist/acorn.js is 248603 bytes, so at most 285893 bytes after this work. acorn/dist is git-ignored.
- node_modules/typescript/lib has real code of 6 and 9 MB that can serve as the corpus of more than 1 MB without any new dependency.

How the numbers are measured:
- By a script kept in the repository beside the existing benchmarks, not part of npm test because timings depend on the machine. It uses a fixed seed, real code of more than 1 MB, and edits of 1 to 20 characters inside function bodies that leave the text valid; it prints median and 95th percentile against a full parse of the same text in the same process, with and without locations, the repair edit, memory after 20,000 edits, and the size of dist/acorn.js.
- "parse at most 3% slower" compares with the build of the present main, alternating the two builds in the same run and taking medians.
- The deliverer reports the measured numbers. A number that is not met is a failure to repair, not a limit to rewrite.

"Always the same as a full parse" has no exceptions. The proof is the seeded random comparison plus one directed test for each case that the brief lists. Any input found where the document differs from a full parse is a defect of this delivery, not a follow-up. For other remarks (style, further test ideas), a follow-up note is right.

Existing test files stay unchanged; new tests go into new files, and test/run.js may be changed only as needed to run them. Nothing depends on live services. No new runtime dependency.
