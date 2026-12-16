# Installing a skill (Skill Scout)

Only after the user said **install**. Copy only that skill's folder (the `SKILL.md` and the files beside it), not the
whole repo, pinned to the commit you vetted. Show the user the exact files and destination first. Never run the skill's
install scripts, hooks or `package.json` scripts as part of installing.

## Where it goes

| Agent | Project folder | User-wide folder |
|---|---|---|
| Claude Code | `.claude/skills/<name>/` | `~/.claude/skills/<name>/` |
| Codex, Cline, other open-standard agents | `.agents/skills/<name>/` | `~/.agents/skills/<name>/` |
| Cursor | `.agents/skills/<name>/` | `~/.cursor/skills/<name>/` |
| Gemini CLI | `.agents/skills/<name>/` | `~/.gemini/skills/<name>/` |
| GitHub Copilot | `.agents/skills/<name>/` | `~/.copilot/skills/<name>/` |
| OpenCode | `.agents/skills/<name>/` | `~/.config/opencode/skills/<name>/` |
| Windsurf | `.windsurf/skills/<name>/` | `~/.codeium/windsurf/skills/<name>/` |

## Fetching the files

`node <skill-scout-dir>/scripts/scout.mjs --detail <id>:<path>` lists the skill's files and prints a pinned URL for each
(`Fetch any file: …/<path>`). Download each file from that URL byte for byte: don't add comments to `SKILL.md`. Without
Node, the same comes from `https://skills.pedrovicente.pt/api/search?detail=<id>:<path>&format=text`.

If you need to build the URLs yourself, use the search result's `id` to tell where the skill lives:

| Origin | `id` looks like | Pinned file URL |
|---|---|---|
| 🐙 GitHub | `owner/repo` | `https://raw.githubusercontent.com/<owner>/<repo>/<commit>/<path>/SKILL.md` |
| 🦊 GitLab | `gitlab:group/project` | `https://gitlab.com/api/v4/projects/<url-encoded group/project>/repository/files/<url-encoded path/SKILL.md>/raw?ref=<commit>` |
| 📦 npm | `npm:package` | `https://cdn.jsdelivr.net/npm/<package>@<version>/<path>/SKILL.md` (list files: `https://data.jsdelivr.com/v1/packages/npm/<package>@<version>?structure=flat`) |
| 🦞 ClawHub | `clawhub:publisher/slug` | Not mirrored here. Send the user to the skill's ClawHub page and let them install it with ClawHub's own tools. It was not scanned by Skills Market. |

For npm, never `npm install` the package to get a skill: that runs its install scripts.

## The receipt

Write `.skills-market.json` next to the installed `SKILL.md`, so the skill can be updated, audited and (if the user opts
in) counted:

```json
{ "repo": "owner/repo", "path": "path/to/skill-folder", "commit": "<40-char commit sha>", "installed_at": "<ISO date>" }
```

`repo` is the search result's `id` exactly (`owner/repo`, `gitlab:group/project` or `npm:package`). `path` is the
skill's folder inside the repo or package (`""` if `SKILL.md` is at the root). `commit` is the commit `--detail` printed
(the one the security scan vetted), or for npm the exact package version. If the skill was never validated, get the
current one with `git ls-remote https://github.com/<owner>/<repo> HEAD` (GitLab works the same with
`https://gitlab.com/<group>/<project>.git`), and tell the user it wasn't scanned.

Then go back to step 6 of `SKILL.md` (usage votes).
