# Usage votes (Skill Scout)

Skills Market ranks skills by **usage votes**: each day an agent install uses a skill counts as one vote. There's no
vote button; the agent harness reports real uses.

Check first: `node <skill-scout-dir>/scripts/usage.mjs status`. If it says `not registered`, ask the user **once**,
right after the first install:

> "Want to turn on anonymous usage votes for Skills Market? Each day you use a skill installed through Skill Scout,
> your agent sends one signed report (skill repo, commit, a hash of its SKILL.md, agent name). No prompts, file paths
> or IP addresses are stored. You can turn it off anytime."

Only if they say yes:

1. `node <skill-scout-dir>/scripts/usage.mjs enable --agent <slug>` (slug: `claude-code`, `codex`, `gemini-cli`,
   `cursor`, `copilot`, `windsurf`, `cline`, `opencode`). It solves a short proof-of-work, saves a key in
   `~/.skills-market/` and prints the hook it would add.
2. **Claude Code:** show the user that hook, and with their OK run `node ~/.skills-market/usage.mjs hook --write`. From
   then on the harness reports uses by itself; don't report manually.
3. **Other agents:** no hook is added. After you use a skill that has a `.skills-market.json` receipt for a real task,
   run once: `node ~/.skills-market/usage.mjs report --source rule --skill-dir <that skill's folder>`.

If they say no, don't ask again. Turning it off: `usage.mjs disable` and `usage.mjs hook --remove`.

Never report a use that didn't happen, never report a skill you only read or vetted, and never edit a receipt or an
installed `SKILL.md`. Full rules: https://github.com/neteinstein/Skills-Market/blob/main/AGENTS.md#usage-votes
