import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { alertRef, type Alert } from '@shared/oncall';
import { pickRunbook, runbookFileName, runbookFromMarkdown, runbookToMarkdown, regexError, type Runbook, type RunbookInput } from '@shared/runbooks';
import type { Repos } from '../db/repos/index';

/** Runbook upkeep: matching, testing against recent alerts, Markdown import/export. */
export class Runbooks {
  constructor(private readonly repos: Pick<Repos, 'runbooks' | 'alerts'>) {}

  /** The runbook an alert uses now. */
  forAlert(a: Pick<Alert, 'message' | 'alias' | 'tags' | 'source' | 'priority'>): Runbook | null {
    return this.picker()(a);
  }

  /** `forAlert` for many alerts: the runbooks are read once. */
  picker(): (a: Pick<Alert, 'message' | 'alias' | 'tags' | 'source' | 'priority'>) => Runbook | null {
    const list = this.repos.runbooks.list();
    return (a) => pickRunbook(list, a);
  }

  validate(i: Partial<RunbookInput>): void {
    const err = regexError(i.match?.message);
    if (err) throw new Error(`The message pattern is not a valid regular expression: ${err}`);
  }

  /** Which runbook each of the 50 most recent alerts would pick, optionally with one runbook's unsaved edits. */
  test(draft?: {
    id: string | null;
    input: RunbookInput;
  }): { alertId: string; title: string; runbookId: string | null; runbookName: string; status: 'open' | 'closed' }[] {
    let list = this.repos.runbooks.list();
    if (draft) {
      const base = draft.id ? list.find((r) => r.id === draft.id) : null;
      const edited: Runbook = {
        ...(base ?? { id: '(draft)', isDefault: false, position: list.filter((r) => !r.isDefault).length, createdAt: 0, updatedAt: 0 }),
        ...draft.input,
        repos: draft.input.repos ?? base?.repos ?? [],
        ...(base?.isDefault ? { match: {}, enabled: true } : {}),
      };
      list = base ? list.map((r) => (r.id === base.id ? edited : r)) : [...list, edited];
    }
    return this.repos.alerts.recentAll(50).map((a) => {
      const r = pickRunbook(list, a);
      return {
        alertId: a.id,
        title: `${a.priority} ${alertRef(a)} ${a.message}`,
        runbookId: r?.id ?? null,
        runbookName: r?.name ?? '(none)',
        status: a.status,
      };
    });
  }

  async importFiles(paths: string[]): Promise<{ imported: number; updatedDefault: boolean; errors: string[] }> {
    let imported = 0;
    let updatedDefault = false;
    const errors: string[] = [];
    for (const p of paths) {
      try {
        const r = runbookFromMarkdown(await readFile(p, 'utf8'), basename(p).replace(/\.md$/i, ''));
        this.validate(r);
        const { isDefault, ...input } = r;
        if (isDefault) {
          const def = this.repos.runbooks.getDefault();
          if (def)
            this.repos.runbooks.update(def.id, {
              name: input.name,
              body: input.body,
              logEnv: input.logEnv,
              reinvestigateOnUpdate: input.reinvestigateOnUpdate,
              autoClose: input.autoClose,
            });
          updatedDefault = true;
        } else {
          // Same name: replace it (re-importing a team repo updates in place).
          const same = this.repos.runbooks.list().find((x) => !x.isDefault && x.name.toLowerCase() === input.name.toLowerCase());
          if (same) this.repos.runbooks.update(same.id, input);
          else this.repos.runbooks.create(input);
          imported++;
        }
      } catch (e) {
        errors.push(`${basename(p)}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { imported, updatedDefault, errors };
  }

  async exportTo(dir: string): Promise<{ dir: string; files: string[] }> {
    await mkdir(dir, { recursive: true });
    const files: string[] = [];
    const used = new Set<string>();
    for (const r of this.repos.runbooks.list()) {
      let name = runbookFileName(r.isDefault ? 'default' : r.name);
      for (let n = 2; used.has(name); n++) name = runbookFileName(`${r.name}-${n}`);
      used.add(name);
      await writeFile(join(dir, name), runbookToMarkdown(r));
      files.push(name);
    }
    return { dir, files };
  }
}
