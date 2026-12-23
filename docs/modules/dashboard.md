# Dashboard

The read-only page the owner follows.

## DASHBOARD-001

**The dashboard changes nothing.** It answers no action; every change goes through a command. Sign-in, sign-out and this device's notifications are the only POST requests it accepts.
check: test/dashboard-auth.test.ts "a bootstrap is single-use and exchanges for a separate HttpOnly, SameSite=Strict session"
check: test/dashboard-action-cli.test.ts "the dashboard changes nothing, and every former dashboard action has a CLI route an identity with owner authority runs with --as (#976, #76)"

## DASHBOARD-002

**The view models do no I/O.** `dashboard-model`, `dashboard-rules` and the `*-view` files turn facts that other files gathered into text, so every state the owner sees can be tested from plain values.
check: test/module-invariants.test.ts "the decision and view modules do no I/O (DASHBOARD-002)"

## DASHBOARD-003

**An unreadable credential signs nobody in.** A malformed, foreign or widely readable key is no credential, and it never takes the page down.
check: test/dashboard-auth.test.ts "the owner key fails closed when its file is invalid, and each state and port has its own cookie"
check: test/dashboard-auth.test.ts "a malformed or garbage credential is no credential and cannot take the dashboard down"
