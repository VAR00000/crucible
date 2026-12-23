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

## SUPERAGENT-004

**A chat's identity comes from its recorded connection, never from its name.** The owner renames chats freely, so nothing may ask an agent for its chat's name or let it derive `--as` from it. Everything that names the asking chat reads `chatIdentities`, which leaves out a chat that only cannot be ruled out.
check: test/superagent-chat-identity.test.ts "a chat reads which identity it is from the list, from setup status and from a refused --as (#1043)"
check: test/superagent-chat-identity.test.ts "a chat takes a second identity only on purpose (#1043)"

## SUPERAGENT-005

**A listening scope names a registered project and an existing goal.** A scope that matches nothing looks connected and hears nothing, so it is refused with the IDs that exist.
check: test/project-identity.test.ts "a listening scope names a registered project and goal, and a folder name leads to the ID (#1046)"

## SUPERAGENT-006

**Crucible opens a superagent chat again only when it was lost with its terminal, and never with more rights than the owner gave it.** `ChatReopener` types into a terminal only when the chat's shell is gone too, the Herdr window is open, and the new shell shows a free prompt at two looks in a row. A chat that ended while its shell lived was closed by the owner and stays closed. It stops before Herdr would type behind a half-typed line. An option that `src/contracts/chat-options.ts` does not list stops the reopen: when a chat CLI adds an option, add it there.
check: test/chat-reopen.test.ts "a chat that was lost with its terminal opens again once Herdr is open, one time (#1063)"
check: test/chat-reopen.test.ts "a chat that the owner closed stays closed, also after a restart (#1063)"
check: test/chat-options.test.ts "an option Crucible does not know stops the reopen instead of being dropped (#1063)"
