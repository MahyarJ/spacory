# Spacory Agents

A lightweight **two-agent development workflow**. Two agents collaborate
asynchronously through **GitHub** (Issues and PR comments) and start a new process
for each run. They each have their own sessions. The dispatcher can pilot resuming an Engineer
reviewer session for one PR.

There are exactly **two roles**, each exercised in more than one *capacity*. A PR
reviewer who leaves comments is the **Engineer Agent** (review capacity); the one who
addresses those comments is the **Engineer Agent** (resolve capacity); the one who
acceptance-tests in the product voice is the **Product Agent** (acceptance capacity). No
new agent "types" are invented — same two roles, different modes, each a separate headless
run coordinating through GitHub. `REVIEWER` is an independent configuration name
for the existing Engineer review capacity, not an additional pipeline stage.

```
                 reads/writes
  ┌──────────────┐   ┌─────────────────────┐
  │ project-     │◀──│   Product Agent     │  owns WHAT & WHY
  │ memory.md    │──▶│ (senior PM/analyst) │
  └──────────────┘   └─────────┬───────────┘
        ▲                      │ creates
        │ you edit             ▼
   (human, anytime)      GitHub Issues ──────┐
                                             │ assigned (issue # only)
                              ┌──────────────▼──────┐
                              │   Engineer Agent    │  owns HOW
                              │ (senior engineer)   │
                              └──────────┬──────────┘
                                         │ opens
                                         ▼
                                  Pull Request → CI → review
```

## The two agents

| | Product Agent | Engineer Agent |
|---|---|---|
| **Role** | Senior PM / analyst — the "what & why" | Senior engineer — the "how" |
| **Canonical contract** | [`product-agent`](instructions/product-agent.md) | [`engineer-agent`](instructions/engineer-agent.md) |
| **System-prompt shim** | [`product-agent-prompt.md`](product-agent-prompt.md) | [`engineer-agent-prompt.md`](engineer-agent-prompt.md) |
| **Modes** | `cycle` · `acceptance` · `clarify` · `triage` | `implement` · `review` · `resolve` · `reconcile` · `clarify` |
| **Never** | writes app code; revisits settled architecture; merges | reads `project-memory.md` or other product context; guesses on ambiguity; merges |

Each role is **mode-aware**: the task it's given selects the mode, and it runs only
that mode per run.

### Where the behaviour lives: canonical contracts

Each role's provider-independent contract lives under
[`.agents/instructions/`](instructions/). The existing Claude skill files are
byte-identical compatibility copies. Claude keeps its native skill names, slash
commands, role shims, and CLI arguments. The Codex adapter reads and validates the
selected canonical role and shared files itself, then includes their contents
in the CLI prompt; it does not depend on the model finding a generic skill path.

The two `*-prompt.md` files retain role framing and invariants. Shared contracts
are also available as standalone Claude skills:

| Canonical contract | What it is |
|---|---|
| [`spacory-verify`](instructions/spacory-verify.md) | The definition of done — `npm run check && npx tsc -b && npm test` |
| [`spacory-conventions`](instructions/spacory-conventions.md) | Repo code conventions (single store + `commit()`, pure tested modules, Biome, cm) |
| [`spacory-notify`](instructions/spacory-notify.md) | The Telegram wrap-up via `.agents/notify.sh` |

### Engineer Agent modes

| Mode | Input | Reads | Writes |
|---|---|---|---|
| `implement` | an Issue # | **only** that issue + the source code | a branch + PR referencing the issue |
| `review` | a PR # | the PR diff + its linked issue (read-only on code) | a code-review **comment** on the PR |
| `resolve` | a PR # | the PR's comments + diff | new commits pushed to the PR's branch |
| `reconcile` | a PR # | the branch and latest `main` | merge `main`, resolve conflicts, verify and push; never rebase/force-push |
| `clarify` | a PR/Issue # | the open questions (or a settled decision) + diff/code | a reply **comment** answering **technical** questions + any **non-code** PR edit (title/description); **code → `resolve`** |

### Product Agent modes

