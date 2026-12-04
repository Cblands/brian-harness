# Addendum 2026-09-28: Skills (added to Phase 2)

_Written 2026-09-28._

Expose provider skills to chat and agents, and let the user author custom skills once and
use them on every account kind. Verify exact API shapes against current Anthropic docs
before coding; the notes below reflect the claude-api skill reference at planning time.

## Provider (built-in) skills
- **Anthropic API accounts**: list managed skills via the Skills API (`client.skills.list`,
  out of beta, no beta header) — currently `pptx`, `xlsx`, `docx`, `pdf` — plus custom
  skills in the org. A turn enables them with `container: {skills: [{type, skill_id,
  version}]}` together with the `code_execution_20260521` tool and beta
  `code-execution-2025-08-25`. Produced files come back via the Files API: download them
  into the conversation's attachments folder under userData and render as file chips.
- **Claude CLI accounts**: bundled and user skills exist inside Claude Code. Today the
  harness hides them (`--tools ""`, `--setting-sources project`, empty cwd). Add an
  account-level "Allow skills" option that passes `--tools Skill` and includes the `user`
  setting source so skills under the account's `CLAUDE_CONFIG_DIR/skills` load. Slash
  commands typed in chat pass through verbatim. There is no supported way to enumerate
  Claude Code's bundled skills from outside; the picker lists user/plugin skills found on
  disk and a static bundled list kept in `src/main/skills/bundled.json` (flag as "may be
  out of date"). Enabling tools lets the CLI act, so this follows the autonomy dial:
  `observe` = skills off; `propose` and above = skills on with `--permission-mode dontAsk`
  and file writes confined to the conversation's attachments folder via `--add-dir`.
- **OpenAI API accounts**: no managed skills. Expose built-in tools (code interpreter,
  file search, web search) through the same picker as "provider tools". Codex CLI skill
  support: verify; if present, mirror the CLI approach with `CODEX_HOME/skills`.

## Custom skills
- Data: `skills(id, name, description, body_md, files_json, enabled, created_at,
  updated_at)`; `skill_syncs(skill_id, target account_id|provider_id, remote_id, version,
  synced_at, status)`.
- **Settings › Skills** editor: name, description, `SKILL.md` body with a template and
  the frontmatter fields the Skills API expects, optional supporting files. Import a skill
  from a folder or zip; export to a folder for use in Claude Code directly.
- Sync targets, chosen per skill:
  - Anthropic org (API accounts): upload via the Skills API; store `remote_id` + version;
    re-upload on edit as a new version.
  - Each Claude CLI account: write the folder to `<CLAUDE_CONFIG_DIR>/skills/<name>/`.
  - Codex: only if verified above.
- Selection UI: a Skills chip in the chat composer and an `skills_json` field on agents.
  Selected skills that the current account kind can't run are shown disabled with the
  reason, and a failover to a different kind drops them with a note in the turn's meta.
- Metrics: `skill_used` (meta: skill id, kind builtin|custom), `skill_created`.

## Verify
- API account: enable `xlsx`, ask for a spreadsheet; a file chip appears and opens.
- Create a custom skill, sync to one Claude CLI account and the Anthropic org; the same
  prompt on both account kinds shows the skill was applied; the other CLI account,
  unsynced, does not have it.
- Account in `observe` autonomy: skills chip disabled with explanation.
