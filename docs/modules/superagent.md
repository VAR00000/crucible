# Superagent

Identities, events, holds and messages to the owner's chat.

## SUPERAGENT-001

**A message is sent once per request ID.** A retry of an accepted send is recognized, and an ID is freed only when the message certainly did not arrive.
check: test/foreground-send.test.ts "send reaches a Copilot CLI foreground once per request ID and confirms it from the session journal (#786)"
check: test/foreground-send.test.ts "a Copilot CLI foreground that does not take or refuses a message leaves the request ID free (#786)"

## SUPERAGENT-002

**A resolved hold reaches the chat that lost it.** When an answer resolves the hold, the displaced claimant is told once to stop, so two agents never act on one hold.
check: test/superagent-resolution.test.ts "only the displaced claimant receives the resolution once through watch wait"

## SUPERAGENT-003

**Goal and ticket events come from typed facts, not from label text.** Rewording a dashboard label must never raise or silence one. Banner events are the exception: they are still classified by the banner's text, so check `dashboardBanner` when a banner changes.
check: test/dashboard.test.ts "a worker terminal prompt raises its event from the recorded prompt, not from the step label"
