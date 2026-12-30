# Using Notifai

The [README](../README.md) covers the quickest setup. This page has the
details: installing, setup, the Companion Apps, commands, questions and the
agent skill. For what works in each harness, see
[Harness support](HARNESSES.md).

## Installing

Use the native installer for your computer; it installs Notifai and starts setup.
No Node.js or npm needed.

```sh
# macOS / Linux / WSL
curl -fsSL https://notifai.sh/install.sh | sh
```

```powershell
# Windows PowerShell
irm https://notifai.sh/install.ps1 | iex
```

See [installation and migration](../skills/notifai/references/installation.md) for agent-safe script inspection,
platform prerequisites, channel selection and legacy npm migration.

You can also start from npm. This installs a small launcher (Node.js 20.12 or
newer), which then installs the same native runtime:

```sh
npx --yes @raidiant/notifai@latest init
# Or: npm install -g @raidiant/notifai, then notifai init
```

npm updates or removes only the launcher; `notifai uninstall` removes the
runtime after its safety checks.

## Updates

On macOS and Linux, Notifai checks for a new release once a day and installs it
by itself (`notifai config set updates.automatic off --yes` turns that off).
`notifai update` updates on demand. An update never drops a waiting question.
It waits when it would change Codex or Claude Code hook definitions, because
Codex makes you approve changed hooks again and Claude Code applies them to
running sessions at once. `notifai update` installs it when you're ready.

### Recover an update after deleting old runtime directories

If an update says “A retained runtime cannot be authenticated,” a session may
still list a version that was removed from the installation. Open a terminal
in your home directory and run:

```sh
notifai update --json
```

If an automatic update already staged a release and the command says to
recover the pending transaction, run `notifai update --repair --json`.
When the update reports `continuity_pending`, copy and run the complete
`recovery_command` it prints. The installed CLI checks the release signature
and the staged executable hashes before naming the candidate. The command
runs that exact candidate's installer, which checks the recorded work again.
Use a release that includes missing-runtime recovery. If an earlier candidate
is waiting, `notifai update --abandon --json` abandons the uncommitted update;
run `notifai update --json` again after the recovery release reaches your channel.

`notifai doctor --json` in the recovery release identifies missing retained
runtimes and gives the exact command for a staged update. If work still
requires a missing executable or its identity cannot be verified, the update
stays staged. Leave the session files in place. Once recovery succeeds, use
`notifai update` normally for subsequent releases.

## Setup and Machine approval

`notifai init` is one setup flow and is safe to run again. It asks one
question, which agent apps to connect (every supported app is listed, the ones
found on this computer preselected), then installs hooks, the Notifai skill
(machine-wide; `--skills-scope project` keeps it to one Project) and command
approval for Claude Code and Codex into those apps without asking anything
else. `--apps <ids>` answers the question up front: comma-separated ids
(`claude-code`, `codex`, `cursor`, `opencode`, `openclaw`, `hermes`, `grok`,
`antigravity`) or
`detected`. The answer is remembered, including declines. A later run offers
newly detected apps with existing choices kept; unchanged setup needs no new
selection. Unknown ids from a newer caller are skipped individually.
See [agent app detection and setup status](AGENT-APPS.md) for the JSON contract.

To connect this computer, setup opens the approval page in your browser and
shows a QR that a signed-in Companion App can scan instead. Check that the code
matches, then approve. Over SSH, or with `--no-open`, it prints the link to open
on your own computer. The approval stays open with the same code while setup
waits, for up to 90 minutes from when the approval began; approval lasts until you revoke the machine. Once
connected, setup names the Account; `notifai logout --revoke` disconnects a
computer approved by the wrong Account. The page that approved it then walks
your phone's sign-in. `--approval notification --approval-email <email>` still
sends the approval request as a notification, and opens no page.

A computer that is already connected but has no phone signed in opens the
browser's phone steps instead. Setup then waits for the phone, its
notifications and, last, a plan, and sends a test notification, once: not
again on a rerun, and not when the browser's setup page already sent it. A
phone whose notifications stay off does not hold setup up: it finishes and says
so. A step with no progress for 30 minutes ends the wait with what is left.

At a human terminal `init` waits in-process. `notifai init --json` never
prompts: progress goes to stderr and stdout holds one readiness object with a
`message` to relay. An agent adds `--wait <seconds>` (only with `--json`) and reruns while the
result says `waiting: true`; each result carries `message` only when it is new
for this setup run, and `stopped: true` when a wait ended. Without `--apps`, a
computer with no agent app connected yet first returns an `apps` gap with the
question. The QR code and approval link are one-time proof, so show them only
on this computer.

## Companion Apps

Install the Companion App, open it once, sign in with the same Account as the
CLI, and allow notifications.

- **iPhone:** from the App Store, linked from
  <https://app.notifai.sh/setup/companion?platform=iphone>.
- **Android:** join the free test at <https://app.notifai.sh/test-android>.
  You ask to join with the Google account on your phone; once you're approved,
  that page shows how to opt in and install Notifai from Google Play. It needs
  Android 6 or newer with Google Play services.
- **Mac:** a signed, notarized app from <https://app.notifai.sh/download/mac>.
  It shows notifications and questions in its own Edge at the side of your
  screen rather than as system notifications. Windows and Linux versions are
  in development.

### Codex accounts and usage

