# Antigravity

Read with [Harness setup and recovery](harness-setup.md).

## Activation

`notifai hooks install --harness antigravity` adds one `notifai` entry to
Antigravity's global hooks file, `~/.gemini/config/hooks.json`, and leaves
every other entry in that file as it is. Remove only that entry with
`notifai hooks uninstall --harness antigravity`; never edit or switch off
another tool's hooks there. Antigravity reads the file for each event, so a
new conversation receives Notifai's guidance as it starts, and a prompt in an
existing conversation activates its question routing.

Support is verified with the Antigravity CLI (`agy`) on macOS. Other Antigravity
surfaces may load the same file; `notifai doctor` and a natural callback, not
this file, show whether a surface loaded it.

`ANTIGRAVITY_CONVERSATION_ID` supplies exact Source Context in `run_command`
shells, so sends and questions name this conversation. A subagent's
conversation routes no questions of its own: ask from the conversation the
User started.

## Questions and replies

After `notifai ask --wait`, end your turn. Antigravity's Stop hook holds the
conversation at the end of the turn, through the whole answer window, and
continues this same conversation with the answer. The same happens after
`notifai ask` once the turn ends. Act on the answer as its instruction says,
acknowledging it first.

While the hook holds the turn, Antigravity shows the conversation as working.
A message the User types meanwhile queues until the wait ends. Esc ends the
wait; the answer then arrives with the User's next prompt in this
conversation. A long answer arrives as a `notifai replies <request_id> --json`
instruction: read the complete result and run its `acknowledgement_command`
before acting.

Keep Antigravity running while a question is pending: a conversation that has
been closed receives no answer. Harness permission prompts stay in
Antigravity.

## Question forms

Antigravity's own question tool is not linked to Notifai: the User's devices
never see it, so an away User cannot answer it. Ask with `notifai ask` instead.

## Session Notes and Answer Edits

Antigravity offers no route for Session Notes or post-delivery Answer Edits,
and devices do not show whether its conversations are running.

## Command approval

Antigravity decides in its own permission mode whether a shell command needs
approval. If it asks before a Notifai command, the User decides there; an away
User never sees that prompt. Notifai writes no Antigravity permission rules;
never change them yourself.

## After a Notifai update

The hooks call the updated CLI on their next event, and a reinstalled
definition is read on the next event without a fresh conversation. When the
guidance this conversation read has changed, the next prompt carries a notice
to read it again.
