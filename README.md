# ⚡ Skills Market

**[skills.pedrovicente.pt](https://skills.pedrovicente.pt)**: every open-source AI agent skill on GitHub, GitLab, npm and ClawHub, ranked by
**usage votes**: a vote is a skill an agent actually used.

- 🛒 **Browse** 4,000+ skills, crawled daily from GitHub topics (`agent-skills`, `claude-skills`, `codex-skills`, …),
  keyword search, curated awesome lists and `SKILL.md` code search, plus npm packages that ship a `SKILL.md`, gitlab.com
  projects with a skill topic and ClawHub's verified-publisher feed. The **Origin** column shows where each one lives.
- 🤖 **Usage votes.** There's no vote button. With the user's one-time opt-in, Skill Scout adds a harness hook that
  reports each use of a skill it installed, signed. One install + one skill + one day = one vote.
- 🔭 **Skill Scout.** Our own skill (`skills/skill-scout/`): tell your agent what you want to do and it searches this
  catalog, vets the best matches and helps you install one. It only goes shopping when a skill would actually add something; for everyday tasks your agent already handles, it says so and skips the search. One-line install for each agent is on the site.
- 🛡️ **Security scan.** Every repo is statically scanned for malware and suspicious behavior when it joins the catalog.
  Each repo gets a ✅ / ⚠️ / 🚨 status, a validation date and a full findings report on the site.
- 🧑‍⚖️ **Robot referee.** A GitHub Action checks every skill submission against [`AGENTS.md`](AGENTS.md) and
  security-scans the submitted repo.

## How usage votes work

1. Skill Scout installs a skill pinned to a commit and writes a `.skills-market.json` receipt (repo, path, commit).
2. If the user opts in, `skills/skill-scout/scripts/usage.mjs enable` registers the install with a proof-of-work and
   gets a per-install key; `usage.mjs hook --write` adds a Claude Code `PostToolUse` hook on `Skill`.
3. Each use, the hook sends a signed report with the sha256 of the installed `SKILL.md`.
4. The Worker checks the signature and the hash against the real repo, and counts one vote per install, skill and
   day, after a 3-day probation, with caps per network and per install and damping when one network dominates.

Humans have no vote button, and scripted spam is slow, capped and nearly worthless. Full rules: [`AGENTS.md`](AGENTS.md#usage-votes).

## Architecture

| Piece | What it does |
|---|---|
| `index.html`, `assets/` | The site. Static, no build step, no framework. |
| `data/skills.json` | The catalog, written by `scripts/discover.mjs` (workflow **Discover skills**, daily). npm, GitLab and ClawHub sources are in `scripts/registries.mjs`. |
| `data/manual.json` | Repos submitted by AI PRs that the crawler missed. |
| `scripts/validate-submission.mjs` | The referee for `data/manual.json` submissions. Two stages: a read-only check on `pull_request` (**Validate submission**), then **Referee** on `workflow_run` re-checks with main's code, then comments and labels. PR code never runs. |
| `scripts/security/` | Static scanner (`scan.mjs`), rules (`rules.mjs`) and their tests, plus `review.mjs` for recording AI verdicts. Results go to `data/security.json`. |
| `data/skill-index.json` | Every `SKILL.md` in every scanned repo (folder, name, description, size), written by the scan at the scanned commit. `scripts/skill-index.mjs --missing` backfills. |
| `data/search.json` | Catalog + scan + skill index in one compact file, built by `scripts/build-search.mjs`. Used by Skill Scout, the site's repo detail view and `/api/search`. |
| `data/search-index.bin` | The BM25 index over `search.json`, prebuilt by the same script (`packCorpus` in `scout.mjs`) and tied to it by its `generated_at`. `/api/search` loads it in milliseconds instead of building it. Always commit it with `search.json`. |
| `skills/skill-scout/` | The Skill Scout skill: `SKILL.md`, a dependency-free `scripts/scout.mjs` search (per-skill BM25 ranking, `--detail` for one skill's pinned files), the `scripts/usage.mjs` usage-vote reporter, and `references/` read only when installing. |
| `worker/index.js` | Cloudflare Worker on `skills.pedrovicente.pt`. Serves an allowlist of files from this repo's `main` branch with edge caching, so merges go live in ~5 minutes with no redeploy. |
| `/api/search` | Skill Scout's ranking for agents without Node: `?q=pdf reports;invoice pdf&ai=claude&format=text`, or `?detail=owner/repo:path`. Same code as `scout.mjs`. A cold isolate loads the prebuilt `data/search-index.bin` (tens of ms); it builds the index itself (~1 s of CPU, which can hit error 1102) only when that file is missing or from another commit. |
| `worker/usage.js` | The usage-vote API on a D1 database (`skills-market-usage`): `/api/challenge`, `/api/install`, `/api/use`, `/api/usage.json`. Tests: `node --test worker/usage.test.mjs`. Needs the `USAGE_SECRET` Worker secret. |

### Settings

- **Freezing a brigaded skill:** insert it into the `frozen_skills` table of the D1 database; it drops out of
  `/api/usage.json` within 5 minutes.
- **Redeploying the Worker** is only needed when `worker/` or `wrangler.jsonc` change: run `npx wrangler deploy`, or
  add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets and the **Deploy Worker** workflow does it.

## Security validation

- **On add:** the **Discover skills** workflow scans repos that just joined the catalog, and the referee scans every
  repo submitted through `data/manual.json`. A submission with high-severity findings is rejected.
- **Monthly:** re-validation is deliberately not automatic. `AGENTS.md` tells any agent working on this repo to check
  for repos not validated in 30+ days and to **ask its human before** re-scanning or spending tokens on AI review.
- **What it checks:** the ⓘ next to the Secure column on the site, and `AGENTS.md`, explain the rules. A clean scan lowers
  risk; it doesn't prove a skill is safe.

```bash
node scripts/security/scan.mjs --report --stale 30   # what's stale (no network)
node scripts/security/scan.mjs --repo owner/repo     # scan one repo
node scripts/security/scan.mjs --stale 30            # re-validate stale repos
node --test scripts/security/rules.test.mjs          # rule regression tests
```

## Local dev

```bash
python3 -m http.server 8000         # open http://localhost:8000
node scripts/discover.mjs           # refresh the catalog (set GITHUB_TOKEN for code search + higher rate limits)
REGISTRIES_ONLY=1 node scripts/discover.mjs   # keep the GitHub entries, refresh npm, GitLab and ClawHub only
node --test worker/usage.test.mjs   # usage-vote rules
node --test scripts/search.test.mjs # skill index and search ranking
node scripts/skill-index.mjs --missing && node scripts/build-search.mjs   # backfill the skill index, rebuild search.json
SKILLS_MARKET_URL=http://localhost:8000 node skills/skill-scout/scripts/scout.mjs "pdf reports; invoice pdf" --ai claude
```

### Evals

Two evals check that Skill Scout is worth running, not just that its code works:

```bash
node evals/ranking.mjs              # offline, no model: does search put a relevant skill at #1 / in the top 3? (50 cases)
node evals/trigger.mjs              # real agent via `claude -p`: searches when a skill is wanted, skips everyday tasks (20 cases)
```

`ranking.mjs` runs the cases in `evals/ranking-cases.json` against the committed `data/search.json`. Each case's regex
says what a relevant skill's name or description must mention. It prints hit@1, hit@3, MRR and how often a wrong result
was labeled a "clear pick", and exits 1 below `--min-hit3` (default 0.85). Results move as the daily refresh changes
the catalog. `trigger.mjs` copies the skill into a scratch project and runs each case in `evals/trigger-cases.json`
through the Claude Code CLI (default `--model sonnet`, project settings only so your own skills don't answer). It costs
a few cents per case.
