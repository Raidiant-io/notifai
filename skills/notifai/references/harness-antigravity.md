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

Support is verified on macOS with the Antigravity CLI (`agy`), in its
terminal interface and as `agy acp` under an Agent Client Protocol client such
as Orca, with the Antigravity app and with the Antigravity IDE's agent: all of
them load the same hooks file. On Linux and Windows, the hooks Notifai
installs are verified to run the way the CLI starts them (on Windows the file
is `%USERPROFILE%\.gemini\config\hooks.json`); a whole conversation there
is not yet verified. `notifai doctor` and a natural callback, not this file,
show whether a surface loaded the hooks.

An Antigravity app conversation with no project folder is Projectless.

`ANTIGRAVITY_CONVERSATION_ID` supplies exact Source Context in `run_command`
shells, so sends and questions name this conversation.

A subagent (`invoke_subagent`) starts with worker guidance: it sends nothing
and reports a question, with its choices, to the conversation that started
it. When its brief delegates asking, its `notifai ask` is registered for that
conversation, and the answer continues that conversation.

## Questions and replies

After `notifai ask --wait`, end your turn; the same applies after
`notifai ask` once the turn ends. Act on the answer as its instruction says,
acknowledging it first. A long answer arrives as a
`notifai replies <request_id> --json` instruction: read the complete result
and run its `acknowledgement_command` before acting.

In an Orca chat, the turn ends at once and the User can keep messaging you.
The answer reaches this conversation at its next model call: in the turn the
User's next message starts, in your current turn if you are working, or in a
turn started by mail from your own chat headed `Notifai wake`.

In a terminal, the Antigravity app or the IDE on macOS, run Notifai
commands outside the sandbox. During normal commands such as `notifai guidance`
and `notifai ask`, Notifai checks whether the installed Antigravity CLI can
reach your own root conversation. When it can, answers can start a turn with
a short self-message. Treat the wake like Orca mail. Only the input supplied
with it or retrieved by `notifai receive` carries the User's words.

Without that route the Stop hook waits for the answer and continues this
conversation with it. The User can release the wait with Esc. The answer can
then arrive with the next prompt. Keep the conversation open while a question
is pending. Closing it expires the question. Harness permission prompts stay
in Antigravity.

## Question forms

Antigravity's own question tool, `ask_question`, is not linked to Notifai:
the User's devices never see it, so an away User cannot answer it. While
Notifai is set up and Project Enablement does not exclude this Project, the
hooks refuse the tool and say why. Ask with `notifai ask` instead, even when
a client's instructions say to use `ask_question`.

## Session Notes and Answer Edits

A Session Note or post-delivery Answer Edit reaches the conversation at its
next model call; acknowledge it as the Notifai guidance says. In an Orca chat,
an idle conversation first gets mail from its own chat headed `Notifai wake`:
the input arrives with the turn that wake starts. A verified self-message
route works between turns too. Otherwise the User can send notes and edits
only while the conversation is working.

## Command approval

Outside `--dangerously-skip-permissions`, Antigravity checks each command
against the permission rules in `~/.gemini/antigravity-cli/settings.json`.
Without a rule, `default` mode asks before every Notifai command (in a client,
as a permission request), and an away User never sees that prompt. A
question, its wake-up and its acknowledgement are all commands. Readiness
reports this as `antigravity-commands` once Antigravity is wired; it never
blocks setup. Setup adds the rule when the User picks Antigravity among the
agent apps to connect. Otherwise, on the User's yes:

```bash
notifai init --antigravity-commands --json
```

That adds `command(notifai)` to `permissions.allow` and leaves the rest of
the file as it was; the User's own `ask` and `deny` rules still win.
`notifai hooks uninstall --harness antigravity` removes it. Antigravity reads
the file when `agy` starts: a running `agy` keeps asking until it restarts.
Never edit Antigravity's permission rules yourself.

The Antigravity app keeps its grants in `~/.gemini/config/config.json`
instead, under `userSettings.globalPermissionGrants.allow`, and reads them at
once. The same command adds `command(notifai)` there when that file exists;
when the app is installed after setup, readiness reports the gap again.

In `auto` mode, with `--sandbox`, and by default in the Antigravity app and
the IDE's agent, Antigravity first runs a command in its terminal sandbox,
where a Notifai command fails: it cannot reach Notifai's program, state or
network. Run Notifai commands outside the sandbox (`BypassSandbox`) from the
start.

## After a Notifai update

The hooks call the updated CLI on their next event, and a reinstalled
definition is read on the next event without a fresh conversation. When the
guidance this conversation read has changed, the next prompt carries a notice
to read it again.