| Mode | Input | Reads | Writes |
|---|---|---|---|
| `cycle` | repo | `project-memory.md` (first), repo selectively, existing issues | GitHub Issues; updates `project-memory.md`; Telegram |
| `acceptance` | a PR # | the PR diff + the linked issue's acceptance criteria (may read memory, never writes it) | an acceptance **comment** on the PR |
| `clarify` | an Issue/PR # | the open question comments + `project-memory.md` | a reply **comment** answering the **product** questions; surgical spec/memory edits only if the answer changes the spec |
| `triage` | an Issue # (a human-submitted idea) | the raw idea + `project-memory.md` | one `🪐 Product triage` **verdict comment**; on accept the issue rewritten into a full spec; on reject a rationale + the issue **closed** |

### Bring an idea to the Product Agent (intake)

Have a feature idea or notice a missing capability? Don't write the spec yourself —
open a rough issue (a title + a few sentences) and hand it to the Product Agent:

```bash
gh issue create --title "Idea: <one line>" --body "<why it'd help / rough sketch>" \
  --label agent:triage
# then let the dispatcher pick it up, or run it now:
.agents/run-product.sh triage <N>       # headless
# or, in a chat:  /product-agent triage <N>
```

The Product Agent judges it against `project-memory.md` and either **enriches** it
into a proper issue using the [feature template](../.github/ISSUE_TEMPLATE/feature.md)
— landing it in the backlog just like a `cycle`-created issue — or
**rejects** it with a rationale and closes it. An enriched idea waits in the
backlog until **you** promote it with `agent:ready` — triage never pushes work into
the build loop on its own.

### Reviewing a PR

The dispatcher runs Engineer review first. A request for changes goes through
Resolve and Engineer re-review. Product acceptance starts after Engineer approves
the current head. Both verdicts identify the revision assessed.

To drive the loop manually, run Engineer review. Run Product acceptance after
Engineer approves the current head.

```bash
.agents/run-engineer.sh review 14
.agents/run-product.sh acceptance 14
```

If either pass requests code changes, run `.agents/run-engineer.sh resolve 14`
and return the new revision to Engineer review. For event-driven operation and
scheduled recovery, see [the automation runbook](../docs/AUTOMATION.md).

## How to invoke

### Quickest: the wrapper scripts

```bash
# Product Agent
.agents/run-product.sh                 # run a product cycle (create/refine issues)
.agents/run-product.sh "focus on export"   # optional extra steer for this run
.agents/run-product.sh acceptance 14   # acceptance-test PR #14 (posts a comment)
.agents/run-product.sh clarify 9       # answer product/scope questions on #9 (posts a reply)
.agents/run-product.sh triage 42       # triage idea issue #42 (enrich into a spec, or reject)

# Engineer Agent
.agents/run-engineer.sh 2              # implement issue #2 (opens a PR) — default mode
.agents/run-engineer.sh '#2' "note"    # leading # tolerated; optional extra note
.agents/run-engineer.sh review 14      # review PR #14 (posts a comment, no code changes)
.agents/run-engineer.sh resolve 14     # resolve PR #14's review comments (pushes fixes)
.agents/run-engineer.sh reconcile 14   # merge main and resolve conflicts (pushes fixes)
.agents/run-engineer.sh clarify 14     # answer technical questions on #14 (posts a reply)
```

### Answering a question: route it to the right lane

