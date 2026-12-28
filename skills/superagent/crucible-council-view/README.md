# Council cards

An experimental Claude Code mod that Crucible installs with `crucible superagent council on` and removes with `crucible superagent council off`. In a terminal it draws each message of a Council as a card with the speaker's name: You, Claude, Codex or Copilot. It hides the Council commands and their revision codes.

It changes only the drawing. It reads the conversation it draws, runs no command, opens no file and uses no network. Crucible replaces this folder when it updates, and deletes it with `council off`, so do not edit it or keep files in it.
