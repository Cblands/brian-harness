import { z } from 'zod';
import { alertRef } from '@shared/oncall';
import type { Repos } from '../../db/repos/index';
import type { ToolDef } from '../../tools/registry';
import { truncateResult, type LogSource, type SourceHealthInfo } from './types';

/**
 * OpsGenie's own notes and activity log for an alert, as a log source.
 * The monitor already fetched them; these tools read Brian's copy.
 */
export class AlertLogSource implements LogSource {
  readonly id = 'opsgenie';

  constructor(
    private readonly deps: {
      repos: Pick<Repos, 'alerts' | 'alertNotes' | 'alertLogs'>;
      health(): SourceHealthInfo;
    },
  ) {}

  describe(): string {
    return 'OpsGenie alert notes and activity log: alert_notes, alert_logs.';
  }

  health(): SourceHealthInfo {
    return this.deps.health();
  }

  private alert(id: string) {
    const a = this.deps.repos.alerts.get(id);
    if (!a) throw new Error(`Unknown alert ${id}`);
    return a;
  }

  tools(): ToolDef<never>[] {
    const t = <S extends z.ZodType>(d: Omit<ToolDef<z.output<S>>, 'source' | 'readOnly' | 'inputSchema'> & { inputSchema: S }) =>
      ({ ...d, readOnly: true, source: 'oncall' }) as unknown as ToolDef<never>;
    const alertId = z.string().min(1).max(100).describe('The OpsGenie alert id');
    return [
      t({
        name: 'alert_notes',
        description: 'Notes people (and integrations) added to an OpsGenie alert, oldest first.',
        inputSchema: z.object({ alertId }),
        run: async (i) => {
          const a = this.alert(i.alertId);
          const notes = this.deps.repos.alertNotes.list(a.id);
          if (!notes.length) return `No notes on ${alertRef(a)}.`;
          return truncateResult(notes.map((n) => `${new Date(n.createdAt).toISOString()} ${n.owner ?? '?'}: ${n.note}`).join('\n'));
        },
      }),
      t({
        name: 'alert_logs',
        description: "An OpsGenie alert's activity log (created, notified, acknowledged, escalated…), oldest first.",
        inputSchema: z.object({ alertId }),
        run: async (i) => {
          const a = this.alert(i.alertId);
          const logs = this.deps.repos.alertLogs.list(a.id);
          if (!logs.length) return `No activity log for ${alertRef(a)}.`;
          return truncateResult(logs.map((l) => `${new Date(l.createdAt).toISOString()} [${l.type ?? 'log'}] ${l.log}`).join('\n'));
        },
      }),
    ];
  }
}