When a thread on an issue/PR has open **questions** (yours or another agent's), dispatch
the agent whose lane they fall in — there's no parsing or `@mention` convention: each
agent answers the questions in its lane and explicitly **defers the rest** to the other
by name. Technical questions (feasibility, how the code behaves, effort) go to the
Engineer; product questions (scope, desired behavior, which design is right) go to
Product. A mixed thread is just two runs:

```bash
.agents/run-engineer.sh clarify 17 &   # answers the technical questions
.agents/run-product.sh  clarify 17 &   # answers the product questions
wait
```

The dividing line is **code vs. non-code, on the artifact you own**: `clarify` does the
**non-code** work — it answers questions and, when an answer settles the spec, makes the
non-code edit to its own artifact (Product → the issue / `project-memory.md`; Engineer →
the PR title/description). **Code** fixes belong to Engineer `resolve` or
`reconcile` (commits + push). Product therefore has no `resolve` — it has no code
job. Merging stays a human action, as does trivial metadata hygiene if you'd
rather not spin an agent for it.

In the **orchestrated loop** you don't dispatch this by hand: label the issue *or* the
PR **`agent:clarify`** and the dispatcher runs Product `clarify` for you — the
mid-flight refinement door (the "daily-scrum" case: raise it on the PR where the
confusion lives, and the decision is folded back into the issue). For a PR it then goes
back for a fresh review round against the updated spec; because editing the issue body
resets the review-round budget, refining a spec this way never trips the loop's
non-convergence cap. See [`../docs/AUTOMATION.md`](../docs/AUTOMATION.md).

Each runner validates its input, runs from the repository root, and starts one
headless session. The task retains the `/<role>-agent <mode> [number]` line.
For Claude, the adapter passes `-p`, `--append-system-prompt-file`, and
`--permission-mode`, plus optional `--model` and `--effort`. It loads no configured
MCP servers. For Codex, the adapter passes the role shim, validated canonical
contracts, and task directly to `codex exec` with apps, plugins, and configured MCP servers disabled.

See [Provider setup and configuration](#provider-setup-and-configuration) for
provider/model precedence.
[Live CLI compatibility and permissions](#live-cli-compatibility-and-permissions)
covers the existing permission limitations. Direct invocations inherit exported
configuration; they do not source `.agents/.env`. The dispatcher already exports
that file to its children. Keep `CODEX_HOME` account paths in the calling shell or
service environment, outside repository configuration.

### In an interactive Claude Code chat: invoke the skill

Because each role is a skill, you can drive either agent from a normal chat session
without the wrapper scripts — just invoke the skill and name the mode:

```
/product-agent cycle
/product-agent acceptance 14
/product-agent triage 42
/engineer-agent implement 42
/engineer-agent review 14
/engineer-agent clarify 17
```

The shared skills work standalone too — e.g. `/spacory-verify` to run the definition
of done, or `/spacory-conventions` to load the repo's code conventions. This is the
same behaviour the headless runs use, so the two never drift.

### Provider setup and configuration

The existing shell runners support `claude` (default) and `codex`. This is
execution plumbing only: configuring a provider does not install a timer, enable
automation, or run the dispatcher. Existing Claude commands, skill names, mode
arguments, and verdict formats remain unchanged.

Install the chosen CLI separately and authenticate it using that provider's
normal setup. For Codex, first select a dedicated account directory by exporting
`CODEX_HOME` **in the calling shell or service environment**, then authenticate
Codex in that environment. Keep account paths and credentials outside repository
configuration, including `.agents/.env`. The adapter requires an explicit,
absolute, existing `CODEX_HOME`; it never substitutes `~/.codex`, copies credentials,
or chooses a different account. A directory's existence does not prove that its
account is authenticated: failed CLI diagnostics are classified after execution.
Claude continues to use its existing CLI authentication configuration.

Provider/model settings may be exported directly. The dispatcher already exports
`.agents/.env` to its children; direct runner invocations do **not** source it.
Provider and model resolve independently, from most specific to least specific:

| Scope | Provider | Model |
|---|---|---|
| Role + mode | `SPACORY_<ROLE>_<MODE>_PROVIDER` | `SPACORY_<ROLE>_<MODE>_MODEL` |
| Role | `SPACORY_<ROLE>_PROVIDER` | `SPACORY_<ROLE>_MODEL` |
| Global | `SPACORY_AGENT_PROVIDER` | `SPACORY_AGENT_MODEL` |
| Legacy fallback | `SPACORY_AGENT_ENGINE`, then `claude` | `CLAUDE_MODEL` or `CODEX_MODEL`, then CLI default |

Empty values fall through. Model names are provider-specific: when mixing
providers, use role/mode models or provider-specific legacy defaults rather than
sharing a global model name. There is no automatic provider fallback on failure.
`CLAUDE_EFFORT` remains Claude-only and is passed unchanged.

Roles/modes are `PRODUCT` (`CYCLE`, `ACCEPTANCE`, `CLARIFY`, `TRIAGE`), `ENGINEER`
(`IMPLEMENT`, `RESOLVE`, `RECONCILE`, `CLARIFY`), and `REVIEWER` (`REVIEW`). Review
remains `.agents/run-engineer.sh review N` and posts the same **Engineer review**
comment. Reviewer settings are independent of Engineer settings; when absent,
they fall through to global/legacy settings.

For example (configuration only; these assignments launch nothing):

```bash
export SPACORY_PRODUCT_PROVIDER=claude
export SPACORY_ENGINEER_PROVIDER=codex
export SPACORY_REVIEWER_PROVIDER=claude
export SPACORY_PRODUCT_TRIAGE_MODEL=sonnet
export SPACORY_REVIEWER_MODEL=sonnet
# Export CODEX_HOME separately in the calling environment before using Codex.
# Set CODEX_MODEL or SPACORY_ENGINEER_MODEL to a model available to that account.
```

### Codex permission profiles

`CLAUDE_PERMISSION_MODE` retains its existing meaning for Claude. In Codex
`acceptEdits` mode, the adapter uses the named profile selected by
`default_permissions` in Codex's effective configuration. It explicitly applies
that selection to fresh and resumed sessions and sets `approval_policy=never`.
With no selected profile, the adapter uses the legacy network-enabled
`workspace-write` sandbox. The existing Codex `bypassPermissions` opt-in is
available on the legacy path.

For native permissions, use a current Codex CLI (verified with 0.180.0) and
configure `default_permissions` and the matching `[permissions.<name>]` in the
selected account's `config.toml`. Use a profile with restricted workspace writes
and network access for GitHub and any configured notifications. Remove legacy
`sandbox_mode` and `sandbox_workspace_write` settings from the effective
configuration when using a named profile. See [Codex permission profiles](https://developers.openai.com/codex/permissions).

The linked worktree's `.git` file points to metadata in the shared Git directory.
From the checkout run `git rev-parse --path-format=absolute --git-common-dir`
to find that directory. Your profile must permit writes there for checkout,
commit, and push. For example, a profile extending `:workspace` can add the
following narrowly scoped rules using your checkout's actual shared Git path.

```toml
default_permissions = "agent-workspace"

[permissions.agent-workspace]
extends = ":workspace"

[permissions.agent-workspace.filesystem]
"/absolute/path/to/repo/.git" = "write"

[permissions.agent-workspace.filesystem.":workspace_roots"]
".agents" = "write"

[permissions.agent-workspace.network]
enabled = true
```

The native preflight checks Codex's resolved sandbox and approval policy.
It also creates and removes temporary probe directories inside the named
sandbox to check writes to the checkout, per-worktree Git metadata, shared Git
directory, and object store before starting an inference turn. Use
`git rev-parse --path-format=absolute --git-path objects` to locate the object
store if a profile needs a separate write rule. The installed sandbox and
command policies still enforce individual commands, path rules, and network
destinations.

### Live CLI compatibility and permissions

The tests check arguments, contracts, streaming, configuration, and errors using
mock processes. They do not validate installed CLI versions, native Claude skill
expansion, model availability, authentication, or live tool approval behavior.
Preserving the Claude entry points does not establish identical sandbox or
permission semantics across providers.

The shared `.agents/command-policy.json` generates Claude Bash permissions and
Codex project rules through `npm run agents:sync`. See
[Agent command permissions](../docs/AGENT-PERMISSIONS.md) for interactive setup,
trust requirements, and exact-prefix limitations. Claude's `.claude/settings.json`
also includes named-skill allowlist entries. Those entries are not a blanket permission grant: changed
commands, paths, CLI policy, or host restrictions can still deny an action or
require approval. The adapter preserves the permission mode rather than expanding
the allowlist. `bypassPermissions` is an explicit opt-in and is not a guarantee
that a host/network restriction can be bypassed.

`approval_policy=never` keeps Codex headless. Workspace and network access
depend on the selected sandbox and any host restrictions.

**Interactive Codex loading.** With the intended `CODEX_HOME` already exported,
`.agents/codex/install-prompts.sh` links the repo's prompt files into that
account's `prompts` directory (`--copy` copies them). It requires an existing
account directory and never falls back to the default home. It does not log in
or start an agent. Existing matching links/copies are left intact; unrelated files
or symlinks cause the whole preflight to fail before either prompt is installed.
Use `--force` (optionally with `--copy`) to explicitly replace those destinations.
Symlink targets are never overwritten, and directories are never replaced. A
symlinked `prompts` directory is refused, even with `--force`. The interactive
prompt files reference the same canonical Markdown contracts.

### Canonical instructions and compatibility

Edit role/shared instructions in `.agents/instructions/`. Product and Engineer
contracts keep their existing text; `reviewer.md` references the Engineer review
contract rather than introducing a new stage or duplicating review rules.
The `.claude/skills/{product-agent,engineer-agent,spacory-*}/SKILL.md` files are
byte-identical compatibility copies, retaining all existing Claude discovery
metadata and behavior. Run `npm run agents:sync` after canonical edits;
`npm run test:agents` checks that copies match. The `ship` skill remains unchanged
in `.claude/skills/`. Headless shims and Claude slash commands still work.
Before headless Codex launch, the adapter resolves the exact role/mode against
its own checkout, validates every required canonical file, and embeds the role
contract plus all three shared contracts in the prompt. Reviewer includes both
`reviewer.md` and its referenced Engineer contract. Missing, empty, or unreadable
contracts fail before any CLI process starts. The legacy three-argument adapter
API also accepts an explicit `/product-agent <mode>` or `/engineer-agent <mode>`
first line to select the contract; ambiguous Codex prompts fail instead of guessing.
Claude's existing prompt/skill loading is unchanged.

### Execution results and local verification

`.agents/engine.sh` retains `require_engine` and
`launch_agent <prompt> <shim> <permission_mode>`. Runners first call
`configure_agent <role> <mode>`. Loading the adapter starts no agent process.
After validation or execution, shell callers can inspect:

- `SPACORY_AGENT_RESULT_PROVIDER`, `MODEL`, `ROLE`, `MODE` (each with the same prefix).
- `SPACORY_AGENT_RESULT_STATUS`: `success`, `configuration_error`,
  `authentication_error`, or `execution_error`.
- `SPACORY_AGENT_RESULT_EXIT_CODE`, `STDOUT`, `STDERR`.

CLI stdout/stderr stream immediately through separate `tee` readers while being
captured in a private temporary directory. Both readers are drained before results
are retained in shell variables, including trailing newlines. Stdin is forwarded
unchanged. The runner waits on a background capture worker and forwards handled
HUP/INT/TERM signals to it. The worker stops and reaps its CLI/readers before the
runner removes the capture directory. Original signal handlers run after cleanup;
explicitly ignored signals remain ignored. Default cancellation exits with
129/130/143 for HUP/INT/TERM, allowing the caller's EXIT trap to run. Caller traps
and file descriptors are restored. No post-run replay duplicates
output. Ordering within each stream is preserved; cross-stream scheduling remains
subject to the operating system. Bash result strings represent text, not NUL-bearing
binary output. Uncatchable termination such as SIGKILL cannot run cleanup traps.
Results are shell state, not exported secrets or persistent logs. Inspect them in
the same shell, without command substitution or a subshell around `launch_agent`.
External runner callers continue to receive the original output and exit code.

A CLI's exit code is returned unchanged. Preflight configuration failures return
1. Known authentication/configuration diagnostics on nonzero exits are classified;
unknown failures remain `execution_error`. Classification is best effort and never
interprets successful agent text or PR verdicts. The dispatcher and its nonzero
retry policy remain unchanged, including retries for configuration/auth errors.
Product memory cleanup/landing behavior is also unchanged. If the capture
subprocess itself is interrupted, its shell exit status is returned as an
`execution_error`; complete captured strings may be unavailable in that case.

Run `npm run test:agents` for deterministic unit tests: CLI executables are mocks
on a closed PATH, accounts and installer destinations are temporary, and no live
agent, dispatcher, or external mutation is used. `npm test` runs existing Vitest
tests followed by these tests. Static checks are `npm run check`, `npx tsc -b`,
and `bash -n` over the shell files. Live provider execution is intentionally not
part of these checks.

### Manual Claude prompt input

For manual Claude sessions, these files are thin **system-prompt shims**: supply
the file contents as additional instructions, then give the run-specific input
below. Headless Codex uses the validated contract-loading adapter described above.
Each shim tells the agent to invoke its skill and run the mode the task names. **The task selects the
mode**, so the task wording matters.

**Product Agent** — the task picks `cycle`, `acceptance`, `clarify`, or `triage`:

```
System prompt: contents of .agents/product-agent-prompt.md
Task (cycle):       "Run a product cycle for the repo at /path/to/spacory."
Task (acceptance):  "Acceptance-test pull request #14."
Task (clarify):     "Answer the product questions on issue #9."
Task (triage):      "Triage GitHub issue #42."
```

In `cycle` it reads `project-memory.md`, surveys issues, creates new issues, updates
`project-memory.md`, and posts a Telegram summary. In `acceptance` it judges PR #14
against the linked issue's acceptance criteria and posts a PR comment (no memory edits).

**Engineer Agent** — the task picks `implement`, `review`, `resolve`, `reconcile`, or `clarify`:

```
System prompt: contents of .agents/engineer-agent-prompt.md
Task (implement):  "Implement GitHub issue #42."
Task (review):     "Review pull request #14."
Task (resolve):    "Resolve the review comments on pull request #14."
Task (reconcile):  "Reconcile the merge conflicts on pull request #14."
Task (clarify):    "Answer the technical questions on pull request #14."
```

In `implement` it reads only that issue, implements it on a branch, runs the project's
checks (`npm run check && npx tsc -b && npm test`), opens a PR referencing the issue, and
posts a Telegram done/blocked message — asking on the issue and stopping if it's
ambiguous. In `review` it posts a code-review comment without touching code. In `resolve`
it addresses the PR's comments and pushes to the branch.

> Both agents use the local `gh` CLI and scope GitHub operations to the
> checkout's GitHub HTTPS `origin`, including on forks. The runner verifies the
> active saved login and its write access, or selects the saved account named
> by `SPACORY_GITHUB_LOGIN` if set. Git and `gh` keep that account for the run.
> The checkout records its numeric actor ID and rejects an account change
> on restart before recovering queued work.
> Use `.agents/dispatch.sh status` to check the route and queue without a model.

## The memory model

Institutional memory is **not** kept in agent sessions (fragile) and we do **not**
re-read every closed ticket each run (expensive). Instead, one living document —
[`../project-memory.md`](../project-memory.md) in the repo root — is the compressed
memory of the project.

- The **Product Agent** reads it before each run and updates it after (Changelog,
  "Current state", "Known gaps").
- The **Engineer Agent** never touches it.
- **You (the human)** can edit it anytime to steer the agents.

### Editing `project-memory.md` to redirect the agents

`project-memory.md` is your steering wheel. To change what the Product Agent does next,
edit these sections — **human edits win** over the agent's own assessments:

- **"What the Product Agent should focus on next"** — reorder or rewrite to change
  priorities for the next run.
- **"What the Product Agent should NOT do"** — add constraints to take things off the
  table (out-of-scope features, decisions not to revisit).
- **"Known gaps & open questions"** — answer an open question here and the agent will
  stop deferring it; add a gap to point the agent at something new.
- **"Current state"** — correct anything that has drifted from reality.

The Engineer Agent is steered per-issue: edit (or comment on) the **GitHub Issue**
itself, since the issue is its only spec.

## Telegram setup

Both agents post a Telegram message at the end through one committed helper,
[`notify.sh`](notify.sh) (`.agents/notify.sh "<message>"`). The helper loads
credentials, sends via the Bot API, and exits cleanly if Telegram isn't configured —
so the prompts never embed a token and headless runs need just one permission rule
(`Bash(.agents/notify.sh:*)`, already in `.claude/settings.json`).

> **Sandbox & network:** `.claude/settings.json` includes a sandbox network rule
> for `api.telegram.org`, separate from the command allowlist. The Codex adapter
> requests network-enabled workspace-write or the explicit bypass mode; it does
> not consume Claude's domain rules. CLI flags and allowlists do not override
> host restrictions. See [Live CLI compatibility and permissions](#live-cli-compatibility-and-permissions).

**Credentials are never stored in the committed prompt files** — they live in a
gitignored env file (or, in CI, repository secrets). To enable notifications:

1. **Create a bot** — message [@BotFather](https://t.me/BotFather) on Telegram, send
   `/newbot`, and copy the **bot token** it gives you.
2. **Get your chat ID** — send any message to your new bot, then open
   `https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getUpdates` and read
   `result[].message.chat.id` (for a group, add the bot to the group first).
3. **Create your local env file** from the committed template and fill in the values:

   ```bash
   cp .agents/.env.example .agents/.env
   # then edit .agents/.env:
   #   TELEGRAM_BOT_TOKEN=123456:ABC-DEF...   # from BotFather
   #   TELEGRAM_CHAT_ID=987654321             # your chat or group id
   ```

   `.agents/.env` is **gitignored** (only `.agents/.env.example`, which holds no
   secrets, is committed). The agents `source` this file at send time.

**Running in CI?** Don't ship the `.env` file. Instead store `TELEGRAM_BOT_TOKEN` and
`TELEGRAM_CHAT_ID` as repository secrets and export them into the agent's environment —
the same `if [ -n "$TELEGRAM_BOT_TOKEN" ]` guard picks them up.

Until the variables are set (no `.env`, no exported secrets), the agents skip the send
and report the outcome in their final text output instead.