The desktop app can show which Codex accounts your Agent Sessions run on and
how much of each limit is used. It is off until you turn on **Settings › Agent
accounts › Codex usage**. While it is on, each computer asks its own installed
Codex every five minutes, only while a Codex session is live, and sends the
plan, percentages, reset times, the account folder's name (`work` for
`~/.codex-work`) and the ids of the sessions using it. Notifai never reads the
Codex sign-in, and no email address or account id is sent: accounts are told
apart by a one-way hash. Turning it off deletes the stored readings.

## Commands

Run `notifai` with no arguments to open the interactive app: status at a
glance, a test notification, your devices, and every setting with an
explanation of what it does and where its current value came from.

```sh
notifai init                 # one setup flow; safe to resume
notifai                      # the interactive app
notifai config show          # every setting, explained
notifai config explain <key> # one setting, in full
notifai config unset <key>   # return a setting to its inherited/default value
notifai project status       # show whether Notifai is on for this Project
notifai project enable       # turn Notifai on for this Project
notifai project disable      # turn it off: nothing from this Project reaches your devices
notifai project set --name "The Beacon" --avatar logo.png   # display name and avatar image
notifai project icons        # the icons `project set --icon` accepts
notifai guidance show        # how agents write notifications, and your overrides
notifai devices              # list Device Installations and delivery readiness
notifai logs                 # what this machine recorded, for this Project
notifai doctor               # check every part of the setup
notifai update               # update the CLI this shell and the hooks use
```

`notifai project` controls Project Enablement. An enabled Project gets
Notifai's guidance; nothing from a disabled one reaches your devices. The first
send, ask or setup in a Project with no decision enables it; only
`notifai project enable` turns a disabled one back on. Installing hooks does
not enable anything.

`notifai project set` sets the name you read and a custom avatar (a still JPEG
or PNG, converted on this computer to the square image the dashboard and phone
apps use). The Project id stays the lowercase id. `--remove-avatar` goes back to
the Project letter, `--project <id>` picks another Project and `--json` prints
the result. If a name or avatar is already set, nothing changes unless you add
`--replace`. `--icon <id>` picks a catalog icon instead of an image, on the Project's default colour.
The first time Notifai is enabled for a Project, `enable`, `init`, `send` and `ask` print one line asking the agent to name it.

Anywhere that is not a terminal (a script, a CI job, an agent) `notifai`
prints help instead of prompting, and `--json` is available on the commands
that report. Every command takes `--help`.

## Questions and acknowledgements

Agents ask through `notifai ask`, read the answer, and acknowledge it:

```sh
# the positional question is the exact answerable question; --title names the decision
notifai ask "Deploy migration 0007 to production now?" --title "Production deploy" --choice Deploy --choice Hold
# add --wait to wait for the answer the way the agent would without Notifai
notifai ask "Deploy migration 0007 to production now?" --title "Production deploy" --choice Deploy --choice Hold --wait
# after the user's reply, the CLI prints the exact follow-up command
notifai acknowledge req_example --text "I will deploy the approved build to staging now."

notifai replies req_example --json
notifai close req_example --json
```

Every answer is acknowledged, so you learn that the agent read it and what it
will do. An Account setting decides whether the acknowledgement carries the
agent's short written reply; without it, `notifai acknowledge <request_id>`
records the receipt on its own.

Where the harness has its own question form (Claude Code's picker, Codex's
question card, OpenCode's question form), `ask` can hand that form back for the
agent to open. You can then answer in that form or on your phone, and both
close.

Where no later answer can reach the asking Agent Session, `notifai ask --wait`
waits in the command until the answer arrives or the wait ends. The wait is the
harness's command limit minus 10 seconds, or the question's answer window
outside a harness. It exits 0 with the answer, 3 when the question ended
unanswered (it is withdrawn from your devices), or 5 when the service was
unreachable at the end; then `notifai replies` may still find an answer.
Dismissing a question on a device ends it the same way.

## Projects and settings

Notifai infers the Project from the Agent Session's checkout, or from Git at
the current directory. A directory outside Git has no inferred Project.
Setup writes nothing into the repository. Machine settings and per-Project
settings (`--local`) live in your configuration directory, and per-Project
settings are shared across linked worktrees. Only your own settings and
guidance customize Notifai: a repository cannot supply either.

## The agent skill

The Notifai agent skill lives in [`skills/notifai/`](../skills/notifai/SKILL.md)
and is not installed by default. Hooks are installed once per machine;
the skill can go to one project or to the whole machine, so at a human terminal
setup asks which.

`notifai init --skills` installs the complete first-party skill bundled with
this CLI. It checks the skill's files against the bundled list and digest, then
copies it to the harnesses you choose. Any `notifai` skill directory a harness
loads belongs to Notifai: setup and `notifai update --refresh-skill` replace a
copy that differs. Customize guidance with `notifai guidance set`, not by
editing the skill.

Setup places it machine-wide by default. To choose the scope and harnesses
yourself, for example:

```sh
notifai init --skills --skills-scope global --skills-harness claude-code,codex --json
```

## Subscription

Notifai is a paid subscription with a free trial. One plan covers the CLI and
every Companion App on one Account. Subscribe from the dashboard or the iPhone
app; the CLI never takes a payment.

- Pricing: <https://app.notifai.sh/pricing>
- Terms of Service: <https://app.notifai.sh/terms>
- Privacy Policy: <https://app.notifai.sh/privacy>
- Support: <https://app.notifai.sh/support>

## Versions

`@raidiant/notifai` and `@raidiant/notifai-protocol` version independently.
Older CLI releases keep working with the service for ordinary notifications;
newer features are negotiated as named capabilities.
