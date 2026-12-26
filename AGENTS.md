# AGENTS.md

This file exists so tools that read `AGENTS.md` (e.g. OpenAI Codex) pick up the
same guidance Claude Code reads from `CLAUDE.md`.

**The agent guidance for this repo lives in [`CLAUDE.md`](CLAUDE.md).** Read it —
it covers what Spacory is, the commands, the definition of done, conventions, and
the branch → PR → green-CI workflow.

Edit the Product, Engineer, and shared skills in
[`.agents/skills/<name>/SKILL.md`](.agents/skills/). Claude discovers them through
relative directory symlinks in [`.claude/skills/`](.claude/skills/), and Codex reads
the same files. Reviewer also loads [its review contract](.agents/instructions/reviewer.md).
Run `npm run agents:sync` only after command policy edits. The headless shell adapter
supports explicit provider and model overrides by role and mode. Set `CODEX_HOME` in
the calling environment and keep account paths out of repository configuration.
See [`.agents/README.md`](.agents/README.md).
