# Skills

A skill is a set of instructions, with optional supporting files, that a model loads when a task
matches the skill's description. An example is "how to write release notes our way". Brian lets
you write a skill once and use it on every kind of account, and it also offers the ready-made
skills that providers supply.

## Turning skills on

All skills are gated by one task kind, `skills.use`. It starts at Observe, where the **Skills**
control in chat is off and turns run without skills. Raise it in **Settings › Autonomy** to use
skills.

On Claude Code accounts, raising it also lets the model use Claude Code's skill tool and its file
tools, limited to the conversation's attachments folder.

## Custom skills

**Settings › Tools & skills › Skills** manages your own skills.

1. **Write one.** A skill has a name (lowercase with hyphens), a description, a `SKILL.md` body
   that starts from a template, and optional supporting text files. The description is what the
   model reads to decide when to use the skill, so say when: "Use when writing release notes".
   **Import from folder…** loads a folder that contains a `SKILL.md`, and **Export to folder…**
   writes the skill as a new `<name>/` folder inside a folder you pick, for use with Claude Code.
   Export never replaces anything: if that folder already holds something named like the skill,
   the export stops with an error that names it, and you pick another folder or move the old one
   away. Skill files are text only.
2. **Sync it.** After saving, the **Sync to** list chooses where the skill should run:
   - an **Anthropic API-key account**: the skill is uploaded through the provider's Skills API,
     and every edit becomes a new version;
   - a **Claude Code or Codex account**: the skill is written to the `skills/<name>/` folder of
     that account's configuration folder. An account that uses the tool's existing login writes to
     your `~/.claude` or `~/.codex`, and the page says so.

   Brian puts a hidden `.brian-skill` file, holding the skill's id, in each folder it syncs. It
   replaces or removes a synced folder only when that file is there with this skill's id, so a
   folder you wrote yourself, or a link or file with the same name, is never touched. If one is
   in the way, that account shows an error that names the folder, and the skill is not synced
   there until you move it away or rename the skill.

   Edits are synced again automatically.
3. **Use it.** Pick skills per conversation with the composer's **Skills** control, or in an
   agent's editor.

## Provider skills

The same picker offers ready-made skills and provider tools:

- **Anthropic's managed skills** for documents: `pptx`, `xlsx`, `docx` and `pdf`, on Anthropic
  API-key accounts. **Refresh from Anthropic** lists the current set.
- **Claude Code's bundled skills**. This is a fixed list shipped with Brian and may be out of
  date.
- **OpenAI's built-in tools**: code interpreter and web search, on OpenAI API-key accounts.

## How a turn uses skills

Each turn resolves the selected skills for the account that serves it.

| Account | What happens |
| --- | --- |
| Anthropic API key | The skills run in the provider's code-execution container. Files they produce are downloaded. |
| OpenAI API key | The built-in tools are added to the request. Files cited from the container are downloaded. |
| Claude Code subscription | The turn gets Claude Code's skill tool plus its read, write and edit tools. Reads are limited to the account's skills folder and the conversation's attachments folder, and writes to the attachments folder. Claude Code's user settings are loaded for these turns so that it finds the skills. |
| Codex subscription | Codex loads the skills in the account's skills folder by itself and decides when to use them. Nothing is passed per turn. |

Produced files land in `attachments/<conversation>/` in Brian's data folder and appear as chips
under the reply. Clicking a chip opens a document or a picture (PDF, text, Markdown, CSV, JSON,
Word, Excel, PowerPoint, PNG, JPEG, GIF, WebP). Any other kind of file is shown in Finder and not
opened, because the model chose the file's name and macOS runs some kinds of file when they are
opened.

Anything the serving account cannot run is dropped, and the turn says so under the reply. This
also happens after a failover to an account of another kind, or to one the skill was not synced
to.

## Limits

- A skill that needs to run scripts does not work on Claude Code accounts, because skill turns
  there have no shell tool.
- Skills sync per account, not per organisation.
